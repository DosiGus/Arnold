# Arnolds Daten lesen

Stand 1.3 (November 2026). Alle Zahlen kommen aus der Arnold-Auswertung auf dem Server. Du rechnest nichts nach und ergänzt nichts.

## Grundregeln

- `null`, `status: "not_available"` oder ein leeres Feld heißt **unbekannt**, nie 0. Begründungen stehen in `note`, `reasons` oder `data_quality.notes`.
- `data_quality.analyzable: false`: Es gibt noch zu wenig auswertbare Daten. Dann keine Aussage zum Fortschritt, sondern sagen, was fehlt (meist einfach weitere Trainings).
- Lasten sind nur innerhalb derselben Ausführungsart und Lastangabe vergleichbar. Bei Kurzhanteln ist das Gewicht meist pro Hantel angegeben (`load_basis: "per_implement"`).
- Kalenderdaten sind lokale Daten des Nutzers.

## `get_arnold_dashboard`

| Feld                      | Bedeutung                                                                                                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `home.next_session`       | Die nächste Einheit laut Plan. Liegt `date` vor heute, ist sie verpasst: zum Nachholen anbieten; `following` nennt die danach. `after_adjustment`: erst nach einer Anpassung auf Zeit, heute nicht starten |
| `home.open_trainings`     | Begonnene, nicht beendete Trainings: weiterführen oder beenden, kein zweites eintragen                                                                                                                     |
| `home.streak`             | Wochenziel (`weekly_goal` = Trainingstage des Plans), aktuelle und längste Serie in Wochen, Trainingstage der letzten Wochen                                                                               |
| `home.strength_change`    | Durchschnittliche Kraftveränderung in Prozent seit `since`, über `exercises` Übungen                                                                                                                       |
| `home.muscle_groups`      | Je Muskelgruppe: `sets_per_week` (direkte Arbeitssätze pro Woche, Mittel der letzten 28 Tage, nach der groben Muskelgruppe der Übung), `strength_change_pct`, `records`                                    |
| `home.records`, `records` | Bestleistungen mit Datum                                                                                                                                                                                   |
| `home.run_records`        | Laufrekorde: längster Lauf (`m`), längste Dauer, schnellster Kilometer, beste 5 und 10 km (`s`), je mit Datum; `value: null` heißt noch nicht gemessen, nie 0                                              |
| `home.goals`              | Ziele mit Fortschritt und, wenn berechenbar, `eta_weeks`; Laufziele in `km`, `min` oder `s` (bei `s` ist kleiner besser)                                                                                   |
| `home.latest_body_weight` | Letztes eingetragenes Körpergewicht                                                                                                                                                                        |
| `kpis`                    | Kennzahlen des Zeitraums mit `value`, `status`, `note`                                                                                                                                                     |
| `exercises`               | Übungen des Plans und schon trainierte, mit `exercise_id`, `logged_sets`, `last_trained_on`; jede andere mit `find_exercises`                                                                              |
| `data_quality`            | Ob und wie gut die Daten auswertbar sind                                                                                                                                                                   |

`sets_per_week` zählt nur direkte Sätze nach der Katalog-Muskelgruppe. Mittrainierte Muskeln (Trizeps beim Bankdrücken) fehlen darin. Vergleiche mit dem Volumenrahmen aus `trainingswissenschaft.md` deshalb nur grob.

## `get_arnold_exercise_progress`

- Kennzahlen: `max_load` (größte vergleichbare Last), `estimated_1rm` (geschätztes Maximum nach Epley, eine Schätzung, kein Test), `nominal_volume`, `total_reps`, `mean_reps_per_working_set`.
- `comparisons`: erster gegen letzten Messpunkt je Kennzahl, nur innerhalb derselben Vergleichsklasse.
- `variants`: verschiedene Ausführungen werden getrennt geführt; nicht miteinander vergleichen.
- `empty: true`: im Zeitraum kein auswertbarer Satz.

## `get_arnold_workouts` → Trainings von der Garmin-Uhr

- `from_watch: true`: das Training wurde auf der Garmin-Uhr aufgezeichnet. Es ist ein normales Training; Ändern und Korrigieren funktioniert wie immer.
- `watch` gibt es nur, wenn eine Aufzeichnung vorliegt: `duration_s` (Dauer), `rest` (tatsächliche Pausen `actual_s` gegen geplante `planned_s`, nur vollständig gemessene Pausen).
- `watch.health` nur mit Einwilligung des Nutzers, sonst `null`: `heart_rate` (`average_bpm`, `max_bpm`), `calories_kcal`, `before` und `after` (`body_battery`, `stress`, `resting_hr`), `differences` (nachher minus vorher).
- Body Battery und Stress sind Schätzungen der Uhr, keine Messung von Gesundheit. Für Krafttraining gibt es keine Pulszonen. Für Läufe gelten die Zonen aus `get_run_profile` (Abschnitt „Läufe“).

## `get_next_workout` → `progression`

| `decision`    | Bedeutung                                                                                                         | typischer `reason`            |
| ------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `increase`    | Eine Gewichtsstufe mehr, zurück an die Untergrenze                                                                | `all_sets_at_top`             |
| `more_reps`   | Gleiches Gewicht, eine Wiederholung mehr pro Satz                                                                 | `building_reps`               |
| `top_reached` | Obergrenze erreicht, das Gewicht bleibt: Körpergewicht, oder die nächste Stufe wäre am Limit ein zu großer Sprung | `all_sets_at_top`             |
| `reduce`      | Etwa 10 % leichter, an der Untergrenze neu aufbauen                                                               | `missed_range` oder `stalled` |

- `change_kg`: Gewichtsänderung pro Satz gegenüber dem letzten Mal.
- `last_sets`, `last_date`: worauf die Empfehlung beruht.
- `stalled_sessions`: Einheiten in Folge ohne Fortschritt beim gleichen Gewicht. Ab 3 senkt Arnold das Gewicht; ab 2, wenn beide Einheiten am Limit waren.
- `effort`: wie sich das letzte Mal gegen das Ziel anfühlte, aus der Antwort auf „Wie viele wären noch gegangen?“. `easy` (deutlich leichter als geplant): größerer Schritt, also zwei Gewichtsstufen oder zwei Wiederholungen mehr pro Satz, und kein „leichter“ wegen Stillstand. `limit` (nichts mehr drin, obwohl der Plan Reserve vorsieht): kleinerer Schritt, nur ein Satz bekommt eine Wiederholung mehr. `on_target`: die normale Regel. `null`: nicht beantwortet; Arnold nimmt dann nichts an.
- `target_rir`: die Wiederholungen in Reserve, auf die die Übung im Plan zielt (ohne Angabe 2).
- Ohne Wiederholungsbereich, ohne Verlauf oder bei unbekanntem Gewicht gibt es keine Empfehlung; dann gelten die Werte vom letzten Mal.
- Steht dieselbe Übung an zwei Tagen mit verschiedenen Wiederholungsbereichen im Plan (schwer und leicht), hat jeder Tag seinen eigenen Verlauf und sein eigenes Gewicht.
- Hat der Nutzer das Gewicht oder die Haltezeit im Plan geändert, gilt der neue Wert beim nächsten Training, ohne `progression`. Danach steigert Arnold wieder von dort aus.
- `lighter: true` an der Übung: Es läuft eine leichtere Woche. Dann gibt es keine `progression`; Arnold nimmt das Gewicht vom letzten normalen Training, Wiederholungen an der Untergrenze und die wenigeren Sätze dieser Woche.
- `warmup`: Aufwärmsätze vor dem ersten Arbeitssatz (`reps`, `load_kg`), von Arnold gerechnet, nur für die Übung, um die die Einheit gebaut ist. Sie werden nicht gespeichert und zählen nicht als Training. Fehlt das Feld, gibt es keine (Körpergewicht, unbekanntes Gewicht, Nebenübung).
- `set_scheme: "top_backoff"`: Der erste Satz ist der schwere, die Sätze danach sind etwa 10 % leichter. Deshalb stehen in `sets` zwei Gewichte; das ist kein Fehler. Die gemeldete Anstrengung gilt dem ersten Satz.
- Die Zahl der Sätze im Vorschlag folgt dem Plan (`target_sets`), auch wenn beim letzten Mal mehr oder weniger gemacht wurden.

So erklären: „Letztes Mal hast du alle Sätze mit 10 Wiederholungen geschafft, also oben im Bereich. Deshalb geht Arnold 2,5 kg hoch und startet wieder bei 8.“ Mit Anstrengung: „Du hast gesagt, dass noch drei oder mehr gegangen wären. Deshalb geht Arnold diesmal gleich 5 kg hoch.“

## Übungen: was sie sind

Jede Übung (in `exercises` von `get_next_workout` und `get_plan_editor_context` und in den Treffern von `find_exercises`) kann tragen: `kind` (`strength` Kraft, `power` schnelle Lifts, `plyometric` Sprünge und Würfe), `mechanic` (`compound` oder `isolation`), `level`, `primary_muscles` und `secondary_muscles`. Fehlen die Felder, ist es eine eigene Übung des Nutzers, die nicht eingeordnet wurde; dann zählt Arnold ihre Sätze nicht zum Wochenvolumen.

- Sprünge und Würfe (`plyometric`) steigert Arnold nicht: Der Vorschlag bleibt bei den Werten vom letzten Mal, ohne `progression`. Das ist gewollt, dort zählt die Qualität.
- Mittrainierte Muskeln zählt die Planprüfung mit halben Sätzen. `home.muscle_groups.sets_per_week` zählt weiterhin nur direkte Sätze.

## `get_next_workout` → `advice`

Arnolds Hinweis zum Kraftplan als Ganzem. `null` oder fehlend: nichts zu beurteilen (kein aktiver Plan, noch kein Training, oder das letzte Training liegt mehr als zwei Wochen zurück).

| Feld                      | Bedeutung                                                                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `as_of`                   | Der letzte Trainingstag, von dem aus Arnold rechnet                                                                                                                    |
| `lighter_week.suggested`  | `true`: eine leichtere Woche anbieten                                                                                                                                  |
| `lighter_week.judged`     | Übungen des Plans, die in den letzten drei Wochen trainiert wurden und eine Empfehlung haben                                                                           |
| `lighter_week.strained`   | Davon: Arnold nimmt Gewicht herunter, oder das letzte Mal war am Limit und ohne Fortschritt                                                                            |
| `lighter_week.blocked_by` | Warum trotz vieler angestrengter Übungen nichts angeboten wird: `lighter_week_open` (eine ist geplant oder läuft), `lighter_week_recent` (vor weniger als vier Wochen) |
| `more_sets[]`             | Übungen, für die ein Satz mehr passt: `exercise_name`, `target_sets` → `suggested_sets`, `weekly_sets` (direkte Wochensätze der Muskelgruppe im Plan)                  |

- Eine leichtere Woche wird angeboten, wenn mindestens drei Übungen beurteilbar sind und mindestens die Hälfte davon (mindestens zwei) angestrengt ist.
- Ein Satz mehr wird angeboten, wenn eine Übung wegen Stillstand leichter werden soll, das letzte Mal nicht am Limit war und die Muskelgruppe unter 10 direkten Wochensätzen liegt. Nie gleichzeitig mit einer leichteren Woche.
- Beides sind Angebote. Nichts davon ändert den Plan, bevor der Nutzer Ja sagt.

So sagen: „In den letzten Trainings hingen vier von sechs Übungen fest oder waren am Limit. Arnold schlägt eine leichtere Woche vor: gleiche Übungen, etwa halb so viele Sätze. Soll ich sie vorbereiten?“

## Prüfliste bei Stillstand

1. **Ist es Stillstand?** Mindestens drei Einheiten der Übung ohne mehr Gewicht oder Wiederholungen, oder drei bis vier Wochen ohne Anstieg bei `max_load` oder `estimated_1rm`. Steigen die Wiederholungen beim gleichen Gewicht, ist das Fortschritt.
2. **Regelmäßigkeit:** Erreicht der Nutzer sein Wochenziel (`home.streak.weeks`)? Lücken sind die häufigste Ursache.
3. **Volumen:** Liegt `sets_per_week` der Muskelgruppe deutlich unter dem Rahmen für seine Erfahrung?
4. **Progression:** Steht schon `reduce` an? Dann ist der Ausweg geplant: leichter, sauber, neu aufbauen. Nennt `advice.more_sets` die Übung, ist ein Satz mehr Arnolds Vorschlag; zeigt `advice.lighter_week.suggested`, betrifft es nicht nur diese Übung.
5. **Gewichtssprünge:** Bei Kurzhanteln oder Maschinen ist die nächste Stufe oft ein großer Sprung. Mehr Wiederholungen vor dem nächsten Sprung sind dann normal.
6. **Erst danach fragen** (höchstens zwei Fragen): Schlaf, Stress, genug essen, Beschwerden.

Mögliche Vorschläge, höchstens zwei:

- Dranbleiben und Arnolds Empfehlung folgen, auch wenn sie leichter ist.
- Regelmäßiger trainieren, bevor etwas am Plan geändert wird.
- Ein Satz mehr für die Übung, wenn `advice.more_sets` sie nennt (Planänderung mit Entwurf und Ja).
- Eine leichtere Woche, wenn `advice.lighter_week.suggested` (Anpassung auf Zeit, gilt erst nach Ja).
- Nach langem Stillstand eine Variante tauschen (z. B. Bankdrücken gegen Bankdrücken mit Kurzhanteln für einige Wochen).

## Läufe

Läufe haben eigene Werkzeuge. Alle Kennzahlen kommen fertig von Arnold; Krafttraining steht in denselben Antworten daneben. `value: null` mit `reason` ist unbekannt, nie 0. Alle Aufrufe mit `timezone`.

- **`get_run_profile`**: Revision, Ziel, Wettkampfdatum, Referenzleistung (gültig oder nicht), Erfahrung, daraus abgeleitet VDOT (Leistungszahl) und Tempozonen, dazu, was noch fehlt. Fehlt etwas, sag das und verweise auf arnold-trainingsplan (dort wird das Profil ergänzt). Nichts davon nachrechnen.
- **`get_run_analysis`** mit `view`: `run` (ein Lauf, `workout_id`), `week` (Woche um `date`, sonst heute) oder `four_weeks`. Liefert Tempo, Kilometerzeiten, Bestzeiten, Zeit in Zonen, Belastung, Wochenumfang, Erfüllung des Plans, Trend und das 7:28-Verhältnis (Belastung der letzten 7 Tage im Verhältnis zu den letzten 28 Tagen; ein Hinweis auf den Verlauf, keine Aussage über Gesundheit).
- **`get_run_week`**: Woche Montag bis Sonntag mit Laufen und Kraft: geplant, erledigt, verpasst, die Laufeinheiten des aktiven Plans mit Stufe und Arnolds nächste Vorschläge (nur Vorschau, nichts gespeichert) und Hinweise (`notes`), etwa harter Lauf am Beintag oder gekürzte Einheit.
- Pulswerte und Zonenzeiten: nur vorhanden, wenn der Nutzer in die Gesundheitsdaten eingewilligt hat und ein Pulsgurt oder die Uhr sie geliefert hat. Sonst `null` mit Grund; dann gibt es sie nicht, und du sprichst nicht von Puls. Nie medizinisch deuten.
- Ein Lauf ist erst ab etwa drei Läufen oder drei Wochen ein Trend. Vorher sagen, dass es noch zu früh ist.
- Nur Gleiches vergleichen: lockere mit lockeren Läufen, gleiche Umgebung (Strecke, Laufband, Bahn).

So erklären: „Diese Woche hast du drei von vier geplanten Läufen gemacht. Der lange Lauf fehlt noch; Arnold hat ihn auf Sonntag gelegt.“
