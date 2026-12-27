/**
 * How an exercise is done, in two or three short lines, shown under its
 * animation. They say what the animation shows; a change to one is a change
 * to the other. Exercises without an entry show the animation alone.
 */
export const EXERCISE_CUES: Readonly<Record<string, readonly string[]>> = {
  "bodyweight-single-leg-deadlift": [
    "Standbein leicht gebeugt, Gewicht auf dem ganzen Fuß",
    "Hüfte nach hinten schieben, Rücken und hinteres Bein bilden eine Linie",
    "Becken bleibt gerade, nicht zur Seite aufdrehen",
  ],
  "chest-press-machine": [
    "Sitz so einstellen, dass die Griffe auf Höhe der mittleren Brust sind",
    "Schulterblätter und Rücken bleiben am Polster",
    "Ruhig drücken, langsam zurück, die Gewichte nicht absetzen",
  ],
  "dumbbell-curl": [
    "Aufrecht stehen, Oberarme bleiben am Körper",
    "Handflächen nach vorn, nur die Unterarme bewegen sich",
    "Langsam ablassen, bis die Arme fast gestreckt sind",
  ],
  "dumbbell-triceps-extension": [
    "Oberarme bleiben neben dem Kopf und bewegen sich nicht",
    "Hantel hinter dem Kopf tief ablassen",
    "Nach oben strecken, ohne ins Hohlkreuz zu gehen",
  ],
  "leg-curl": [
    "Knie knapp hinter der Polsterkante, Rolle über der Ferse",
    "Fersen Richtung Po ziehen, die Hüfte bleibt auf der Bank",
    "Langsam zurück, bis die Beine fast gestreckt sind",
  ],
  "overhead-press": [
    "Stange auf Höhe des Schlüsselbeins, Bauch und Po anspannen",
    "Dicht am Gesicht vorbei nach oben drücken",
    "Oben steht die Stange über der Fußmitte",
  ],
  "rear-delt-raise": [
    "Oberkörper weit nach vorn, Rücken gerade",
    "Arme mit leicht gebeugten Ellbogen zur Seite heben",
    "Leichtes Gewicht, kein Schwung",
  ],
  "side-plank": [
    "Ellbogen unter der Schulter",
    "Kopf, Hüfte und Füße bilden eine Linie",
    "Hüfte oben halten und ruhig weiteratmen",
  ],
  "single-leg-calf-raise": [
    "Fußballen auf der Stufe, mit der Hand nur ausbalancieren",
    "So hoch wie möglich auf den Ballen",
    "Langsam absenken, bis die Ferse unter der Stufe ist",
  ],
  "single-leg-dumbbell-calf-raise": [
    "Hantel auf der Seite des Standbeins, andere Hand hält das Gleichgewicht",
    "So hoch wie möglich auf den Ballen",
    "Langsam absenken, bis die Ferse unter der Stufe ist",
  ],
  "standing-calf-raise-machine": [
    "Fußballen auf der Stufe, Knie fast gestreckt",
    "So hoch wie möglich auf die Ballen",
    "Langsam absenken, bis du die Dehnung in der Wade spürst",
  ],
  "tibialis-raise": [
    "Rücken an die Wand, Füße etwa eine Fußlänge davor",
    "Knie fast gestreckt, Fußspitzen zum Schienbein ziehen",
    "Langsam ablassen",
  ],
};
