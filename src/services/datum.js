// Plausibilitätsprüfung für das per OCR erkannte Belegdatum
'use strict';

const MAX_ZUKUNFT_TAGE = 1;
const MAX_VERGANGENHEIT_TAGE = 14;
const TAG_MS = 24 * 60 * 60 * 1000;

function parseIso(datum) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(datum || '').slice(0, 10));
  if (!m) return null;
  const [j, mo, t] = [+m[1], +m[2], +m[3]];
  const d = new Date(Date.UTC(j, mo - 1, t));
  // Ungültige Daten wie 2026-02-31 ablehnen
  if (d.getUTCFullYear() !== j || d.getUTCMonth() !== mo - 1 || d.getUTCDate() !== t) return null;
  return d;
}

function formatIso(d) {
  return d.toISOString().slice(0, 10);
}

function abstandTage(datum, referenz) {
  return Math.round((datum - referenz) / TAG_MS);
}

function imFenster(tage) {
  return tage >= -MAX_VERGANGENHEIT_TAGE && tage <= MAX_ZUKUNFT_TAGE;
}

/**
 * Prüft das erkannte Datum gegen das Upload-Datum.
 * - Im Fenster (max. 1 Tag Zukunft, max. 14 Tage Vergangenheit): übernehmen.
 * - Sonst: Tag/Monat vertauscht ausprobieren (z. B. 01/12 als 12. Januar gelesen).
 *   Liegt das vertauschte Datum im Fenster, wird es ohne Warnung übernommen.
 * - Zu weit in der Zukunft oder nicht lesbar: Upload-Datum mit Warnung.
 * - Zu weit in der Vergangenheit: Datum behalten, nur Warnung (späte Uploads sind normal).
 *
 * @param {string|null} erkannt  Datum von der KI (YYYY-MM-DD)
 * @param {string} uploadDatum   Upload-Datum (YYYY-MM-DD)
 * @returns {{ datum: string, warnung: boolean, grund: string|null }}
 */
function pruefeBelegdatum(erkannt, uploadDatum) {
  const referenz = parseIso(uploadDatum);
  const datum = parseIso(erkannt);

  if (!datum) {
    return { datum: uploadDatum, warnung: true, grund: 'kein Datum erkannt' };
  }

  const tage = abstandTage(datum, referenz);
  if (imFenster(tage)) return { datum: formatIso(datum), warnung: false, grund: null };

  const tag = datum.getUTCDate();
  const monat = datum.getUTCMonth() + 1;
  if (tag <= 12 && tag !== monat) {
    const vertauscht = new Date(Date.UTC(datum.getUTCFullYear(), tag - 1, monat));
    if (imFenster(abstandTage(vertauscht, referenz))) {
      return { datum: formatIso(vertauscht), warnung: false, grund: 'Tag/Monat vertauscht' };
    }
  }

  if (tage > MAX_ZUKUNFT_TAGE) {
    return { datum: uploadDatum, warnung: true, grund: 'Datum in der Zukunft' };
  }
  return { datum: formatIso(datum), warnung: true, grund: 'Datum liegt weit zurück' };
}

module.exports = { pruefeBelegdatum };
