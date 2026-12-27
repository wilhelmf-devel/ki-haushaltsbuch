[English](README.md) | **Deutsch**

# KI-Haushaltsbuch

> ⚠️ **Work in progress.** Ein privates Nebenprojekt, das aktiv weiterentwickelt wird, aber noch nicht produktionsreif ist. Mit Ecken und Kanten ist zu rechnen.

> ℹ️ Dies ist eine Übersetzung. Maßgeblich ist die [englische README](README.md).

Ein selbst gehostetes Haushaltsbuch als Progressive Web App (PWA). Fotografiere einen Kassenbon mit dem Handy – die App liest per KI jede einzelne Position aus und ordnet sie einer Kategorie zu. So siehst du genau, wofür dein Geld draufgeht: nicht nur „Lebensmittel“, sondern „Wein“, „Gemüse“, „Fleisch“.

## Screenshots

<p align="center">
  <img src="docs/screenshots/dashboard.jpg" width="270" alt="Übersicht – Ausgaben nach Kategorie">
  <img src="docs/screenshots/receipts-list.jpg" width="270" alt="Belegliste">
  <img src="docs/screenshots/capture.jpg" width="270" alt="Erfassen – Foto-Upload">
</p>

*Übersicht mit Kategorien · Belegliste mit KI-erkannten Positionen · Foto-Erfassung mit sofortigem Upload*

## Funktionen

- 📷 **Belege scannen** – Foto, PDF und HEIC werden unterstützt
- 🤖 **KI-Erkennung** – Gemini 3.5 Flash-Lite liest Geschäft, Datum und jede einzelne Position
- 🏷️ **Automatische Kategorisierung** – Positionen werden automatisch deiner Kategorienliste zugeordnet
- 📊 **Übersicht** – Ausgaben nach Kategorie (Tortendiagramm) und im Monatsvergleich (Balkendiagramm)
- ✈️ **Mandanten** – getrennte Haushaltsbücher für verschiedene Länder oder Zwecke (z. B. Deutschland / Spanien)
- 📥 **Export** – Download als CSV und Excel
- 📱 **PWA** – auf iPhone und Android installierbar, funktioniert offline mit Upload-Warteschlange
- 🌙 **Dark Mode** – folgt der Systemeinstellung
- 🔐 **Optionale Anmeldung** – Benutzerverwaltung über einen Reverse Proxy, mit Zugriff pro Mandant

## Sprache, Währung und Datumsformat

Die App ist für deutschsprachige Nutzer mit Belegen aus Europa gebaut. Diese Annahmen sind fest eingebaut und nicht konfigurierbar:

- **Durchgehend Deutsch** – Oberfläche, Kategorienamen und erkannte Positionen sind deutsch. Positionen auf ausländischen Belegen übersetzt die KI ins Deutsche.
- **Nur Euro** – alle Beträge gelten als EUR. Belege in anderen Währungen werden nicht umgerechnet.
- **Tag vor Monat** – Belegdaten werden als `TT.MM.JJJJ` / `TT/MM/JJJJ` gelesen. Ein US-Beleg vom `12/01/2026` (1. Dezember) wird als 12. Januar gelesen.

Um falsch gelesene Daten abzufangen, prüft die App jedes von der KI erkannte Datum gegen das Upload-Datum. Liegt es mehr als 1 Tag in der Zukunft oder mehr als 14 Tage in der Vergangenheit, probiert die App, Tag und Monat zu vertauschen. Ergibt auch das kein plausibles Datum, wird der Beleg mit *„Datum unsicher – bitte prüfen“* markiert – ein Datum in der Zukunft wird dabei durch das Upload-Datum ersetzt, ein altes Datum bleibt stehen. Von Hand eingetragene Daten werden nie verändert.

## Voraussetzungen

- Docker und Docker Compose
- Ein API-Key von [Google AI Studio](https://aistudio.google.com/) (kostenloses Kontingent verfügbar)

## Schnellstart

```bash
# 1. Konfiguration kopieren und API-Key eintragen
cp .env.example .env
# .env bearbeiten: GEMINI_API_KEY=... setzen

# 2. Bauen und starten
docker-compose up --build

# 3. Im Browser öffnen
# http://localhost:8080
```

Beim ersten Start fragt ein Einrichtungsassistent nach deinem ersten Mandanten (z. B. „Deutschland“).

## Sicherheit

Standardmäßig hat die App **keine Anmeldung**. Wer den Port erreicht, kann alle Daten sehen und ändern.

| Betrieb | Sicher? |
|---|---|
| Hinter dem Heimrouter (nur lokales Netz) | ✅ |
| Hinter einem VPN | ✅ |
| Hinter einem Reverse Proxy mit Anmeldung | ✅ |
| Direkt aus dem Internet erreichbar | ❌ |

### Optional: Anmeldung über Reverse Proxy

Die App unterstützt eine optionale Anmeldeschicht, die mit jedem Reverse Proxy zusammenarbeitet (nginx, Traefik, Caddy …). Ist sie aktiv, übernimmt der Proxy die Anmeldung und reicht den Benutzernamen über einen konfigurierbaren HTTP-Header weiter.

Zum Aktivieren in der `.env` setzen:
```
AUTH_HEADER=X-Forwarded-User
AUTH_ADMINS=alice,bob
```

- Ist `AUTH_HEADER` gesetzt, bekommen Anfragen ohne diesen Header `403 Forbidden`.
- Benutzer sehen nur die ihnen zugewiesenen Mandanten.
- Admins (aufgeführt in `AUTH_ADMINS`) haben Zugriff auf eine Benutzerverwaltung, in der sie Benutzern Mandanten zuweisen.
- Neue Benutzer können beim ersten Anmelden einen eigenen Mandanten anlegen.
- **Ist `AUTH_HEADER` nicht gesetzt**, verhält sich die App wie bisher – ohne Zugriffskontrolle.

#### Login-Proxies und die installierte PWA

Nutzt dein Proxy einen Anmeldeablauf mit Weiterleitungen (z. B. oauth2-proxy, Authelia oder Authentik vor einem OIDC-Anbieter), sind ein paar Dinge wichtig, sobald die App auf dem Home-Bildschirm eines Handys installiert ist:

- **`/api/` muss bei abgelaufener Sitzung mit `401`/`403` antworten, nicht auf die Login-Seite weiterleiten.** `fetch()` folgt der Weiterleitung zum Identity Provider, scheitert an CORS, und die App kann nur „Verbindung fehlgeschlagen“ anzeigen. Bei einem einfachen `401`/`403` zeigt die App ihr eigenes Overlay „Sitzung abgelaufen“ mit Anmelde-Button. Seitenaufrufe (`/`, statische Dateien) dürfen auf die Login-Seite weiterleiten. Mit Traefik zum Beispiel einen eigenen Router für `PathPrefix(/api/)` ohne die Fehler-/Weiterleitungs-Middleware anlegen.
- **Das Login-Overlay öffnet `/oauth2/sign_in?rd=<App-URL>`** auf dem Host der App. Dieser Pfad muss deinen Login-Proxy erreichen, ohne dass davor eine Anmeldung verlangt wird. oauth2-proxy bedient ihn direkt; bei anderen Proxies eine Weiterleitung von diesem Pfad auf deine Login-URL einrichten.
- **Mit parallelen Anmeldungen rechnen.** Ist die Sitzung abgelaufen, treffen Hintergrundanfragen (Service-Worker-Update, `manifest.json`, Icons) jeweils einzeln auf den Proxy und starten womöglich je einen eigenen Anmeldeablauf. Proxies mit nur einem CSRF-Cookie lehnen die Anmeldung dann mit `400` ab. Bei oauth2-proxy `--cookie-csrf-per-request=true` setzen.
- **Die Home-Bildschirm-App hat unter iOS eigene Cookies.** Eine Anmeldung in Safari meldet die installierte App nicht an; sie muss sich über ihr eigenes Overlay anmelden.
- **Eine lange Sitzungsdauer verwenden** (Tage, nicht Stunden), damit die installierte App nicht bei jedem Öffnen nach einer Anmeldung fragt.

## KI-Anbieter

Drei Anbieter werden unterstützt. Der aktive Anbieter wird in der `.env` oder in der App unter **Einstellungen** gewählt.
Keys können in der `.env` oder in der App hinterlegt werden (die `.env` hat Vorrang).

### Gemini (Standard – empfohlen)
Key bei [Google AI Studio](https://aistudio.google.com/) holen – das kostenlose Kontingent reicht für den privaten Gebrauch.
```
GEMINI_API_KEY=dein-key
AI_PROVIDER=gemini
# Optional: GEMINI_MODEL=gemini-3.5-flash-lite  (Standard)
```

### Claude
Key in der [Anthropic Console](https://console.anthropic.com/) holen.
```
ANTHROPIC_API_KEY=dein-key
AI_PROVIDER=claude
# Optional: CLAUDE_MODEL=claude-haiku-5-5  (Standard)
```

### OpenAI
Key auf der [OpenAI Platform](https://platform.openai.com/api-keys) holen.
```
OPENAI_API_KEY=dein-key
AI_PROVIDER=openai
# Optional: OPENAI_MODEL=gpt-6-luna  (Standard)
```

## QR-Bon-Import (experimentell)

Manche Geschäfte zeigen an der Kasse einen QR-Code, der auf einen digitalen Bon verweist. Die App kann das PDF hinter diesem Link abrufen und durch den normalen PDF-Import schicken.

**Aktivieren:** Einstellungen → „QR-Bon-Import“ oder `QR_IMPORT_ENABLED=true` in der `.env` (hat Vorrang). Standardmäßig ist die Funktion aus. Danach gibt es beim Erfassen den Tab „QR-Bon“: Code scannen oder Link einfügen, Host prüfen, bestätigen. Das Scannen braucht HTTPS oder `localhost`, das Einfügen geht immer. Am besten bald nach dem Einkauf importieren, da die Links ablaufen.

**Unterstützt:**
- Links, die direkt ein PDF liefern
- Seiten mit genau einem plausiblen Download-Link oder einem einfachen Download-Formular (versteckte Felder und ein Knopf, gleicher Host), über höchstens zwei Seiten hinweg

Funktioniert nachweislich mit: Samuelson (`digitalerbon.net`).

**Nicht unterstützt:** Seiten, die JavaScript, eine Anmeldung oder Eingaben wie eine E-Mail-Adresse brauchen, sowie Seiten mit mehreren gleich plausiblen Downloads. Die App rät nicht, sondern meldet den Anbieter als nicht unterstützt und bietet einen Link an, um den Bon selbst zu öffnen.

**Sicherheit:** Der Server verbindet sich nur per HTTPS mit öffentlichen Adressen und prüft jede Weiterleitung, jeden Link und jedes Formularziel. Grenzen: 5 Weiterleitungen, 20 MB, 60 Sekunden.

**Anbieter ergänzen:** Bei nicht unterstützten Seiten werden URL, Status, Header (ohne Cookies) und HTML 30 Tage lang in der Tabelle `qr_import_failures` in `haushaltsbuch.db` aufbewahrt. Vertraulich behandeln: Die URL gibt Zugriff auf den Bon.
1. Das HTML als `test/fixtures/<anbieter>.html` speichern, dabei Bon-IDs und persönliche Daten ersetzen.
2. In `test/bon-abruf.test.js` einen Test nach dem Vorbild von `digitalerbon.net` ergänzen.
3. Schlägt er fehl, die allgemeinen Regeln in `src/services/bon-abruf.js` erweitern (meist die Wortlisten am Anfang).

Tests mit `npm install && npm test` ausführen; sie brauchen kein Netzwerk.

## Datenhaltung

Die SQLite-Datenbank und die hochgeladenen Bilder liegen auf dem Host unter `./data/` (Docker-Volume). Sie überstehen Neustarts und Neubauten des Containers.

**Backup:** `./data/haushaltsbuch.db` und `./data/uploads/` kopieren.

## Umgebungsvariablen

| Variable | Beschreibung | Standard |
|---|---|---|
| `AI_PROVIDER` | `gemini`, `claude` oder `openai` | `gemini` |
| `GEMINI_API_KEY` | Key von Google AI Studio | – |
| `ANTHROPIC_API_KEY` | Anthropic-Key | – |
| `OPENAI_API_KEY` | OpenAI-Key | – |
| `GEMINI_MODEL` | Gemini-Modell überschreiben | `gemini-3.5-flash-lite` |
| `CLAUDE_MODEL` | Claude-Modell überschreiben | `claude-haiku-5-5` |
| `OPENAI_MODEL` | OpenAI-Modell überschreiben | `gpt-6-luna` |
| `AUTH_HEADER` | HTTP-Header mit dem Benutzernamen (aktiviert die Anmeldung) | – |
| `AUTH_ADMINS` | Kommagetrennte Liste der Admin-Benutzernamen | – |
| `PORT` | HTTP-Port im Container | `3000` |
| `TZ` | Zeitzone | `Europe/Berlin` |
| `UPLOAD_MAX_MB` | Maximale Upload-Größe | `25` |
| `WORKER_INTERVAL_SEC` | Abfrageintervall des KI-Workers in Sekunden | `10` |
| `QR_IMPORT_ENABLED` | Experimenteller [QR-Bon-Import](#qr-bon-import-experimentell) (`true`/`false`) | – (App-Einstellung, aus) |

## Als PWA installieren

- **iOS**: Safari → Teilen → „Zum Home-Bildschirm“
- **Android**: Chrome → Menü → „App installieren“

Hinter einem Login-Proxy? Siehe [Login-Proxies und die installierte PWA](#login-proxies-und-die-installierte-pwa).

## Architektur im Überblick

```
Upload → HTTP 202 (sofort)
              ↓
       SQLite-Job-Queue
              ↓  (Worker fragt alle 10 s ab)
       KI-OCR-Job → KI-Kategorisierungs-Job
              ↓
       Beleg + Positionen in SQLite gespeichert
```

Ein einzelner Docker-Container, keine externen Dienste. Nur die KI-Aufrufe verlassen deinen Server – und beim experimentellen QR-Import der Abruf des Bon-Links.

## Lizenz

[MIT](LICENSE) – nutzen, forken und an die eigenen Bedürfnisse anpassen ausdrücklich erwünscht.
Der mitgelieferte QR-Decoder [jsQR](https://github.com/cozmo/jsQR) steht unter [Apache-2.0](public/js/vendor/jsQR.LICENSE.txt).

---

*Privates Projekt von Florian Wilhelm · Entwickelt mit Unterstützung von [Claude Sonnet 4.6](https://www.anthropic.com/claude)*

*Das Projekt ist auch ein Experiment: Die gesamte App – Architektur, Backend, Frontend und Docker-Setup – ist in Zusammenarbeit mit Claude entstanden, ohne dass eine einzige Zeile Code von Hand geschrieben wurde. Es zeigt, was möglich ist, wenn eine KI die komplette Umsetzung einer groben Idee übernimmt.*
