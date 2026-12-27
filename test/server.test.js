// Der normale Upload verhält sich mit ausgeschaltetem Flag wie bisher (echter Serverprozess)
'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { PDF, tmp } = require('./hilfe');

let kind;
after(() => kind?.kill());

async function freierPort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await new Promise(r => s.once('listening', r));
  const { port } = s.address();
  await new Promise(r => s.close(r));
  return port;
}

test('Upload, Bildabruf und Löschen; QR-Route ist aus', async () => {
  const port = await freierPort();
  kind = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
    env: { ...process.env, PORT: port, WORKER_INTERVAL_SEC: '3600', AUTH_HEADER: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    kind.stdout.on('data', d => String(d).includes('läuft auf Port') && resolve());
    kind.once('exit', c => reject(new Error(`Server beendet (${c})`)));
  });
  const api = (pfad, init) => fetch(`http://127.0.0.1:${port}/api${pfad}`, init);
  const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const { id: tenantId } = await (await api('/tenants', json({ name: 'Test' }))).json();
  const form = new FormData();
  form.append('file', new Blob([PDF], { type: 'application/pdf' }), 'bon.PDF');
  form.append('tenant_id', tenantId);
  form.append('receipt_date', '2026-12-01');
  const upload = await api('/upload', { method: 'POST', body: form });
  assert.equal(upload.status, 202);
  const { id } = await upload.json();

  const beleg = await (await api(`/receipts/${id}`)).json();
  assert.match(beleg.image_path, /^\d+\.pdf$/);
  assert.deepEqual([beleg.receipt_date, beleg.ocr_status, beleg.receipt_type], ['2026-12-01', 'pending', 'other']);
  const jobs = await (await api('/jobs')).json();
  assert.equal(jobs.length, 1);
  assert.equal(JSON.parse(jobs[0].payload).image_path, path.join(tmp, 'uploads', beleg.image_path));
  assert.deepEqual(Buffer.from(await (await api(`/image/${beleg.image_path}`)).arrayBuffer()), PDF);

  assert.equal((await api('/qr-import', json({ url: 'https://bon.example/', tenant_id: tenantId }))).status, 404);

  await api(`/receipts/${id}`, { method: 'DELETE' });
  assert.equal(fs.existsSync(path.join(tmp, 'uploads', beleg.image_path)), false);
});
