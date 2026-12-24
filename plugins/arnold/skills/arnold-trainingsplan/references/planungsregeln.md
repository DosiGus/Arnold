# Planungsregeln für Arnold-Pläne

Stand 1.6 (Dezember 2026). Die Zahlen sind Produktentscheidungen von Arnold, abgeleitet aus der Evidenz in `trainingswissenschaft.md`: Startwerte für einen guten Plan, keine wissenschaftlich festgelegten Pflichtwerte. Wünsche des Nutzers gehen vor. Startgewichte, Cardio-Minuten, Wochentage und Reihenfolge der Krafteinheiten sowie Aufwärmsätze setzt der Server; plane sie nicht. Bei festen Wochentagen (`training_days`) legt er die Einheiten so, dass zwischen zwei Einheiten derselben Muskelgruppe möglichst ein Tag liegt.

## 0. Zwei Wege: wer entscheidet was

Plant der Server die Woche (in der Einrichtung `build_onboarding_plan`, danach `get_plan_editor_context` mit Plätzen in `slots`), gilt:

- **Arnold legt fest:** Aufteilung, Wochentage, Plätze je Einheit, Pausen, Zeitbudget, Läufe und Cardio samt harter Läufe und Abständen, Volumenrahmen, Beintage und Startgewichte. Diese Zahlen stehen jetzt im Code (Regeln F3, F8, F19, F44, F52, F63, F64, K-C); du wiederholst sie nicht als Regel, du erklärst sie höchstens („Arnold hat das so gerechnet“) und nennst Zahlen nur aus dem Brief oder aus einem Befund.
- **Arnold schlägt vor, du darfst anpassen:** Sätze und Wiederholungen je Platz, innerhalb von `sets_range` und guter Spannen (Grundübungen 5–12, Ergänzung 8–20); Plätze mit `sets` 0 sind freiwillige Zusatzübungen, wenn die Zeit reicht.
- **Du wählst** (nur bei einem neuen Plan nach der Einrichtung, Ablauf C; in der Einrichtung wählt Arnold selbst): je Platz die Übung (`picks`), mit Blick auf Lieblingsübungen, gemiedene Übungen, zu schonende Bereiche, Geräte im Studio, Abwechslung und Ersetzbarkeit (Abschnitte 2, 6, 7, 8). Gewählt wird aus den `candidates` des Platzes, der erste Kandidat ist Arnolds Wahl; eine Übung außerhalb der Kandidaten geht nur, wenn sie das Muster des Platzes hat.
- **Der Nutzer bestimmt** Tage insgesamt, Krafttage, Läufe und Schwerpunkt; Arnold hält sie genau ein und gibt höchstens einen Hinweis. Fest bleibt nur mindestens ein Ruhetag pro Woche.
- **Der Nutzer entscheidet** über Abweichungen: `overrides` nur mit seinen eigenen Worten (SKILL.md, Ablauf A Punkt 6 und C).

Baust du Einheiten selbst (Ablauf C ohne Plätze in `slots`), gelten die Abschnitte 1 bis 5 unten. Die Abschnitte 2, 4a, 4b und 6 bis 9 gelten immer.

## 1. Aufteilung nach Trainingstagen (ohne Wochengerüst)

„Tage“ meint Krafteinheiten (`availability.strength_sessions_per_week`). `split.fitting` im Brief nennt passende Aufteilungen, `split.preference` den Wunsch; `auto` heißt: nach dieser Tabelle.

| Tage | Standard                                                | Alternative                   |
| ---- | ------------------------------------------------------- | ----------------------------- |
| 1    | Ganzkörper                                              | –                             |
| 2    | Ganzkörper (zwei verschiedene Tage)                     | Oberkörper / Unterkörper      |
| 3    | Ganzkörper mit drei Schwerpunkten                       | Push / Pull / Beine           |
| 4    | Oberkörper / Unterkörper, je zweimal                    | Ganzkörper ×4 bei wenig Zeit  |
| 5    | Oberkörper / Unterkörper + Push / Pull / Beine          | Push / Pull / Beine + OK / UK |
| 6    | Push / Pull / Beine, je zweimal mit anderem Schwerpunkt | Oberkörper / Unterkörper ×3   |

Ein Muskelgruppen-Split (jede Gruppe nur einmal pro Woche) nur auf ausdrücklichen Wunsch. Die Einheiten in `sessions` so ordnen, dass zwei Einheiten derselben Muskelgruppe nicht direkt aufeinander folgen (z. B. Oberkörper, Unterkörper, Oberkörper, Unterkörper).

## 2. Bewegungsmuster und Katalog

Jede Woche deckt diese Muster ab. Gewählt wird nur aus dem `exercise_catalog` des Briefs; er enthält nur Übungen, die mit Ort und Geräten machbar sind, ohne gemiedene. Einträge ohne `kind` sind Kraftübungen. Die Namen hier sind Beispiele aus Arnolds Katalog (rund 180 Übungen).

| Muster                   | Beispiele                                                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kniebeuge-Muster         | Kniebeugen, Beinpresse, Goblet Squat, Ausfallschritte mit Kurzhanteln                                                                                |
| Hüftstreckung            | Rumänisches Kreuzheben, Kreuzheben, Hip Thrust, Glute Bridge                                                                                         |
| Drücken waagrecht        | Bankdrücken, Bankdrücken mit Kurzhanteln, Brustpresse, Liegestütze                                                                                   |
| Drücken schräg/senkrecht | Schrägbankdrücken mit Kurzhanteln, Schulterdrücken mit Langhantel oder Kurzhanteln                                                                   |
| Ziehen senkrecht         | Latzug, Klimmzüge                                                                                                                                    |
| Ziehen waagrecht         | Rudern am Kabel, Rudern einarmig mit Kurzhantel, Rudern mit Langhantel, Rudern mit Band, Inverted Rows                                               |
| Ergänzung                | Seitheben, Face Pulls, Bizepscurls mit Kurzhanteln, Trizepsdrücken am Kabel, Dips, Beinbeuger, Beinstrecker, Wadenheben, Crunches, Beinheben hängend |

Wähle nach den Feldern, nicht nach dem Namen: `primary_muscle` (grobe Gruppe: Brust, Rücken, Schultern, Arme, Beine, Po, Bauch; danach zählt das Wochenvolumen), `primary_muscles` (wofür die Übung gemacht wird, z. B. `quads`, `glutes`), `secondary_muscles` (deutlich mittrainiert, zählen halb), `mechanic` (`compound` Grundübung über mehrere Gelenke oder `isolation`), `kind` (`strength`, `power` schnelle Lifts mit Gewicht, `plyometric` Sprünge und Würfe), `level` (ab welchem Niveau: `beginner`, `intermediate`, `advanced`).

- Fein planen: Bizeps und Trizeps, vordere Oberschenkel und Beinbeuger/Po; `primary_muscles` zeigt, was eine Übung wirklich abdeckt.
- Niveau: Anfänger nur `level: beginner`, Fortgeschrittene bis `intermediate`, `advanced` nur für Erfahrene oder auf Wunsch.
- Der große Katalog ist kein Auftrag zu mehr Vielfalt: ein guter Plan hat wenige bewährte Übungen, die sich über Wochen steigern lassen. Ungewöhnliche Varianten nur mit Grund (Gerät fehlt, Bereich schonen, Wunsch).
- Anfänger: leicht erlernbare Varianten (Maschinen, Kurzhanteln, Goblet Squat). Kreuzheben und schwere Kniebeugen mit Langhantel eher ab „Fortgeschritten“ oder auf Wunsch.
- Klimmzüge nur, wenn der Nutzer sie schafft oder es keinen Latzug gibt; sonst Latzug. Kennt Arnold bei einem Anfänger keine Klimmzug-Zahl, nimmt er von sich aus Latzug, unterstützte Klimmzüge oder, wenn beides fehlt, Rudern, auch wenn ein `pick` Klimmzüge nennt. Will der Nutzer sie ausdrücklich, vorher als `preferred_exercise_ids` speichern.
- Übungen außerhalb des Katalogs nur, wenn der Nutzer sie nennt. Im eigenen oder mitgebrachten Plan: als `custom_exercises` mit `primary_muscles` und `kind` (bei Bedarf `secondary_muscles`, `mechanic`), sonst zählt Arnold ihre Sätze nicht. In einem Arnold-Plan: zuerst `create_exercise` mit `primary_muscles` und `movement`, dann die `exercise_id` verwenden; ohne Hauptmuskel lehnt Arnold sie dort ab. Von sich aus wählt Arnold eigene Übungen nie. Für eigene Übungen und Übungen außerhalb der Grundübungen schätzt Arnold kein Startgewicht; der Nutzer trägt es beim ersten Training ein.

## 3. Wochenvolumen (ohne Wochengerüst; sonst rechnet der Planer, Regel F19)

Gezählt werden Arbeitssätze pro Muskelgruppe und Woche: voll für den Hauptmuskel, halb für deutlich mittrainierte (Bankdrücken: Brust 1, Trizeps 0,5; Rudern: Rücken 1, Bizeps 0,5).

| Erfahrung       | Sätze pro Muskelgruppe und Woche | Sätze pro Übung |
| --------------- | -------------------------------- | --------------- |
| Anfänger        | 6–10                             | 2–3             |
| Fortgeschritten | 10–16                            | 3–4             |
| Erfahren        | 12–20                            | 3–5             |

- Rahmen 10–20 Sätze; Anfänger und kleine Muskeln (Waden, Bauch, hintere Schulter) dürfen darunter bzw. am unteren Ende bleiben. Über 20 nur auf Wunsch: mehr bringt weniger dazu und kostet Erholung.
- Schwerpunkte (`focus_muscle_groups`): mindestens 2 Sätze mehr als der Median der übrigen Gruppen, üblich 2–4, oder eine zusätzliche Übung. Der Server prüft das und lehnt Verstöße ab.
- Bei knapper Zeit lieber das untere Ende für alle als das obere für wenige.
- Am Beintag keine Rumpf- oder Schulterübung als Pflicht; Crunches, Seitheben und Ähnliches gehören an andere Tage.

## 4. Sätze, Wiederholungen, Pausen nach Ziel (ohne Wochengerüst; sonst setzt der Planer sie je Platz)

| Ziel (`goal.primary`) | Grundübungen                              | Ergänzung / Isolation | Pause               |
| --------------------- | ----------------------------------------- | --------------------- | ------------------- |
| `muscle_gain`         | 3–4 × 6–10                                | 2–3 × 10–15           | 120–180 s / 60–90 s |
| `strength`            | Hauptübung 3–5 × 4–6, früh in der Einheit | 3 × 6–10              | 180 s / 90–120 s    |
| `fat_loss`            | 3 × 8–12                                  | 2–3 × 12–15           | 90–120 s / 60 s     |
| `general_fitness`     | 2–3 × 8–12                                | 2 × 12–15             | 90–120 s / 60 s     |

- Anfänger: 2–3 Sätze, eher 8–12 Wiederholungen, auch bei `strength` (Hauptübung dann 6–8).
- Kraftziel: die Hauptübungen (Kniebeugen, Bankdrücken, Kreuzheben, Schulterdrücken) mindestens zweimal pro Woche.
- Nebenziele (`goal.secondary`) berücksichtigen, dem Hauptziel untergeordnet.
- Immer `rep_min` und `rep_max`, Breite 2–5 (z. B. 4–6, 6–10, 8–12, 12–15). Arnolds doppelte Progression braucht diesen Raum: erst Wiederholungen aufbauen, bei allen Sätzen an der Obergrenze eine Gewichtsstufe mehr. Breiter als 10 meldet der Server als Empfehlung.
- Körpergewichtsübungen (Liegestütze, Klimmzüge, Dips) steigen nur über Wiederholungen: Bereich mit Luft nach oben (z. B. 6–12).
- `rest_seconds` immer nach der Tabelle; die Garmin-Uhr zählt genau diese Pause nach jedem Satz herunter; fehlt sie, nimmt sie pauschal 120 s.

## 4a. Rolle und Anstrengung

Jede Übung bekommt eine Rolle und ein Anstrengungsziel (`target_rir`: wie viele Wiederholungen am Ende jedes Arbeitssatzes noch möglich sein sollen). Das sind Faustregeln und Produktentscheidungen, keine Studienwerte; Arnold steuert damit die Steigerung (`trainingswissenschaft.md`, Abschnitt 4).

| Rolle (`exercise_role`) | Was                                                            | `target_rir` |
| ----------------------- | -------------------------------------------------------------- | ------------ |
| `main`                  | Die Grundübung, um die die Einheit gebaut ist; steht am Anfang | 2            |
| `secondary`             | Weitere Grundübungen und schwere Mehrgelenksübungen            | 2            |
| `accessory`             | Isolations- und Ergänzungsübungen am Ende                      | 1            |

- Pro Einheit eine Hauptübung, höchstens zwei, an erster (und zweiter) Stelle.
- Anfänger überall 2 bis 3: Technik geht vor Anstrengung. Kraftziel: Hauptübungen 2 bis 3 (schwere Sätze sauber), der Rest wie in der Tabelle. Zu schonende Bereiche: belastende Übungen mindestens 2. `target_rir: 0` nur auf ausdrücklichen Wunsch und nie für Hauptübungen.
- Übernommener eigener Plan (Ablauf B): Rolle und `target_rir` nur, wenn der Nutzer sie nennt; sonst rechnet Arnold mit 2.

**`set_scheme: "top_backoff"`** (schwerer erster Satz, danach etwa 10 % leichter) nur, wenn alles zutrifft: Ziel `strength`, kein Anfänger, Hauptübung mit Gewicht (nicht Körpergewicht), 3 bis 4 Sätze à 4–6. Sonst weglassen: Dann haben alle Sätze dasselbe Gewicht, und das ist für Muskelaufbau, Fitness und Anfänger der richtige Aufbau. Höchstens eine Übung pro Einheit. Die beiden Gewichte nie selbst ausrechnen; Arnold baut sie aus dem Startgewicht bzw. dem letzten Training.

## 4b. Schnellkraft und Sprünge

`kind: "power"` (z. B. Power Clean, Kettlebell Swings, Push Press) und `kind: "plyometric"` (z. B. Box Jumps, Standweitsprung, Medizinball-Würfe). Faustregeln aus der Trainingspraxis und Produktentscheidungen, keine Studienwerte:

- Nur mit Anlass (Wunsch, Sport, explosiver werden); nicht von dir aus bei Muskelaufbau, Abnehmen oder Fitness.
- Nicht für Anfänger und nicht bei zu schonenden Knien, Sprunggelenken, Hüfte oder unterem Rücken. Im Zweifel weglassen und anbieten.
- Am Anfang der Einheit vor der Hauptübung, solange der Nutzer frisch ist; höchstens ein bis zwei. Wenige saubere Wiederholungen: Sprünge und Würfe 2–4 × 3–6, schnelle Lifts 3–5 × 2–5, Pause 90–180 s. Nie bis zur Ermüdung: `target_rir` 3, `exercise_role: "secondary"`, kein `set_scheme`.
- Sprünge und Würfe steigert Arnold nicht und zählt sie nicht zum Volumen; sie brauchen aber Zeit. Schnelle Lifts mit Gewicht steigert er wie Kraftübungen, deshalb den Bereich eng wählen (z. B. 3–5). `level: advanced` (z. B. Power Snatch) nur, wenn der Nutzer sie kann.

## 5. Zeitbudget (ohne Wochengerüst; sonst rechnet der Planer, Regel F63)

Mit Wochengerüst gilt: Der Planer baut jede Einheit auf das Budget (Aufwärmen, Umbau, Pausen und Cardio eingerechnet). Liegt eine Einheit mehr als 20 % darüber, meldet die Prüfung einen Hinweis; über 35 % lehnt Arnold sie ab (Leitplanke Zeit). Bei Einheiten bis 30 Minuten sind bis 40 % möglich (`session_time_tight`); sag dem Nutzer, dass es dann knapp wird. Kürze nie selbst: Wähle eine andere Übung oder lass Arnold die Einheit neu rechnen.

Ohne Wochengerüst:

Jede einzelne Einheit muss in `availability.session_minutes` passen, inklusive Cardio nach der Einheit (`cardio_finisher_min`); der Server prüft das. Rechnung: 8 Minuten Aufwärmen und Umbau, je Satz einer Grundübung 3 Minuten, je Isolationssatz 2 Minuten. Zähle jede Einheit einzeln nach (nicht im Durchschnitt) und kürze, bis sie passt. Bei Abweichung gilt `suggested_exercises_per_session` aus dem Brief.

| Minuten | Arbeitssätze pro Einheit (ca.) | Übungen |
| ------- | ------------------------------ | ------- |
| 30      | 9–11                           | 2–3     |
| 45      | 14–16                          | 3–5     |
| 60      | 19–22                          | 5–7     |
| 75      | 24–27                          | 7–9     |
| 90      | 28–32                          | 8–10    |

Übungen mit langem Aufbau (Kreuzheben, schwere Kniebeugen mit Aufwärmsätzen) nicht in Einheiten unter 40 Minuten, außer als einzige Grundübung. Läufe: Zahl und Tage nach dem Brief (SKILL.md, Punkt 12), nie mehr Trainingstage als insgesamt angegeben; Läufe nach dem Krafttraining am selben Tag (`combine`) nur locker (`base`, `recovery`, `run_walk`); harte Läufe nicht am Tag nach einem schweren Beintag.

## 6. Alltag und Studio

Der Plan soll um 18 Uhr im vollen Studio funktionieren.

- Stoßzeit-Stationen gibt es meist nur wenige, dort wird gewartet: Langhantel-Bank, Rack (Kniebeugen, Schulterdrücken mit Langhantel; Hip Thrust mit Langhantel braucht Bank und Platz), Beinpresse, Latzug, Brustpresse; der Kabelzug ist begehrt, hat aber meist mehrere Plätze. Höchstens zwei pro Einheit, den Rest mit Kurzhanteln, Kabel oder Körpergewicht (davon gibt es mehr Plätze).
- Nicht dieselbe Stoßzeit-Station in jeder Einheit, wenn es eine Alternative gibt (einmal Bankdrücken, einmal Bankdrücken mit Kurzhanteln).
- Übungen einer Einheit in einem Bereich bündeln (Kurzhanteln + Bank, oder Kabel + Maschinen); eine Bank und ein Paar Kurzhanteln tragen oft drei Übungen hintereinander.
- Ersetzbar wählen: für jede Geräteübung eine Ausweichübung derselben Muskelgruppe im Katalog, damit sich im Chat schnell tauschen lässt.
- Zuhause und draußen: keine Wartezeiten, aber begrenzte Gewichte, Varianten mit Luft nach oben (einbeinig, Band, mehr Wiederholungen).

## 7. Dranbleiben und Spaß

- Lieblingsübungen (`preferred_exercises`) einplanen, wenn sie fachlich passen.
- Jede Einheit hat einen klaren Schwerpunkt, den der Name ausdrückt; das gibt jedem Training einen Zweck.
- Abwechslung über Varianten zwischen den Tagen (Bankdrücken am einen, Schrägbankdrücken mit Kurzhanteln am anderen), nicht über ständig neue Übungen. Der Plan bleibt mehrere Wochen gleich, damit Arnold Fortschritt messen und steigern kann.
- Ist Zeit übrig: am Ende eine kurze Übung mit schnellem Erfolgserlebnis (Seitheben, Bizepscurls mit Kurzhanteln, Wadenheben, Crunches).
- Lieber eine Einheit, die sicher in die Zeit passt, als eine perfekte, die regelmäßig abgebrochen wird.

## 8. Zu schonende Bereiche

`person.protect_areas` ist eine Vorliebe, keine Diagnose; keine medizinischen Aussagen dazu.

| Bereich        | zurückhaltend einsetzen                                  | eher wählen                                                             |
| -------------- | -------------------------------------------------------- | ----------------------------------------------------------------------- |
| Knie           | schwere Kniebeugen, Ausfallschritte, Beinstrecker        | Beinpresse, Goblet Squat, Hip Thrust, Beinbeuger                        |
| Unterer Rücken | Kreuzheben, Rudern mit Langhantel, schwere Kniebeugen    | Rudern am Kabel, Rudern einarmig mit Kurzhantel, Beinpresse, Hip Thrust |
| Schulter       | Schulterdrücken mit Langhantel, Dips, Bankdrücken schwer | Bankdrücken mit Kurzhanteln, Face Pulls, Seitheben leicht, Brustpresse  |
| Ellbogen       | Dips, Trizepsdrücken am Kabel schwer                     | moderate Gewichte, höhere Wiederholungen                                |
| Handgelenk     | Liegestütze, Drücken mit Langhantel                      | Maschinen, Kurzhanteln                                                  |
| Nacken         | Kreuzheben, Schulterdrücken schwer                       | Maschinen, Kabelübungen                                                 |
| Hüfte          | tiefe Kniebeugen, Ausfallschritte                        | Beinpresse, Beinbeuger, Glute Bridge                                    |

Nennt der Nutzer aktuelle Schmerzen: den Bereich nicht normal weiterplanen, schonende Varianten wählen und in einem Satz empfehlen, die Beschwerden fachlich abklären zu lassen.

## 9. Namen

Regeln: SKILL.md, Abschnitt „Namen“ (Planname z. B. „Fit bleiben · 2 Tage“). Muster je Aufteilung:

| Aufteilung                  | Anfänger und allgemein                                         | Fortgeschritten und erfahren                                                                                            |
| --------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Ganzkörper 2–3 Tage         | Beinfokus, Rückenfokus, Brustfokus                             | Kniebeuge & Drücken, Kreuzheben & Ziehen, Bankdrücken & Beine                                                           |
| Oberkörper / Unterkörper ×2 | Oberkörper, Beine & Po                                         | –                                                                                                                       |
| Oberkörper / Unterkörper ×4 | Oberkörper schwer, Beine schwer, Oberkörper locker, Beine & Po | Bankdrücken & Rücken, Kniebeuge & Beine, Schultern & Arme, Kreuzheben & Po                                              |
| Push / Pull / Beine         | Brust & Schultern, Rücken & Bizeps, Beine & Po                 | Push, Pull, Beine                                                                                                       |
| Push / Pull / Beine ×2      | –                                                              | Bankdrücken & Trizeps, Klimmzüge & Bizeps, Kniebeuge & Beine, Schulterdrücken & Brust, Rudern & Rücken, Kreuzheben & Po |

## 10. Beispiele

Nur zur Orientierung; jeder Plan entsteht aus dem Brief.

**Anfänger, Muskelaufbau, 3 Tage à 45 Minuten, Studio** – „Muskelaufbau · 3 Tage“; je Einheit höchstens zwei Stoßzeit-Stationen und 13 Arbeitssätze, jede Muskelgruppe mindestens zweimal pro Woche:

- Beinfokus: Beinpresse 3 × 10–12, Bankdrücken mit Kurzhanteln 3 × 8–12, Latzug 3 × 10–12, Beinbeuger 2 × 12–15, Seitheben 2 × 12–15
- Rückenfokus: Goblet Squat 3 × 10–12, Rudern am Kabel 3 × 10–12, Schulterdrücken mit Kurzhanteln 3 × 8–12, Rumänisches Kreuzheben 2 × 10–12, Bizepscurls mit Kurzhanteln 2 × 10–15
- Brustfokus: Bankdrücken 3 × 8–12, Rudern einarmig mit Kurzhantel 3 × 10–12, Ausfallschritte 3 × 10–12, Trizepsdrücken am Kabel 2 × 12–15, Crunches 2 × 12–15

**Fortgeschritten, Muskelaufbau, 4 Tage à 60 Minuten, Studio** – „Muskelaufbau · 4 Tage“:

- Bankdrücken & Rücken: Bankdrücken 4 × 6–10, Rudern am Kabel 4 × 8–12, Schrägbankdrücken mit Kurzhanteln 3 × 8–12, Rudern einarmig mit Kurzhantel 3 × 8–12, Trizepsdrücken am Kabel 3 × 10–15
- Kniebeuge & Beine: Kniebeugen 4 × 6–10, Rumänisches Kreuzheben 3 × 8–10, Ausfallschritte 3 × 8–12, Beinbeuger 3 × 10–15, Wadenheben 3 × 10–15
- Schultern & Arme: Schulterdrücken mit Kurzhanteln 4 × 8–12, Latzug 4 × 8–12, Bankdrücken mit Kurzhanteln 3 × 8–12, Seitheben 3 × 12–15, Bizepscurls mit Kurzhanteln 3 × 10–15
- Kreuzheben & Po: Kreuzheben 3 × 5–8, Beinpresse 3 × 10–12, Hip Thrust 3 × 8–12, Beinstrecker 3 × 12–15, Beinheben hängend 3 × 10–15

**Zuhause mit Kurzhanteln und Bank, 2 Tage à 45 Minuten** – „Fit bleiben · 2 Tage“:

- Beinfokus: Goblet Squat 3 × 10–15, Bankdrücken mit Kurzhanteln 3 × 8–12, Rudern einarmig mit Kurzhantel 3 × 10–12, Ausfallschritte mit Kurzhanteln 2 × 10–12, Seitheben 2 × 12–15
- Rückenfokus: Rudern einarmig mit Kurzhantel 3 × 8–12, Schulterdrücken mit Kurzhanteln 3 × 8–12, Glute Bridge 3 × 12–15, Liegestütze 3 × 6–12, Bizepscurls mit Kurzhanteln 2 × 10–15
