'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PDF, antwort, fixture, html, mockNetz } = require('./hilfe');
const express = require('express');
const db = require('../src/db');
const { legeBelegAn } = require('../src/services/beleg-import');
const { loescheAlteDiagnosen } = require('../src/services/qr-import');
const erstelleRouter = require('../src/routes/qr-import');

const URL_1 = 'https://digitalerbon.net/SHOP01/00000000-0000-4000-8000-000000000001';
const abrufOptionen = {};
let server, basis, tenantId, log;

const post = async (daten) => {
  const res = await fetch(`${basis}/api/qr-import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tenant_id: tenantId, receipt_date: '2026-12-27', ...daten }),
  });
  return { status: res.status, ...(await res.json()) };
};
const netz = (routen, dns) => Object.assign(abrufOptionen, mockNetz(routen, dns));
const uploads = () => fs.readdirSync(process.env.UPLOAD_DIR);
const anzahl = (tabelle) => db.prepare(`SELECT COUNT(*) AS c FROM ${tabelle}`).get().c;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/qr-import', erstelleRouter(abrufOptionen));
  app.use('/api/settings', require('../src/routes/settings'));
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  basis = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); });

beforeEach((t) => {
  db.exec('DELETE FROM jobs; DELETE FROM receipts; DELETE FROM qr_import_failures; DELETE FROM tenants; DELETE FROM settings');
  for (const f of uploads()) fs.unlinkSync(path.join(process.env.UPLOAD_DIR, f));
  tenantId = db.prepare("INSERT INTO tenants (name) VALUES ('Test')").run().lastInsertRowid;
  db.prepare("INSERT INTO settings (key, value) VALUES ('qr_import_enabled', 'true')").run();
  log = [];
  t.mock.method(console, 'log', (...a) => log.push(a.join(' ')));
});

test('Flag aus: Route ist 404 und ruft nichts ab', async () => {
  db.exec('DELETE FROM settings');
  const n = netz({});
  assert.equal((await post({ url: URL_1 })).status, 404);
  assert.equal(n.anfragen.length, 0);
});

test('Flag: per Einstellungen schaltbar, .env hat Vorrang', async () => {
  db.exec('DELETE FROM settings');
  const lies = async () => {
    const { qr_import_enabled, qr_import_source } = await (await fetch(`${basis}/api/settings`)).json();
    return [qr_import_enabled, qr_import_source];
  };
  assert.deepEqual(await lies(), [false, 'db']);
  await fetch(`${basis}/api/settings`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"qr_import_enabled":true}',
  });
  assert.deepEqual(await lies(), [true, 'db']);
  process.env.QR_IMPORT_ENABLED = 'false';
  try { assert.deepEqual(await lies(), [false, 'env']); } finally { delete process.env.QR_IMPORT_ENABLED; }
});

test('digitalerbon.net: PDF landet im bestehenden Import', async () => {
  netz({ [`GET ${URL_1}`]: html(fixture('digitalerbon.html')), [`POST ${URL_1}`]: antwort(PDF) });
  const { status, id } = await post({ url: URL_1 });
  assert.equal(status, 202);

  const beleg = db.prepare('SELECT * FROM receipts WHERE id = ?').get(id);
  assert.match(beleg.image_path, /^\d{4}-\d\d-\d\d_digitalerbon\.net_[0-9a-f]{8}\.pdf$/);
  assert.equal(beleg.source_url, URL_1);
  assert.equal(beleg.ocr_status, 'pending');
  assert.equal(beleg.receipt_date, '2026-12-27');

  const datei = path.join(process.env.UPLOAD_DIR, beleg.image_path);
  assert.deepEqual(fs.readFileSync(datei), PDF);
  const job = db.prepare('SELECT * FROM jobs').get();
  assert.equal(job.type, 'ocr');
  assert.deepEqual(JSON.parse(job.payload), { receipt_id: id, image_path: datei });
  assert.ok(!log.join('\n').includes('00000000-0000'), 'volle URL darf nicht im Log stehen');
});

test('Dublette über URL (ohne Abruf) und über PDF-Hash', async () => {
  const routen = { [`GET ${URL_1}`]: antwort(PDF), 'GET https://andere.example/x': antwort(PDF) };
  netz(routen);
  const { id } = await post({ url: URL_1 });

  const n = netz(routen);
  const gleicheUrl = await post({ url: `${URL_1}#oben` });
  assert.deepEqual([gleicheUrl.status, gleicheUrl.code, gleicheUrl.receipt_id], [409, 'duplicate', id]);
  assert.equal(n.anfragen.length, 0);

  const gleichesPdf = await post({ url: 'https://andere.example/x' });
  assert.deepEqual([gleichesPdf.status, gleichesPdf.receipt_id], [409, id]);
  assert.equal(anzahl('receipts'), 1);
  assert.equal(uploads().length, 1);
});

test('Dublette zu einem manuell hochgeladenen PDF, aber nicht über Mandanten hinweg', async () => {
  fs.writeFileSync(path.join(process.env.UPLOAD_DIR, '123.pdf'), PDF);
  const id = legeBelegAn({ tenantId, dateiname: '123.pdf' });
  netz({ [`GET ${URL_1}`]: antwort(PDF) });
  assert.equal((await post({ url: URL_1 })).receipt_id, id);

  const zweiter = db.prepare("INSERT INTO tenants (name) VALUES ('Zwei')").run().lastInsertRowid;
  assert.equal((await post({ url: URL_1, tenant_id: zweiter })).status, 202);
});

test('gleichzeitiger Doppelimport legt nur einen Beleg an', async () => {
  netz({ [`GET ${URL_1}`]: antwort(PDF) });
  const status = (await Promise.all([post({ url: URL_1 }), post({ url: URL_1 })])).map(r => r.status).sort();
  assert.deepEqual(status, [202, 409]);
  assert.equal(uploads().length, 1);
});

test('nicht unterstützt: Diagnose gespeichert, ohne Cookies, HTML höchstens 1 MB', async () => {
  const seite = fixture('ohne-kandidat.html').toString();
  netz({ [`GET ${URL_1}`]: html(seite + 'x'.repeat(2 ** 20), { 'set-cookie': ['sid=geheim'] }) });
  for (let i = 0; i < 2; i++) assert.equal((await post({ url: URL_1 })).code, 'unsupported');

  assert.equal(anzahl('qr_import_failures'), 1);
  const f = db.prepare('SELECT * FROM qr_import_failures').get();
  assert.equal(f.source_url, URL_1);
  assert.equal(f.http_status, 200);
  assert.ok(f.html.startsWith(seite));
  assert.equal(Buffer.byteLength(f.html), 2 ** 20);
  assert.ok(!f.headers.includes('geheim'));
  assert.equal(anzahl('receipts'), 0);
});

test('Diagnosen werden nach 30 Tagen gelöscht', () => {
  const ins = db.prepare(`
    INSERT INTO qr_import_failures (source_url, page_url, http_status, headers, created_at)
    VALUES (?, '', 200, '{}', datetime('now', ?))
  `);
  ins.run('alt', '-31 days');
  ins.run('neu', '-29 days');
  assert.equal(loescheAlteDiagnosen(), 1);
  assert.equal(db.prepare('SELECT source_url FROM qr_import_failures').get().source_url, 'neu');
});

test('Fehler lösen weder Login-Overlay (401/403) noch 5xx aus', async () => {
  netz({ 'GET https://weg.example/': html('', {}, 404) }, { 'intern.example': '10.0.0.1' });
  for (const [url, code] of [
    ['https://intern.example/', 'blocked'], ['https://weg.example/', 'not_found'], ['http://weg.example/', 'invalid_url'],
  ]) {
    const r = await post({ url });
    assert.equal(r.code, code);
    assert.ok([400, 422].includes(r.status));
  }
  assert.equal((await post({ url: URL_1, tenant_id: 9999 })).status, 400);
  assert.equal(anzahl('qr_import_failures'), 0);
});
