import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Timer;
import Toybox.WatchUi;

// The screens of a cardio session, in the Instrument design: the time as the one big value, the heart rate at the
// bottom, a ring that fills up to the planned minutes. Plain data, so tests read it.
module CardioScreen {
    const HOURS_FROM_S as Number = 6000;

    function face(session as CardioSession, heartRate as Number or Null) as InstrumentFace {
        var f = new InstrumentFace();
        var paused = session.isPaused();
        var seconds = session.seconds();
        var target = session.targetSeconds();
        var reached = target != null && seconds >= (target as Number);
        f.top = [session.goal.name()] as Array<String>;
        f.hero = seconds < HOURS_FROM_S ? TrainingText.clock(seconds) : (seconds / 3600).toString() + ":" + (seconds / 60 % 60).format("%02d");
        f.heroColor = paused ? Instrument.LABEL : Graphics.COLOR_WHITE;
        if (target != null) {
            f.sub = Lang.format(HomeScreen.text(Rez.Strings.CardioOf), [session.goal.minutes as Number]);
        }
        if (seconds >= HOURS_FROM_S) {
            // "100:00" does not fit the display: hours and minutes then, with their unit.
            var hours = HomeScreen.text(Rez.Strings.CardioHours);
            f.sub = f.sub == null ? hours : hours + " · " + (f.sub as String);
        }
        if (paused) {
            f.goal = HomeScreen.text(Rez.Strings.MobPaused);
            f.bottom = HomeScreen.text(Rez.Strings.EditNextHint);
            f.bottomColor = Graphics.COLOR_WHITE;
            f.startMark = true;
        } else {
            f.bottom = Lang.format(HomeScreen.text(Rez.Strings.TrHeartRate), [heartRate == null ? "--" : (heartRate as Number).toString()]);
        }
        f.ring = InstrumentFace.RING_TIME;
        if (target != null && seconds > 0) {
            f.timeLength = reached ? 360 : seconds * 360 / (target as Number);
        }
        f.ringColor = paused ? Instrument.LABEL : (reached ? Instrument.OK : Graphics.COLOR_WHITE);
        return f;
    }

    function summary(session as CardioSession) as Array<PairingLine> {
        var white = Graphics.COLOR_WHITE;
        var gray = Instrument.LABEL;
        var out = [] as Array<PairingLine>;
        out.add(new PairingLine(session.goal.name(), Graphics.FONT_MEDIUM, white));
        if (!session.canSave()) {
            out.add(new PairingLine(HomeScreen.text(Rez.Strings.SumNothing), Graphics.FONT_XTINY, gray));
            out.add(new PairingLine(HomeScreen.text(Rez.Strings.MobDiscardHint), Graphics.FONT_XTINY, white));
            return out;
        }
        out.add(new PairingLine(TrainingText.clock(session.seconds()), Graphics.FONT_SMALL, white));
        if (session.isSaved()) {
            out.add(new PairingLine(HomeScreen.text(Rez.Strings.SumSaved), Graphics.FONT_XTINY, white));
        } else {
            out.add(new PairingLine(HomeScreen.text(Rez.Strings.SumSave), Graphics.FONT_XTINY, white));
            out.add(new PairingLine(HomeScreen.text(Rez.Strings.MobDiscardHint), Graphics.FONT_XTINY, gray).skippable());
        }
        return out;
    }
}

class CardioView extends WatchUi.View {
    private var _session as CardioSession;
    private var _timer as Timer.Timer or Null = null;

    function initialize(session as CardioSession) {
        View.initialize();
        _session = session;
    }

    function onShow() as Void {
        var timer = new Timer.Timer();
        timer.start(method(:onTick), 1000, true);
        _timer = timer;
        _session.tick();
    }

    function onHide() as Void {
        if (_timer != null) {
            (_timer as Timer.Timer).stop();
            _timer = null;
        }
        LiveHeart.disable();
    }

    function onTick() as Void {
        _session.tick();
        WatchUi.requestUpdate();
    }

    function onUpdate(dc as Dc) as Void {
        if (_session.phase == CardioSession.PH_RUN) {
            Instrument.draw(dc, CardioScreen.face(_session, LiveHeart.current()));
        } else if (_session.phase == CardioSession.PH_EFFORT) {
            PairingLayout.draw(dc, EffortScreen.named(dc, _session.goal.name(), _session.effort));
            Instrument.keyArc(dc, false);
            Touch.drawSteps(dc);
        } else {
            PairingLayout.draw(dc, CardioScreen.summary(_session));
            Instrument.keyArc(dc, false);
        }
    }
}

// Keys. Running: START pauses and goes on, BACK ends it with a question. Effort: UP and DOWN change the value, START
// takes it, BACK skips it. Summary: START saves, BACK discards with a question.
class CardioDelegate extends TouchDelegate {
    private var _session as CardioSession;

    function initialize(session as CardioSession) {
        TouchDelegate.initialize();
        _session = session;
    }

    function pressStart() as Boolean {
        if (_session.phase == CardioSession.PH_RUN) {
            _session.toggle();
        } else if (_session.phase == CardioSession.PH_EFFORT) {
            _session.answerEffort(_session.effort.value);
        } else if (_session.isSaved()) {
            close();
        } else if (!_session.save()) {
            _session.discard();
            close();
        }
        WatchUi.requestUpdate();
        return true;
    }

    hidden function isStepping() as Boolean {
        return _session.phase == CardioSession.PH_EFFORT;
    }

    function pressUp() as Boolean {
        if (_session.phase == CardioSession.PH_EFFORT) {
            _session.effort.up();
            WatchUi.requestUpdate();
        }
        return true;
    }

    function pressDown() as Boolean {
        if (_session.phase == CardioSession.PH_EFFORT) {
            _session.effort.down();
            WatchUi.requestUpdate();
        }
        return true;
    }

    function onBack() as Boolean {
        if (_session.phase == CardioSession.PH_RUN) {
            // The time goes on behind the question: "no" loses nothing.
            Ask.yesNo(Rez.Strings.CardioPromptEnd, method(:onEnd));
        } else if (_session.phase == CardioSession.PH_EFFORT) {
            _session.answerEffort(null);
            WatchUi.requestUpdate();
        } else if (_session.isSaved()) {
            close();
        } else if (!_session.canSave()) {
            _session.discard();
            close();
        } else {
            Ask.discard(Rez.Strings.CardioPromptDiscard, method(:onDiscard));
        }
        return true;
    }

    function onEnd(yes as Boolean) as Void {
        if (yes) {
            _session.finish();
        }
        WatchUi.requestUpdate();
    }

    function onDiscard(yes as Boolean) as Void {
        if (yes) {
            _session.discard();
            close();
        }
    }

    function close() as Void {
        Ask.screens().pop();
    }

    // A tap while the time runs is swallowed: it must not pause.
    function touch(x as Number, y as Number) as Boolean {
        if (_session.phase == CardioSession.PH_RUN) {
            return true;
        }
        return isStepping() ? touchStep(x, y) : TouchDelegate.touch(x, y);
    }

    function swipe(direction as WatchUi.SwipeDirection) as Boolean {
        return isStepping() ? swipeStep(direction) : TouchDelegate.swipe(direction);
    }
}

// Opens the cardio screens; tests record the calls instead (like MobilityOpener).
class CardioOpener {

    function initialize() {
    }

    function start(goal as CardioGoal) as Void {
        var store = new KeyValueStore();
        var sender = Session.launcher().sender();
        var recorder = new Recorder(Uuid.v4(), new CardioBackend(goal.modality));
        var health = sender.health();
        if (health != null) {
            (health as HealthSender).sendAll();   // asks for the consent, like the start of a strength training
            recorder.attachHealth((health as HealthSender).newCapture(recorder.uuid));
        }
        var signals = new MobilitySignals(new Signals(store), new Settings(store));
        var session = new CardioSession(goal, new PairingClock(), signals, recorder, new CardioJournal(store), sender.outbox(), sender.method(:sendAll));
        session.begin();
        WatchUi.pushView(new CardioView(session), new CardioDelegate(session), WatchUi.SLIDE_LEFT);
    }

    // The choice behind the card "Cardio": the open sessions of this week, then the devices.
    function pick(open as Array<CardioGoal>) as Void {
        WatchUi.pushView(CardioPick.build(open), new CardioPickDelegate(self, open), WatchUi.SLIDE_LEFT);
    }
}

module CardioPick {
    const DEVICES as Array<String> = ["bike", "rowing", "cross_trainer", "walking", "other"] as Array<String>;

    function build(open as Array<CardioGoal>) as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({ :title => HomeScreen.text(Rez.Strings.CardCardio) });
        for (var i = 0; i < open.size(); i++) {
            var minutes = Lang.format(HomeScreen.text(Rez.Strings.HomeMinutes), [open[i].minutes as Number]);
            menu.addItem(new WatchUi.MenuItem(open[i].name(), HomeScreen.text(Rez.Strings.CardioPlan) + " · " + minutes, i, null));
        }
        for (var k = 0; k < DEVICES.size(); k++) {
            var label = DEVICES[k].equals("other") ? HomeScreen.text(Rez.Strings.CardioOther) : CardioText.modality(DEVICES[k]);
            menu.addItem(new WatchUi.MenuItem(label, null, DEVICES[k], null));
        }
        return menu;
    }
}

class CardioPickDelegate extends WatchUi.Menu2InputDelegate {
    private var _opener as CardioOpener;
    private var _open as Array<CardioGoal>;

    function initialize(opener as CardioOpener, open as Array<CardioGoal>) {
        Menu2InputDelegate.initialize();
        _opener = opener;
        _open = open;
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        var id = item.getId();
        var goal = id instanceof Number ? _open[id as Number] : CardioGoal.free(id as String);
        WatchUi.popView(WatchUi.SLIDE_IMMEDIATE);   // the end of the session leads to the start screen
        _opener.start(goal);
    }
}
