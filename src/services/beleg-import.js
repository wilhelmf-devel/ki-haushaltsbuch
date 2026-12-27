// Gemeinsamer Einstieg in die Belegverarbeitung: Receipt + OCR-Job anlegen
'use strict';

const path = require('path');
const db = require('../db');

const UPLOAD_DIR = process.env.UPLOAD_DIR || '/data/uploads';

// Die Datei muss bereits unter UPLOAD_DIR/<dateiname> liegen
const legeBelegAn = db.transaction(({ tenantId, receiptDate, dateiname, sourceUrl = null, fileHash = null }) => {
  // Platzhalter-Receipt anlegen
  const { lastInsertRowid: receiptId } = db.prepare(`
    INSERT INTO receipts (tenant_id, receipt_date, receipt_type, total_amount, image_path, ocr_status, source_url, file_hash)
    VALUES (?, ?, 'other', 0, ?, 'pending', ?, ?)
  `).run(
    parseInt(tenantId),
    receiptDate || new Date().toISOString().split('T')[0],
    dateiname,
    sourceUrl,
    fileHash
  );

  // OCR-Job anlegen
  db.prepare(`
    INSERT INTO jobs (type, status, payload) VALUES ('ocr', 'pending', ?)
  `).run(JSON.stringify({
    receipt_id: receiptId,
    image_path: path.join(UPLOAD_DIR, dateiname),
  }));

  return receiptId;
});

module.exports = { UPLOAD_DIR, legeBelegAn };
