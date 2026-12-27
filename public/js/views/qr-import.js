// QR-Bon-Tab (experimentell): scannen oder URL einfügen → Host bestätigen → Server holt das PDF
'use strict';

import { api } from '../api.js';
import { zeigeToast, navigiere } from '../app.js';
import { kameraVerfuegbar, scanne } from '../qr-scan.js';

const FEHLERTITEL = {
  invalid_url:  'Adresse nicht verwendbar',
  unsupported:  'Anbieter wird noch nicht unterstützt',
  not_found:    'Bon abgelaufen oder nicht gefunden',
  blocked:      'Adresse gesperrt',
  timeout:      'Zeitüberschreitung',
  too_large:    'Datei zu groß',
  fetch_failed: 'Bon nicht erreichbar',
  duplicate:    'Bereits importiert',
};

function parseWebUrl(text) {
  try {
    const url = new URL(text.trim());
    return ['https:', 'http:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

export function initQrImport(container, tenantId, heuteStr) {
  const kamera = kameraVerfuegbar();
  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <span class="card-title">🔳 Digitaler Bon <span class="provider-badge">experimentell</span></span>
      </div>

      <div id="qr-eingabe">
        <video id="qr-video" class="qr-video hidden" playsinline muted></video>
        <p id="qr-hinweis" class="qr-text" aria-live="polite">${kamera
          ? 'Scanne den QR-Code vom Kassendisplay oder füge den Link ein.'
          : 'Die Kamera ist nur über HTTPS oder localhost verfügbar. Du kannst den Link einfügen.'}</p>
        ${kamera ? '<button type="button" class="btn btn-primary btn-block" id="qr-scan-btn">📷 QR-Code scannen</button>' : ''}
        <form id="qr-url-form" style="margin-top:16px">
          <div class="form-group">
            <label for="qr-url">Link zum Bon</label>
            <input type="text" inputmode="url" id="qr-url" placeholder="https://…" autocomplete="off" autocapitalize="off" spellcheck="false" required>
          </div>
          <button type="submit" class="btn btn-secondary btn-block">Weiter</button>
        </form>
      </div>

      <div id="qr-bestaetigung" class="hidden">
        <p class="qr-text">Bon von dieser Adresse abrufen?</p>
        <p id="qr-host" class="qr-host"></p>
        <div style="display:flex;gap:8px">
          <button type="button" class="btn btn-primary" id="qr-abrufen" style="flex:1">Abrufen</button>
          <button type="button" class="btn btn-secondary qr-neu" style="flex:1">Abbrechen</button>
        </div>
      </div>

      <div id="qr-laden" class="hidden" style="text-align:center;padding:20px">
        <div class="spinner"></div>
        <p class="qr-text" style="margin-top:8px">Bon wird abgerufen… Das kann bis zu einer Minute dauern.</p>
      </div>

      <div id="qr-fehler" class="hidden" role="alert">
        <p id="qr-fehler-titel" style="font-weight:600;margin-bottom:4px"></p>
        <p id="qr-fehler-text" class="qr-text"></p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary btn-sm" id="qr-beleg">Beleg öffnen</button>
          <a id="qr-manuell" class="btn btn-secondary btn-sm" target="_blank" rel="noopener noreferrer">↗ Bon selbst öffnen</a>
          <button type="button" class="btn btn-secondary btn-sm qr-neu">Anderer Bon</button>
        </div>
      </div>
    </div>
  `;

  const el = (id) => container.querySelector(`#${id}`);
  const video = el('qr-video');
  const hinweis = el('qr-hinweis');
  const scanBtn = el('qr-scan-btn');
  let url = null;
  let scan = null; // AbortController des laufenden Scans

  function zeige(bereich) {
    for (const id of ['qr-eingabe', 'qr-bestaetigung', 'qr-laden', 'qr-fehler']) {
      el(id).classList.toggle('hidden', id !== bereich);
    }
  }

  function stoppe() {
    scan?.abort();
    scan = null;
    video.classList.add('hidden');
    if (scanBtn) scanBtn.textContent = '📷 QR-Code scannen';
  }

  function zeigeFehler(code, nachricht, belegId = null) {
    el('qr-fehler-titel').textContent = FEHLERTITEL[code] || 'Import fehlgeschlagen';
    el('qr-fehler-text').textContent = nachricht;
    el('qr-manuell').href = url.href;
    el('qr-beleg').classList.toggle('hidden', !belegId);
    el('qr-beleg').onclick = () => navigiere('receipt-detail', { id: belegId });
    zeige('qr-fehler');
  }

  function uebernimm(neueUrl) {
    stoppe();
    url = neueUrl;
    if (url.protocol !== 'https:') {
      zeigeFehler('invalid_url', 'Nur HTTPS-Adressen werden unterstützt.');
      return;
    }
    el('qr-host').textContent = url.host;
    zeige('qr-bestaetigung');
  }

  scanBtn?.addEventListener('click', async () => {
    if (scan) return stoppe();
    const aktuell = scan = new AbortController();
    video.classList.remove('hidden');
    scanBtn.textContent = 'Scan beenden';
    try {
      await scanne(video, (text) => {
        const gefunden = parseWebUrl(text);
        // Auf Papierbons steht oft der TSE-Code (Fiskaldaten) – weiter scannen
        if (!gefunden) {
          hinweis.textContent = 'Dieser QR-Code enthält keinen Link zu einem Bon.';
          return false;
        }
        uebernimm(gefunden);
        return true;
      }, aktuell.signal);
    } catch (err) {
      if (aktuell.signal.aborted) return;
      hinweis.textContent = err.name === 'NotAllowedError'
        ? 'Kein Zugriff auf die Kamera. Bitte in den Browser-Einstellungen erlauben oder den Link einfügen.'
        : `Kamera nicht verfügbar (${err.message}). Du kannst den Link einfügen.`;
    }
    if (scan === aktuell) stoppe();
  });

  el('qr-url-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const eingabe = parseWebUrl(el('qr-url').value);
    if (!eingabe) return zeigeToast('Bitte einen vollständigen Link eingeben (https://…)', 'warning');
    uebernimm(eingabe);
  });

  container.querySelectorAll('.qr-neu').forEach(btn => btn.addEventListener('click', () => {
    el('qr-url').value = '';
    zeige('qr-eingabe');
  }));

  el('qr-abrufen').addEventListener('click', async () => {
    zeige('qr-laden');
    try {
      await api.importQrReceipt({ url: url.href, tenant_id: tenantId, receipt_date: heuteStr });
      zeigeToast('Beleg gespeichert, KI-Analyse läuft...', 'success');
      if (container.isConnected) navigiere('receipts');
    } catch (err) {
      zeigeFehler(err.code, err.message, err.daten?.receipt_id);
    }
  });

  return { stoppe };
}
