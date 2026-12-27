'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PDF, antwort, fixture, html, mockNetz } = require('./hilfe');
const { holeBonPdf } = require('../src/services/bon-abruf');
const { erstelleSitzung, httpsTransport, istOeffentlich, pruefeUrl } = require('../src/services/sicherer-abruf');

const START = 'https://bon.example/r/1';
const seite = (body) => html(`<html><body>${body}</body></html>`);
const mitCode = (code) => (err) => {
  assert.equal(err.code, code, err.stack);
  return true;
};

// ===== PDF finden =====

test('direktes PDF', async () => {
  const netz = mockNetz({ [`GET ${START}`]: antwort(PDF, { 'content-type': 'application/pdf' }) });
  const { pdf, meta } = await holeBonPdf(START, netz);
  assert.deepEqual(pdf, PDF);
  assert.deepEqual(meta, { host: 'bon.example', schritte: 0 });
});

test('PDF wird am Inhalt erkannt, nicht am Content-Type', async () => {
  for (const typ of ['application/octet-stream', 'text/html', undefined]) {
    const netz = mockNetz({ [`GET ${START}`]: antwort(PDF, { 'content-type': typ }) });
    assert.deepEqual((await holeBonPdf(START, netz)).pdf, PDF);
  }
  const falsch = mockNetz({ [`GET ${START}`]: antwort('kein PDF', { 'content-type': 'application/pdf' }) });
  await assert.rejects(holeBonPdf(START, falsch), mitCode('unsupported'));
});

test('PDF hinter Download-Link, Rechtliches und App-Links werden ignoriert', async () => {
  const netz = mockNetz({
    [`GET ${START}`]: html(fixture('download-link.html')),
    'GET https://bon.example/files/4711': antwort(PDF),
  });
  assert.deepEqual((await holeBonPdf(START, netz)).pdf, PDF);
});

test('PDF hinter Formular (digitalerbon.net)', async () => {
  const url = 'https://digitalerbon.net/SHOP01/00000000-0000-4000-8000-000000000001';
  const netz = mockNetz({
    [`GET ${url}`]: html(fixture('digitalerbon.html')),
    [`POST ${url}`]: antwort(PDF, {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename=Beleg:00000000-0000-4000-8000-000000000001.pdf',
    }),
  });
  const { pdf, meta } = await holeBonPdf(url, netz);
  assert.deepEqual(pdf, PDF);
  assert.equal(meta.schritte, 1);
  assert.equal(netz.anfragen[1].body, 'download=TRUE');
  assert.equal(netz.anfragen[1].headers['Content-Type'], 'application/x-www-form-urlencoded');
});

test('zwei HTML-Stufen gehen, eine dritte nicht', async () => {
  const weiter = (ziel) => seite(`<a href="${ziel}">Download</a>`);
  const routen = {
    [`GET ${START}`]: weiter('/2'),
    'GET https://bon.example/2': weiter('/3'),
    'GET https://bon.example/3': antwort(PDF),
  };
  assert.equal((await holeBonPdf(START, mockNetz(routen))).meta.schritte, 2);

  routen['GET https://bon.example/3'] = weiter('/4');
  const netz = mockNetz(routen);
  await assert.rejects(holeBonPdf(START, netz), mitCode('unsupported'));
  assert.equal(netz.anfragen.length, 3);
});

for (const name of ['form-email.html', 'form-fremder-host.html', 'ohne-kandidat.html']) {
  test(`${name}: nichts wird abgesendet, "unsupported" mit HTML`, async () => {
    const netz = mockNetz({ [`GET ${START}`]: html(fixture(name), { 'set-cookie': ['sid=geheim'] }) });
    await assert.rejects(holeBonPdf(START, netz), (err) => {
      mitCode('unsupported')(err);
      assert.equal(err.details.html, fixture(name).toString());
      assert.equal(err.details.headers['set-cookie'], undefined);
      return true;
    });
    assert.equal(netz.anfragen.length, 1);
  });
}

test('mehrdeutige oder ungeeignete Seiten: "unsupported" statt raten', async () => {
  const faelle = {
    'zwei gleich gute Links': '<a href="/a.pdf">Bon</a><a href="/b.pdf">Beleg</a>',
    'Prospekt-PDF neben Bon-Link': '<a href="/prospekt.pdf">Angebote</a><a href="/d/1">Bon herunterladen</a>',
    'Formular ohne Download-Hinweis': '<form method="post"><input type="hidden" name="x"><button>Weiter</button></form>',
    'Lösch-Formular': '<form method="post"><input type="hidden" name="id"><button>Beleg löschen</button></form>',
    'zwei Knöpfe': '<form method="post"><button>Download</button><button>PDF</button></form>',
    'Checkbox': '<form method="post"><input type="checkbox" name="ok"><button>Download</button></form>',
    'nur HTTP': '<a href="http://bon.example/a.pdf">Bon</a>',
  };
  for (const [name, body] of Object.entries(faelle)) {
    const netz = mockNetz({ [`GET ${START}`]: seite(body) });
    await assert.rejects(holeBonPdf(START, netz), mitCode('unsupported'), name);
    assert.equal(netz.anfragen.length, 1, name);
  }
});

test('Pfad mit /app/ ist kein App-Link', async () => {
  const netz = mockNetz({
    [`GET ${START}`]: seite('<a href="/app/bon/1">Download</a>'),
    'GET https://bon.example/app/bon/1': antwort(PDF),
  });
  assert.deepEqual((await holeBonPdf(START, netz)).pdf, PDF);
});

test('HTTP-Status wird unterschieden', async () => {
  for (const [status, code] of [[404, 'not_found'], [410, 'not_found'], [403, 'unsupported'], [500, 'fetch_failed']]) {
    const netz = mockNetz({ [`GET ${START}`]: html('<p>x</p>', {}, status) });
    await assert.rejects(holeBonPdf(START, netz), mitCode(code));
  }
});

// ===== Sicherheit =====

test('nur öffentliche Adressen', () => {
  for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.equal(istOeffentlich(ip), true, ip);
  for (const ip of [
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fe80::1%en0', 'fc00::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'quatsch',
  ]) assert.equal(istOeffentlich(ip), false, ip);
});

test('URL-Prüfung: nur HTTPS ohne Zugangsdaten', () => {
  for (const url of ['http://bon.example/', 'file:///etc/passwd', 'https://a:b@bon.example/', 'quatsch', `https://bon.example/${'x'.repeat(2100)}`]) {
    assert.throws(() => pruefeUrl(url), mitCode('invalid_url'), url);
  }
});

test('interne Adressen werden vor der Verbindung gesperrt', async () => {
  const dns = { 'intern.example': '10.0.0.5', 'gemischt.example': ['93.184.215.14', '::1'] };
  for (const url of [
    'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://[::ffff:10.0.0.1]/',
    'https://intern.example/', 'https://gemischt.example/',
  ]) {
    const netz = mockNetz({}, dns);
    await assert.rejects(holeBonPdf(url, netz), mitCode('blocked'), url);
    assert.equal(netz.anfragen.length, 0, url);
  }
});

test('Weiterleitung, Link und Formular-Weiterleitung auf interne Adresse: gesperrt', async () => {
  const dns = { 'intern.example': '192.168.0.10' };
  const umleitung = mockNetz({ [`GET ${START}`]: antwort('', { location: 'https://intern.example/' }, 302) }, dns);
  await assert.rejects(holeBonPdf(START, umleitung), mitCode('blocked'));
  assert.equal(umleitung.anfragen.length, 1);

  const link = mockNetz({ [`GET ${START}`]: seite('<a href="https://169.254.169.254/bon.pdf">Bon</a>') });
  await assert.rejects(holeBonPdf(START, link), mitCode('blocked'));
  assert.equal(link.anfragen.length, 1);

  const formular = mockNetz({
    [`GET ${START}`]: seite('<form method="post"><button>Download</button></form>'),
    [`POST ${START}`]: antwort('', { location: 'https://fremd.example/' }, 307),
  });
  await assert.rejects(holeBonPdf(START, formular), mitCode('blocked'));
  assert.equal(formular.anfragen.length, 2);
});

test('Verbindung nutzt genau die geprüften Adressen (DNS-Rebinding)', async () => {
  const adressen = [{ address: '93.184.215.14', family: 4 }];
  let optionen;
  const request = (_url, o) => {
    optionen = o;
    const req = new EventEmitter();
    req.end = () => queueMicrotask(() => {
      req.emit('response', Object.assign(new EventEmitter(), { statusCode: 200, headers: {} }));
      req.emit('close');
    });
    return req;
  };
  await httpsTransport({ url: new URL(START), adressen, method: 'GET', headers: {}, verbindungMs: 10 }, request);
  assert.equal(optionen.agent, false);
  optionen.lookup('bon.example', { all: true }, (_e, liste) => assert.deepEqual(liste, adressen));
  optionen.lookup('bon.example', {}, (_e, ip, familie) => assert.deepEqual([ip, familie], ['93.184.215.14', 4]));
});

test('höchstens 5 Weiterleitungen', async () => {
  const routen = {};
  for (let i = 0; i < 6; i++) routen[`GET https://bon.example/${i}`] = antwort('', { location: `/${i + 1}` }, 302);
  routen['GET https://bon.example/6'] = antwort(PDF);
  assert.deepEqual((await holeBonPdf('https://bon.example/1', mockNetz(routen))).pdf, PDF);
  await assert.rejects(holeBonPdf('https://bon.example/0', mockNetz(routen)), mitCode('fetch_failed'));
});

test('Größenlimit: angekündigt und tatsächlich', async () => {
  const limits = { maxBytes: 1000 };
  const angekuendigt = mockNetz({ [`GET ${START}`]: antwort(PDF, { 'content-length': '1001' }) });
  await assert.rejects(holeBonPdf(START, { ...angekuendigt, limits }), mitCode('too_large'));

  let gelesen = 0;
  const endlos = (async function* () { for (;;) { gelesen++; yield Buffer.alloc(300); } })();
  const strom = mockNetz({ [`GET ${START}`]: antwort(endlos) });
  await assert.rejects(holeBonPdf(START, { ...strom, limits }), mitCode('too_large'));
  assert.equal(gelesen, 4);
});

test('Größenlimit gilt auch nach dem Entpacken', async () => {
  const bombe = require('node:zlib').gzipSync(Buffer.alloc(100_000));
  const netz = mockNetz({ [`GET ${START}`]: antwort(bombe, { 'content-encoding': 'gzip' }) });
  await assert.rejects(holeBonPdf(START, { ...netz, limits: { maxBytes: 1000 } }), mitCode('too_large'));
});

test('Gesamt-Zeitlimit bei hängender Antwort und hängendem Body', async () => {
  const limits = { gesamtMs: 30 };
  const haengt = () => new Promise(() => {});
  const koerper = { [Symbol.asyncIterator]: () => ({ next: haengt }) };
  for (const route of [haengt, antwort(koerper)]) {
    const netz = mockNetz({ [`GET ${START}`]: route });
    await assert.rejects(holeBonPdf(START, { ...netz, limits }), mitCode('timeout'));
  }
});

test('Verbindungs-Zeitlimit', async () => {
  const request = () => Object.assign(new EventEmitter(), {
    end() {},
    destroy(err) { this.emit('error', err); },
  });
  await assert.rejects(
    httpsTransport({ url: new URL(START), adressen: [], method: 'GET', headers: {}, verbindungMs: 10 }, request),
    mitCode('timeout')
  );
});

test('Cookies gelten nur für denselben Host und denselben Import', async () => {
  const netz = mockNetz({
    [`GET ${START}`]: antwort('', { 'set-cookie': ['sid=1; Path=/; HttpOnly'], location: '/2' }, 302),
    'GET https://bon.example/2': antwort('', { location: 'https://cdn.example/3' }, 302),
    'GET https://cdn.example/3': antwort(PDF),
  });
  await holeBonPdf(START, netz);
  assert.deepEqual(netz.anfragen.map(a => a.headers.Cookie), [undefined, 'sid=1', undefined]);

  const sitzung = erstelleSitzung(netz);
  await sitzung.hole('https://bon.example/2');
  sitzung.beende();
  assert.equal(netz.anfragen[3].headers.Cookie, undefined);
});
