import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

// Buttons of the training (UMSETZUNG 7.4, 07 D-32): START confirms, BACK leaves (a workout that has begun after a
// question, one that was only looked at without), UP and DOWN change the rest by 15 s, UP held is the menu
// (GAR-B3-05; UP and DOWN on a set are the correction and adjust screens, also GAR-B3-05).
// Touch: a tap never confirms a set, a rest or a warm-up step; swipes do what UP and DOWN do, on a rest up is longer.
class TrainingDelegate extends TouchDelegate {
    private var _session as TrainingSession;
    private var _sender as OutboxSender;
    private var _downSince as Number = -1;   // when DOWN went down (ms); a long press turns the page

    const LONG_PRESS_MS as Number = 500;

    function initialize(session as TrainingSession, sender as OutboxSender) {
        TouchDelegate.initialize();
        _session = session;
        _sender = sender;
    }

    function pressStart() as Boolean {
        return StrengthKeys.nextOnBack(_session) ? stop() : next();
    }

    // The next step: begin the exercise, set done, end the rest; at the end save.
    hidden function next() as Boolean {
        if (_session.state == TrainingSession.STATE_PREVIEW) {
            _session.confirmPreview();
        } else if (_session.state == TrainingSession.STATE_WARMUP) {
            _session.nextWarmup();
        } else if (_session.state == TrainingSession.STATE_SET) {
            if (_session.holdRunning()) {
                _session.stopHold();           // START during a hold ends it with the seconds held so far
            } else if (_session.setNeedsInput()) {
                EditLauncher.open(_session);   // unknown reps or weight are chosen, never saved on their own
            } else if (_session.isHoldSet()) {
                _session.startHold();          // START begins the countdown: this second is t0
            } else {
                _session.confirmSet();
            }
        } else if (_session.state == TrainingSession.STATE_REST) {
            _session.endRest();
        } else if (_session.isFinished()) {
            finish();
        }
        WatchUi.requestUpdate();
        return true;
    }

    function onBack() as Boolean {
        if (_session.isFinished()) {
            leaveSummary();
            return true;
        }
        if (_session.isDraft()) {
            Ask.screens().pop();   // only looked at: nothing began, nothing stays
            return true;
        }
        // Key test: "back" is refused, because a swipe to the right is "back" too. The watch then reports what it really
        // was: the key (onKey), which goes on, or the swipe, which confirms nothing.
        return StrengthKeys.nextOnBack(_session) ? false : stop();
    }

    function onKey(event as WatchUi.KeyEvent) as Boolean {
        return backKey(event.getKey()) || TouchDelegate.onKey(event);
    }

    // The BACK key itself while it is the key that goes on.
    function backKey(code as WatchUi.Key) as Boolean {
        return code == WatchUi.KEY_ESC && StrengthKeys.nextOnBack(_session) ? next() : false;
    }

    // Leaving a workout that has begun.
    hidden function stop() as Boolean {
        if (_session.state == TrainingSession.STATE_PREVIEW && _session.setsDone() == 0) {
            onLeave(true);           // begun but nothing trained (a workout app 0.5.0 left behind): no question either
            return true;
        }
        Ask.yesNo(Rez.Strings.TrPausePrompt, method(:onLeave));
        return true;
    }

    // "Continue later?" yes: the workout stays open and stands on top of the start screen.
    function onLeave(yes as Boolean) as Void {
        if (yes) {
            _session.pause();
            Ask.screens().pop();
        }
    }

    // The second page of set and rest (heart rate, last time): DOWN held, or a swipe on a touch watch.
    // UP and DOWN pressed short keep their meaning (set list, adjust, rest +/- 15 s).
    function onKeyPressed(event as WatchUi.KeyEvent) as Boolean {
        if (event.getKey() == WatchUi.KEY_DOWN) {
            _downSince = System.getTimer();
        }
        return false;
    }

    // Holding the display opens the menu where no dots can be shown (preview, the summary as text).
    function onHold(event as WatchUi.ClickEvent) as Boolean {
        return held();
    }

    function held() as Boolean {
        return Touch.only() && !isRunning() ? onMenu() : false;
    }

    hidden function isRunning() as Boolean {
        return _session.state == TrainingSession.STATE_WARMUP || _session.state == TrainingSession.STATE_SET
            || _session.state == TrainingSession.STATE_REST;
    }

    hidden function menuDots() as Boolean {
        return isRunning() || (_session.isFinished() && _sender.phaseOf(_session.uuid) == OutboxSender.PHASE_NONE);
    }

    hidden function turnPage() as Boolean {
        if (_session.state != TrainingSession.STATE_SET && _session.state != TrainingSession.STATE_REST) {
            return false;
        }
        TrainingPages.toggle(_session);
        WatchUi.requestUpdate();
        return true;
    }

    function pressDown() as Boolean {
        if (_downSince >= 0 && System.getTimer() - _downSince >= LONG_PRESS_MS) {
            _downSince = -1;
            if (turnPage()) {
                return true;
            }
        }
        _downSince = -1;
        if (_session.isFinished()) {
            SummaryScroll.by(1);   // the summary scrolls (found on a Forerunner 255, 15.11.2026)
            WatchUi.requestUpdate();
            return true;
        }
        if (_session.state == TrainingSession.STATE_WARMUP) {
            _session.skipWarmup();   // one press: straight to the working sets
            WatchUi.requestUpdate();
            return true;
        }
        if (_session.state == TrainingSession.STATE_SET) {
            if (!_session.holdRunning()) {
                EditLauncher.open(_session);   // not while a hold counts down
            }
            return true;
        }
        return adjustRest(-_session.REST_STEP_S);
    }

    function pressUp() as Boolean {
        if (_session.isFinished()) {
            SummaryScroll.by(-1);
            WatchUi.requestUpdate();
            return true;
        }
        if (_session.state == TrainingSession.STATE_WARMUP) {
            _session.previousWarmup();
            WatchUi.requestUpdate();
            return true;
        }
        if (_session.state == TrainingSession.STATE_SET) {
            if (!_session.holdRunning()) {
                SetList.open(_session);
            }
            return true;
        }
        return adjustRest(_session.REST_STEP_S);
    }

    // BACK on the summary. Saved: leave. Not saved yet: save or discard, so nobody leaves with the workout still open
    // and believes it was sent. Without a single set there is nothing to decide.
    hidden function leaveSummary() as Void {
        if (_sender.phaseOf(_session.uuid) != OutboxSender.PHASE_NONE) {
            Ask.screens().pop();
        } else if (_session.setsDone() == 0) {
            discard();
        } else {
            Ask.screens().openChoices(new SummaryChoices(self, Ask.screens()));
        }
    }

    // The workout is thrown away and its screen closes.
    function discard() as Void {
        _session.discard();
        Ask.screens().pop();
    }

    // UP held: on the summary of an unsaved workout the same choice as BACK; during the workout it opens the menu.
    function onMenu() as Boolean {
        if (_session.isFinished()) {
            if (_sender.phaseOf(_session.uuid) == OutboxSender.PHASE_NONE) {
                leaveSummary();
            }
        } else {
            TrainingMenu.open(_session);
        }
        return true;
    }

    // START on the summary: save and send; after the send, leave.
    function finish() as Void {
        var phase = _sender.phaseOf(_session.uuid);
        if (phase == OutboxSender.PHASE_NONE) {
            if (_session.save(_sender.outbox())) {
                _sender.sendAll();
            } else if (_session.setsDone() == 0) {
                discard();   // nothing to save: START leaves too
            }
        } else if (phase == OutboxSender.PHASE_SENT) {
            WatchUi.popView(WatchUi.SLIDE_RIGHT);
        }
    }

    hidden function adjustRest(delta as Number) as Boolean {
        if (_session.state == TrainingSession.STATE_REST) {
            _session.adjustRest(delta);
            WatchUi.requestUpdate();
        }
        return true;
    }

    // While the workout runs only the menu dots react (watches without UP and DOWN); every other tap is swallowed,
    // so sweat or a sleeve cannot confirm a set. On the preview and the summary a tap goes on.
    function touch(x as Number, y as Number) as Boolean {
        if (menuDots() && Touch.isMenuTap(x, y)) {
            return onMenu();
        }
        return isRunning() ? true : next();
    }

    // Left turns the page (right is BACK on every watch); on a rest up is longer. Otherwise as UP and DOWN.
    function swipe(direction as WatchUi.SwipeDirection) as Boolean {
        if (direction == WatchUi.SWIPE_LEFT || direction == WatchUi.SWIPE_RIGHT) {
            return turnPage() || StrengthKeys.nextOnBack(_session);   // key test: never left to the watch, which would leave
        }
        return _session.state == TrainingSession.STATE_REST ? swipeStep(direction) : TouchDelegate.swipe(direction);
    }
}

// BACK on the summary: "Workout done" with "Save" selected first. "Discard" asks once more, with "No" first.
class SummaryChoices extends RunChoices {
    private var _delegate as TrainingDelegate;

    function initialize(delegate as TrainingDelegate, nav as RunNav) {
        RunChoices.initialize(nav);
        _delegate = delegate;
    }

    function title() as String {
        return HomeScreen.text(Rez.Strings.TrFinished);
    }

    function labels() as Array<String> {
        return [HomeScreen.text(Rez.Strings.RunSave), HomeScreen.text(Rez.Strings.RunDiscard)] as Array<String>;
    }

    function onChoose(index as Number) as Void {
        _nav.pop();
        if (index == 0) {
            _delegate.finish();
        } else {
            Ask.discard(Rez.Strings.PromptDiscard, method(:onAnswer));
        }
    }

    function onAnswer(yes as Boolean) as Void {
        if (yes) {
            _delegate.discard();
        }
    }
}

// Starts or continues a workout from the start screen and shows it.
class TrainingLauncher {
    private var _journal as Journal;
    private var _clock as PairingClock;
    private var _signals as Signals;
    private var _sender as OutboxSender;
    private var _recorder as Recorder or Null;   // the recording of the workout last shown

    function initialize(journal as Journal, clock as PairingClock, signals as Signals, sender as OutboxSender) {
        _journal = journal;
        _clock = clock;
        _signals = signals;
        _sender = sender;
        _recorder = null;
    }

    function sender() as OutboxSender {
        return _sender;
    }

    // Name of the workout in progress (to be continued), or null.
    function activeName() as String or Null {
        var id = _journal.activeId();
        if (id == null) {
            return null;
        }
        var head = _journal.readHead(id as String);
        if (head == null || !((head as Dictionary)["nm"] instanceof String)) {
            return null;
        }
        return (head as Dictionary)["nm"] as String;
    }

    // Ends the workout in progress as it is and sends it (another one is to start). True if it was saved.
    function saveOpen() as Boolean {
        var session = TrainingSession.resume(_journal, _clock, _signals);
        if (session == null) {
            return false;
        }
        var open = session as TrainingSession;
        open.finishEarly();
        open.attachRecorder(recorderFor(open.uuid));   // finished: opens no recording, saves the one there is
        if (!open.save(_sender.outbox())) {
            return false;
        }
        _sender.sendAll();
        return true;
    }

    // Throws the workout in progress away (another one is to start).
    function discardOpen() as Void {
        var id = _journal.activeId();
        if (id == null) {
            return;
        }
        recorderFor(id as String).discard();
        _journal.discard(id as String);
    }

    // True if the workout in progress has a confirmed set, so there is something to save.
    function openHasSets() as Boolean {
        var id = _journal.activeId();
        return id != null && WorkoutEvents.sets(_journal.events(id as String)).size() > 0;
    }

    // Continues the workout in progress, otherwise opens a new one on `day`
    // (null: nothing to start). True if a training screen was opened.
    function begin(day as Dictionary or Null) as Boolean {
        var session = TrainingSession.resume(_journal, _clock, _signals);
        if (session == null && day != null) {
            session = TrainingSession.start(day as Dictionary, _journal, _clock, _signals);
        }
        if (session == null) {
            return false;
        }
        var health = _sender.health();
        if (health != null) {
            (health as HealthSender).sendAll();   // asks for the consent; what waits is sent
        }
        show(session as TrainingSession);
        return true;
    }

    // The recording of this workout: the same one when the workout is shown again in this run
    // of the app (after a pause), otherwise a new one (first time, or after a crash, 07 D-31).
    function recorderFor(workoutUuid as String) as Recorder {
        var current = _recorder;
        if (current != null && (current as Recorder).uuid.equals(workoutUuid) && !(current as Recorder).isClosed()) {
            return current as Recorder;
        }
        var fresh = newRecorder(workoutUuid);
        _recorder = fresh;
        return fresh;
    }

    function newRecorder(workoutUuid as String) as Recorder {
        var recorder = new Recorder(workoutUuid, new FitBackend());
        var health = _sender.health();
        if (health != null) {
            try {
                recorder.attachHealth((health as HealthSender).newCapture(workoutUuid));
            } catch (e) {
                // no health values for this workout; the training goes on
            }
        }
        return recorder;
    }

    function show(session as TrainingSession) as Void {
        session.attachRecorder(recorderFor(session.uuid));
        WatchUi.pushView(new TrainingView(session, _sender), new TrainingDelegate(session, _sender), WatchUi.SLIDE_LEFT);
    }
}

// Another training is to start while one is still open: the open one is continued, saved as it is, or discarded.
// It is named, and nothing happens to it without one of these lines.
class OpenTrainingChoices extends RunChoices {
    private var _launcher as TrainingLauncher;
    private var _day as Dictionary;
    private var _name as String;
    private var _hasSets as Boolean;

    function initialize(launcher as TrainingLauncher, day as Dictionary, nav as RunNav) {
        RunChoices.initialize(nav);
        _launcher = launcher;
        _day = day;
        var open = launcher.activeName();
        _name = open == null ? "" : open as String;
        _hasSets = launcher.openHasSets();
    }

    function title() as String {
        return Lang.format(HomeScreen.text(Rez.Strings.AskOpenTraining), [TrainingText.shortName(_name, 20)]);
    }

    function labels() as Array<String> {
        var out = [HomeScreen.text(Rez.Strings.RunResumeIt)] as Array<String>;
        if (_hasSets) {
            out.add(HomeScreen.text(Rez.Strings.RunSave));   // without a set there is nothing to save
        }
        out.add(HomeScreen.text(Rez.Strings.RunDiscard));
        return out;
    }

    function onChoose(index as Number) as Void {
        _nav.pop();
        if (index == 0) {
            _launcher.begin(null);
        } else if (_hasSets && index == 1) {
            _launcher.saveOpen();
            _launcher.begin(_day);
        } else {
            Ask.discard(Rez.Strings.PromptDiscard, method(:onAnswer));
        }
    }

    function onAnswer(yes as Boolean) as Void {
        if (yes) {
            _launcher.discardOpen();
            _launcher.begin(_day);
        }
    }
}
