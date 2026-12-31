# Arnold – Aufbau und Betrieb

Nachschlagewerk zu dem, was man dem Code nicht direkt ansieht: Zusammenhänge, Regeln und ihre Gründe. Einzelheiten stehen im Code und in den Tests; bei Widerspruch gilt der Code, und diese Datei wird korrigiert.

# Teil 1 – Aufbau

Arnold ist ein MCP-Server mit Karten im Chat. Der Server kennt keine Sitzungen (stateless Streamable HTTP): pro Anfrage entstehen ein `McpServer` und ein Transport; der gemeinsame Zustand liegt in der Datenbank.

## Code-Karte

```text
src/
  shared/       Verträge, die Server und UI teilen (Zod-Schemas, Typen, reine Funktionen)
    arnold-schema-v1.ts     Datenmodell: Übungen, Planversionen, Planpositionen, Trainings, Sätze
    workout-contract.ts     Workout-/Satz-Eingaben und -Ausgaben
    plan-contract.ts        Planmodell, Operationen, Validierung
    onboarding-contract.ts  Einrichtungsprofil, Zustandsautomat, Abschluss
    account-contract.ts     Gespeicherte Daten anzeigen, Konto löschen
    day-budget.ts           Tage pro Woche: was zählt, was passt
  analytics/    Rein, ohne I/O: Aktivität, Volumen, Rekorde, Fortschritt, Scores
    planner/      Wochenplaner: Gerüst, konkrete Woche, Angebote
    plan-rules/   Planprüfung: Regeln, Codes, Ausnahmen
    running/      Laufarten, Zonen, Umfang
  server/
    main.ts, bootstrap.ts, http.ts   Start, Profilwahl, Express-App, Host-/Origin-Schutz
    mcp-*.ts              Tool-Registrierung je Bereich
    arnold-presenter.ts   Engine-Ergebnisse → Dashboard-Modell
    arnold-source.ts      Lesepfad des Dashboards
    workout/ plan/ run/ mobility/ onboarding/   Fachdienste (service.ts), teils mit Fixture-Variante
    workout/infrastructure.ts    Speicher-Schnittstelle (ArnoldStore), Schreibfehler, Audit
    plan/commit.ts        Der eine Schreibablauf für Workouts und Pläne
    db/           Postgres: Verbindung, Speicher, Konten, Einrichtung, Laufzeit pro Nutzer, Migrationen
    account/      Konto-Tools, Löschbestätigung, Login-Löschung, Datenkopie, Startkatalog, Aufbewahrung
    auth/         Bearer-Prüfung (JWKS), Scopes, Zugriffsklassen pro Tool, Discovery-Dokumente
    watch/ health/   Uhr-Schnittstelle, Garmin-Tageswerte
    identity/     Schnittstelle Login → Arnold-Nutzer (In-Memory-Variante für Tests)
  views/        Kartenoberfläche (Skybridge als Web-Framework), je Ansicht eine HTML-Datei
    onboarding/   Einrichtung, Überblick und seine Seiten
    dashboard/    Einstieg aller anderen Karten (wählt die Karte aus der ersten Antwort)
    live/         Laden und Schreiben je Ansicht über Tool-Aufrufe
    model/        Antwort → Anzeige, rein und getestet (tests/views-*)
    host/         Lokaler Test-Host mit offiziellem `AppBridge` (Entwicklung und Browser-Tests)
apps/garmin/    Uhr-App (Monkey C)
plugins/arnold/ ChatGPT-Plugin mit Skills
db/migrations/  SQL-Migrationen (Tabellen, Zeilenrechte, Funktionen)
tests/          Vitest (Unit/Integration, tests/db-* gegen echtes Postgres), tests/e2e = Playwright
```

Vite baut je Seite (`onboarding`, `dashboard`, `host`, `vite.views.config.ts`) eine Datei mit eingebettetem JS/CSS nach `dist/views`. Skybridge dient nur als Web-Framework; MCP-Host bleibt Arnolds eigener Server. Der Server (`dist/server`, `dist/shared`, `dist/analytics`) läuft ohne TypeScript-Loader.

## Karten im Chat

Zwei Bundles: `show_arnold_onboarding` öffnet die Einrichtung, alle anderen Karten-Werkzeuge das Dashboard-Bundle. Dieses liest aus der Form der ersten Antwort, welche Karte gemeint ist (`src/views/model/opening.ts`); bei `show_arnold_dashboard` wählt das Modell sie mit `card` (`src/shared/dashboard-cards.ts`).

- Der Host zeigt die Ansicht in einem isolierten iframe ohne eigenen Netzwerkzugriff (CSP `connect-src 'none'`). Einziger Weg zum Server ist `src/views/arnold-client.ts`; nach dem Schreiben wird neu gelesen.
- Einzige Ausnahme: Übungsanimationen. Sie liegen in `public/exercises` (je Übung `<exercise_id>.mp4` und `.webp`, erstes Bild), der Server gibt sie unter `/exercises/` aus, und `resourceDomains` nennt nur Arnolds eigene Adresse (`src/server/exercise-media.ts`, `ui-resource.ts`). Nach dem Hinzufügen oder Ersetzen `npx tsx scripts/exercise-media.ts` ausführen: Das schreibt die Liste mit Versionskennung (`src/shared/exercise-media.ts`). Die kurzen Hinweise stehen in `src/shared/exercise-cues.ts` und müssen zur Bewegung passen. Mobility- und Laufübungen heißen wie im Mobility-Katalog (`mob_…`) und zeigen dessen `cue_de`: Die Bewegung muss dazu passen. Übungen ohne Animation sehen überall aus wie bisher, mit neutralem Zeichen. Herkunft und Lizenzen: `public/exercises/LIZENZEN.txt`.
- ChatGPT kann beim Wiederöffnen einen alten Stand liefern. Der Überblick liest deshalb nach dem Öffnen neu.
- ChatGPT merkt sich Tool-Beschreibungen und Schemas. Nach jeder Änderung daran in ChatGPT „Tools aktualisieren“; sonst scheitern Aufrufe mit irreführenden Fehlern (z. B. unbekanntes Tool, 404 auf die Karte).
- Jede Karte beschreibt dem Modell kurz, was sie zeigt (`DataLLM`). Interne Kennungen gehen nur über `_meta` an die Karte, nie an das Modell (`src/server/mcp-model-output.ts`).
- Keine Abhängigkeit von `window.openai`. `/host` öffnet die Karten lokal (`?onboarding=1`, `?card=…`, `?tool=…`, `?theme=dark`), ersetzt aber keinen Test in ChatGPT.
- Skybridge ist nur das Web-Framework der Ansichten; MCP-Server bleibt Arnolds eigener. Gestaltung: `docs/DESIGN.md`.

## Datenmodell

Die Trainingsdaten folgen dem Schema `arnold.training_raw` 1.0.0 (`src/shared/arnold-schema-v1.ts`) und liegen in Postgres im Schema `arnold` (`db/migrations`). Die wichtigsten Tabellen:

| Tabelle                                                               | Inhalt                                                         |
| --------------------------------------------------------------------- | -------------------------------------------------------------- |
| `users`                                                               | Arnold-Konto: interne Kennung, Status, Tracker-ID              |
| `identity_connections`                                                | Login (Issuer + Subject) → Konto; nie die E-Mail-Adresse       |
| `exercises`                                                           | Übungskatalog des Nutzers (Startkatalog plus eigene Übungen)   |
| `plan_versions`                                                       | Planversionen (`draft` / `active` / `archived` / `temporary`)  |
| `plan_adjustments`                                                    | Anpassungen auf Zeit                                           |
| `plan_items`                                                          | Einheiten und Positionen einer Planversion                     |
| `workouts`                                                            | Durchgeführte Einheiten (lokales Datum, Status)                |
| `plan_run_sessions`, `plan_mobility_sessions`, `plan_cardio_sessions` | Läufe, Mobility, eigenes Cardio einer Planversion              |
| `sets`                                                                | Einzelne Sätze mit Last, Wiederholungen, Ausführungsart        |
| `operations`                                                          | Quittung je Schreibvorgang (`request_id`), für Wiederholungen  |
| `audit_events`                                                        | Änderungsprotokoll                                             |
| `onboarding_sessions`                                                 | Einrichtungsstand als JSON-Dokument mit Revision               |
| `goals`                                                               | Ziele: Körpergewicht, Gewicht oder Wiederholungen einer Übung  |
| `body_weights`                                                        | Körpergewicht pro Kalendertag (höchstens ein gültiger Eintrag) |

Spaltennamen entsprechen exakt den Feldern des Zod-Schemas. Zeitstempel und Kalenderdaten werden als die geschriebenen Zeichenketten gespeichert, damit ein Kalendertag nie aus UTC umgerechnet wird und ein Datensatz unverändert zurückkommt. Werteregeln (Enums, Bereiche, Querbezüge) prüft das Zod-Schema bei jedem Schreiben; die Datenbank sichert Schlüssel, Bezüge innerhalb eines Nutzers und „höchstens ein aktiver Plan“.

### Nutzertrennung

Zwei Schlösser hintereinander:

1. **Server:** Die Nutzerkennung kommt ausschließlich aus dem geprüften Token, nie aus Tool-Argumenten. Jeder Datenbankzugriff läuft in `Database.asUser`: eine Transaktion, in der `arnold.user_id` gesetzt ist.
2. **Datenbank:** Jede Nutzertabelle hat Row Level Security; die Richtlinie lässt nur Zeilen mit `user_id = arnold.current_user_id()` durch. Der Server verbindet sich als `arnold_app` (kein Superuser, kein `BYPASSRLS`, kein Tabelleneigentümer, kein `DELETE`/`TRUNCATE`/DDL; einzige Ausnahme: `DELETE` auf Messwerte der Uhr und Garmin-Tageswerte, weil ein Widerruf der Einwilligung sie löscht; Körpergewicht und Gewichtsziele löscht nur die Funktion `arnold.erase_body_data`). Ohne gesetzten Nutzer sieht er nichts. Alle Bezüge zwischen Tabellen enthalten `user_id`, ein Satz kann also nie auf das Training eines anderen zeigen. Der Start bricht ab, wenn die Rolle die Richtlinien umgehen könnte (`Database.assertReady`).

Das Schema `arnold` ist nicht über die Supabase-Data-API erreichbar, und die API-Rollen `anon`/`authenticated` haben keine Rechte darauf. Die Konto-Suche per Login läuft über die Funktion `arnold.resolve_identity` (legt beim ersten Kontakt genau ein Konto an, schreibt `last_seen_at` höchstens stündlich). Belegt durch `tests/db-security.test.ts` und `tests/db-journey.test.ts`.

### Schreibvorgänge

Jeder Workout- und Planschreibvorgang läuft durch `commitWrite` (`src/server/plan/commit.ts`) als **eine** Datenbanktransaktion, pro Nutzer serialisiert (Advisory Lock, auch über mehrere Server-Instanzen): lesen und prüfen, `request_id` nachschlagen (gleiche ID mit gleichem Inhalt → gespeichertes Ergebnis, mit anderem Inhalt → `DUPLICATE_OPERATION`), Änderung bauen, Datenvertrag prüfen, Änderung + Audit + Quittung speichern. Entweder ist alles gespeichert oder nichts. Bricht die Verbindung im falschen Moment ab, sendet der Aufrufer dieselbe `request_id` erneut; es gibt keinen Zustand, der von Hand geklärt werden muss. Belegt durch `tests/db-store.test.ts`.

## Fachregeln

### Lasten und Volumen (`src/analytics`)

Jeder Satz trägt `load_basis`; die Engine mischt Bedeutungen nie unbeschriftet.

| `load_basis`      | Bedeutung                   | Volumenkanal      | In 1RM-Schätzung     |
| ----------------- | --------------------------- | ----------------- | -------------------- |
| `total`           | Gesamte externe Last        | `free_weight`     | ja                   |
| `per_implement`   | Last pro Hantel/Gerät       | `free_weight`     | ja, pro Gerät        |
| `machine_display` | Angezeigte Maschinenlast    | `machine_display` | ja, gerätespezifisch |
| `added`           | Zusatzlast bei Eigengewicht | `added_external`  | nein                 |
| `assistance`      | Unterstützung               | keiner            | nein                 |
| `bodyweight_only` | Körpergewicht               | keiner            | nein                 |

- Kanäle sind physikalisch nicht vergleichbar und werden getrennt ausgewiesen. `comparable_free_weight_volume` enthält nur `free_weight`.
- Eine unbekannte Last ist **unbekannt, nicht null**: Eigengewicht ohne Körpergewichtsmessung und Unterstützungssätze erzeugen weder Volumen noch Rekorde.
- Wochen beginnen **montags**; Kalendertage kommen wörtlich aus `workout_date_local`. Zwei Workouts am selben Tag sind zwei Einheiten, aber ein Trainingstag. Leere Wochen bleiben als Nullbucket erhalten.
- Wochenstreaks gibt es nur mit ausdrücklich übergebenem Wochenziel; die laufende Woche beendet einen Streak nie.
- Rekorde werden nur innerhalb desselben Vergleichbarkeitsschlüssels `JSON([exercise_id, load_basis, execution_mode, implement_count, side])` verglichen. Rekordtypen: `max_load`, `max_reps_at_load`, `estimated_1rm`, `exercise_workout_volume`.
- Geschätztes 1RM: Epley, nur im Wiederholungsbereich der Engine, immer als Schätzung bezeichnet.
- Nicht berechenbare Werte tragen einen maschinenlesbaren Grund (`status`/`reason`), statt zu fehlen oder 0 zu sein.

Die Engine ist rein und deterministisch; Ergebnisse tragen die Version der Konventionen (`src/analytics/types.ts`). Der Presenter übernimmt Kennzahlen unverändert; die UI rechnet nichts nach.

### Startansicht, Scores, Ziele, Rekorde

Alles kommt aus `src/analytics` (`home.ts`, `scores.ts`, `goals.ts`, `run-records.ts`); der Presenter ergänzt nur Namen.

- **Serie:** Wochen am Stück mit erreichtem Wochenziel des aktiven Plans, egal an welchen Tagen. Die laufende Woche bricht sie nie. Eine Woche mit Anpassung auf Zeit wird an deren Tagen gemessen, auch nachdem sie vorbei ist (`adjusted-days.ts`; Konstanz ebenso). Ohne Plan keine Serie.
- **Rekorde:** nur Verbesserungen aus abgeschlossenen Trainings gegenüber früheren Trainings (das erste Training einer Übung ist der Ausgangswert); je Übung und Training höchstens einer. Laufzeiten nur gemessen, Laufband zählt nicht für Strecken.
- **Nächste Krafteinheit:** Haben alle Einheiten einen festen Wochentag, zählt der Kalender (`schedule.ts`), sonst die Reihenfolge. Der Plan verschiebt nichts: Eine in dieser Kalenderwoche verpasste, noch offene Einheit wird an Tagen ohne Krafteinheit zuerst zum Nachholen angeboten, und Karte, Chat, Trainingskarte, „heute kürzer“ und Uhr nennen dann sie. Zwei Einheiten am selben Tag kommen nacheinander. Verpasst ist nie, was vor dem Beginn des Plans (Ortstag der Aktivierung) lag oder was eine Anpassung auf Zeit weggelassen hat. Während einer Anpassung auf Zeit kommen die Wochentage aus der Basisversion, und ab dem Tag nach ihrem Ende gilt wieder die Basisversion selbst; die Einheit einer „heute“-Anpassung gehört zu ihrem Tag. Am Sonntag trainiert zählt für den Montag danach nur, wenn die Einheit in der alten Woche nicht mehr offen war; sonst war es das Nachholen. Die Uhr rechnet mit dem Tag ihrer gekoppelten Zeitzone. Mobility nach dem Krafttraining gehört nur zur heute geplanten oder gemachten Einheit.
- **Offenes Training:** Jeder Satz ist sofort gespeichert, gezählt wird erst nach „Training beenden“. Ein begonnenes Krafttraining mit mindestens einem aktiven Satz steht unter „Heute“ mit „Weitermachen“ und wird dem Chat genannt; in keine Kennzahl geht es ein. Ohne aktive Sätze wird es nie gezeigt.
- **Cardio heute:** Eine eigene Cardio-Einheit ist an ihrem Wochentag fällig, ohne Wochentag an jedem Tag, bis sie in dieser Woche gemacht ist. Freies Cardio am selben Tag zählt dafür, „Cardio nach dem Krafttraining“ nicht. Dieselbe Einheit ein zweites Mal am Tag speichert der Server erst nach dem Ja.
- **Ziele** speichern Art, Bezug, Ziel- und Startwert; der Stand wird immer berechnet. Je Art und Bezug ein aktives Ziel. Der Planvorschlag nennt einen Wettkampf als erstes Ziel; kommt das Laufen zuerst, schlägt er dann keine Kraftziele vor (`suggestSetupGoals`).
- **Scores:** Die Erholung nutzt Uhr- und Garmin-Werte nur mit Einwilligung `garmin_health`. Zu wenig Daten heißt `insufficient_data` mit Grund, nie 0.
- Ein zweiter Gewichtseintrag am selben Tag verwirft den ersten.

### Wochenplaner (`src/analytics/planner`, `src/analytics/plan-rules`)

Der Server baut den Plan, nicht das Sprachmodell. Grund: Als das Modell die Woche selbst zusammensetzte, wurden aus vier gewünschten Tagen sechs, und schwere Beintage lagen neben harten Läufen. Das Modell nimmt Wünsche auf, ändert den Entwurf und erklärt ihn.

Pläne ohne Wochengerüst (eigene, importierte und Pläne von vor dem Wochenplaner) bleiben gültig: Anzeige, Training, Uhr und Bearbeitung laufen ohne `week_scaffold`, die Prüfung gibt ihnen nur Hinweise (`rule_mode` „analysis“), und die Übersicht bietet für alte Arnold-Pläne einmal den Neubau an. Einen Schalter zwischen altem und neuem Planer gibt es nicht mehr; ein noch gesetztes `ARNOLD_PLANNER_V2` wird ignoriert. `planner_route` bleibt im Vertrag, weil Karten in alten Chats das Feld lesen und ohne es die alten Fragen zeigen.

Ablauf:

1. `planner-profile.ts` übersetzt die Antworten der Einrichtung in ein `PlannerProfile`.
2. `planTemplate` (`template*.ts`) baut das Wochengerüst: Einheiten, Aufteilung, Wochentage, Beinlast mit Abstand zu Läufen, Sätze je Muskelgruppe, Übungsplätze, Läufe, Cardio. Ergebnis ist `ok`, `needs_input` oder `conflict` mit wählbaren Auswegen.
3. `scaffold.ts` speichert das Gerüst an der Planversion (`plan_versions.week_scaffold`) mit einem Hash der Antworten; ändern sich die Antworten, gilt der Vorschlag als veraltet.
4. `build-from-picks.ts` füllt die Plätze mit Übungen (`candidates.ts`), auch ohne Auswahl des Modells.
5. `evaluatePlan` (`plan-rules/evaluate.ts`) prüft jeden Plan und jede Änderung. Das Register aller Codes ist `codes.ts`: `hard` sperrt, `overridable` erlaubt eine Ausnahme mit dem Wortlaut des Nutzers, `hint` weist nur hin. Hart sind bewusst nur Leitplanken und Datenregeln. Hat der Nutzer den Plan geändert (`changedSinceBuilt`), werden Tage, Abstände, Zeit und Übungswahl zum Hinweis (`USER_CHANGE_HINTS`, höchstens einer zu Tag und Abstand); hart bleiben Sicherheit, Ruhetag und fehlende Angaben. Was schon im Bau steckte, bleibt hart, bis es behoben ist (`week_scaffold.built_in_findings`); Umbenennen, Mobility, Schätzen und `replace_draft_sessions` machen es nicht frei. Beim Neubau in derselben Planfamilie bleiben Krafteinheiten auf dem Tag, auf den der Nutzer sie gelegt hat (`kept-days.ts`), wenn der Tag noch Krafttag ist und die Einheit eindeutig wiederzuerkennen ist. Vorlage ist die aktive Version, nie ein liegengebliebener Entwurf. Müsste dafür eine Einheit weichen, die der Nutzer nicht verlegt hat, gilt es nur, wenn die Woche dadurch keinen harten Befund und keine zwei schweren Beintage hintereinander bekommt; der Hinweis nennt, was mitging und was nicht übernommen wurde. Er steht im Gerüst des Entwurfs (`kept_days`), erscheint in der Einrichtung und auf der Karte „Planänderung“ und fällt mit der ersten Änderung weg.
6. `planWeek` (`week.ts`) macht aus dem Gerüst die konkrete Kalenderwoche: Einstieg, Entlastung, Wettkampf, Wiedereinstieg.

Verbindliche Regeln (Owner-Entscheidungen, nicht nebenbei ändern):

- **Tage pro Woche sind die Gesamtzahl** aus Kraft und Laufen (`src/shared/day-budget.ts`). Ein Lauf am Krafttag kommt nach der Kraft und kostet keinen Tag. Mobility zählt nie. Der Plan hat nie mehr Tage als genannt. Tage ohne Kraft und Lauf bleiben Ruhetage.
- **Die Zahl der Tage bestimmt allein der Nutzer** (22.12.2026): Tage insgesamt, Krafttage, Läufe und Schwerpunkt (`priority_override`) kommen genau so in den Plan, auch bei Einsteigern. Arnold kürzt, ergänzt oder tauscht nie von selbst. Vorsicht steckt in Sätzen, Dauer und Tempo, Unverträgliches wird bestmöglich gelegt und als Hinweis gesagt. Hart bleiben ein Ruhetag pro Woche, Alter, Warnzeichen und rechnerisch Unmögliches. Dauertest: `tests/planner-days-as-chosen.test.ts`.
- **Angaben ändern nach der Einrichtung:** `update_onboarding_profile` speichert in die abgeschlossene Einrichtung (Status bleibt, nur vollständige Angaben), danach baut `create_training_plan` mit `picks: []` einen Entwurf. Der aktive Plan wechselt erst mit dem Ja des Nutzers. Lehnt er ab, bleiben die Angaben gespeichert; `restore_previous` setzt sie auf den Stand des aktiven Plans zurück. Karte: `src/views/live/card-answers.tsx`.
- **Ein oder zwei Krafttage** enthalten immer Knie-, Hüft-, Druck- und Zugbewegung, neben Läufen leicht dosiert (`FULL_WEEK_MAX_DAYS`). Jede Krafteinheit erreicht 85 % der gewünschten Zeit oder die Karte nennt den Grund. Dauertest: `tests/plan-week-complete.test.ts`.
- **Minuten pro Training** gelten dem Krafttraining, Mobility kommt dazu. `template-fill.ts` füllt kurze Einheiten mit Sätzen und Übungen auf, bis die Wochensätze oder die Grenzen je Einheit erreicht sind; bleibt es kürzer, sagt die Plankarte warum.
- **Kleine Muskeln trainieren für sich** (Kevin 25.12.2026): Seitliche und hintere Schulter, Trizeps, Bizeps, Beinbeuger und Rumpf bekommen eigene Übungen; Drücken und Rudern ersetzen sie nicht. In der Wochenrechnung (`set-count.ts`) zählt ein mithelfender Muskel höchstens einen halben Satz, die Schulter einen drittel und nur beim Drücken (vordere Schulter), der untere Rücken gar nicht. Rudern und Latzug zählen für die Schulter nicht: seitliche und hintere Schulter leben allein von eigenen Übungen (Kevin 27.12.2026). Nur beim Bauen der Woche belegt Ziehen weiter Platz in der Schulterrechnung, damit kein zusätzliches Überkopfdrücken dazukommt. Bleibt am Ende Zeit, bekommen seitliche und hintere Schulter weitere eigene Sätze (`DELT_FREE_TIME_SETS`), ohne dass ein anderer Muskel etwas abgibt. `template-balance.ts` läuft als letzter Schritt nach dem Auffüllen und der Läuferkraft: Fehlen Mindestsätze (`BALANCE_MIN_SETS`), nimmt er erst freie Zeit, sonst kommt die Übung im Wechsel mit einer anderen dran. Kein Muskel gibt Sätze an einen anderen ab (Kevin 27.12.2026), auch der meisttrainierte nicht. Partner ist zuerst eine kleine Übung ohne gemeinsamen Muskel, dann eine große neben der Hauptübung (nicht beim Ziel Kraft). Hat ein Muskel noch gar keine Übung, darf der Tag dafür auch zwei große Übungen im Wechsel machen, etwa Drücken und Rudern. Die Mithilfe beim Drücken und Rudern hält die erste eigene Übung für seitliche oder hintere Schulter nie auf, auch nicht bei Einsteigern. Kreuzheben vom Boden steht höchstens einmal in der Woche. Fokus „Rücken Breite“ bekommt als Zusatzübung nur Latissimus (z. B. Überzüge am Kabel), keine Shrugs. Der Beinbeuger hat eine eigene Untergrenze (`HAMSTRING_MIN_SETS`: 6 Sätze pro Woche, 4 bei Einsteigern, mit Laufen, unter einer Stunde und beim Ziel Kraft, 2 an einem einzigen Krafttag, mit Fokus Beine hinten 2 mehr): Es zählen nur Übungen, die ihn selbst trainieren (Beinbeuger, Kreuzheben-Varianten), Hip Thrusts zählen für den Po. Fehlende Sätze kommen aus freier Zeit oder im Wechsel mit einer anderen Übung; reicht das nicht und stehen zwei Hip Thrusts in der Woche, wird einer zu einer Übung für Po und Beinbeuger (ohne Fokus Po auch der einzige), der Po behält alle Sätze. Reicht beides nicht (kurze Tage mit Fokus Po), bleibt der Plan darunter. Gespeicherte Pläne behalten ihre Zählung (`group_credits` am Platz).
  Zum Nachprüfen durch einen Trainer, Studie oder Faustregel:
  - Rudern und Latzug zählen für die Schulter nicht. Studie: Reverse Butterfly aktiviert die hintere Schulter stärker als Rudern und Latzug ([12 Männer, Muskelaktivität](https://www.bisp-surf.de/Record/PU201602000372)). Bankdrücken fordert vor allem die vordere Schulter, seitliche und hintere kaum ([13 Männer, Muskelaktivität](https://pmc.ncbi.nlm.nih.gov/articles/PMC7706677/)). Der Drittelsatz beim Drücken ist eine Faustregel.
  - Hip Thrusts zählen nicht für den Beinbeuger. Studie: Bei Hip Thrusts und bei Kniebeugen wuchs er kaum ([34 Personen, MRT](https://pmc.ncbi.nlm.nih.gov/articles/PMC10593473/)). Kniebeugen und Beinpresse zählten für ihn schon vorher nicht. Die 6 und 4 Sätze sind Faustregeln.
  - Helfende Arme zählen halb. Studie: Rudern brachte dem Bizeps etwa halb so viel wie Curls (5,2 gegen 11,1 Prozent, [10 Untrainierte](https://paulogentil.com/pdf/Single-Joint%20Exercise%20Results%20in%20Higher%20Hypertrophy%20of%20Elbow%20Flexors%20Than%20Multijoint%20Exercise.pdf)). Der lange Trizepskopf wächst durch Bankdrücken kaum (2 gegen 18 Prozent, [Untrainierte, MRT](https://paulogentil.com/pdf/Varying%20the%20Order%20of%20Combinations%20of%20Single-%20and%20Multi-Joint%20Exercises%20Differentially%20Affects%20Resistance%20Training%20Adaptations.pdf)), deshalb zählen für die Mindestsätze der Arme nur eigene Übungen.
  - `BALANCE_MIN_SETS` und `DELT_FREE_TIME_SETS` sind Faustregeln.
  - **Kein kleiner Muskel ohne eigene Übung** (Test mit 2.000 erfundenen Nutzern, 27.12.2026): Ab drei Krafttagen mit 45 Minuten oder zwei mit 60 schaut der letzte Schritt (`openSmallNeeds`), ob seitliche und hintere Schulter, Bizeps, Trizeps, Waden und Rumpf je eine eigene Übung haben. Ein gewählter Schwerpunkt darunter bekommt mindestens 4 Sätze pro Woche (`FOCUS_SMALL_MIN_SETS`, Faustregel). Hier gibt kein anderer Muskel etwas ab: Die Sätze kommen aus freier Zeit, sonst macht der Nutzer zwei kleine Übungen ohne gemeinsamen Muskel im Wechsel (`canTakeTurns`), höchstens 10 Übungen pro Einheit (mehr nur für die erste Übung eines Muskels). Passt es auch so nicht oder fehlt das Gerät, bleibt der Muskel leer. Studie: Übungen im Wechsel bringen ähnlich viel Kraft und Muskeln bei gut einem Drittel weniger Zeit, Paare mit demselben Muskel kosten Wiederholungen ([Übersicht über 19 Studien](https://pmc.ncbi.nlm.nih.gov/articles/PMC12011898/), nur drei davon über Wochen).
- **Karte sagt es, wenn die erste Laufwoche kürzer ist:** Nach drei Monaten Laufpause oder mehr startet die Woche vorsichtiger als der Plan (`weekContext`). `returnWeekMinutes` rechnet sie aus, der Satz steht in `plan-limits.ts`.
- **Kraft fürs Laufen** (23.12.2026): Wer Kraft und Laufen macht, bekommt jede Woche Waden (zweimal: einmal mit gebeugtem Knie), eine Übung für die seitliche Hüfte und eine Beinübung auf einem Bein, bei Schwerpunkt Kraft Waden und eine der beiden anderen. Dazu kommt ein kleiner Platz fürs Schienbein (zwei Sätze), der nur freie Zeit, einzelne Sätze oder eine doppelt vorhandene kleine Übung nimmt; passt er nicht, fehlt er ohne Hinweis. `template-runner.ts` gibt dafür nach dem Auffüllen vorhandene Plätze und einzelne Sätze her, nie Wünsche, Fokus, Rumpf oder den letzten Platz für Bizeps oder Trizeps und bei Schwerpunkt Kraft nie die Hauptübung; ist in der Einheit noch Zeit frei, kommt zuerst ein neuer Platz dazu. Neue Waden- und Schienbeinarbeit kommt nicht auf den Tag vor einem harten oder langen Lauf, außer jeder Krafttag ist einer. Die Einheit wird nicht länger als gewünscht. Bei wenig Zeit kommt, was passt. Gespeicherte Pläne bleiben, wie sie sind.
- **Einziger Krafttag bei Schwerpunkt Laufen** (Live-Test 27.12.2026): `RUNNER_DAY` in `template-slots.ts` beginnt mit einer Beinübung auf einem Bein, Hüfte und Waden, dann je einmal Ziehen und Drücken und der Rumpf. Der Tag bleibt ein leichter Beintag (höchstens fünf Beinsätze). Mit gewähltem Muskelschwerpunkt gilt die normale Tabelle.
- **Läufe mit wechselndem Tempo** zeigen in der Plankarte Blöcke und Pausen (`planRunSteps`), so wie die Laufwoche sie später plant.
- **Sprünge nur mit Ja** (`training.run.jumps`): Ohne ausdrückliches Ja plant Arnold keine. Mit Ja eine kleine Sprungübung pro Woche zu Beginn einer Einheit mit Beinübungen, nicht für Einsteiger im Krafttraining und nicht, wenn `jump-rules.ts` Sprünge ausschließt; dann nennt die Plankarte den Grund. Dieselbe Regel gilt fürs Lauf-ABC: keine Sprünge bei Schonbereichen (Knie, Hüfte, Sprunggelenk, unterer Rücken), ab 65, nach langer Pause und für neue oder unregelmäßige Läufer. Als Tausch bietet Arnold dort nur kleine Hüpfer an; wählt der Nutzer selbst höhere Sprünge, sinken die Wiederholungen. Ein zurückgenommenes Ja wirkt erst im nächsten Entwurf.
- **Geräte zuhause** sind eine Pflichtfrage, sobald Zuhause ein Ort ist; `[]` heißt „keine Geräte“. Fehlt damit eine Bewegung der Woche und gibt es ein Studio, plant Arnold die Kraft dort.
- Das Zeitbudget gilt für den Kraftblock. Mobility, Cardio-Ausklang und angehängter Lauf kommen obendrauf.
- Einsteiger ist nur, wer weniger als ein Jahr trainiert hat. Eine Pause heißt Wiedereinstieg.
- **Nur Maschinen** (`training.machines_only`, 27.12.2026): Im Studio plant Arnold nur Maschinen und Kabelzüge, am Boden nur Rumpf und Sprünge (`fitsMachineWish`). Es ist ein Wunsch, keine Sperre: Lieblingsübungen und was der Nutzer selbst einsetzt, bleiben möglich. Statt Kreuzheben kommt eine Hüftstreckung. Gefragt wird nicht danach, der Chat speichert es, wenn der Nutzer es nennt.
- **Leichter Start** (24.12.2026, `tooHardFor` in `candidates.ts`): Einsteiger, die in den letzten drei Monaten nicht trainiert haben oder nichts dazu sagen, und alle Einsteiger ab 65 beginnen Körpergewichtsübungen auf einer leichten Stufe: Wand-, Knie- oder erhöhte Liegestütze statt normaler, Brücken statt einbeinigem Kreuzheben, Kniebeugen vor Ausfallschritten. Klimmzüge plant Arnold bei Einsteigern nur, wenn bekannt ist, dass sie sie schaffen (`pull_ups_known`). Ist an einem Platz deshalb alles zu schwer, übernimmt die Nachbarbewegung (`EASIER_MOVEMENT`), damit nichts ausfällt. Den Aufstieg macht „Nächste Stufe“ (`ladder.ts`).
- **Gemiedene Übung:** Auch die schwereren Stufen derselben Bewegung auf der Leiter fallen weg (`harderThanAvoided`), leichtere und andere Bewegungen bleiben. Meidet ein Erfahrener eine Einstiegsform (`ENTRY_LAST`, z. B. Plank, Wadenheben, negative Klimmzüge), fällt nur sie selbst weg. Das gilt für Plan, Tauschliste und „Nächste Stufe“. Eine Lieblingsübung und was der Nutzer selbst einsetzt, bleibt immer möglich.
- Schonbereiche schließen nur hohe Belastung aus; mittlere bleibt mit Hinweis im Plan.
- **Schonbereiche nach der Einrichtung:** Beim Ändern, Tauschen, Aktivieren, in der Anpassung auf Zeit und in den Tauschvorschlägen der Uhr gelten die Bereiche von heute (`sparingToday`, `sparedAreasOn`), nicht die im Wochengerüst; vorübergehende enden so nach 14 Tagen auch in einem damit gebauten Plan. Eine neu gewählte Übung mit geprüfter hoher Last braucht den Wortlaut des Nutzers. Was der aktive Plan schon enthält, ist nur ein Hinweis, damit er bearbeitbar bleibt; Pläne ohne Gerüst bekommen nur Hinweise. Bei eigenen Übungen sagt Arnold, dass er die Belastung nicht beurteilen kann. Eine neue Meldung ändert den Plan nie: `spared_areas` im Einrichtungsstand nennt die belastenden Übungen, der Chat bietet Tausch oder Neubau an (`plan/spared-areas.ts`). Belastet nur eine laufende oder kommende Anpassung auf Zeit die Stelle, steht sie dort unter `adjustments`, und der Chat bietet das Absagen an.
- Arnold lässt nichts still weg: Was vom Wunsch abweicht, steht in Alltagssprache auf der Plankarte (`plan-limits.ts`), die Begründung in zwei Sätzen (`why.ts`).
- Alle Zahlen stehen mit Einheit, Quelle und Beleggrad in `constants.ts`. Eine Änderung dort ist eine Regeländerung.

Kürzel wie „Handbuch 4.3“, „F64“, „R-F76-01“ oder „OR-55“ in den Kommentaren verweisen auf das interne Planungshandbuch des Owners (nicht im Repository). Zum Arbeiten reichen Kommentar und Test.

Angebote nach der Planung (Uhrwerte, Überlastung, Plateau, Umbau, Kürzen) liegen in `readiness.ts`, `overload.ts`, `plateau.ts`, `cadence.ts`, `shorten.ts`. Sie sind immer Angebote; der Nutzer sagt zuerst Ja. „Mehrere Einheiten verpasst“ (`missed-units.ts`) zählt nur abgeschlossene Kalenderwochen der letzten 14 Tage, denn bis Sonntag lässt sich nachholen; nicht mit zählen Tage vor dem Plan, Tage früherer Pläne und was eine Anpassung wegließ. Was unklar ist, gilt als nicht verpasst. Der Übersicht fehlen im Datensatz die Läufe; Angebote lesen sie über `training-runs.ts`. Der Server liefert bis zu fünf Angebote, die Karte zeigt eines. Aufstieg und Stillstand urteilen je Planstelle (`position-history.ts`), höchstens ein Angebot je Übung; getauscht wird nie auf eine heute geschonte Stelle.

**Ablauf und Kürzen eines Laufs:** `run-steps.ts` sagt die gespeicherte Vorgabe Schritt für Schritt in Alltagssprache (`steps` in Laufwoche, Vorschau und Einzellauf, nur für geplante Läufe); so geht jeder Lauf auch ohne Uhr. Jede Laufart hat eine Mindestdauer (`catalog.ts`). `resize-run.ts` ändert Dauer und Ort am gespeicherten Lauf selbst: Stufe, Rhythmus und schnellerer Schluss bleiben, nur Wiederholungen oder Minuten im Hauptteil ändern sich. Die Laufkarte bietet genau die Dauern an, die so entstehen. Ein abgesagter Lauf kommt nicht als Vorschlag der Laufwoche zurück; nur wer die Woche neu plant, bekommt ihn wieder angeboten. Wünscht jemand im Chat weniger, plant Arnold die Mindestdauer und sagt es in `warnings` und im Antworttext.

**Laufwoche im Block** (`src/analytics/running/week-context.ts`, `schedule.ts`; Taper und Erholung rechnet `planWeek` mit denselben Konstanten):

- **Erste Woche = Plankarte.** Sind keine Laufminuten pro Woche bekannt, beginnt die erste Woche mit den Zeiten des Plans (`planStartMinutes`). Der Planer liest die Lauflängen aus denselben Angaben wie die Laufwoche (`runLengthLevelOf`, Feld `experience_months`); gespeicherte Pläne ohne das Feld behalten ihre Zeiten.
- **Wachstum:** 10 % je Woche, unter 90 Minuten bis 20 % (höchstens 15 Minuten), nicht nach einer Pause und nicht bei Lauf-Geh. Wird es zu viel, kommt der lange Lauf auf seinen Anteil, dann werden die lockeren Läufe kürzer, bevor ein harter eine Stufe verliert. Lockere Läufe werden nie länger als der lange. Die Minuten pro Training begrenzen keinen Lauf an einem eigenen Tag (`ownRunBudget`).
- **Langer Lauf** am Wochenende, sobald dort ein Lauftag liegt, außer der Nutzer nennt einen anderen Tag.
- **Entlastungswoche:** lockere Läufe zuerst kürzer, ein harter bleibt mit weniger Wiederholungen, keine Entlastung direkt vor dem Taper. `block_start` ist der erste Tag der Planfamilie; eine neue Planversion beginnt den Block nicht neu.
- **Taper** (`TAPER`): tageweise und immer vom üblichen Umfang vor dem Taper aus, nie von einer schon gekürzten Woche. Ein harter Lauf bleibt mit etwa der Hälfte der Wiederholungen. Der Wettkampf zählt als einer der Läufe, sonst fällt keiner weg. Kein langer Lauf in den letzten zehn Tagen (5 km: sieben), zwei Tage vorher höchstens 30 Minuten, am Vortag frei oder höchstens 20.
- **Nach dem Wettkampf:** erst Erholung (`POST_RACE_NO_HARD_DAYS`), dann bis `POST_RACE_EASED_DAYS` knapp 90 % Umfang und höchstens ein harter Lauf. Offene Planeinheiten (`openPlanUnits`) machen dem Rennen Platz und gelten nicht als verpasst.
- **Lauf-Geh** endet im Durchlaufen: nach der letzten Stufe 20 Minuten ohne Gehpause, je Lauf höchstens 3 Minuten mehr bis 30, dann mit dem Wochenumfang (`firstContinuousMinutes`). Die Planeinheit bleibt gespeichert „Lauf-Geh“, der Wechsel folgt aus den gelaufenen Einheiten. Nach über einem Jahr Pause beginnen auch Erfahrene damit.

Dauertest über ganze Blöcke bis nach dem Rennen: `tests/analytics-running-blocks.test.ts`.

**Rund um den Lauf** (`src/analytics/running/run-routine.ts`): Läufe aus Plänen ab `PLANNER_VERSION` pl-2 bringen ein kurzes Aufwärmen, vor schnellen Teilen das Lauf-ABC (nach dem Einlaufen) und freiwillige Mobility danach mit, ohne Krafttraining im Plan auch eine Übung fürs Schienbein. Nichts davon ist gespeichert: Es folgt bei jedem Lesen aus dem Lauf und dem Profil im Wochengerüst. Pläne ohne Gerüst oder mit pl-1 bekommen nichts. Die Minuten zählen nie zur Laufzeit oder zum Zeitbudget. Neulinge, Wiedereinsteiger, ab 65 und bei geschontem Knie, Sprunggelenk, Hüfte oder unterem Rücken ohne Sprungübungen. Die Mobility danach steht nur auf der Karte; Aufwärmen und Lauf-ABC zeigt auch die Uhr (siehe Uhr-Schnittstelle).

### Fortschritt: Gewicht fürs nächste Training (`src/analytics/progression.ts`)

Arnold rechnet, ChatGPT erklärt. Methode ist die **doppelte Progression** im Wiederholungsbereich der Planposition, auf Grundlage der letzten gleich gemessenen Arbeitssätze.

| Lage                                                           | `decision`                                              |
| -------------------------------------------------------------- | ------------------------------------------------------- |
| Alle Sätze an oder über der Obergrenze                         | `increase`: eine Gewichtsstufe mehr, Wdh. = Untergrenze |
| Sonst                                                          | `more_reps`: gleiches Gewicht, je Satz eine Wdh. mehr   |
| Zweimal in Folge die meisten Sätze unter der Untergrenze       | `reduce`: etwa 10 % leichter                            |
| Dreimal in Folge kein Fortschritt (`stalled`)                  | `reduce`                                                |
| Körpergewicht oder Unterstützung oben; nächste Stufe über 10 % | `top_reached`: bleibt                                   |

- **Anstrengung** (`sets.rir` des maßgeblichen Satzes gegen `target_rir`): leicht bringt zwei Stufen oder zwei Wdh., am Limit bremst. Nicht gemeldet heißt `null` und wird nie angenommen.
- **Leichtere Woche** ist eine Anpassung auf Zeit (`lighter`): halbe Sätze, gleiche Übungen. Ihre Trainings sind nie Grundlage einer Empfehlung.
- **Satzaufbau** `top_backoff`: ein schwerer erster Satz, danach etwa 10 % leichter; die Anstrengung gehört dann zum ersten Satz.
- **Dieselbe Übung an zwei Tagen** (`position-history.ts`): Fragen die Positionen verschiedene Wiederholungsbereiche ab, hat jede ihren eigenen Verlauf. Zugeordnet wird nach Bereich, dann nach `session_id`, nie nach `plan_item_id` (die wechselt mit jeder Version). Gleicher Bereich oder nur ein Tag: ein gemeinsamer Verlauf. Ohne eigenen Verlauf gilt das Plangewicht, sonst das Gewicht des anderen Tages, das den Bereich schon erreicht hat, sonst bei Ankerübungen die Umrechnung aus `start-load.ts`, sonst fragt Arnold.
- **Geändertes Plangewicht oder geänderte Haltezeit** gilt beim nächsten Training, danach führt wieder die Progression. Erkannt durch den Vergleich mit der Planversion, unter der die Position zuletzt trainiert wurde (gleiche `session_id`). Kopierte Gewichte sind gleich und zählen nicht. Nur eine jüngere Fassung als die zuletzt trainierte zählt; eine Anpassung auf Zeit gilt dabei als so alt wie ihre Erstellung. Stand vorher kein Gewicht, zählt es nur, wenn es von dem abweicht, das Arnold während des Entwurfs aus dem Verlauf eingesetzt hätte. In einer leichteren Woche wirkt nur eine Erleichterung, eine Steigerung wartet auf das erste normale Training.
- **Aufwärmsätze** (`warmup.ts`) sind nur Vorschlag und werden nie gespeichert.
- Sprünge und Würfe haben weder Progression noch Aufwärmsätze.
- Pausen zwischen Trainings fließen bewusst nicht ein: Karte und Speichern hätten sonst je nach Uhrzeit verschiedene Werte.
- Ändert sich die Regel, steigt `PROGRESSION_VERSION`. Begründung der Schwellen: `plugins/arnold/skills/arnold-coach/references/trainingswissenschaft.md`.

### Trainingspläne (`src/server/plan`)

- Lebenszyklus einer Version: `draft → active → archived` oder `draft → archived`, nie zurück. Höchstens eine aktive; aktive und archivierte sind unveränderlich. „Alten Plan wieder nutzen“ heißt neue Version auf seiner Basis.
- Änderungen sind typisierte Operationen auf einem Entwurf mit Revisionsschutz. Aktivieren verlangt die Bestätigung genau dieser Version und Revision.
- IDs von Einheiten und Positionen überleben Umbenennungen, damit alte Trainings gültig bleiben.
- **Anpassung auf Zeit** (`adjustments.ts`): eine eigene Planversion mit Status `temporary` für höchstens 56 Tage, die der Plan-Dienst nie zeigt. Einzige Stelle, die sie über den aktiven Plan legt, ist `trainingView`. Danach gilt ohne Schreibvorgang wieder der normale Plan. Wird inzwischen eine andere Planversion aktiv, leitet `adjustment-carry.ts` jede bestätigte, noch nicht beendete Anpassung mit denselben Vorgaben aus dem neuen Plan neu ab, in derselben Transaktion: die alte wird abgesagt, eine neue tritt an ihre Stelle. Tausch und Weglassen sind nicht gespeichert; sie werden aus der Kopie gelesen und zählen nur, wenn sie aus dem alten Plan genau diese Kopie wieder ergeben. Was sich allein durch die kürzere Zeit erklärt, gilt nicht als weggelassen und darf an neuer Stelle wiederkommen (die Meldung nennt es). Geht das nicht sicher, bleibt die Anpassung, wie sie ist (`unchanged`); steht an ihren Tagen keine Einheit mehr, fällt sie weg (`ended`). Karte und Antwort sagen beides vor und nach dem Übernehmen (`adjustments` in Vergleich und Aktivierung), auch welche Übung der dann geltenden Fassung eine heute geschonte Stelle stark belastet; das ist nur ein Hinweis. Ein Anpassungs-Entwurf aus dem alten Plan lässt sich nicht mehr bestätigen. Über Tage (`week`, `range`) enthält sie nur die Einheiten dieser Tage, ohne die in der Woche schon trainierten; wurde heute trainiert, beginnt sie morgen; ohne feste Wochentage so viele, wie im Planrhythmus hineinpassen, ab der fälligen. Genannte Minuten gelten fest: gekürzt wird, bis es passt, auch unter das Wochenminimum, und die Karte sagt vorher, wenn es nicht reicht. Ihre Version kennt keine Wochentage: Übersicht und Trainingswoche nehmen sie über `session_id` vom Grundplan. Gilt sie für genau einen Tag (`isSingleDayAdjustment`: `today` oder Anfang = Ende), ist ihre Einheit an diesem Tag dran. Für getauschte Übungen gilt derselbe Maßstab bei Schonbereichen wie im Plan: Hinweis beim Anlegen (`spared_hints`), Bestätigen nur mit `spared_area_wording`.

### Trainings speichern (`src/server/workout`)

`log_workout` speichert ein Training in einem Schritt: ohne Änderungen genau Arnolds Vorschlag, mit `same_as_last_time` die letzten Sätze. Eine `session_id` allein meint die Planversion, die am Trainingstag galt (`versionForDay`), denn sie bleibt über Versionen gleich; ein Name allein meint denselben Plan (`planForDay`). Eine Anpassung auf Zeit zählt ab dem Ortstag ihrer Bestätigung und, wenn sie abgesagt oder übertragen wurde, bis zum Tag davor: Der Wechseltag gehört dem, was ab dann gilt. Satz für Satz geht über `start_workout` bis `complete_workout`; so speichert auch die Trainingskarte: Der erste Haken legt das Training an, jeder weitere speichert seinen Satz, Ansehen allein legt nichts an. Was die Karte wann sendet, steht in `src/views/model/training-sync.ts`: immer ein Schreibvorgang nach dem anderen, ohne Antwort derselbe noch einmal. Damit nichts doppelt entsteht, lehnt der Server einen schon belegten `set_number` und ein zweites laufendes Training derselben Einheit am selben Tag ab; auch `log_workout` fragt, wenn sie noch mit Sätzen offen ist (nicht bei der Uhr, ihr Training wird behalten). Wurde ein Satz inzwischen anderswo geändert, gewinnt der gespeicherte Wert und die Karte fragt. `complete_workout` verwirft nie etwas: „Ersetzen“ schließt erst das neue Training ab und nimmt dann das alte mit `void_workout` zurück; mit `replaced_by_workout_id` geht dabei die Aufzeichnung der Uhr auf das neue über. Wird die Karte dazwischen neu geladen, holt sie das Zurücknehmen nach: nur am selben Tag, nur wenn das alte Training seit der Entscheidung unverändert ist und nichts anderes entschieden wurde. Im Zweifel bleiben beide. Getauschte und ergänzte Übungen gelten nur für heute: Ihre Sätze haben kein `plan_item_id`, ein Tausch steht als „Statt …“ in `notes`. Gelöscht wird nichts: Verworfenes bleibt mit Status `voided`. Ungewöhnliche Gewichte fragt der Server nach (`UNUSUAL_LOAD_BY_BASIS`), ebenso 0 kg bei Hantel, Stange oder Gerät. Nur die Uhr kann nicht gefragt werden: ihr Training wird behalten. Kein Vorschlag baut auf einem solchen 0-kg-Satz auf.

### Einrichtung (`src/server/onboarding`)

Karte, Chat und Sprache arbeiten auf demselben Serverzustand; der Text jedes Tools sagt dem Modell den nächsten Schritt.

- **Arnold-Plan:** In v2 ist `build_onboarding_plan` der einzige Weg, auch für Läufe, Mobility und Morgenroutine.
- **Eigener Plan:** Der Nutzer schickt Text oder Foto, das Modell überträgt ihn mit `submit_onboarding_plan_proposal` (`existing_routine`) und verbessert ihn nicht.
- **Bestätigen** gilt genau einer Planrevision; `finishSetup` aktiviert sie. Scheitert nur der Abschluss, holt `finish_arnold_setup` ihn nach. Die Karte schließt mit `finish_later` erst nach dem Uhr-Schritt ab, bis dahin geht jeder Schritt zurück, außer der Nutzer fragt vorher nach seinem Training: Dann schließt `setupRequired` die bestätigte Einrichtung selbst ab, der Plan ist aktiv und ein Zurück gibt es nicht mehr. Das geschieht nur, wenn das geprüfte Token `arnold.plan` trägt (`mayFinish`); mit reinem Leserecht und auf der Uhr bleibt es bei `SETUP_REQUIRED`, bis die Einrichtung im Chat abgeschlossen ist. Der offene Uhr-Schritt selbst sperrt nie.
- **Ersetzte Vorschläge** der Einrichtung werden archiviert, erkannt an der Quittung `onb-plan-…`, auch die einer abgebrochenen oder abgelaufenen Einrichtung. Eigene Entwürfe nie; ein früherer Vorschlag, den der Nutzer seither bearbeitet hat, bleibt. Nach der Einrichtung räumt auch ein neuer Entwurf auf, strenger: nur von Arnold gebaute Vorschläge, die nie geändert wurden.
- **Angaben zurücksetzen** (`restore_previous`) nimmt nach der Einrichtung alle Änderungen an Training, Laufen und Mobility seit dem aktiven Plan zurück, auch im Lauf- und Mobility-Profil, soweit dort noch steht, was die Änderung schrieb. Angaben zur Person bleiben.
- Die Einrichtung gehört dem Konto: höchstens eine offene, in jedem Chat fortsetzbar, nach dem Abschluss nie wieder. Bis dahin antworten Dashboard und Training mit `SETUP_REQUIRED`. Ein Ziel, das vorher genannt wird, merkt sich `training.added_goals`; angelegt wird es beim Abschluss.
- Unterbrochene Schritte lassen sich mit derselben `request_id` und der ursprünglichen Revision wiederholen.
- **Startgewichte** schätzt nur der Server (`src/analytics/start-load.ts`, vorsichtig, mit „≈“), nie das Modell. Das gilt auch für Entwürfe und Neubauten nach der Einrichtung; beim Neubau bleibt zuerst das Gewicht des aktiven Plans (`startLoadFromPlan`, nie für mehr Wiederholungen und nie eine bloße Schätzung), und ein in den letzten 12 Wochen im Wiederholungsbereich bewegtes Gewicht geht der Schätzung vor (`startLoadFromHistory`). Nennt der Nutzer ein Gewicht für eine Muskelgruppe, zieht es die Schätzung der anderen Gruppen zum Teil mit (`otherGroupsFactor`, Faustregel).
- Schonbereiche sind eine Trainingsvorliebe, keine Diagnose.

#### Mindestalter und Einwilligungen

- **Mindestalter:** steht nur in `src/shared/min-age.ts`. Eine andere Zahl dort ändert Texte, Prüfungen und die Fassung der Bestätigung; alle Nutzer bestätigen vor dem nächsten neuen Plan erneut. Von Hand nachziehen: den Plan-Skill (danach `npx tsx scripts/coaching-knowledge.ts`) und `public/legal/bedingungen.html`; `tests/min-age.test.ts` meldet, was fehlt. Unter 18 reicht die Zahl allein nicht: Trainingsregeln, Abnehmziele und die Zustimmung Minderjähriger vorher klären.
- **Bestätigung (Pflicht, auch beim eigenen Plan):** Gesundheitshinweis, Mindestalter und Nutzungsbedingungen zusammen, `person.health_notice`. Gespeichert werden Fassung und Zeit. Ändert sich einer der Texte oder die Bedingungen selbst, `EDITION` in `src/shared/health-notice.ts` erhöhen.
- **Einwilligung für Körperangaben (freiwillig):** `person.body_consent` mit Fassung und Serverzeit. Sie deckt Alter, Geschlecht, Größe, Gewicht samt Einträgen und Gewichtszielen und die Schonbereiche. Erteilen geht nur per Klick in der Karte (`set_body_data_consent`, für das Modell nicht sichtbar), ohne sie lehnt der Server mit `BODY_CONSENT_REQUIRED` den ganzen Aufruf ab. Das gilt nur mit Konten; die Vorschau ohne Anmeldung verlangt nichts.
- **Widerruf** in den Einstellungen oder im Chat (`revoke_body_data_consent`) löscht die Angaben sofort, auch in `previous_answers`; Plan und Trainings bleiben. Kopien in Quittungen verschwinden nach 30 Tagen.
- **Ältere Konten** behalten Angaben von vor der Einwilligung; die Einstellungen bitten darum, einzuwilligen oder zu löschen. Neues speichert Arnold erst nach der Einwilligung.
- Die Einwilligung für Messwerte der Uhr (`health_consents`) ist davon getrennt.

### Übungskatalog (`src/shared/exercise-starter-catalog.ts`)

Eine Quelle für alle Konten; jedes Konto trägt sie als eigene Zeilen, weil Pläne und Sätze darauf verweisen. Beim ersten Zugriff nach einer neuen `CATALOG_VERSION` ergänzt `ensureStarterCatalog` Fehlendes und korrigiert Namen und Einordnung. Nie angefasst werden eigene Übungen, der Status und die Art, wie eine vorhandene Übung gemessen wird; nur eine unmögliche Ausführung (einseitig mit zwei Hanteln) wird berichtigt, weil kein Plan und kein Satz sie annimmt. Haupt- und Nebenmuskeln zählen im Volumen voll bzw. halb.

**Eigene Übungen** (`create_exercise`, `workout/own-exercise.ts`): Die Bewegung steht als `family_key` in den Wörtern des Katalogs, `hold` zählt Sekunden; daraus und aus den Muskeln leitet `traitsOf` die Planungsmerkmale ab. In einen Plan mit Wochengerüst kommt eine eigene Übung nur mit `primary_muscles`; fehlen sie, lehnt der Dienst ab und nennt die Frage. Ein zweiter Aufruf mit demselben Namen ergänzt fehlende Muskeln, mehr ändert sich an einer bestehenden Übung nie. Von sich aus wählt der Planer keine eigenen Übungen.

**Rangfolge** (`src/shared/exercise-tiers.ts`): 100 Kern-Übungen Kraft und 50 Mobility, aus denen Arnold zuerst plant; „auf Wunsch“ sind Sonderformen, die ein Plan nur im Notfall nimmt; alles andere ist Auswahl. Eine Reihenfolge, kein Filter: Wünsche gehen immer vor, und jeder Platz bleibt füllbar. Kein Katalogfeld, also ohne `CATALOG_VERSION` änderbar. Bei Ziel Muskelaufbau oder Kraft stehen am Bauchplatz Kern-Übungen mit Gewicht vorn. Bestehende Pläne ändern sich nicht.

## Authentifizierung und Zugriff

Arnold ist **Resource Server**, kein Authorization Server: Es prüft Tokens von WorkOS AuthKit. Einzige Ausnahme sind eigene, eng begrenzte **Gerätetoken für die Garmin-Uhr** (`arn_w_…`, nur als SHA-256 gespeichert, nur die Scopes `arnold.watch.read`/`arnold.watch.write`, sofort widerrufbar). Grund: Eine Uhr kann keinen Browser-Login durchlaufen, und stündlich zu erneuernde WorkOS-Token über das Handy wären unzuverlässig; die Kopplung bestätigt deshalb der angemeldete Nutzer in ChatGPT.

- Bearer-JWT: Signatur über JWKS, Issuer, Audience (= MCP-Resource-URL, RFC 8707), Ablauf. Algorithmen sind fest; Fehlerantworten verraten keine Details.
- Identität ist ein dauerhafter interner Nutzer, gekoppelt an das stabile Subject des Anmeldeanbieters, nie an eine E-Mail. Nutzer-IDs sind nie Tool-Argumente.
- Jedes Tool hat genau eine **Zugriffsklasse** (Tabelle in `src/server/auth/tool-access.ts`, erzwungen von `guardToolRegistrations`). Ein nicht klassifiziertes Tool kann nicht registriert werden.

| Klasse                | Credential                        | Beispiele                                                                  |
| --------------------- | --------------------------------- | -------------------------------------------------------------------------- |
| `SYNTHETIC_SANDBOX`   | keines, nur im offenen Modus      | Schreib-Tools des Fixture-Profils (zur Laufzeit umklassifiziert)           |
| `ONBOARDING_PREVIEW`  | Sitzungsgeheimnis der Einrichtung | `show_arnold_onboarding`, `confirm_onboarding_plan`, `finish_arnold_setup` |
| `AUTHENTICATED_READ`  | `arnold.read`                     | `show_arnold_dashboard`, `get_arnold_workouts`, `get_training_plan`        |
| `AUTHENTICATED_WRITE` | `arnold.read` + `arnold.write`    | `start_workout`, `log_workout_sets`, `create_exercise`                     |
| `PLAN_WRITE`          | `arnold.read` + `arnold.plan`     | `create_plan_version`, `update_plan_draft`, `activate_training_plan`       |
| `ACCOUNT_MANAGEMENT`  | `arnold.account`                  | `get_arnold_stored_data`, `export_arnold_data`, `delete_arnold_account`    |

Hinter einem Login verlangen die Einrichtungs-Tools zusätzlich `arnold.plan`. Scopes gelten exakt: kein Scope impliziert einen anderen. Die Prüfung läuft **bei jedem Aufruf**, damit ein gesperrter Nutzer mitten in einer Sitzung sofort draußen ist.

- **Konfiguration scheitert geschlossen** (`src/server/auth/config.ts`): widersprüchliche Einstellungen stoppen den Start. `AUTH_MODE=open` ist nur in `ARNOLD_ENV=development` erlaubt und nur mit synthetischen Daten.
- **Nutzerkontext** reist über `AsyncLocalStorage`, nie global. POSTs eines Nutzers werden pro Instanz serialisiert.
- **Konto löschen** läuft zweistufig: der erste Aufruf liefert eine Zusammenfassung und ein kurzlebiges Token nur an die Karte (`_meta`), erst der Klick löscht. Das Konto und alle Zeilen des Nutzers verschwinden in einer Anweisung (Kaskade). Vor dem Abschluss dieser Transaktion löscht Arnold den Login beim Anbieter (`account/login-removal.ts`, nur mit `WORKOS_API_KEY`); scheitert das, wird alles zurückgerollt. Noch gültige Token eines gelöschten Logins weist `auth/deleted-logins.ts` ab, sonst entstünde sofort ein neues, leeres Konto.
- **Datenkopie:** `export_arnold_data` gibt nur der Karte einen kurzlebigen Link (`_meta`). `account/export.ts` schreibt alle Tabellen aus `STORED_DATA_TABLES`; eine neue Nutzertabelle ist damit von selbst dabei. Ein neues Feld mit dem Prüfwert eines Zugangs gehört in `EXPORT_SECRET_PATHS`, ein Test sucht danach.

## Tools

Die vollständige Liste mit Zugriffsklassen steht in `src/server/auth/tool-access.ts`. Ein neues Tool braucht dort eine Klasse und eine Bestätigungsregel in `src/server/auth/confirmation-rules.ts`.

### Was eine Antwort kostet

ChatGPT liest von jeder Antwort `structuredContent` und `content`, und die Werkzeugliste in jedem Gespräch. Beides ist Wartezeit, ebenso jede Datenbankabfrage (ein Netzweg). `tests/perf-budget.test.ts` hält dafür Obergrenzen; wer eine anhebt, begründet es.

- **Übungskatalog:** Das Modell bekommt nur Übungen, die in der Antwort vorkommen oder schon trainiert wurden, jede andere findet es mit `find_exercises`. Die Karte bekommt die ganzen Listen in `_meta.arnold.card` und setzt sie vor dem Lesen wieder ein (`src/shared/model-output-contract.ts`).
- **Ausgabeschema:** Angekündigt wird nur ein Umriss; geprüft wird jede Antwort gegen den vollen Vertrag (`src/server/mcp-model-output.ts`).
- **Titel und Sicherheitshinweise** aller Tools stehen in einer Tabelle (`src/server/tool-annotations.ts`). Ein Tool ohne Eintrag startet nicht.
- **Lesen je Anfrage einmal:** `src/server/db/request-reads.ts` teilt Lesevorgänge innerhalb einer Anfrage eines Nutzers; jeder Schreibvorgang verwirft sie alle. Nie über Anfragen hinweg.
- **Ohne Handshake:** `/mcp` beantwortet Clients der Fassung 2026-07-28 direkt, ältere mit `initialize` wie bisher.

## Uhr-Schnittstelle (`src/server/watch`, `/api/watch/v1`)

Die Uhr spricht über das Handy direkt mit Arnold, ohne Garmin-Server. Vertrag: `src/shared/watch-contract.ts`. Bereits installierte Uhr-Apps bleiben im Umlauf: Felder nur ergänzen, nie umdeuten.

- Der Router läuft nur mit Datenbank und `AUTH_MODE=oidc`. Jede Route hat eine Klasse in `WATCH_ROUTE_ACCESS`. Uhr-Token gelten nie auf `/mcp`, WorkOS-Token nie hier.
- **Kopplung:** Die Uhr zeigt einen Code, der Nutzer bestätigt ihn in der Karte, `POST /pair/token` gibt das Token genau einmal aus.
- **Konto je Training:** `pair/token` und `GET /device` nennen einen Kontoschlüssel (Hash, keine Nutzer-Kennung). Die Uhr stempelt damit jedes Training beim Start und sendet es nur an dieses Konto (`Owners.mc`), mit `X-Arnold-Account`; passt der Schlüssel nicht zum Token, antwortet der Server mit `ACCOUNT_MISMATCH`. Einträge alter App-Stände ohne Stempel fragt die Uhr einmal ab.
- **Plan:** `GET /plan` ist ein Verzeichnis, jeder Tag kommt einzeln mit ETag. Die Rampe vor dem ersten Arbeitssatz (`w`, ab App 0.4.0) zeigt die Uhr nur an: kein Ereignis im Journal, nichts im Upload, also nie ein Arbeitssatz. Vorschläge und Dauer rechnet der Server. Nach dem Abgleich quittiert die Uhr den Stand (`POST /plan/ack`); nur dann zeigt Arnold „auf der Uhr“ (`delivery.ts`).
- **Training:** `POST /workouts` läuft über `log_workout` und `commitWrite` mit `source = sync` und `client_session_id`.
- **Cardio** (ab App 0.4.0): `POST /cardio` läuft als `log_workout` mit `kind: cardio`. `cardio[].o` ist die Position im Plan und kommt mit dem Ergebnis zurück, `ld` sagt, wann die Einheit zuletzt erledigt war, `days[].cf` sind die lockeren Minuten nach einem Krafttag. `cr: 1` heißt: Dieser Server nimmt Cardio an; ohne das bleibt die Karte auf der Uhr ein Hinweis. Eine Einheit, die der Plan nicht mehr kennt, wird frei gespeichert, nie abgelehnt.
- **Wochentag:** `days[].wd` ist der Tag im Plan, `ld` (nur am nächsten Tag) das Datum der letzten Einheit. Daraus zeigt die Startkarte „Heute“, „Morgen“, den Wochentag oder „Noch offen“; die Uhr rechnet das selbst, damit es ohne Verbindung stimmt.
- **Messwerte nie im Protokoll:** `arnold.operations` und `arnold.audit_events` sind für den Server nur anfügbar, ein Widerruf erreicht sie nicht. Beide Speicher ersetzen Messwerte deshalb vor dem Schreiben (`workout/body-values.ts`). Ein neues Messwertfeld gehört in `BODY_VALUE_KEYS`; ein Test prüft die Spalten.
- **Uhrenmodelle** (Liste nur in `manifest.xml`): runde Uhren mit genug Speicher, mit fünf Tasten oder mit Touch (Venu, vívoactive). Bewusst nicht dabei: Instinct Crossover AMOLED (die echten Zeiger liegen über den Zahlen), eckige Anzeigen, Golfuhren. Eine neue Anzeigegröße braucht ihren Schriftsatz aus `make-fonts.cjs`, ein neues Modell seinen Namen in `DeviceNames.mc`.
- **Startkarte und Liste** (`RunHome.mc`): Die Karte empfiehlt genau eine Sache, START beginnt sie; DOWN öffnet die Liste in fester Reihenfolge, ein offenes Training steht dort oben. Nichts Offenes sperrt etwas anderes. Ein Krafttraining gibt es erst ab START auf der Vorschau (`isDraft`), davor steht nichts im Journal. Garmin erlaubt nur eine Aufzeichnung zugleich, `OpenRecording` schließt deshalb die eines offenen Trainings.
- **Rückfragen** laufen alle über `Ask` (`Question.mc`): „Nein“ ist vorgewählt, BACK heißt „Nein“. Welche Taste im Krafttraining weitergeht, sagt nur `StrengthKeys`.
- **Tastentest** (`KeyTest.mc`): der Schalter „Satz fertig auf BACK“ steckt nur im Build aus `keytest.jungle`, nie im Store-Build. Bestätigt wird am Tastenereignis; das allgemeine „zurück“ ist auch ein Wisch und bestätigt nie.
- **Ende eines Trainings** (`Stopped.mc`): Kraft, Lauf, Mobility und Cardio haben dasselbe Menü „Angehalten“ und dieselbe Abschlusskarte (`EndCard`). Verwerfen fragt genau einmal.
- **Touch** (`Touch.mc`): Während des Trainings tun Tipp und Wisch nichts, auf keiner Uhr; „weiter“ hängt am Tastenereignis. Uhren ohne HOCH und RUNTER bekommen beim Einstellen Minus und Plus zum Tippen, die Änderungen im Training stehen dort in „Übung ändern“, drei Punkte rechts für das Menü (manche haben keine Menütaste) und Hinweise mit Gesten statt Tasten. Gefragt werden die Tasten zur Laufzeit, nie der Modellname.
- **Aufwärmen und Lauf-ABC** (ab App 0.5.0): `GET /runs/:id` trägt sie im Zusatzfeld `rt` in der Sprache der Uhr (`watchRoutine`), der ETag hängt mit daran; ältere Apps überlesen das Feld. Vor dem Start bietet die Uhr das Aufwärmen an (starten oder überspringen). `rt.d.at` sagt, wo im Lauf das Lauf-ABC kommt: Dann meldet sich die Uhr, START öffnet das Pausenmenü mit „Lauf-ABC“ an erster Stelle, der Lauf steht so lange und geht danach von selbst weiter. Hat ein Wettkampf keinen Abschnitt zum Einlaufen, kommt es vor dem Start. Nichts davon wird aufgezeichnet oder gesendet.
- **Lange Läufe:** Der Server nimmt bis 24 Stunden und sagt es der Uhr in `ms` der Laufliste. Ohne `ms` (alter Server) und in Apps vor 0.4.0 endet die Aufzeichnung für Arnold bei 10 Stunden.
- **Tauschvorschläge** kommen für Uhr (drei, gleiche Einheit) und Plan-Karte (sechs) aus derselben Liste: `alternativesFor` (`analytics/planner/alternatives.ts`, rein) ordnet nach Bewegung, gemeinsamen Muskeln, Platz, Gerät und Stufe; `planAlternatives` (`plan/swaps.ts`) liefert den Stand der Position dazu. Keine hohe Last auf geschonten Bereichen, nichts Ausgeschlossenes, nur vorhandene Geräte; ohne Wochengerüst zählt die Nähe der Übungen.
- **Messwerte** nur mit Einwilligung, sonst 403 und nichts gespeichert. Puls 0 ist eine Lücke. Widerruf löscht alles. Erteilen geht nur per Klick in der Karte (`set_garmin_health_consent` ist für das Modell nicht sichtbar), widerrufen auch im Chat (`revoke_garmin_health_consent`). Es gibt zwei Texte: einen für alle und einen mit Tageswerten aus Garmin Connect für das Konto, das sie hat; nur der zweite deckt deren Abruf und die Hinweise. Eine frühere Einwilligung gilt für das weiter, was sie abdeckte, und lässt sich in den Einstellungen erneuern. Text und Version gemeinsam ändern (`src/shared/health-consent.ts`).
- **Tageswerte aus Garmin Connect** (`src/server/health`): persönlicher Schlüssel für genau ein konfiguriertes Konto, Abruf beim Öffnen der Übersicht. Pflichtpfade scheitern mit benanntem Code, alle übrigen sind optional. Rohantworten liegen bereinigt in `health_daily_raw` und werden nach jedem Abruf neu gelesen, damit Korrekturen der Lesart ohne SQL ankommen. Betrieb: `docs/BETRIEB.md`.
- Aufruf-Grenzen liegen im Arbeitsspeicher (eine Instanz). Logs enthalten nie Token, Codes oder Inhalte.
- Bau und Tests der Uhr-App laufen nur lokal: `npm run garmin:check` mit `GARMIN_DEVELOPER_KEY`.

## ChatGPT-Plugin (`plugins/arnold`)

Bündelt den Server mit den Skills `arnold-trainingsplan` und `arnold-coach`. Skills ersetzen keine Server-Prüfung; die Server-Anweisungen gelten auch ohne Plugin. Die Skills sind Teil des Produkts: verdichten ja, fachliche Aussagen streichen nein. Paket und Testfälle: `plugins/arnold/README.md`.

Wer Arnold nur über den Link verbindet, hat die Skills nicht. Deshalb stehen die Schmerzregeln am Anfang der Server-Anweisungen, und `get_coaching_knowledge` liefert die Fachabschnitte der Skills nach Thema. Quelle bleiben die Skills: nach jeder Änderung daran `npx tsx scripts/coaching-knowledge.ts` ausführen, ein Test prüft den Stand.

# Teil 2 – Betrieb

Alle Variablen mit Kommentar: `.env.example`. Deploy, Rollback, Alarme, Garmin-Schlüssel: `docs/BETRIEB.md`.

## Profile

| `STORAGE_MODE`              | Daten                                      | Anmeldung | Zweck                                      |
| --------------------------- | ------------------------------------------ | --------- | ------------------------------------------ |
| `arnold_fixture` (Standard) | Synthetisch im Arbeitsspeicher, alle Tools | optional  | Entwicklung, Vorschau, Tests, ChatGPT-Test |
| `arnold_database`           | Pro Nutzer in Postgres (Supabase)          | OIDC      | Echte Nutzer                               |

Ohne jede Einstellung läuft `arnold_fixture` mit `ARNOLD_WRITE_MODE=fixture`. Hinter einem Login (`AUTH_MODE=oidc`) bekommt im Fixture-Profil jeder Nutzer einen eigenen erfundenen Datenstand im Arbeitsspeicher (`src/server/fixture-sandboxes.ts`).

**Schutzregeln beim Start** (der Server weigert sich, nicht nur zu warnen):

- `arnold_database` verlangt `AUTH_MODE=oidc`, `IDENTITY_STORE=postgres`, eine erreichbare Datenbank auf dem erwarteten Schemastand und eine Rolle ohne Umgehungsrechte.
- Eine entfernte Datenbank wird nur über TLS mit geprüftem Zertifikat erreicht; `sslmode` in der URL wird ignoriert. Das CA-Zertifikat kommt bei Bedarf aus `DATABASE_CA_CERT`.
- `HOST`/`ALLOWED_HOSTS`/`ALLOWED_ORIGINS` werden bei jeder Anfrage geprüft (DNS-Rebinding-Schutz). Echte Daten sind ohne Anmeldung nie öffentlich erreichbar.
- `AUTH_MODE=open` nur mit `ARNOLD_ENV=development` und synthetischen Daten.

## Live-Vorschau in ChatGPT

Für gemeinsame Entwicklungsrunden gibt es das persönliche Custom-MCP-Plugin
**Arnold Live-Vorschau**. Dieselben ChatGPT-Werkzeuge und Karten speichern
Einrichtung, Pläne und Training im freigegebenen Arnold-Testkonto.
Änderungen sind damit auch im regulären Arnold sichtbar. Die Vorschau
verlangt WorkOS-OAuth mit eigener Audience und akzeptiert nur den
vorhandenen Login des konfigurierten Kontos. Die Garmin-Uhr und der Abruf
neuer Garmin-Tageswerte bleiben am regulären Server. Die Vorschau kann
die bereits gespeicherten Garmin-Daten anzeigen.

1. Einen Arbeitsbranch verwenden. Die feste Adresse stellt Tailscale Funnel
   (kostenlos nur für nicht-kommerzielle Nutzung). Einmalig: `brew install
tailscale`, anmelden, Funnel im Tailnet freigeben, die interne Kennung des
   freigegebenen Kontos nach `~/.config/arnold/preview-user-id` schreiben.
2. Einmalig in WorkOS Connect → Configuration die Vorschau-Adresse inklusive
   `/mcp` als zusätzlichen Resource Indicator anlegen (der Live-Endpunkt
   bleibt der Standard) und in ChatGPT unter Plugins einen separaten
   benutzerdefinierten MCP-Server mit dieser Adresse und OAuth verbinden.
3. Starten mit `bash scripts/preview-chatgpt.sh <projekt-id>` (ohne Angabe das
   aktive gcloud-Projekt). Das Skript startet Tailscale ohne Root, liest die
   Anmeldeeinstellungen vom laufenden Dienst und die Datenbankverbindung aus
   Secret Manager in die Prozessumgebung, zeigt die Adresse an und hält den
   Mac wach, solange es läuft.
4. In einem neuen Chat „Arnold Live-Vorschau“ auswählen und die gewünschte Karte
   öffnen. Die Karten kommen wie in Produktion als ein gebündeltes Dokument
   (ChatGPT gibt einer Karte nur fünf Sekunden; die Einzelmodule von Vite
   brauchen über den Tunnel oft länger). Das Skript baut sie bei jeder
   Änderung neu; danach die Karte erneut öffnen. `ARNOLD_PREVIEW_HMR=on`
   schaltet die Einzelmodule mit Live-Reload wieder ein. Serveränderungen
   starten den lokalen Prozess neu. Nach Änderungen an Tool-Namen, Schemas oder Metadaten in ChatGPT
   zusätzlich die Vorschau-Verbindung aktualisieren.
5. Geprüfte Zwischenstände auf dem Arbeitsbranch committen und pushen.
   Zusammengehörige, abgenommene Änderungen bündeln. Erst den grünen Stand
   auf `main` als Produktionsrelease deployen.

Die Adresse bleibt über Neustarts gleich. Die Vorschau braucht den lokalen
Prozess, solange Karten geöffnet sind; ist der Mac aus, ist nur die Vorschau
nicht erreichbar.

## Arnold in ChatGPT testen (synthetisch, ohne Konto)

Daten sind erfunden und liegen im Arbeitsspeicher, ein Neustart verwirft alles. Es gibt keine Anmeldung: Die Tunnel-Adresse nicht weitergeben.

```bash
npm run build
cloudflared tunnel --url http://localhost:8787      # gibt https://<zufall>.trycloudflare.com aus
```

In einem zweiten Terminal, Hostnamen **ohne** `https://` einsetzen:

```bash
PORT=8787 ALLOWED_HOSTS=<zufall>.trycloudflare.com,127.0.0.1,localhost npm start
```

In ChatGPT einen eigenen MCP-Connector mit `https://<zufall>.trycloudflare.com/mcp` anlegen, Authentifizierung „keine“.

| Symptom                            | Ursache                                  |
| ---------------------------------- | ---------------------------------------- |
| Server antwortet nicht über Tunnel | Tunnel-Hostname fehlt in `ALLOWED_HOSTS` |
| ChatGPT findet keine Werkzeuge     | Adresse endet nicht auf `/mcp`           |
| Alte Tools/UI nach Änderung        | Connector „Refresh“, neuen Chat öffnen   |

## Datenbank (Supabase)

Einmalig:

1. Supabase-Projekt in der Region Frankfurt (`eu-central-1`) anlegen.
2. Unter „Connect“ die **Session-Pooler**-Adresse kopieren (Nutzer `postgres.<project-ref>`). Das ist `DATABASE_ADMIN_URL`; sie wird nur für Migrationen und die Einrichtung gebraucht, nie vom Server.
3. Falls Supabase ein eigenes CA-Zertifikat verlangt: unter „Database Settings → SSL Configuration“ herunterladen und als `DATABASE_CA_CERT` bereitstellen.
4. `DATABASE_ADMIN_URL=… npm run db:setup -- <gcp-projekt-id>`: wendet die Migrationen an, gibt `arnold_app` ein neues Zufallspasswort, legt die Server-Verbindung als `arnold-database-url` in Secret Manager ab und erlaubt nur dem Dienstkonto `arnold-runtime`, sie zu lesen. Das Passwort wird nirgends ausgegeben.

Neue Migrationen: Datei `db/migrations/NNN_name.sql`, `EXPECTED_SCHEMA_VERSION` in `src/server/db/database.ts` erhöhen, `npm run db:migrate` (liest `DATABASE_ADMIN_URL`). Der Server startet nur auf genau dem erwarteten Stand.

Lokal ohne Supabase: `npm test` startet für die Tests eine echte Postgres-Instanz aus dem Paket `embedded-postgres` (kein Docker nötig) und wendet dieselben Migrationen an.

## Hosting auf Google Cloud Run

```bash
npm run deploy:cloud-run -- <projekt-id> <authkit-domain>
```

Das Skript (`scripts/deploy-cloud-run.sh`) baut genau den committeten, gepushten und CI-grünen Stand, veröffentlicht den Dienst `arnold` in `europe-west1` mit Profil `arnold_database` (Standard; `ARNOLD_PROFILE=fixture` für synthetische Daten) und prüft `/health`, das Protected-Resource-Dokument und die 401 ohne Token. Ohne Login-Anbieter verweigert es den Start. Connector-Adresse: `https://arnold-<projektnummer>.europe-west1.run.app/mcp`, Authentifizierung OAuth.

Einmalig im WorkOS-Dashboard:

- **Connect → Configuration:** „Client ID Metadata Document“ und „Dynamic Client Registration“ einschalten (ChatGPT registriert sich selbst).
- **Resource Indicator:** `https://arnold-<projektnummer>.europe-west1.run.app/mcp` anlegen und als Standard setzen.
- **JWT-Template:** `{"urn:arnold:scopes": "arnold.read arnold.write arnold.plan arnold.account"}`. AuthKit gibt dynamisch registrierten Clients nur seine eigenen Scopes; Arnolds Scopes kommen deshalb aus diesem Claim (`AUTH_SCOPE_CLAIM`).

Betrieb, Rollback und Alarme: `docs/BETRIEB.md`.

## Grenzen

- Höchstens eine Server-Instanz (`--max-instances 1`): Bestätigungstoken, Aufruf-Grenzen und Fixture-Sandboxes liegen im Arbeitsspeicher. Die Daten selbst sind mehrinstanzfähig.
- Kein Export der Trainingsdaten für Nutzer.
- Die Schalter für Erinnerungen in den Einstellungen sind „bald verfügbar“ und speichern nichts.
- Garmin-Tageswerte gibt es nur für ein Konto. Oberfläche nur auf Deutsch.
- Nicht nachgewiesen: Lasttest, Wiederherstellung aus einem Supabase-Backup, manuelle Prüfung der Barrierefreiheit.
