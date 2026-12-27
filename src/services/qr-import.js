// QR-Bon-Import (experimentell): Flag, Dublettenprüfung, Ablage, Diagnosedaten
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { UPLOAD_DIR, legeBelegAn } = require('./beleg-import');
const { holeBonPdf } = require('./bon-abruf');
const { AbrufFehler, pruefeUrl } = require('./sicherer-abruf');

const MAX_HTML_BYTES = 1024 * 1024;
const AUFBEWAHRUNG_TAGE = 30;

// env hat Vorrang vor der DB, wie bei den übrigen Einstellungen
function qrImportStatus() {
  const env = process.env.QR_IMPORT_ENABLED;
  const wert = env || db.prepare("SELECT value FROM settings WHERE key = 'qr_import_enabled'").get()?.value;
  return { aktiv: wert === 'true' || wert === '1', quelle: env ? 'env' : 'db' };
}

const sha256 = (daten) => crypto.createHash('sha256').update(daten).digest('hex');

// PDFs aus dem normalen Upload haben noch keinen Hash – bei Bedarf nachtragen
async function ergaenzeHashes(tenantId) {
  const offen = db.prepare(`
    SELECT id, image_path FROM receipts
    WHERE tenant_id = ? AND file_hash IS NULL AND image_path LIKE '%.pdf'
  `).all(tenantId);
  const setze = db.prepare('UPDATE receipts SET file_hash = ? WHERE id = ?');
  for (const { id, image_path } of offen) {
    try {
      setze.run(sha256(await fs.promises.readFile(path.join(UPLOAD_DIR, image_path))), id);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
}

function pruefeDublette(tenantId, spalte, wert) {
  const vorhanden = db.prepare(`SELECT id FROM receipts WHERE tenant_id = ? AND ${spalte} = ?`).get(tenantId, wert);
  if (vorhanden) {
    throw new AbrufFehler('duplicate', 'Dieser Bon wurde bereits importiert.', { receiptId: vorhanden.id });
  }
}

const speichereDiagnose = db.transaction((sourceUrl, { seitenUrl, status, headers, html }) => {
  db.prepare('DELETE FROM qr_import_failures WHERE source_url = ?').run(sourceUrl);
  db.prepare(`
    INSERT INTO qr_import_failures (source_url, page_url, http_status, headers, html) VALUES (?, ?, ?, ?, ?)
  `).run(
    sourceUrl, seitenUrl, status, JSON.stringify(headers),
    html === null ? null : Buffer.from(html).subarray(0, MAX_HTML_BYTES).toString()
  );
});

function loescheAlteDiagnosen() {
  return db.prepare(
    `DELETE FROM qr_import_failures WHERE created_at < datetime('now', '-${AUFBEWAHRUNG_TAGE} days')`
  ).run().changes;
}

function maxBytes() {
  const uploadMb = parseInt(process.env.UPLOAD_MAX_MB || '25', 10);
  return Math.min(20, uploadMb) * 1024 * 1024;
}

// Gibt die Receipt-ID zurück oder wirft AbrufFehler
async function importiereBon({ url, tenantId, receiptDate }, abrufOptionen = {}) {
  const sourceUrl = pruefeUrl(url).href;
  pruefeDublette(tenantId, 'source_url', sourceUrl);

  let ergebnis;
  try {
    ergebnis = await holeBonPdf(sourceUrl, {
      ...abrufOptionen,
      limits: { maxBytes: maxBytes(), ...abrufOptionen.limits },
    });
  } catch (err) {
    if (err.code === 'unsupported') speichereDiagnose(sourceUrl, err.details);
    throw err;
  }

  const fileHash = sha256(ergebnis.pdf);
  await ergaenzeHashes(tenantId);

  const datum = new Date().toISOString().split('T')[0];
  const host = ergebnis.meta.host.replace(/[^a-z0-9.-]/gi, '_').slice(0, 100);
  const dateiname = `${datum}_${host}_${crypto.randomBytes(4).toString('hex')}.pdf`;
  const vollPfad = path.join(UPLOAD_DIR, dateiname);
  await fs.promises.writeFile(vollPfad, ergebnis.pdf, { flag: 'wx' });

  try {
    // Ab hier synchron: zwei gleichzeitige Importe desselben Bons können sich nicht überholen
    pruefeDublette(tenantId, 'source_url', sourceUrl);
    pruefeDublette(tenantId, 'file_hash', fileHash);
    return legeBelegAn({ tenantId, receiptDate, dateiname, sourceUrl, fileHash });
  } catch (err) {
    fs.unlinkSync(vollPfad);
    throw err;
  }
}

module.exports = { importiereBon, loescheAlteDiagnosen, qrImportStatus };
