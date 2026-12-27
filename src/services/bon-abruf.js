// Digitaler Bon: Bon-URL rein, PDF + Metadaten raus (oder AbrufFehler).
// Bewusst generisch, ohne Regeln für einzelne Anbieter. Kein JavaScript, kein Browser.
'use strict';

const parse5 = require('parse5');
const { AbrufFehler, erstelleSitzung, pruefeUrl } = require('./sicherer-abruf');

const MAX_SCHRITTE = 2; // so oft darf von einer HTML-Seite aus weitergegangen werden

// Hinweise auf den Bon-Download (ganze Wörter, damit "Bonus" nicht als "Bon" zählt)
const BON_WOERTER = /(?<!\p{L})(download|downloaden|herunterladen|pdf|e?bon|kassenbon|beleg|kassenbeleg|quittung|receipt)(?!\p{L})/iu;
// Rechtliches, Apps und alles, was etwas auslöst statt den Bon zu liefern
const IGNORIEREN_PFAD = /datenschutz|privacy|impressum|imprint|rechtlich|widerruf|bedingungen|cookie|(?<!\p{L})(agb|legal|terms)(?!\p{L})|lösch|delete|entfern|storn|abmelden|logout|e-?mail|newsletter|bewert|feedback/iu;
const IGNORIEREN_TEXT = /(?<!\p{L})(apps?|app-?store|google play)(?!\p{L})/iu;
const APP_STORES = /(^|\.)(apps\.apple\.com|itunes\.apple\.com|play\.google\.com|appgallery\.huawei\.com)$/i;
const ANDERE_DATEI = /\.(png|jpe?g|gif|svg|webp|csv|xml|json|zip|apk|ics|vcf|txt)$/i;

const istPdf = (body) => body.subarray(0, 5).toString('latin1') === '%PDF-';
const attr = (knoten, name) => knoten.attrs?.find(a => a.name === name)?.value;

function* alleElemente(knoten) {
  for (const kind of knoten.childNodes || []) {
    if (kind.tagName) yield kind;
    yield* alleElemente(kind);
  }
}

function text(knoten) {
  if (knoten.nodeName === '#text') return knoten.value;
  const eigene = ['title', 'aria-label', 'alt'].map(n => attr(knoten, n) || '').join(' ');
  return `${eigene} ${(knoten.childNodes || []).map(text).join(' ')}`;
}

function dekodierterPfad(url) {
  try { return decodeURIComponent(url.pathname); } catch { return url.pathname; }
}

// "app" zählt nur in der Beschriftung: Pfade wie /app/bon/123 sind normal
function istUnpassend(beschriftung, pfad) {
  return IGNORIEREN_PFAD.test(`${beschriftung} ${pfad}`) || IGNORIEREN_TEXT.test(beschriftung);
}

function linkKandidat(element, basis, seite) {
  const href = attr(element, 'href');
  if (!href || href.trim().startsWith('#')) return null;
  let url;
  try { url = pruefeUrl(href, basis); } catch { return null; }

  const pfad = dekodierterPfad(url);
  const beschriftung = text(element);
  if (APP_STORES.test(url.hostname) || ANDERE_DATEI.test(pfad)) return null;
  if (istUnpassend(beschriftung, pfad)) return null;

  const direkt = attr(element, 'download') !== undefined || /\.pdf$/i.test(pfad);
  const wort = BON_WOERTER.test(beschriftung) || (direkt && BON_WOERTER.test(pfad.replace(/\.pdf$/i, '')));
  if (!direkt && !wort) return null;
  if (!direkt && url.href === seite.href) return null; // Link auf sich selbst

  return { url: url.href, method: 'GET', body: null, rang: direkt && wort ? 2 : 1 };
}

// Nur Formulare aus versteckten Feldern und genau einem Absende-Knopf
function formularKandidat(form, elemente, basis, seite) {
  const id = attr(form, 'id');
  const innen = new Set(alleElemente(form));
  const felder = new URLSearchParams();
  let knopf = null;

  for (const el of elemente) {
    if (!['input', 'button', 'select', 'textarea'].includes(el.tagName)) continue;
    const besitzer = attr(el, 'form');
    if (besitzer !== undefined ? besitzer !== id : !innen.has(el)) continue;

    const typ = (attr(el, 'type') || (el.tagName === 'button' ? 'submit' : 'text')).toLowerCase();
    if (el.tagName === 'input' && typ === 'hidden') {
      const name = attr(el, 'name');
      if (name && attr(el, 'disabled') === undefined) felder.append(name, attr(el, 'value') || '');
    } else if (['input', 'button'].includes(el.tagName) && typ === 'submit' && !knopf) {
      knopf = el;
    } else {
      return null; // sichtbares Feld oder zweiter Knopf
    }
  }
  if (!knopf || attr(knopf, 'disabled') !== undefined) return null;

  const eigenschaft = (name) => attr(knopf, `form${name}`) ?? attr(form, name) ?? '';
  const method = (eigenschaft('method') || 'get').toUpperCase();
  const enctype = eigenschaft('enctype').toLowerCase();
  if (!['GET', 'POST'].includes(method)) return null;
  if (enctype && enctype !== 'application/x-www-form-urlencoded') return null;

  let url;
  try { url = pruefeUrl(eigenschaft('action') || seite.href, basis); } catch { return null; }
  if (url.host !== seite.host) return null;

  // Ohne Hinweis auf einen Download nicht absenden – es könnte alles Mögliche auslösen
  const hinweise = [text(knopf), attr(knopf, 'value'), attr(knopf, 'name'), ...felder.keys()].join(' ');
  if (istUnpassend(hinweise, dekodierterPfad(url)) || !BON_WOERTER.test(hinweise)) return null;

  if (attr(knopf, 'name')) felder.append(attr(knopf, 'name'), attr(knopf, 'value') || '');
  if (method === 'POST') return { url: url.href, method, body: felder.toString(), rang: 2 };
  url.search = felder.toString();
  return { url: url.href, method, body: null, rang: 2 };
}

// Der eine plausible Weg zum PDF – oder null, wenn es keinen oder mehrere gleich gute gibt
function findeWeg(html, seite) {
  const elemente = [...alleElemente(parse5.parse(html))];
  let basis = seite;
  const baseHref = elemente.filter(el => el.tagName === 'base').map(el => attr(el, 'href')).find(Boolean);
  if (baseHref) {
    try { basis = new URL(baseHref, seite); } catch { /* kaputtes <base> ignorieren */ }
  }

  const eindeutig = new Map();
  for (const el of elemente) {
    let kandidat = null;
    if (el.tagName === 'a' || el.tagName === 'area') kandidat = linkKandidat(el, basis, seite);
    if (el.tagName === 'form') kandidat = formularKandidat(el, elemente, basis, seite);
    if (!kandidat) continue;
    const schluessel = `${kandidat.method} ${kandidat.url} ${kandidat.body ?? ''}`;
    if (kandidat.rang > (eindeutig.get(schluessel)?.rang ?? 0)) eindeutig.set(schluessel, kandidat);
  }

  const alle = [...eindeutig.values()];
  const besterRang = Math.max(0, ...alle.map(k => k.rang));
  const beste = alle.filter(k => k.rang === besterRang);
  return beste.length === 1 ? beste[0] : null;
}

function dekodiere(antwort) {
  const zeichensatz = /charset\s*=\s*"?([\w-]+)/i.exec(antwort.headers['content-type'] || '')?.[1];
  try {
    return new TextDecoder(zeichensatz || 'utf-8').decode(antwort.body);
  } catch {
    return new TextDecoder('utf-8').decode(antwort.body);
  }
}

function nichtUnterstuetzt(antwort, html) {
  const { 'set-cookie': _cookies, ...headers } = antwort.headers;
  return new AbrufFehler('unsupported', 'Dieser Anbieter wird noch nicht unterstützt.', {
    seitenUrl: antwort.url.href,
    status: antwort.status,
    headers,
    html,
  });
}

/**
 * @param {string} bonUrl
 * @param {object} [optionen] transport, lookup, limits – siehe erstelleSitzung (Tests)
 * @returns {Promise<{pdf: Buffer, meta: {host: string, schritte: number}}>}
 * @throws {AbrufFehler}
 */
async function holeBonPdf(bonUrl, optionen) {
  const start = pruefeUrl(bonUrl);
  const sitzung = erstelleSitzung(optionen);
  try {
    let antwort = await sitzung.hole(start.href);
    for (let schritt = 0; ; schritt++) {
      if (antwort.status === 404 || antwort.status === 410) {
        throw new AbrufFehler('not_found', 'Der Bon ist abgelaufen oder wurde nicht gefunden.');
      }
      if (antwort.status === 429 || antwort.status >= 500) {
        throw new AbrufFehler('fetch_failed', `${antwort.url.hostname} meldet einen Fehler (HTTP ${antwort.status}).`);
      }
      const ok = antwort.status >= 200 && antwort.status < 300;
      if (ok && istPdf(antwort.body)) {
        return { pdf: antwort.body, meta: { host: start.hostname, schritte: schritt } };
      }

      const istHtml = /html/i.test(antwort.headers['content-type'] || '')
        || /^\s*</.test(antwort.body.subarray(0, 200).toString('latin1'));
      const html = istHtml ? dekodiere(antwort) : null;
      const weg = ok && html && schritt < MAX_SCHRITTE ? findeWeg(html, antwort.url) : null;
      if (!weg) throw nichtUnterstuetzt(antwort, html);
      antwort = await sitzung.hole(weg.url, { method: weg.method, body: weg.body });
    }
  } finally {
    sitzung.beende();
  }
}

module.exports = { holeBonPdf, findeWeg };
