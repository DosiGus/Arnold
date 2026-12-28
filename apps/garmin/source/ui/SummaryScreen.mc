import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// The end of a workout (PRD 4.4): the summary with START to save; then the status
// of the sending; then the server's answer (new records and the suggestion for next time).
// All figures come from the journal and the server; nothing is calculated here beyond counting.
module SummaryScreen {
    const MAX_ANSWER_LINES as Number = 3;

    // The end in the Instrument design (version A, 30.11.2026): the workout with START to save, the same card while it
    // is sent, then "Sent" with the records and one card per exercise for next time (UP and DOWN turn them).
    // Null for the screens that stay text: nothing to save, refused, a question open.
    function face(session as TrainingSession, sender as OutboxSender or Null, page as Number) as InstrumentFace or Null {
        var phase = sender == null ? OutboxSender.PHASE_NONE : (sender as OutboxSender).phaseOf(session.uuid);
        if (phase == OutboxSender.PHASE_SENT) {
            return sentFace(session, (sender as OutboxSender).lastResult, page);
        }
        if (phase == OutboxSender.PHASE_QUEUED || phase == OutboxSender.PHASE_SENDING) {
            // Saved on the watch; sending, or waiting for the phone (no error: it goes out by itself).
            var f = workoutFace(session, TrainingText.text(Rez.Strings.CardSaved));
            var sending = phase == OutboxSender.PHASE_SENDING && !phoneMissing(sender);
            f.bottom = TrainingText.text(sending ? Rez.Strings.SumSending : Rez.Strings.CardWaiting);
            f.bottomColor = Instrument.LABEL;
            return f;
        }
        if (phase != OutboxSender.PHASE_NONE || session.setsDone() == 0) {
            return null;
        }
        var done = workoutFace(session, TrainingText.text(Rez.Strings.TrFinished));
        done.bottom = TrainingText.text(Rez.Strings.SumSave);
        done.bottomColor = Graphics.COLOR_WHITE;
        done.startMark = true;
        return done;
    }

    // How many cards the end has: after the send the records and one card per exercise for next time.
    function pageCount(session as TrainingSession, sender as OutboxSender or Null) as Number {
        if (sender == null || (sender as OutboxSender).phaseOf(session.uuid) != OutboxSender.PHASE_SENT) {
            return 1;
        }
        return 1 + nextOf((sender as OutboxSender).lastResult).size();
    }

    // The name of the workout grey, the state white under it, minutes | sets, a ring of one segment per set.
    function workoutFace(session as TrainingSession, state as String) as InstrumentFace {
        var f = new InstrumentFace();
        f.top = [session.plan.dayName] as Array<String>;
        f.title = state;
        pair(f, session);
        f.ring = InstrumentFace.RING_SEGMENTS;
        f.segments = session.plan.setCount();
        f.done = session.setsDone();
        return f;
    }

    // "52 | 18" over "min" and "sets"; the ring shows how many were planned.
    function pair(f as InstrumentFace, session as TrainingSession) as Void {
        f.left = (session.elapsedSeconds() / 60).toString();
        f.leftUnit = TrainingText.text(Rez.Strings.CardMinutes);
        f.right = session.setsDone().toString();
        f.rightUnit = TrainingText.text(session.setsDone() == 1 ? Rez.Strings.CardSetOne : Rez.Strings.CardSets);   // how many were planned: the ring
    }

    // Page 0: "Push A", "Sent" in green and the record lines of the server (without records: the pair again);
    // page 1 and on: next time for one exercise. The ring is full and green: it is all done.
    function sentFace(session as TrainingSession, result as Dictionary or Null, page as Number) as InstrumentFace {
        var f = new InstrumentFace();
        f.ring = InstrumentFace.RING_SEGMENTS;
        f.segments = session.plan.setCount();
        f.done = f.segments;
        f.ringColor = Instrument.OK;
        var next = nextOf(result);
        f.pages = 1 + next.size();
        f.page = page >= f.pages ? f.pages - 1 : page;
        if (f.page > 0) {
            nextFace(f, session, next[f.page - 1] as Dictionary);
            return f;
        }
        f.top = [session.plan.dayName] as Array<String>;
        f.title = TrainingText.text(Rez.Strings.CardSent);
        f.titleColor = Instrument.OK;
        var records = result == null ? [] as Array : (result as Dictionary)["records"] as Array;
        for (var i = 0; i < records.size() && f.body.size() < MAX_ANSWER_LINES; i++) {
            if (records[i] instanceof String) {
                f.body.add(records[i] as String);
            }
        }
        if (f.body.size() == 0) {
            pair(f, session);
        }
        f.bottom = next.size() > 0 ? Touch.hint(Rez.Strings.CardNextHint, Rez.Strings.CardNextTouch) : TrainingText.text(Rez.Strings.CardDoneHint);
        f.bottomColor = Instrument.LABEL;
        return f;
    }

    // "Next time" grey, the exercise white, the proposal in the middle: "85 kg × 6" when the server's line starts
    // with "Next time", otherwise its whole line.
    function nextFace(f as InstrumentFace, session as TrainingSession, item as Dictionary) as Void {
        var label = TrainingText.text(Rez.Strings.SumNext);
        f.top = [label] as Array<String>;
        f.title = exerciseName(session, item["exercise_id"] as Object or Null);
        var message = item["message"] as String;
        if (message.find(label + " ") == 0) {
            f.center = message.substring(label.length() + 1, message.length()) as String;
        } else {
            f.body.add(message);
        }
    }

    // The proposals of the server's answer that carry a text.
    function nextOf(result as Dictionary or Null) as Array<Dictionary> {
        var out = [] as Array<Dictionary>;
        if (result == null) {
            return out;
        }
        var next = (result as Dictionary)["next"] as Array;
        for (var i = 0; i < next.size(); i++) {
            if (next[i] instanceof Dictionary && (next[i] as Dictionary)["message"] instanceof String) {
                out.add(next[i] as Dictionary);
            }
        }
        return out;
    }

    // The name of an exercise of this workout; null if it is not in the plan.
    function exerciseName(session as TrainingSession, id as Object or Null) as String or Null {
        if (!(id instanceof String)) {
            return null;
        }
        var exercises = session.plan.exercises;
        for (var i = 0; i < exercises.size(); i++) {
            if (exercises[i].exerciseId.equals(id as String)) {
                return exercises[i].name;
            }
        }
        return null;
    }

    // The ends that stay text (face is null): refused, a question open, nothing to save.
    function lines(dc as Dc, session as TrainingSession, sender as OutboxSender or Null) as Array<PairingLine> {
        var phase = sender == null ? OutboxSender.PHASE_NONE : (sender as OutboxSender).phaseOf(session.uuid);
        var gray = Instrument.LABEL;
        var out = [] as Array<PairingLine>;
        if (phase == OutboxSender.PHASE_REJECTED) {
            out.add(new PairingLine(TrainingText.text(Rez.Strings.SumRejected), Graphics.FONT_MEDIUM, Instrument.WARN));
            var reason = (sender as OutboxSender).errorTextOf(session.uuid);
            if (reason != null) {
                out.add(new PairingLine(reason as String, Graphics.FONT_XTINY, gray));
            }
            out.add(new PairingLine(TrainingText.text(Rez.Strings.SumRetryHint), Graphics.FONT_XTINY, Graphics.COLOR_WHITE));
            return out;
        }
        if (phase == OutboxSender.PHASE_ASKING) {
            out.add(new PairingLine(TrainingText.text(Rez.Strings.SumAsking), Graphics.FONT_MEDIUM, Instrument.WARN));
            return out;
        }
        out.add(new PairingLine(TrainingText.text(Rez.Strings.SumNothing), Graphics.FONT_MEDIUM, Graphics.COLOR_WHITE));
        out.add(new PairingLine(TrainingText.text(Rez.Strings.CardDoneHint), Graphics.FONT_XTINY, gray));
        return out;
    }

    function phoneMissing(sender as OutboxSender or Null) as Boolean {
        return sender != null && (sender as OutboxSender).isPhoneMissing();
    }
}

// The question after the workout (W5-04, optional): how hard was the whole workout, 0 to 10. UP and DOWN change the
// value, START takes it, BACK skips. TrainingView asks it once the workout is finished, before the summary with
// START: save. The answer is a journal event (TrainingSession.answerEffort), so it is there after a crash; the
// upload of the workout carries it as "srpe".
class EffortFlow {
    const MIN as Number = 0;
    const MAX as Number = 10;
    const START_VALUE as Number = 5;   // the question starts in the middle: nothing is suggested from the plan

    var value as Number;

    function initialize() {
        value = START_VALUE;
    }

    function up() as Void {
        value = value < MAX ? value + 1 : MAX;
    }

    function down() as Void {
        value = value > MIN ? value - 1 : MIN;
    }
}

module EffortScreen {
    function lines(dc as Dc, session as TrainingSession, flow as EffortFlow) as Array<PairingLine> {
        return named(dc, session.plan.dayName, flow);
    }

    // The same question for any training with a name (a cardio session).
    function named(dc as Dc, name as String, flow as EffortFlow) as Array<PairingLine> {
        var out = [] as Array<PairingLine>;
        out.add(new PairingLine(TrainingText.shortName(name, 20), Graphics.FONT_XTINY, Instrument.LABEL));
        out.add(new PairingLine(TrainingText.text(Rez.Strings.RunEffortTitle), Graphics.FONT_TINY, Graphics.COLOR_WHITE));
        out.add(PairingLayout.stepLine(dc, flow.value.toString(), Graphics.COLOR_WHITE));
        out.add(new PairingLine(RunEffort.word(flow.value), Graphics.FONT_MEDIUM, Graphics.COLOR_WHITE));
        out.add(new PairingLine(Lang.format(TrainingText.text(Rez.Strings.RunEffortOf), [flow.value]), Graphics.FONT_XTINY, Instrument.LABEL).skippable());
        out.add(new PairingLine(TrainingText.text(Rez.Strings.RunEffortHint), Graphics.FONT_XTINY, Instrument.TRACK).skippable());
        return out;
    }
}

class EffortView extends WatchUi.View {
    private var _session as TrainingSession;
    private var _flow as EffortFlow;

    function initialize(session as TrainingSession, flow as EffortFlow) {
        View.initialize();
        _session = session;
        _flow = flow;
    }

    function onUpdate(dc as Dc) as Void {
        PairingLayout.draw(dc, EffortScreen.lines(dc, _session, _flow));
        Instrument.keyArc(dc, false);
        Touch.drawSteps(dc);
    }
}

class EffortDelegate extends TouchDelegate {
    private var _session as TrainingSession;
    private var _flow as EffortFlow;

    function initialize(session as TrainingSession, flow as EffortFlow) {
        TouchDelegate.initialize();
        _session = session;
        _flow = flow;
    }

    function pressUp() as Boolean {
        _flow.up();
        WatchUi.requestUpdate();
        return true;
    }

    function pressDown() as Boolean {
        _flow.down();
        WatchUi.requestUpdate();
        return true;
    }

    function pressStart() as Boolean {
        return answer(_flow.value);
    }

    // BACK skips the question; the summary follows all the same.
    function onBack() as Boolean {
        return answer(null);
    }

    hidden function answer(value as Number or Null) as Boolean {
        _session.answerEffort(value);
        WatchUi.popView(WatchUi.SLIDE_RIGHT);
        return true;
    }

    function touch(x as Number, y as Number) as Boolean {
        return touchStep(x, y);
    }

    function swipe(direction as WatchUi.SwipeDirection) as Boolean {
        return swipeStep(direction);
    }
}

module EffortLauncher {
    function open(session as TrainingSession) as Void {
        var flow = new EffortFlow();
        WatchUi.pushView(new EffortView(session, flow), new EffortDelegate(session, flow), WatchUi.SLIDE_LEFT);
    }
}
