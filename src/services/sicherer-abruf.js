// HTTPS-Abruf für nicht vertrauenswürdige URLs (SSRF-Schutz, Limits, Cookies pro Sitzung)
'use strict';

const dns = require('dns');
const https = require('https');
const zlib = require('zlib');
const { promisify } = require('util');
const ipaddr = require('ipaddr.js');

const STANDARD_LIMITS = {
  maxWeiterleitungen: 5,
  maxBytes: 20 * 1024 * 1024,
  verbindungMs: 10_000,
  gesamtMs: 60_000,
};
const MAX_URL_LAENGE = 2048;

// code: invalid_url | blocked | timeout | too_large | not_found | unsupported | fetch_failed
// Meldungen enthalten höchstens den Host, nie die volle URL – sie gibt Zugriff auf den Bon.
class AbrufFehler extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'AbrufFehler';
    this.code = code;
    this.details = details;
  }
}

function pruefeUrl(eingabe, basis) {
  let url;
  try {
    url = new URL(String(eingabe).trim(), basis);
  } catch {
    throw new AbrufFehler('invalid_url', 'Das ist keine gültige Internetadresse.');
  }
  if (url.protocol !== 'https:') throw new AbrufFehler('invalid_url', 'Nur HTTPS-Adressen werden unterstützt.');
  if (url.username || url.password) throw new AbrufFehler('invalid_url', 'Adressen mit Zugangsdaten werden nicht unterstützt.');
  if (url.href.length > MAX_URL_LAENGE) throw new AbrufFehler('invalid_url', 'Die Adresse ist zu lang.');
  url.hash = '';
  return url;
}

// Positivliste: nur normale, öffentlich geroutete Adressen. IPv4-mapped IPv6 wird vorher ausgepackt.
function istOeffentlich(ip) {
  if (!ipaddr.isValid(ip) || ip.includes('%')) return false;
  const adresse = ipaddr.process(ip);
  if (adresse.range() !== 'unicast') return false;
  return adresse.kind() === 'ipv4' || adresse.match(ipaddr.parse('2000::'), 3);
}

async function loeseOeffentlichAuf(url, lookup) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const gesperrt = () => new AbrufFehler('blocked', `${url.hostname} ist keine öffentliche Adresse und wird nicht abgerufen.`);

  if (ipaddr.isValid(host)) {
    if (!istOeffentlich(host)) throw gesperrt();
    return [{ address: host, family: host.includes(':') ? 6 : 4 }];
  }

  let adressen;
  try {
    adressen = await lookup(host, { all: true });
  } catch {
    throw new AbrufFehler('fetch_failed', `${url.hostname} ist nicht erreichbar.`);
  }
  if (!adressen.length) throw new AbrufFehler('fetch_failed', `${url.hostname} ist nicht erreichbar.`);
  // Schon eine interne Adresse genügt zum Sperren
  if (!adressen.every(a => istOeffentlich(a.address))) throw gesperrt();
  return adressen;
}

// Eine einzelne Anfrage. Verbindet sich ausschließlich mit den bereits geprüften Adressen:
// Der eigene lookup löst nicht erneut auf, DNS-Rebinding läuft damit ins Leere.
function httpsTransport({ url, adressen, method, headers, body, signal, verbindungMs }, request = https.request) {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method,
      headers,
      signal,
      agent: false,
      autoSelectFamilyAttemptTimeout: 2500,
      lookup: (_host, optionen, cb) => {
        if (optionen.all) cb(null, adressen);
        else cb(null, adressen[0].address, adressen[0].family);
      },
    });
    const uhr = setTimeout(
      () => req.destroy(new AbrufFehler('timeout', `${url.hostname} antwortet nicht.`)),
      verbindungMs
    );
    req.on('socket', socket => socket.once('secureConnect', () => clearTimeout(uhr)));
    req.on('close', () => clearTimeout(uhr));
    req.on('error', reject);
    req.on('response', res => {
      res.on('error', () => {}); // verworfene Antworten (Weiterleitung, zu groß) dürfen nicht abstürzen
      resolve({ status: res.statusCode, headers: res.headers, body: res });
    });
    req.end(body);
  });
}

function mitAbbruch(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abbruch = () => reject(signal.reason);
    signal.addEventListener('abort', abbruch, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abbruch));
  });
}

async function liesBody(antwort, maxBytes, signal) {
  const zuGross = () => new AbrufFehler('too_large', `Die Datei ist größer als ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
  if (Number(antwort.headers['content-length']) > maxBytes) {
    antwort.body.destroy?.();
    throw zuGross();
  }

  const teile = [];
  let groesse = 0;
  const iterator = antwort.body[Symbol.asyncIterator]();
  try {
    for (;;) {
      const { done, value } = await mitAbbruch(iterator.next(), signal);
      if (done) break;
      groesse += value.length;
      if (groesse > maxBytes) throw zuGross();
      teile.push(value);
    }
  } catch (err) {
    antwort.body.destroy?.();
    throw err;
  }
  const roh = Buffer.concat(teile);

  // Wir fordern "identity" an, manche Server komprimieren trotzdem
  const entpacker = { gzip: zlib.gunzip, 'x-gzip': zlib.gunzip, deflate: zlib.inflate, br: zlib.brotliDecompress };
  const entpacke = entpacker[(antwort.headers['content-encoding'] || '').trim().toLowerCase()];
  if (!entpacke) return roh;
  try {
    return await promisify(entpacke)(roh, { maxOutputLength: maxBytes });
  } catch (err) {
    if (err.code === 'ERR_BUFFER_TOO_LARGE') throw zuGross();
    throw err;
  }
}

// Eine Sitzung = ein Import: gemeinsames Zeitlimit, gemeinsame Weiterleitungen, eigene Cookies.
function erstelleSitzung({ transport = httpsTransport, lookup = dns.promises.lookup, limits = {} } = {}) {
  const grenzen = { ...STANDARD_LIMITS, ...limits };
  const cookies = new Map(); // Host → Map(Name → Wert), nur im Speicher
  let weiterleitungen = 0;

  const abbruch = new AbortController();
  const uhr = setTimeout(
    () => abbruch.abort(new AbrufFehler('timeout', 'Der Abruf hat zu lange gedauert.')),
    grenzen.gesamtMs
  );

  function merkeCookies(host, setCookie) {
    for (const zeile of [].concat(setCookie || [])) {
      const [paar, ...attribute] = zeile.split(';');
      const trenner = paar.indexOf('=');
      if (trenner < 1) continue;
      if (!cookies.has(host)) cookies.set(host, new Map());
      const name = paar.slice(0, trenner).trim();
      if (attribute.some(a => /^\s*max-age\s*=\s*(0|-\d+)\s*$/i.test(a))) cookies.get(host).delete(name);
      else cookies.get(host).set(name, paar.slice(trenner + 1).trim());
    }
  }

  async function einzeln(url, method, body) {
    const adressen = await mitAbbruch(loeseOeffentlichAuf(url, lookup), abbruch.signal);
    const headers = {
      Accept: 'application/pdf, text/html;q=0.9, */*;q=0.5',
      'Accept-Language': 'de',
      'Accept-Encoding': 'identity',
      'User-Agent': 'Mozilla/5.0 (compatible; Haushaltsbuch)',
    };
    const eigene = cookies.get(url.host);
    if (eigene?.size) headers.Cookie = [...eigene].map(([n, w]) => `${n}=${w}`).join('; ');
    if (body != null) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const antwort = await mitAbbruch(
      transport({ url, adressen, method, headers, body, signal: abbruch.signal, verbindungMs: grenzen.verbindungMs }),
      abbruch.signal
    );
    merkeCookies(url.host, antwort.headers['set-cookie']);
    return antwort;
  }

  async function hole(ziel, { method = 'GET', body = null } = {}) {
    let url = pruefeUrl(ziel);
    try {
      for (;;) {
        const antwort = await einzeln(url, method, body);
        const ort = antwort.headers.location;
        if ([301, 302, 303, 307, 308].includes(antwort.status) && ort) {
          antwort.body.destroy?.();
          if (++weiterleitungen > grenzen.maxWeiterleitungen) {
            throw new AbrufFehler('fetch_failed', 'Zu viele Weiterleitungen.');
          }
          const naechste = pruefeUrl(ort, url);
          if (method === 'POST') {
            if (antwort.status < 307) {
              method = 'GET';
              body = null;
            } else if (naechste.host !== url.host) {
              // 307/308 würde die Formulardaten an einen fremden Host schicken
              throw new AbrufFehler('blocked', 'Das Formular leitet an einen anderen Anbieter weiter.');
            }
          }
          url = naechste;
          continue;
        }
        const inhalt = await liesBody(antwort, grenzen.maxBytes, abbruch.signal);
        return { url, status: antwort.status, headers: antwort.headers, body: inhalt };
      }
    } catch (err) {
      if (err instanceof AbrufFehler) throw err;
      if (abbruch.signal.aborted) throw abbruch.signal.reason;
      if (err.code === 'ETIMEDOUT') throw new AbrufFehler('timeout', `${url.hostname} antwortet nicht.`);
      throw new AbrufFehler('fetch_failed', `${url.hostname} ist nicht erreichbar.`);
    }
  }

  return { hole, beende: () => clearTimeout(uhr) };
}

module.exports = { AbrufFehler, erstelleSitzung, httpsTransport, istOeffentlich, pruefeUrl };
