// Route für den QR-Bon-Import (experimentell, standardmäßig aus)
'use strict';

const express = require('express');
const db = require('../db');
const { AbrufFehler } = require('../services/sicherer-abruf');
const { importiereBon, qrImportStatus } = require('../services/qr-import');

// Kein 401/403 (die App zeigt dann ihr Login-Overlay) und kein 5xx (Proxies ersetzen den Body)
const HTTP_STATUS = { invalid_url: 400, duplicate: 409 };

// abrufOptionen: Transport und Limits für Tests
function erstelleRouter(abrufOptionen) {
  const router = express.Router();

  router.post('/', async (req, res) => {
    if (!qrImportStatus().aktiv) return res.status(404).json({ error: 'QR-Import ist nicht aktiviert' });

    const { url, tenant_id, receipt_date } = req.body || {};
    if (!url || !tenant_id) return res.status(400).json({ error: 'url und tenant_id erforderlich' });
    const tenantId = parseInt(tenant_id);
    if (!db.prepare('SELECT 1 FROM tenants WHERE id = ?').get(tenantId)) {
      return res.status(400).json({ error: 'Mandant nicht gefunden' });
    }

    // Nur der Host ins Log: die volle URL gibt Zugriff auf den Bon
    const host = URL.parse(String(url))?.hostname || 'ungültige URL';
    try {
      const id = await importiereBon({ url, tenantId, receiptDate: receipt_date }, abrufOptionen);
      console.log(`[QR-Import] ${host}: Beleg #${id} angelegt`);
      res.status(202).json({ id, message: 'Beleg gespeichert, wird verarbeitet...' });
    } catch (err) {
      if (!(err instanceof AbrufFehler)) throw err;
      console.log(`[QR-Import] ${host}: ${err.code}`);
      res.status(HTTP_STATUS[err.code] || 422).json({
        error: err.message,
        code: err.code,
        ...(err.code === 'duplicate' && { receipt_id: err.details.receiptId }),
      });
    }
  });

  return router;
}

module.exports = erstelleRouter;
