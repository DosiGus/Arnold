# Arnold – Betrieb

Kurze Schrittfolgen für Deploy, Rollback, Wiederherstellung und Alarme. Hintergrund zu Profilen und Einrichtung: `docs/GUIDE.md`, Teil 2.

| Was         | Wert                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| Projekt     | `arnold-513219`                                                                                                  |
| Region      | `europe-west1`                                                                                                   |
| Dienst      | `arnold` (Cloud Run, Profil `arnold_database`, höchstens 1 Instanz)                                              |
| Adresse     | `https://arnold-789221393068.europe-west1.run.app/mcp`                                                           |
| Daten       | Supabase-Projekt `Arnold` (`yjamovwtistjbrnyzkhl`, Frankfurt, Free-Plan), Schema `arnold`                        |
| Geheimnisse | Secret Manager: `arnold-database-url`, `arnold-database-ca`, optional `arnold-garmin-*`, `arnold-workos-api-key` |
| Login       | WorkOS AuthKit, Umgebung Production (`obedient-liberty-58.authkit.app`)                                          |
| CI          | GitHub Actions, `.github/workflows/check.yml`                                                                    |

Alle Befehle setzen `gcloud config set project arnold-513219` voraus.

## Deploy

Während der Beta: nur in ruhigen Zeiten und vorher ankündigen. Ein Deploy setzt keine Nutzerdaten zurück; sie liegen in der Datenbank. Braucht ein Stand eine neue Migration, zuerst `npm run db:migrate` (mit `DATABASE_ADMIN_URL`), dann deployen: Der Server startet nur auf genau dem erwarteten Schemastand.

1. Stand auf `main` committen und pushen. Warten, bis die CI für diesen Commit grün ist (oder für den PR-Head mit gleichem Baum, siehe unten). Die CI läuft in parallelen Jobs; der Sammeljob `check` fasst sie zusammen.
2. Im Haupt-Checkout auf `main`:
   ```bash
   npm run deploy:cloud-run -- arnold-513219 obedient-liberty-58.authkit.app
   ```

Das Skript bricht ab, wenn

- nicht committete Änderungen da sind,
- der Commit nicht auf GitHub liegt,
- für den Commit kein grüner CI-Lauf (`check.yml`) existiert. Als Beleg gilt auch ein Commit mit exakt gleichem Git-Baum (`git rev-parse <sha>^{tree}`), für den ein grüner Lauf existiert, typisch der Merge-Commit eines PR, dessen Head vorher auf `main` aktualisiert wurde. Das Skript nennt den Beleg-Commit; bei jedem Unterschied im Baum gilt die Regel wie bisher,
- `/health` danach nicht genau diesen Commit als `release` meldet,
- `/mcp` ohne Token nicht mit 401 antwortet.

Es baut aus einer sauberen Kopie des Commits (`git archive`), nicht aus dem Arbeitsordner. Die Revision trägt `ARNOLD_RELEASE=<commit>` und das Label `commit=<commit>`. Nach dem Deploy geht der gesamte Traffic auf die neue Revision, auch wenn vorher ein Rollback den Traffic festgehalten hat.

Prüfen, was live ist:

```bash
curl -s https://arnold-789221393068.europe-west1.run.app/health
```

`release` ist der Commit.

## Domain-Prüfung und Rechtsseiten für die OpenAI-Einreichung

- **Domain-Prüfung:** Das Portal nennt ein Token. Beim Deploy mitgeben (`OPENAI_APPS_CHALLENGE_TOKEN=<token>` vor den Befehl setzen); der Server liefert es unter `/.well-known/openai-apps-challenge` als reinen Text. Ohne Variable antwortet die Adresse mit 404. Das Token ist öffentlich, kein Geheimnis. Jeder Deploy ersetzt alle Variablen: solange die Prüfung gebraucht wird, jedes Mal mitgeben.
- **Domain der Karten:** `_meta.ui.domain` ist der Ursprung aus `ARNOLD_PUBLIC_BASE_URL`; mit einer eigenen Domain ändert sie sich mit.
- **Impressum:** `/impressum` liefert `public/legal/impressum.html`. Die Datei gibt es erst, wenn eine freigegebene Fassung vorliegt; bis dahin 404. Keine Entwürfe dort ablegen, das Repository ist öffentlich.

## Schnittstelle `/mcp`: Schalter und Grenzen

- `ARNOLD_MCP_MODERN` (leer = an): beantwortet ChatGPT ohne Handshake, eine Anfrage je Aufruf statt vier. Macht ChatGPT damit Probleme, sofort zurück: `gcloud run services update arnold --region europe-west1 --update-env-vars ARNOLD_MCP_MODERN=off`; dauerhaft `ARNOLD_MCP_MODERN=off` vor den Deploy-Befehl setzen.
- **Ratengrenze:** 600 Anfragen je Konto und Minute und Instanz (`MCP_LIMITS`), danach 429 mit `Retry-After`. Je Konto, nie je IP, weil viele ChatGPT-Nutzer dieselben IPs haben.
- **Zeitgrenze:** nach 50 Sekunden 504 (`MCP_TIMEOUT_MS`, Logzeile `MCP_TIMEOUT`). Ein begonnener Schreibvorgang kann danach noch fertig werden; derselbe `request_id` liefert dann das gespeicherte Ergebnis.

## Konto löschen und Datenkopie

**Konto löschen** entfernt alle Zeilen des Nutzers und den Login bei WorkOS (mit der E-Mail-Adresse), beides zusammen oder gar nicht: Bestätigt WorkOS das Löschen nicht, bleibt das Konto unverändert und die Karte sagt es. Dafür braucht der Server den geheimen Schlüssel von WorkOS:

1. Im WorkOS-Dashboard **der Umgebung, deren AuthKit-Domain beim Deploy genannt wird** (Staging und Produktion haben eigene Schlüssel), unter API Keys einen Schlüssel erstellen (`sk_…`).
2. Hinterlegen; der Befehl wartet auf die Eingabe, Schlüssel ohne Zeilenumbruch einfügen, dann Ctrl-D zweimal:
   ```bash
   gcloud secrets create arnold-workos-api-key --replication-policy=automatic --data-file=-
   ```
3. Nach Kevins Ja deployen. Das Skript gibt dem Dienstkonto Leserecht und setzt `WORKOS_API_KEY`.

Prüfen: `/health` meldet `login_deletion: on`. Ohne Schlüssel steht dort `off`; dann löscht Arnold nur die eigenen Daten, und die Karte sagt dem Nutzer, dass der Login bleibt und wie er ihn löschen lässt (WorkOS-Dashboard → Users). Der Schlüssel darf alles in dieser WorkOS-Umgebung: nie in Chat, Repository oder Logs.

Scheitert es, steht im Log `login removal failed` mit einem Grund: `login_removal_not_found` heißt fast immer, dass der Schlüssel zu einer anderen WorkOS-Umgebung gehört als der Login; `login_removal_unauthorized`: Schlüssel ungültig; `login_removal_unreachable` und `login_removal_rate_limited`: WorkOS später noch einmal versuchen. Nach dem Wechsel der WorkOS-Umgebung auch dieses Secret erneuern (`gcloud secrets versions add arnold-workos-api-key --data-file=-`).

Garmin: Die Zugänge der Uhren verschwinden mit dem Konto, die Uhr bekommt sofort keinen Zugriff mehr. Hatte das gelöschte Konto die Garmin-Tageswerte, meldet `/health` danach `unavailable:unknown_user`; dann den Garmin-Schlüssel in Garmin Connect widerrufen und beide `arnold-garmin-*`-Secrets löschen, wenn niemand sie mehr braucht.

**Datenkopie** (`export_arnold_data`): Die Karte öffnet `/datenkopie?code=…` im Browser, dort lädt ein Klick alles als eine JSON-Datei. Der Link gilt 10 Minuten und höchstens 5 Abrufe; ein neuer Link oder ein Neustart des Servers beendet ihn. Der Code steht für diese Zeit in den Anfrage-Logs von Cloud Run, die nur der Betreiber lesen kann.

## WorkOS-Umgebung wechseln (Staging → Produktion)

Arnolds Adresse bleibt gleich. Uhr-App, Uhr-Kopplung, Garmin-Tageswerte und Code hängen nicht an der Umgebung, nur am Arnold-Konto. WorkOS überträgt keine Nutzer zwischen Umgebungen: Ohne Schritt 3 bekommt jeder beim ersten Login ein neues, leeres Konto. Jeder Wechsel des Issuers (auch eine eigene Login-Domain später) braucht dieselben Schritte.

1. **Umgebung freischalten** (Kontoinhaber): WorkOS verlangt dafür ein Zahlungsmittel. Eine eigene Domain ist nicht nötig; die `authkit.app`-Adresse vor dem Wechsel festlegen und danach nicht mehr ändern, sie ist der Issuer.
2. **Einstellungen übernehmen**: Connect → Configuration (Client ID Metadata Document, Dynamic Client Registration), Resource Indicator mit Arnolds `/mcp`-Adresse als Standard, JWT-Template, siehe `docs/GUIDE.md`, „Hosting auf Google Cloud Run“. Für die Live-Vorschau auch deren Adresse. „Mit Google anmelden“ braucht in der Produktion eigene Google-Zugangsdaten; ohne sie nur Anmeldung per E-Mail anbieten.
3. **Bestehende Konten verknüpfen, vor dem Deploy**: Den Nutzer in der neuen Umgebung mit derselben E-Mail-Adresse anlegen (Users → Create user) und seine neue Kennung `user_…` eintragen. Als Datenbankbesitzer im SQL-Editor; muss genau eine Zeile melden (`tests/db-security.test.ts` führt genau diese Anweisung aus):
   ```sql
   insert into arnold.identity_connections (user_id, issuer, subject)
   select user_id, '<NEUER_ISSUER>', '<NEUE_NUTZER_ID>'
     from arnold.identity_connections
    where issuer = '<ALTER_ISSUER>' and subject = '<ALTE_NUTZER_ID>';
   ```
4. Mit der neuen AuthKit-Domain deployen. Gibt es das Secret `arnold-workos-api-key`, vorher den Schlüssel der neuen Umgebung hinterlegen.
5. In ChatGPT eine neue MCP-Verbindung anlegen (Plugins → Hinzufügen → „Benutzerdefinierten MCP-Server hinzufügen“). Der bestehende Eintrag behält die alte Login-Adresse; Trennen, neu Verbinden und „Tools aktualisieren“ ändern das nicht (Stand 28.12.2026). Der Name darf nicht schon vergeben sein. In den erweiterten OAuth-Einstellungen muss die neue Domain stehen, Registrierung über CIMD. Dann mit derselben E-Mail anmelden. Der neue Eintrag hat eine neue Kennung: `.app.json` und `plugins/arnold/README.md` anpassen, `version` erhöhen, Paket neu hochladen. Den alten Eintrag erst danach löschen.
6. Prüfen: `/.well-known/oauth-protected-resource/mcp` nennt die neue Domain, der Plan ist noch da, und in `arnold.users` ist kein Konto dazugekommen.

**Zurück:** mit der alten AuthKit-Domain deployen. Die alte Verknüpfung bleibt dafür stehen, beide Logins führen zum selben Konto. Beim Löschen eines Kontos entfernt Arnold nur den Login der aktuellen Umgebung; den alten im WorkOS-Dashboard von Hand löschen.

## Garmin-Tageswerte (persönlicher Schlüssel)

Arnold holt tägliche Gesundheitswerte (Ruhepuls, Stress, Body Battery, Schlaf, HRV) für **genau ein** Konto aus Garmin Connect, wenn dieser Nutzer die Übersicht öffnet (oder gerade eingewilligt hat) und der letzte Abruf mindestens 6 Stunden her ist. Gespeichert wird nur mit seiner Einwilligung (erteilt nur per Klick in der Karte; der Text für dieses Konto nennt die Tageswerte, der Text für alle anderen nicht); ein Widerruf löscht die Tageswerte. Garmins Personal-Zugang ist nur für die eigenen Daten gedacht, nicht für alle Nutzer.

Seit Migration 008 (Schema 8) sammelt Arnold je Tag alles, was Garmin liefert, damit es später in die Analysen für Kraft, Laufen und Erholung einfließen kann (heute nur Speichern, die Scores ändern sich nicht):

- **Werte** in `arnold.health_daily`: Schlaf (Dauer, Score, Tief-, Leicht-, REM-, Wachzeit, Aufwachphasen, unruhige Momente, Einschlaf- und Aufwachzeit als lokale Uhrzeit), Atmung (im Schlaf und am Tag: Durchschnitt, niedrigste, höchste), Blutsauerstoff (Durchschnitt, Minimum), Aktivität (Schritte, Schrittziel, Intensitätsminuten moderat und intensiv, Etagen, aktive und gesamte Kilokalorien, Distanz), Hauttemperatur-Abweichung, VO2max (Laufen, Radfahren), Fitnessalter, Trainingsbereitschaft (Score, Stufe), Trainingszustand, akute und chronische Trainingslast samt Verhältnis, dazu Ruhepuls, Stress, Body Battery und HRV wie bisher. Unbekannt ist `NULL`, nie 0.
- **Rohdaten** in `arnold.health_daily_raw`: die bereinigte Antwort jedes erfolgreichen Garmin-Pfads je Tag (höchstens 256 KB, nichts mit Schlüssel oder Token, ohne Garmins Nutzer- und Geräte-IDs). Hatte ein Einzeltag-Pfad für einen Tag nichts, steht dort nur ein Leer-Vermerk. Nach jedem erfolgreichen Abruf liest der Server die Rohdaten der letzten 35 Tage selbst neu ein; eine korrigierte Lesart erreicht die gespeicherten Tage also ohne SQL von Hand und ohne neue Garmin-Anfrage. Bestätigt durch den ersten echten Abruf (22.11.): Tageszusammenfassung (Kalorien, Atmung, Intensitätsminuten, Schritte und Etagen in verschachtelten Blöcken), Schlaf, HRV, Fitnessalter, Blutsauerstoff-Pfad (an der Uhr derzeit aus). Weiter **ungeprüft**: VO2max (antwortet leer), Trainingsbereitschaft und -zustand (für den Schlüssel gesperrt), Hauttemperatur, unruhige Momente.
- **Abruf**: die drei Pflichtpfade wie bisher; alle weiteren Pfade sind optional und halten je Pfad `ok`, `empty`, `unavailable` oder `error` in `health_daily_sync.endpoint_outcomes` fest (Logzeile `garmin daily fetch`, Feld `endpoints`, ohne Werte und Antworttext). Nach dem ersten echten Abruf dort nachsehen: `unavailable` heißt, der Schlüssel darf den Pfad nicht nutzen; `error` bei einem Pfad, der Daten liefert, heißt meist ein anderes Format (Rohdaten ansehen).
- **Lücken**: Jeder Abruf beginnt beim ältesten Tag der letzten 35 ohne gemessene Werte (das Fitnessalter zählt nicht, Garmin schickt es auch für leere Tage). War die Uhr wochenlang nicht synchronisiert, kommen diese Tage so nach.
- **Menge**: Einzeltag-Pfade nur für die letzten 3 Tage, dazu höchstens 7 ältere Tage der letzten 35, für die noch kein Einzeltag-Pfad geantwortet hat (auch nicht leer) oder die Garmin seitdem nachgeliefert hat; so rückt das Nachholen bei jedem Abruf weiter. Höchstens 60 optionale Anfragen je Abruf. Ein 429 beendet die optionalen Anfragen, bereits Gelesenes wird gespeichert, der Abruf endet als `rate_limited`. Die Logzeile nennt mit `reread` die Zahl der neu eingelesenen Tage.
- **Löschen**: Der Widerruf der Einwilligung löscht Tageswerte, Rohdaten und Abrufstand in einer Transaktion; das Konto zu löschen entfernt alles über die Kaskade. Eine Aufbewahrungsfrist gibt es nicht (Werte bleiben, bis die Einwilligung widerrufen wird).
- **Zurückrollen**: `db/rollback/008_down.sql` (nur mit Kevins Ja, löscht die neuen Spalten und die Rohdaten).

Konfiguration (setzt das Deploy-Skript, nicht von Hand):

| Name                          | Herkunft                                                           | Bedeutung                                               |
| ----------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------- |
| `GARMIN_DAILY_SOURCE`         | Deploy-Skript: `personal`, wenn beide Secrets da sind, sonst `off` | an/aus                                                  |
| `GARMIN_PERSONAL_API_KEY`     | Secret `arnold-garmin-personal-key`                                | der persönliche Schlüssel                               |
| `GARMIN_DAILY_USER_ID`        | Secret `arnold-garmin-daily-user`                                  | Arnold-Nutzer-ID (`usr_…`) des Kontos                   |
| `GARMIN_DAILY_REFRESH_HOURS`  | optional, Standard 6                                               | Stunden zwischen zwei Abrufen (1–24)                    |
| `GARMIN_PERSONAL_KEY_EXPIRES` | Label `expires` am Secret `arnold-garmin-personal-key`             | Ablaufdatum des Schlüssels (JJJJ-MM-TT, kein Geheimnis) |

Einrichten (der Owner selbst, der Schlüssel kommt nie in Chat, Repo oder Sheet):

1. In Garmin Connect Web unter Einstellungen den Personal API Key erstellen, Ablauf wählen (30 bis 365 Tage), kopieren.
2. Schlüssel hinterlegen; der Befehl wartet auf die Eingabe, Schlüssel einfügen, dann Enter und Ctrl-D:
   ```bash
   gcloud secrets create arnold-garmin-personal-key --replication-policy=automatic --data-file=-
   ```
3. Genauso die eigene Arnold-Nutzer-ID als `arnold-garmin-daily-user` hinterlegen.
4. Ablaufdatum an den Schlüssel schreiben (Garmin nennt es über die Schnittstelle nicht): `gcloud secrets update arnold-garmin-personal-key --update-labels=expires=JJJJ-MM-TT`. Die Health-Data-Karte zeigt damit die verbleibenden Tage und warnt ab 14 Tagen. Ohne Datum sagt Arnold dazu nichts.
5. Nach Kevins Ja deployen (siehe Deploy). Das Skript gibt dem Dienstkonto Leserecht und meldet „Garmin-Tageswerte: an“.

Neuer Schlüssel nach Ablauf (Garmin mailt etwa eine Woche vorher): `gcloud secrets versions add arnold-garmin-personal-key --data-file=-`, das Label `expires` auf das neue Datum setzen, danach neu deployen. Scheitert der Abruf oder kommen seit zwei Tagen keine Werte an, sagt die Health-Data-Karte das mit dem Datum der letzten Werte; veraltete Werte lösen keine Bereitschafts-Angebote aus.

Prüfen: `/health` meldet `garmin_daily` als `off`, `active:garmin_personal` oder `unavailable:<grund>` (zum Beispiel `missing_key`); der Start schreibt dieselbe Zeile ins Log. `unavailable:unknown_user` heißt: die Konto-ID gehört zu keinem aktiven Konto mehr (etwa nach Konto-Löschung und Neuanlage); neue Version des Secrets `arnold-garmin-daily-user` anlegen und eine neue Revision starten. Jeder Abruf schreibt eine Logzeile `garmin daily fetch` mit `outcome` (`ok`, `empty`, `key_expired`, `key_invalid`, `rate_limited`, `upstream_error`, `network_error`, `no_consent`), nie Schlüssel, Token oder Werte. `key_expired` heißt: neuen Schlüssel erstellen.

Abschalten: sofort `gcloud run services update arnold --region europe-west1 --update-env-vars GARMIN_DAILY_SOURCE=off`; dauerhaft zusätzlich `GARMIN_DAILY_DISABLE=1` vor den Deploy-Befehl setzen oder das Secret `arnold-garmin-personal-key` löschen. Gespeicherte Tageswerte bleiben, bis der Nutzer die Einwilligung widerruft.

## Rollback

Wenn ein neuer Stand Fehler macht: Traffic zurück auf die vorherige Revision. Das dauert Sekunden, es wird nichts neu gebaut.

1. Revisionen mit Commit anzeigen (neueste oben):
   ```bash
   gcloud run revisions list --service arnold --region europe-west1 \
     --format='table(metadata.name,metadata.labels.commit,metadata.creationTimestamp)'
   ```
   Zurück auf die neueste Revision **des vorherigen Commits**. Revisionen ohne Commit-Label stammen von vor der Beta.
2. Traffic umstellen:
   ```bash
   gcloud run services update-traffic arnold --region europe-west1 \
     --to-revisions <REVISION>=100
   ```
3. Prüfen: `/health` zeigt den alten Commit als `release`, `/mcp` ohne Token antwortet 401.
4. Fehler beheben, committen, pushen, CI grün, deployen. Das Deploy-Skript stellt den Traffic selbst wieder auf die neueste Revision. Ohne neuen Deploy zurück:
   ```bash
   gcloud run services update-traffic arnold --region europe-west1 --to-latest
   ```

Wichtig:

- Ein Rollback tauscht nur den Code. Die Datenbank bleibt, wie der neue Stand sie geschrieben hat. Hat der neue Stand eine Migration gebracht, startet ein alter Stand nicht mehr (falsche Schemaversion); dann vorwärts reparieren statt zurückrollen.
- **Zurück auf einen Stand ohne `previous_answers`, `added_goals` und `skipped_questions`** (vor den Einrichtungs-Korrekturen vom 23.12.2026): Der alte Stand liest die Einrichtungsdaten streng und lehnt unbekannte Felder ab. Konten, in denen eines der Felder steht, kämen nicht mehr in Arnold. Dann erst den Traffic umstellen (sonst schreibt der neue Stand die Felder wieder), danach im SQL-Editor als Datenbankbesitzer:
  ```sql
  update arnold.onboarding_sessions
     set record = (record - 'previous_answers')
           #- '{session,profile,training,added_goals}'
           #- '{session,profile,training,skipped_questions}'
   where record ? 'previous_answers'
      or record #> '{session,profile,training}' ?| array['added_goals', 'skipped_questions'];
  ```
  Verloren gehen: in einer offenen Einrichtung vorgemerkte Ziele, der Vermerk übersprungener Fragen (sie werden wieder gestellt) und das Angebot, geänderte Angaben auf den aktiven Plan zurückzusetzen. Pläne, Trainings, angelegte Ziele und alle übrigen Angaben bleiben. Bei jedem anderen Rollback ist nichts zu tun.
- **Zurück auf einen Stand vor Migration 019** (Einwilligung für Körperangaben): erst den Traffic umstellen, dann `db/rollback/019_down.sql` als Datenbankbesitzer (nur mit Kevins Ja). Es löscht die erteilten Einwilligungen; die Körperangaben selbst bleiben. Nach dem nächsten Vorwärts-Deploy willigen die Nutzer erneut ein.
- **Nach einem Rückbau auf einen Stand vor dem 24.12.2026** zeigt die Übersicht begonnene, nicht beendete Trainings nicht an; ihre Sätze bleiben gespeichert. Zum Nachsehen im SQL-Editor: `select workout_id, session_name_snapshot, workout_date_local from arnold.workouts where status = 'in_progress';`
- **Karten, die beim Deploy oder Rollback noch offen sind**, passen kurz nicht zum Server und melden, dass sich etwas nicht laden oder speichern lässt. Karte neu öffnen genügt; gespeicherte Daten gehen nicht verloren.
- Solange der Traffic festgehalten ist, bekommt eine neue Revision keinen Traffic. Darum stellt das Deploy-Skript ihn immer auf `--to-latest`.

## Sicherung und Wiederherstellung

Die Daten liegen in Supabase. Das Projekt läuft im **Free-Plan**; laut Supabase gilt dort:

- Ein Projekt mit wenig Datenbanknutzung über sieben Tage wird pausiert (Warnung per E-Mail eine Woche vorher). Dann antwortet Arnold mit Fehlern, bis das Projekt im Dashboard fortgesetzt wird.
- Sicherungen lassen sich nicht herunterladen. Wer verlässliche tägliche Sicherungen will, braucht den Pro-Plan (dort auch keine Pause).

Vor echten Beta-Nutzern auf Pro wechseln. Wiederherstellen: Supabase-Dashboard → Database → Backups. Eine Wiederherstellung setzt die **ganze** Datenbank auf den gewählten Zeitpunkt zurück, also für alle Nutzer.

**Nach jeder Wiederherstellung oder nach dem Fortsetzen eines pausierten Projekts:** Supabase sichert die Passwörter eigener Rollen nicht mit. Das Passwort von `arnold_app` danach neu setzen (unten), sonst startet Arnold nicht.

Einzelne Fehler lassen sich meist ohne Wiederherstellung beheben: Arnold löscht keine Trainingszeilen (verworfene Sätze bleiben als Tombstone), und `arnold.audit_events` zeigt, welche Änderung wann geschrieben wurde. Abfragen dafür nur mit der Owner-Verbindung im SQL-Editor von Supabase, nie mit `arnold_app`.

Das Passwort von `arnold_app` lässt sich jederzeit erneuern: `npm run db:setup -- arnold-513219` mit `DATABASE_ADMIN_URL` (Supabase → Connect → Session pooler, Nutzer `postgres`) erneut ausführen, danach deployen. Der Server verbindet sich über den Session Pooler `aws-1-eu-central-1.pooler.supabase.com:5432` als `arnold_app.yjamovwtistjbrnyzkhl`, mit Supabases CA-Zertifikat (`arnold-database-ca`, „Supabase Root 2021 CA“, gültig bis April 2031).

## Alarme

Eingerichtet mit `bash scripts/setup-monitoring.sh` (wiederholbar), zuletzt am 06.11.2026; Übungen `thrown`, `storage` und `uptime` am selben Tag. Die E-Mails gehen an das angemeldete `gcloud`-Konto oder an `ARNOLD_ALERT_EMAIL`.

| Alarm                              | Bedeutung                                                                                         | Erste Schritte                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arnold: /health nicht erreichbar   | `/health` antwortet aus mindestens zwei Regionen nicht mit `ok` (auch bei Datenbankausfall: 503). | `curl /health`. Logs ansehen (unten). Kam es direkt nach einem Deploy: Rollback.                                                                            |
| Arnold: Serverfehler (5xx) gehäuft | Mehr als 4 Antworten 5xx in 5 Minuten.                                                            | Logs nach `severity>=ERROR` filtern. Nach Deploy: Rollback. Sonst Supabase-Status prüfen.                                                                   |
| Arnold: Tool-Aufruf abgestürzt     | Ein Tool ist mit einer unerwarteten Ausnahme abgebrochen.                                         | Logzeile ansehen: Tool, Zeit, interne Nutzerkennung. Als GitHub-Issue mit Label `beta-bug` festhalten.                                                      |
| Arnold: Datenbank nicht erreichbar | Ein Tool meldet `STORAGE_UNAVAILABLE` (höchstens eine E-Mail pro 15 Minuten).                     | Supabase-Status und -Dashboard prüfen (pausiert? Wartung?). `/health` prüft die Datenbank (2 s Zeitlimit, höchstens 10 s Cache) und meldet bei Ausfall 503. |

Logs ansehen:

```bash
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="arnold" AND severity>=WARNING' \
  --limit 50 --freshness 1h --format='table(timestamp,severity,jsonPayload.tool,jsonPayload.outcome,jsonPayload.code)'
```

Übungen (lösen den Alarm absichtlich aus, ändern nie die echten Regeln):

```bash
bash scripts/setup-monitoring.sh drill thrown   # synthetische Logzeile, echte Regel
bash scripts/setup-monitoring.sh drill storage  # synthetische Logzeile STORAGE_UNAVAILABLE, echte Regel
bash scripts/setup-monitoring.sh drill 5xx      # gleiche Regel für 4xx, 8 Anfragen ohne Token
bash scripts/setup-monitoring.sh drill uptime   # Prüfung, die nie passt
bash scripts/setup-monitoring.sh drill-cleanup  # Übungsregeln entfernen
```

## Aufbewahrung

| Was                                        | Wo                        | Wie lange                                                                 |
| ------------------------------------------ | ------------------------- | ------------------------------------------------------------------------- |
| Server- und Anfrage-Logs                   | Cloud Logging `_Default`  | 30 Tage                                                                   |
| Verwaltungsprotokoll von Google            | Cloud Logging `_Required` | 400 Tage (fest, enthält keine Nutzdaten)                                  |
| Trainingsdaten, abgeschlossene Einrichtung | Supabase                  | bis der Nutzer sein Konto löscht                                          |
| Quittungen, Änderungsprotokoll             | Supabase                  | 30 Tage (`arnold.prune`, täglich)                                         |
| Nicht abgeschlossene Einrichtungen         | Supabase                  | bis Ablauf plus 30 Tage                                                   |
| Datenbank-Sicherungen                      | Supabase                  | je nach Tarif; gelöschte Konten bleiben dort bis zum Ablauf der Sicherung |

## Kosten

Kein Budgetalarm durch Claude möglich (keine Rechte am Abrechnungskonto). Kevin legt ihn an: Abrechnung → Budgets und Benachrichtigungen → Budget erstellen, Projekt `arnold-513219`, 25 € pro Monat, Warnungen bei 50, 90 und 100 Prozent. Supabase rechnet getrennt ab.
