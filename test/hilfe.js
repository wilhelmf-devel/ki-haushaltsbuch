// Testhelfer: temporäre DB/Uploads und eine nachgestellte HTTP-Schicht (kein Netzwerk)
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'haushaltsbuch-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
delete process.env.QR_IMPORT_ENABLED;
delete process.env.UPLOAD_MAX_MB;
fs.mkdirSync(process.env.UPLOAD_DIR);
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const PDF = Buffer.from('%PDF-1.4\n% Testbeleg\n%%EOF\n');
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));

const antwort = (body, headers = {}, status = 200) => ({ status, headers, body });
const html = (body, headers = {}, status = 200) =>
  antwort(body, { 'content-type': 'text/html; charset=utf-8', ...headers }, status);

// routen: { 'GET https://host/pfad': antwort | (anfrage) => antwort }, dns: { host: ip }
function mockNetz(routen, dns = {}) {
  const anfragen = [];
  return {
    anfragen,
    lookup: async (host) => [].concat(dns[host] || '93.184.215.14')
      .map(address => ({ address, family: address.includes(':') ? 6 : 4 })),
    transport: async (anfrage) => {
      anfragen.push({ ...anfrage, url: anfrage.url.href });
      const schluessel = `${anfrage.method} ${anfrage.url.href}`;
      const route = routen[schluessel];
      if (!route) throw new Error(`Unerwartete Anfrage: ${schluessel}`);
      const a = typeof route === 'function' ? await route(anfrage) : route;
      const teile = a.body?.[Symbol.asyncIterator] ? a.body : (async function* () { yield Buffer.from(a.body); })();
      return { ...a, body: teile };
    },
  };
}

module.exports = { PDF, antwort, fixture, html, mockNetz, tmp };
