// QR-Scanner: Kamerabild → Text, komplett auf dem Gerät (jsQR, da iOS Safari keinen BarcodeDetector hat)
'use strict';

const MAX_KANTE = 800; // reicht für Bon-Codes und hält die Erkennung auf Handys flüssig
const PAUSE_MS = 120;

let jsQrLaden = null;

function ladeJsQr() {
  jsQrLaden ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/js/vendor/jsQR.js';
    script.onload = () => resolve(window.jsQR);
    script.onerror = () => {
      jsQrLaden = null;
      reject(new Error('QR-Erkennung konnte nicht geladen werden'));
    };
    document.head.appendChild(script);
  });
  return jsQrLaden;
}

export const kameraVerfuegbar = () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;

/**
 * Startet die Kamera und meldet jeden erkannten Text an onText.
 * Der Scan läuft, bis onText true zurückgibt, signal abbricht oder das Video aus der Seite verschwindet.
 */
export async function scanne(video, onText, signal) {
  const jsQR = await ladeJsQr();
  if (signal.aborted) return;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
  });

  try {
    if (signal.aborted) return;
    video.srcObject = stream;
    await video.play();

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    while (!signal.aborted && video.isConnected && stream.active) {
      if (video.videoWidth && !document.hidden) {
        const faktor = Math.min(1, MAX_KANTE / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * faktor);
        canvas.height = Math.round(video.videoHeight * faktor);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const bild = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(bild.data, bild.width, bild.height, { inversionAttempts: 'dontInvert' });
        if (code?.data && onText(code.data)) return;
      }
      await new Promise(r => setTimeout(r, PAUSE_MS));
    }
  } finally {
    stream.getTracks().forEach(t => t.stop());
    video.srcObject = null;
  }
}
