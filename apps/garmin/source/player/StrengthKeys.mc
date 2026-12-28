import Toybox.Graphics;
import Toybox.Lang;

// The one place that says which key does what while a strength workout runs. There are two actions: "next" (set done,
// end the rest, begin the exercise) and "stop" (leave the workout). The delegate and the hints on the screens both ask
// here, so a hint never names another key than the one that works.
// Before the workout has begun (the preview that was only opened), in lists, in questions and at its end START is
// always the key that goes on and BACK the one that goes back. In between the key test (KeyTest) swaps the two.
module StrengthKeys {

    function nextOnBack(session as TrainingSession) as Boolean {
        return KeyTest.isOn() && !session.isDraft() && !session.isFinished();
    }

    // "START: set done"
    function hint(session as TrainingSession, word as ResourceId) as String {
        return (nextOnBack(session) ? "BACK: " : "START: ") + TrainingText.text(word);
    }

    // The arc at the key that is due and, at the bottom, what it does.
    function mark(face as InstrumentFace, session as TrainingSession, word as ResourceId) as Void {
        face.startMark = !nextOnBack(session);
        face.backMark = !face.startMark;
        face.bottom = hint(session, word);
        face.bottomColor = Graphics.COLOR_WHITE;
    }
}
