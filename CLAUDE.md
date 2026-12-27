# Arnold

Trainingsbegleiter als MCP-App in ChatGPT (Node/Express, React) mit Garmin-Uhr-App. Login über WorkOS, Daten in Postgres (Supabase), Hosting auf Cloud Run. Zusammenhänge und Fachregeln: `docs/GUIDE.md` (nur den passenden Abschnitt lesen). Betrieb: `docs/BETRIEB.md`. Gestaltung der Karten: `docs/DESIGN.md`.

## Befehle

```bash
npm run check        # vor jedem Merge: Build, Typecheck, Vitest, Playwright (etwa 15 Minuten)
npx vitest run tests/<datei>   # gezielt beim Entwickeln
npm run lint         # läuft auch in der CI
npm run format       # Prettier, die CI prüft es
npm run build:ui     # nach UI-Änderungen, bevor /host neu geladen wird
npm run dev:preview  # lokale Vorschau mit erfundenen Daten
```

Tests starten eine eingebettete Postgres und nutzen feste Ports: nie zwei Gesamtläufe gleichzeitig.

## Was man dem Code nicht ansieht

- **Pläne ohne Wochengerüst** (eigene, importierte, alte) müssen überall weiter gehen: Anzeige, Training, Uhr, Bearbeitung. `week_scaffold` nie voraussetzen.
- **Tage pro Woche** sind die Gesamtzahl aus Kraft und Laufen; ein Lauf am Krafttag kostet keinen Tag, Mobility zählt nie (`src/shared/day-budget.ts`).
- **Neues Tool:** Zugriffsklasse in `src/server/auth/tool-access.ts` und Bestätigungsregel in `confirmation-rules.ts`, sonst startet der Server nicht. Wird ein Tool umbenannt, die Skills in `plugins/arnold` anpassen.
- **Kennzahlen** nur in `src/analytics`, rein und ohne I/O. Presenter und UI rechnen nicht nach.
- **Schreiben** immer über die Dienste und `commitWrite` (Revision, `request_id`, Audit in einer Transaktion), nie direkt in Tabellen.
- **Datenbank:** neue Migrationsdatei plus `EXPECTED_SCHEMA_VERSION`; der Server startet nur auf genau diesem Stand. Jede Nutzertabelle braucht `user_id`, Row Level Security und `own_rows`. Zugriff nur über `Database.asUser`.
- **Übungskatalog:** Kennungen nie umbenennen. Bei jeder Datenänderung `CATALOG_VERSION` erhöhen, sonst erreicht sie bestehende Konten nicht.
- **Uhr:** Installierte Uhr-Apps bleiben im Umlauf. Felder im Vertrag nur ergänzen, nie umdeuten.
- **Plugin-Skills** sind Produkt, keine Entwicklerdoku. Fachliche Aussagen nicht streichen; `trainingswissenschaft.md` in beiden Skills gleich halten.

## Grenzen, die immer gelten

- Auth und Daten scheitern geschlossen: Ein Konfigurations- oder Identitätsfehler stoppt, er degradiert nie still.
- Nutzer-IDs kommen aus dem geprüften Token, nie aus Tool-Argumenten. Der Server verbindet sich nur als `arnold_app`. Nutzerkontext nur über `AsyncLocalStorage`.
- Unbekannte Last ist unbekannt, nicht 0. Kalendertage kommen aus `workout_date_local`, nie aus UTC.
- Keine echten Trainingsdaten, Schlüssel oder `.env`-Inhalte in Repository, Tests, Logs oder Tool-Ergebnissen. Das Repository ist öffentlich.
- UI ohne externe Schriften oder Assets. Einzige nachgeladene Dateien: die Übungsanimationen von Arnolds eigener Adresse (`/exercises/`).
- Pläne und Berichte nicht als Datei ins Repository.
