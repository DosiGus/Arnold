import Toybox.Activity;
import Toybox.ActivityRecording;
import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

// A cardio session being done: a clock that counts up, with the planned minutes as a target.
//
//   run     the time counts; START pauses and goes on
//   effort  "How hard was it?", once, for a session of its own (not after strength: that training was asked already)
//   end     the summary: START saves, BACK discards
//
// The time comes from the clock, so a late tick loses nothing. At the planned minutes the watch buzzes once and goes
// on counting: more is fine. Nothing the plan wanted is written down as done: only the time that really ran.
class CardioSession {
    enum Phase {
        PH_RUN,
        PH_EFFORT,
        PH_END
    }

    static const MIN_SAVE_S as Number = 60;      // below a minute there is nothing to save
    static const MAX_SEND_S as Number = 36000;   // the server's limit
    static const NOTE_EVERY_S as Number = 30;
    static const MAX_GAP_S as Number = 300;      // a longer jump is the clock being set, not time on the bike

    var goal as CardioGoal;
    var uuid as String;
    var phase as Phase = PH_RUN;
    var effort as EffortFlow;

    private var _timerS as Number = 0;
    private var _paused as Boolean = false;
    private var _saved as Boolean = false;
    private var _last as Number;
    private var _startedAt as Number;
    private var _endedAt as Number;
    private var _offset as Number;
    private var _notedAt as Number = 0;
    private var _srpe as Number or Null = null;
    private var _clock as PairingClock;
    private var _signals as MobilitySignals;
    private var _recorder as Recorder;
    private var _journal as CardioJournal;
    private var _outbox as Outbox;
    private var _sendNow as (Method() as Void) or Null;

    function initialize(
        cardioGoal as CardioGoal, clock as PairingClock, signals as MobilitySignals, recorder as Recorder,
        journal as CardioJournal, outbox as Outbox, sendNow as (Method() as Void) or Null
    ) {
        goal = cardioGoal;
        uuid = recorder.uuid;
        effort = new EffortFlow();
        _clock = clock;
        _signals = signals;
        _recorder = recorder;
        _journal = journal;
        _outbox = outbox;
        _sendNow = sendNow;
        _startedAt = clock.nowSeconds();
        _last = _startedAt;
        _endedAt = _startedAt;
        _offset = clock.utcOffsetMinutes();
    }

    function begin() as Void {
        _journal.begin(uuid, head());
        CardioHandover.live = uuid;
        _recorder.resume();
    }

    function seconds() as Number {
        return _timerS;
    }

    function targetSeconds() as Number or Null {
        return goal.minutes == null ? null : (goal.minutes as Number) * 60;
    }

    function isPaused() as Boolean {
        return _paused;
    }

    function isSaved() as Boolean {
        return _saved;
    }

    // Every second (or later).
    function tick() as Void {
        if (phase != PH_RUN) {
            return;
        }
        _recorder.tick();
        var now = _clock.nowSeconds();
        var gone = now - _last;
        _last = now;
        if (_paused || gone <= 0) {
            return;
        }
        var before = _timerS;
        _timerS += gone > MAX_GAP_S ? MAX_GAP_S : gone;
        var target = targetSeconds();
        if (target != null && before < (target as Number) && _timerS >= (target as Number)) {
            _signals.finished();
        }
        if (_timerS - _notedAt >= NOTE_EVERY_S) {
            note();
        }
    }

    function pause() as Void {
        if (phase == PH_RUN && !_paused) {
            tick();
            _paused = true;
            _recorder.pause();
            note();
        }
    }

    function resume() as Void {
        if (phase == PH_RUN && _paused) {
            _paused = false;
            _last = _clock.nowSeconds();
            _recorder.resume();
        }
    }

    function toggle() as Void {
        if (_paused) {
            resume();
        } else {
            pause();
        }
    }

    // BACK, answered with yes.
    function finish() as Void {
        if (phase != PH_RUN) {
            return;
        }
        pause();
        _endedAt = _clock.nowSeconds();
        phase = canSave() && !goal.afterStrength ? PH_EFFORT : PH_END;
    }

    function answerEffort(value as Number or Null) as Void {
        if (phase == PH_EFFORT) {
            _srpe = value;
            phase = PH_END;
        }
    }

    function canSave() as Boolean {
        return _timerS >= MIN_SAVE_S;
    }

    // The recording goes to the watch history, the result into the outbox as one frozen request, which is sent at once.
    function save() as Boolean {
        if (phase != PH_END || _saved || !canSave()) {
            return false;
        }
        var body = CardioUpload.build(uuid, goal, _startedAt, _endedAt, _offset, _timerS, _srpe);
        _outbox.add(uuid, body, _clock.nowSeconds());
        new CardioNotes(_outbox.store()).done(goal, RunDate.localDay(_startedAt, _offset));
        _saved = true;
        _recorder.save();
        close();
        if (_sendNow != null) {
            (_sendNow as Method() as Void).invoke();
        }
        return true;
    }

    function discard() as Void {
        _recorder.discard();
        close();
    }

    hidden function close() as Void {
        _journal.discard(uuid);
        CardioHandover.live = null;
    }

    hidden function note() as Void {
        _notedAt = _timerS;
        _journal.saveHead(uuid, head());
    }

    hidden function head() as Dictionary {
        return {
            "a" => _startedAt, "o" => _offset, "lt" => _last, "tm" => _timerS,
            "mod" => goal.modality, "pv" => goal.planVersion, "or" => goal.order, "af" => goal.afterStrength
        } as Dictionary;
    }
}

// The request of POST /cardio. What is not known is left out, never guessed.
module CardioUpload {
    function build(
        uuid as String, goal as CardioGoal, startedAt as Number, endedAt as Number, offset as Number,
        timerS as Number, srpe as Number or Null
    ) as Dictionary {
        var body = {
            "request_id" => "gw_" + Uuid.v4(),
            "session_uuid" => uuid,
            "workout_date_local" => Clock.localDate(startedAt, offset),
            "utc_offset_min" => offset,
            "started_at_utc" => Clock.isoUtc(startedAt),
            "ended_at_utc" => Clock.isoUtc(endedAt < startedAt ? startedAt : endedAt),
            "timer_s" => timerS > CardioSession.MAX_SEND_S ? CardioSession.MAX_SEND_S : timerS
        } as Dictionary;
        if (goal.afterStrength) {
            body["after_strength"] = true;
        } else {
            if (goal.order != null) {
                body["plan_version_id"] = goal.planVersion;
                body["order"] = goal.order;
            }
            if (goal.modality != null) {
                body["mod"] = goal.modality;
            }
        }
        if (srpe != null) {
            body["srpe"] = srpe;
        }
        return body;
    }
}

// The journal of the cardio session in progress, after MobilityJournal: a session the app or the watch cut off is not
// continued, its time so far goes into the outbox when the app opens.
//
//   cardio:active     uuid
//   cardio:<uuid>:h   one value: start, offset, last moment, seconds, what it is for; checksum
class CardioJournal {
    private var _store as KeyValueStore;

    function initialize(store as KeyValueStore) {
        _store = store;
    }

    function store() as KeyValueStore {
        return _store;
    }

    function activeId() as String or Null {
        var id = _store.getValue(StoreKeys.CARDIO_ACTIVE);
        return id instanceof String && Uuid.isV4(id as String) ? id as String : null;
    }

    function begin(uuid as String, head as Dictionary) as Void {
        new Owners(_store).claim(uuid);   // whose session it is, before anything of it exists
        saveHead(uuid, head);
        _store.setValue(StoreKeys.CARDIO_ACTIVE, uuid);
    }

    function saveHead(uuid as String, head as Dictionary) as Void {
        head["c"] = checksum(head);
        _store.setValue(StoreKeys.cardioHead(uuid), head as Application.Storage.ValueType);
    }

    // The head, or null when it is missing or damaged.
    function readHead(uuid as String) as Dictionary or Null {
        var raw = _store.getValue(StoreKeys.cardioHead(uuid));
        if (!(raw instanceof Dictionary)) {
            return null;
        }
        var head = raw as Dictionary;
        var numbers = ["a", "o", "lt", "tm", "c"];
        for (var i = 0; i < numbers.size(); i++) {
            if (!(head[numbers[i]] instanceof Number)) {
                return null;
            }
        }
        return (head["c"] as Number) == checksum(head) ? head : null;
    }

    function discard(uuid as String) as Void {
        _store.deleteValue(StoreKeys.cardioHead(uuid));
        new Owners(_store).release(uuid);
        var active = activeId();
        if (active != null && (active as String).equals(uuid)) {
            _store.deleteValue(StoreKeys.CARDIO_ACTIVE);
        }
    }

    hidden function checksum(head as Dictionary) as Number {
        var keys = ["a", "o", "lt", "tm"];
        var acc = 7;
        for (var i = 0; i < keys.size(); i++) {
            acc = (acc * 31 + ((head[keys[i]] as Number) % 65521) + 65521 + i) % 65521;
        }
        return acc;
    }
}

// The app opens: a session the journal still holds goes into the outbox once.
module CardioHandover {
    var live as String or Null = null;   // the session this process is running (it is not "interrupted")

    function recover(journal as CardioJournal, outbox as Outbox, now as Number) as Boolean {
        var id = journal.activeId();
        if (id == null || (live != null && (live as String).equals(id as String))) {
            return false;
        }
        var uuid = id as String;
        var head = journal.readHead(uuid);
        var queued = false;
        if (head != null && ((head as Dictionary)["tm"] as Number) >= CardioSession.MIN_SAVE_S) {
            var h = head as Dictionary;
            var goal = goalOf(h);
            var started = h["a"] as Number;
            var offset = h["o"] as Number;
            queued = outbox.add(uuid, CardioUpload.build(uuid, goal, started, h["lt"] as Number, offset, h["tm"] as Number, null), now);
            // Not after another account was connected: the notes belong to its plan now.
            if (queued && new Owners(journal.store()).isMine(new Owners(journal.store()).stampOf(uuid))) {
                new CardioNotes(journal.store()).done(goal, RunDate.localDay(started, offset));
            }
        }
        purgeHeartRate(journal.store(), uuid);
        journal.discard(uuid);
        return queued;
    }

    function goalOf(head as Dictionary) as CardioGoal {
        var goal = new CardioGoal();
        if (head["mod"] instanceof String) {
            goal.modality = head["mod"] as String;
        }
        if (head["pv"] instanceof String && head["or"] instanceof Number) {
            goal.planVersion = head["pv"] as String;
            goal.order = head["or"] as Number;
        }
        var after = head["af"];
        if (after instanceof Boolean) {
            goal.afterStrength = after as Boolean;
        }
        return goal;
    }

    // The heart rate blocks of a session that was cut off have no end and are not sent.
    function purgeHeartRate(store as KeyValueStore, uuid as String) as Void {
        var i = 0;
        while (store.getValue(StoreKeys.heartRateBlock(uuid, i)) != null) {
            store.deleteValue(StoreKeys.heartRateBlock(uuid, i));
            i++;
        }
    }

    // The same with the real services; never lets a failure reach the screen.
    function recoverOnOpen() as Void {
        try {
            recover(new CardioJournal(new KeyValueStore()), Session.launcher().sender().outbox(), new PairingClock().nowSeconds());
        } catch (e) {
            // the journal stays; the next start of the app tries again
        }
    }
}

// The Garmin activity of a cardio session: the sport of the device, driven by the Recorder like the others.
class CardioBackend extends RecorderBackend {
    private var _session as ActivityRecording.Session or Null = null;
    private var _modality as String;

    function initialize(modality as String or Null) {
        RecorderBackend.initialize();
        _modality = modality == null ? "" : modality as String;
    }

    // What the watch is asked for; a test reads sport and sub sport here.
    function sessionOptions() as { :name as String, :sport as Activity.Sport, :subSport as Activity.SubSport } {
        var sport = Activity.SPORT_TRAINING as Activity.Sport;
        var sub = Activity.SUB_SPORT_CARDIO_TRAINING as Activity.SubSport;
        if (_modality.equals("bike")) {
            sport = Activity.SPORT_CYCLING;
            sub = Activity.SUB_SPORT_INDOOR_CYCLING;
        } else if (_modality.equals("rowing")) {
            sport = Activity.SPORT_FITNESS_EQUIPMENT;
            sub = Activity.SUB_SPORT_INDOOR_ROWING;
        } else if (_modality.equals("cross_trainer")) {
            sport = Activity.SPORT_FITNESS_EQUIPMENT;
            sub = Activity.SUB_SPORT_ELLIPTICAL;
        } else if (_modality.equals("walking")) {
            sport = Activity.SPORT_WALKING;
            sub = Activity.SUB_SPORT_GENERIC;
        }
        return { :name => CardioText.modality(_modality), :sport => sport, :subSport => sub };
    }

    function open() as Boolean {
        var session = ActivityRecording.createSession(sessionOptions());
        _session = session;
        return session.start();
    }

    function start() as Boolean {
        return _session != null && (_session as ActivityRecording.Session).start();
    }

    function stop() as Boolean {
        return _session != null && (_session as ActivityRecording.Session).stop();
    }

    function save() as Boolean {
        return _session != null && (_session as ActivityRecording.Session).save();
    }

    function discard() as Boolean {
        return _session != null && (_session as ActivityRecording.Session).discard();
    }
}
