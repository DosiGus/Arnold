import Toybox.Communications;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Test;

// Changing the account (audit finding 5): every way the connection of the watch can change while trainings wait.
// The rule under test: a training is sent only to the account it was recorded for, and it is never lost because the
// connection changed.

// One watch: storage, network, the real pairing and all four senders. restart() is a new run of the app on the
// same storage.
(:test)
class AccountRig {
    var store as MemoryStore;
    var transport as FakeTransport;
    var clientTimer as FakeScheduler;
    var ticker as FakeScheduler;
    var clock as FakeClock;
    var client as ApiClient;
    var controller as PairingController;
    var rejected as CallCounter;
    var outbox as Outbox;
    var runs as RunOutbox;
    var mobility as MobilityOutbox;
    var health as HealthOutbox;
    var sender as OutboxSender;
    var runSender as RunSender;
    var mobilitySender as MobilitySender;
    var healthSender as HealthSender;
    var consent as HealthConsent;

    function initialize() {
        store = new MemoryStore();
        clock = new FakeClock();
        transport = new FakeTransport();
        clientTimer = new FakeScheduler();
        ticker = new FakeScheduler();
        client = new ApiClient("http://mock/api/watch/v1", transport, clientTimer);
        rejected = new CallCounter();
        controller = new PairingController(client, new AuthStore(store), ticker, clock, "Forerunner 255", "006-B3992-00", false);
        outbox = new Outbox(store);
        runs = new RunOutbox(store);
        mobility = new MobilityOutbox(store);
        health = new HealthOutbox(store);
        consent = new HealthConsent(store);
        sender = new OutboxSender(client, outbox, new Journal(store), clock, controller.method(:onAuthRejected));
        runSender = new RunSender(client, runs, new RunJournal(store), clock, controller.method(:onAuthRejected));
        mobilitySender = new MobilitySender(client, mobility, new MobilityCache(store), clock, controller.method(:onAuthRejected));
        healthSender = new HealthSender(client, health, outbox, consent, clock, controller.method(:onAuthRejected));
        wire();
    }

    // The same watch after the app (or the watch) stopped: everything is read from storage again.
    function restart() as Void {
        transport = new FakeTransport();
        clientTimer = new FakeScheduler();
        ticker = new FakeScheduler();
        client = new ApiClient("http://mock/api/watch/v1", transport, clientTimer);
        controller = new PairingController(client, new AuthStore(store), ticker, clock, "Forerunner 255", "006-B3992-00", false);
        sender = new OutboxSender(client, outbox, new Journal(store), clock, controller.method(:onAuthRejected));
        runSender = new RunSender(client, runs, new RunJournal(store), clock, controller.method(:onAuthRejected));
        mobilitySender = new MobilitySender(client, mobility, new MobilityCache(store), clock, controller.method(:onAuthRejected));
        healthSender = new HealthSender(client, health, outbox, consent, clock, controller.method(:onAuthRejected));
        wire();
    }

    hidden function wire() as Void {
        var wipe = new AccountWipe(new PlanCache(store), new RunCache(store), consent);
        wipe.setMobility(new MobilityCache(store));
        controller.setWipeHook(wipe.method(:wipe));
    }

    // The whole pairing as the watch does it; `key` null is a server that does not name the account key yet.
    function pair(token as String, device as String, label as String, key as String or Null) as Void {
        controller.start();
        transport.respond(200, { "device_code" => "device-code-secret", "user_code" => "ABCD-2345", "expires_in" => 600, "interval" => 5 });
        clock.now += 5;
        ticker.fire();
        var answer = { "access_token" => token, "device_id" => device, "account_label" => label } as Dictionary;
        if (key != null) {
            answer["account_key"] = key;
        }
        transport.respond(200, answer);
        Test.assert(controller.isPaired());
    }

    function pairA() as Void {
        pair(TestAccount.TOKEN_A, "dev_a", "Arnold · aaaa", TestAccount.KEY_A);
    }

    function pairB() as Void {
        pair(TestAccount.TOKEN_B, "dev_b", "Arnold · bbbb", TestAccount.KEY_B);
    }

    function signOut() as Void {
        controller.signOut();
        transport.respond(200, { "unpaired" => true });
        Test.assert(!controller.isPaired());
    }

    // A finished strength workout with its health values, a finished run and a finished routine, all waiting.
    function strength() as String {
        var id = Uuid.v4();
        new Journal(store).begin(id, { "n" => 0, "st" => 0, "ex" => 0, "s" => 0, "t" => clock.now, "nm" => "Tag" }, PlayerRig.dayBody(false), [] as Array<Dictionary>);
        outbox.add(id, { "request_id" => "gw_" + id, "session_uuid" => id }, clock.now);
        health.add(id, { "calories_kcal" => 300 }, clock.now);
        new Journal(store).forgetActive();
        return id;
    }

    function run() as String {
        var id = Uuid.v4();
        new RunJournal(store).begin(id, { "v" => 1 }, null);
        runs.add(id, { "request_id" => "gr_" + id, "run_uuid" => id }, clock.now);
        return id;
    }

    function routine() as String {
        var id = Uuid.v4();
        var journal = new MobilityJournal(store);
        journal.begin(id, { "st" => 0, "ex" => [] });
        mobility.addResult({ "session_uuid" => id, "kind" => "morning", "session_id" => "ms_1", "workout_date_local" => "2026-12-22", "utc_offset_min" => 0,
            "started_at_utc" => "2026-12-22T09:50:00Z", "ended_at_utc" => "2026-12-22T10:00:00Z", "timer_s" => 60, "elapsed_s" => 600,
            "ended_early" => false, "ex" => [] } as Dictionary, clock.now);
        journal.discard(id);
        return id;
    }

    // An occasion: everything that may go is offered to the network, the way the start screen does it.
    function sendEverything() as Void {
        sender.sendAll();
        runSender.sendAll();
        mobilitySender.sendAll();
    }

    function waiting() as Number {
        return outbox.count() + runs.count() + mobility.count();
    }

    function held() as Number {
        return outbox.held().size() + runs.held().size() + mobility.held().size();
    }

    function sentTo(path as String) as Number {
        var n = 0;
        for (var i = 0; i < transport.urls.size(); i++) {
            if (transport.urls[i].equals("http://mock/api/watch/v1" + path)) {
                n++;
            }
        }
        return n;
    }

    function uploads() as Number {
        return sentTo("/workouts") + sentTo("/runs") + sentTo("/mobility");
    }

    function lastHeaders() as Dictionary<String, String> {
        return transport.headers[transport.headers.size() - 1];
    }
}

(:test)
function trainingsOfOneAccountAreNeverOfferedToAnother(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    var w = rig.strength();
    var r = rig.run();
    var m = rig.routine();
    Expect.equal(rig.waiting(), 3);
    rig.signOut();
    Expect.equal(rig.waiting(), 0);                 // not connected: nothing is "mine"
    rig.sendEverything();
    Expect.equal(rig.uploads(), 0);
    rig.pairB();
    rig.sendEverything();
    rig.healthSender.sendAll();
    rig.transport.respond(200, { "health_consent" => true, "account_key" => TestAccount.KEY_B });
    Expect.equal(rig.uploads(), 0);                 // strength, run and routine of A stay on the watch
    Expect.equal(rig.sentTo("/workouts/" + w + "/health"), 0);   // and so do the health values
    Expect.equal(rig.waiting(), 0);
    Expect.equal(rig.held(), 3);
    Test.assert(rig.outbox.contains(w) && rig.runs.contains(r) && rig.mobility.contains(m) && rig.health.contains(w));
    Expect.equal(rig.outbox.ownerState(w), Owners.OWNER_FOREIGN);
    Expect.equal(HeldTrainings.count(rig.store, Owners.OWNER_FOREIGN), 3);
    return true;
}

(:test)
function connectingTheSameAccountAgainKeepsAndSendsItsTrainings(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    var w = rig.strength();
    rig.run();
    rig.routine();
    rig.signOut();
    rig.pairB();
    rig.signOut();
    // The same account, a new pairing: another token and another device id.
    rig.pair("arn_w_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC", "dev_a2", "Arnold · aaaa", TestAccount.KEY_A);
    Expect.equal(rig.waiting(), 3);
    Expect.equal(rig.held(), 0);
    rig.sender.sendAll();
    Expect.equal(rig.sentTo("/workouts"), 1);
    Expect.equal(rig.lastHeaders()["Authorization"], "Bearer arn_w_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC");
    Expect.equal(rig.lastHeaders()["X-Arnold-Account"], TestAccount.KEY_A);   // the server can check it too
    rig.transport.respond(200, SyncAnswers.stored());
    Test.assert(!rig.outbox.contains(w));
    rig.runSender.sendAll();
    Expect.equal(rig.lastHeaders()["X-Arnold-Account"], TestAccount.KEY_A);
    rig.transport.respond(201, {});
    rig.mobilitySender.sendAll();
    Expect.equal(rig.lastHeaders()["X-Arnold-Account"], TestAccount.KEY_A);
    rig.transport.respond(201, {});
    Expect.equal(rig.waiting(), 0);
    rig.healthSender.sendAll();
    rig.transport.respond(200, { "health_consent" => true, "account_key" => TestAccount.KEY_A });
    Expect.equal(rig.sentTo("/workouts/" + w + "/health"), 1);   // the health values follow their workout
    Expect.equal(rig.lastHeaders()["X-Arnold-Account"], TestAccount.KEY_A);
    return true;
}

(:test)
function aTokenRevokedByTheServerKeepsTheTrainingsForTheirAccount(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    var w = rig.strength();
    rig.sender.sendAll();
    rig.transport.respond(401, { "error" => { "code" => "AUTH_REQUIRED", "retryable" => false } });
    Test.assert(!rig.controller.isPaired());
    Expect.equal(rig.controller.notice, PairingController.NOTICE_RECONNECT);
    Test.assert(rig.outbox.contains(w));
    rig.pairB();                                     // somebody else connects the watch
    rig.sendEverything();
    Expect.equal(rig.sentTo("/workouts"), 1);        // only the try that was refused
    rig.signOut();
    rig.pairA();
    rig.sender.sendAll();
    Expect.equal(rig.sentTo("/workouts"), 2);
    Expect.equal(rig.lastHeaders()["Authorization"], "Bearer " + TestAccount.TOKEN_A);
    return true;
}

(:test)
function aStopInTheMiddleOfChangingTheAccountLeaksNothing(logger as Logger) as Boolean {
    // Stopped after signing out, before connecting again.
    var rig = new AccountRig();
    rig.pairA();
    var w = rig.strength();
    rig.signOut();
    rig.restart();
    Test.assert(!rig.controller.isPaired());
    rig.sendEverything();
    Expect.equal(rig.uploads(), 0);
    Test.assert(rig.outbox.contains(w));
    // Stopped right after the new connection was stored.
    rig.pairB();
    rig.restart();
    Test.assert(rig.controller.isPaired());
    rig.sendEverything();
    Expect.equal(rig.uploads(), 0);
    Expect.equal(rig.held(), 1);
    // Stopped while the code was on screen: the old connection is still the one of the watch.
    var other = new AccountRig();
    other.pairA();
    var kept = other.strength();
    other.restart();
    other.sender.sendAll();
    Expect.equal(other.sentTo("/workouts"), 1);
    Expect.equal(other.lastHeaders()["X-Arnold-Account"], TestAccount.KEY_A);
    Test.assert(other.outbox.contains(kept));
    return true;
}

(:test)
function aRequestQueuedForOneConnectionIsNeverSentWithTheNextToken(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    rig.strength();
    var blocker = new CallRecorder();
    rig.client.enqueue(new ApiRequest(Communications.HTTP_REQUEST_METHOD_GET, "/plan", null, blocker.method(:onDone)));
    rig.sender.sendAll();                            // queued behind the plan request, with the token of A
    Expect.equal(rig.sentTo("/workouts"), 0);
    rig.client.setToken(TestAccount.TOKEN_B);        // the connection changes while it waits
    rig.transport.respond(200, {});                  // the plan request ends; the queue moves on
    Expect.equal(rig.sentTo("/workouts"), 0);        // the workout request was taken out, not sent
    Expect.equal(rig.client.pendingCount(), 0);
    Test.assert(!rig.sender.isSending());            // its sender heard "not now"
    Expect.equal(rig.outbox.rawIds().size(), 1);     // and the workout is still there
    return true;
}

(:test)
function aTrainingStartedForOneAccountAndFinishedUnderAnotherStaysWithTheFirst(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    var journal = new Journal(rig.store);
    var signals = new RecordingSignals();
    var session = TrainingSession.start(PlayerRig.dayBody(false), journal, rig.clock, signals);
    session.confirmPreview();
    Expect.equal(new Owners(rig.store).stampOf(session.uuid), TestAccount.KEY_A);
    rig.signOut();
    rig.pairB();
    var back = TrainingSession.resume(journal, rig.clock, signals) as TrainingSession;   // the workout is not lost
    Expect.equal(back.uuid, session.uuid);
    back.confirmPreview();
    back.confirmSet();
    Test.assert(back.finishEarly());
    Test.assert(back.save(rig.outbox));
    Expect.equal(rig.outbox.ownerState(back.uuid), Owners.OWNER_FOREIGN);
    Expect.equal(rig.outbox.count(), 0);
    rig.sender.sendAll();
    Expect.equal(rig.sentTo("/workouts"), 0);
    // A run and a routine in progress carry their account the same way.
    var runId = Uuid.v4();
    new RunJournal(rig.store).begin(runId, { "v" => 1 }, null);
    Expect.equal(new Owners(rig.store).stampOf(runId), TestAccount.KEY_B);
    new RunJournal(rig.store).discard(runId);
    Test.assert(new Owners(rig.store).stampOf(runId) == null);
    return true;
}

(:test)
function trainingsSavedByAnOlderAppVersionAreAskedAboutOnce(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    // As 0.3.0 stored them: no stamp anywhere.
    rig.store.setValue(StoreKeys.outbox("w1"), { "u" => "w1", "b" => { "request_id" => "gw_w1" }, "t" => rig.clock.now, "n" => 0, "s" => Outbox.STATUS_READY, "q" => rig.clock.now });
    rig.store.setValue(StoreKeys.OUTBOX_INDEX, ["w1"]);
    rig.store.setValue(StoreKeys.runOutbox("r1"), { "u" => "r1", "b" => { "request_id" => "gr_r1" }, "t" => rig.clock.now, "n" => 0, "s" => RunOutbox.STATUS_READY });
    rig.store.setValue(StoreKeys.RUN_OUTBOX_INDEX, ["r1"]);
    rig.store.setValue(StoreKeys.healthOutbox("w1"), { "u" => "w1", "b" => { "calories_kcal" => 200 }, "t" => rig.clock.now, "n" => 0 });
    rig.store.setValue(StoreKeys.HEALTH_INDEX, ["w1"]);
    Expect.equal(rig.outbox.ownerState("w1"), Owners.OWNER_UNKNOWN);
    rig.sendEverything();
    Expect.equal(rig.uploads(), 0);                  // not sent on a guess
    Expect.equal(HeldTrainings.count(rig.store, Owners.OWNER_UNKNOWN), 2);
    HeldTrainings.adoptUnknown(rig.store);           // "yes, send them to this account"
    Expect.equal(rig.waiting(), 2);
    Expect.equal(rig.health.count(), 1);
    rig.sender.sendAll();
    Expect.equal(rig.sentTo("/workouts"), 1);
    Expect.equal(rig.lastHeaders()["X-Arnold-Account"], TestAccount.KEY_A);

    var other = new AccountRig();
    other.pairA();
    other.store.setValue(StoreKeys.outbox("w1"), { "u" => "w1", "b" => { "request_id" => "gw_w1" }, "t" => other.clock.now, "n" => 0, "s" => Outbox.STATUS_READY, "q" => other.clock.now });
    other.store.setValue(StoreKeys.OUTBOX_INDEX, ["w1"]);
    HeldTrainings.disownUnknown(other.store);        // "no": kept as another account's, never sent from here
    Expect.equal(other.outbox.ownerState("w1"), Owners.OWNER_FOREIGN);
    other.sender.sendAll();
    Expect.equal(other.sentTo("/workouts"), 0);
    Test.assert(other.outbox.contains("w1"));
    return true;
}

(:test)
function trainingsOfAnotherAccountAreToldAndDeletedOnlyOnRequest(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    var w = rig.strength();
    rig.run();
    rig.signOut();
    rig.pairB();
    var mine = rig.strength();
    var now = rig.clock.now;
    Test.assert(HeldTrainings.shouldAskForeign(rig.store, 2, now));
    HeldTrainings.markAsked(rig.store, 2, now);
    Test.assert(!HeldTrainings.shouldAskForeign(rig.store, 2, now + 3600));          // asked once
    Test.assert(HeldTrainings.shouldAskForeign(rig.store, 3, now + 3600));           // another one arrived
    Test.assert(HeldTrainings.shouldAskForeign(rig.store, 2, now + 14 * 86400));     // and again after 14 days
    Test.assert(!HeldTrainings.shouldAskForeign(rig.store, 0, now));
    // The start screen says it while nothing of the connected account waits.
    var face = HomeCards.heldLine(new InstrumentFace(), 0, 2);
    Test.assert((face.bottom as String).find("2") != null);
    Expect.equal(face.bottomColor, Instrument.WARN);
    Test.assert(HomeCards.heldLine(new InstrumentFace(), 1, 2).bottom == null);
    // "Delete": the trainings of the other account go with their health values and journals; mine stay.
    HeldTrainings.discardForeign(rig.store);
    Expect.equal(rig.held(), 0);
    Test.assert(!rig.outbox.contains(w) && !rig.health.contains(w));
    Test.assert(rig.outbox.contains(mine) && rig.health.contains(mine));
    Test.assert(new Journal(rig.store).readHead(w) == null);
    return true;
}

(:test)
function aPairingWithoutAccountKeyUsesItsLabelUntilTheServerNamesTheKey(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pair(TestAccount.TOKEN_A, "dev_a", "Arnold · aaaa", null);     // an older server
    var w = rig.strength();
    Expect.field(rig.outbox.get(w) as Dictionary, "o", "L:Arnold · aaaa");
    rig.run();
    rig.runSender.sendAll();
    Test.assert(!rig.lastHeaders().hasKey("X-Arnold-Account"));        // nothing the server could check yet
    rig.transport.respond(201, {});
    // The server is updated: GET /device names the key. Stamps of this pairing are replaced by it.
    Test.assert(new AuthStore(rig.store).learnAccountKey(TestAccount.KEY_A));
    Expect.field(rig.outbox.get(w) as Dictionary, "o", TestAccount.KEY_A);
    Expect.field(rig.health.get(w) as Dictionary, "o", TestAccount.KEY_A);
    Test.assert(!new AuthStore(rig.store).learnAccountKey(TestAccount.KEY_A));
    Test.assert(!new AuthStore(rig.store).learnAccountKey("not a key"));
    // Another account whose label ends the same way is still another account.
    rig.signOut();
    rig.pair(TestAccount.TOKEN_B, "dev_b", "Arnold · aaaa", TestAccount.KEY_B);
    Expect.equal(rig.outbox.ownerState(w), Owners.OWNER_FOREIGN);
    return true;
}

(:test)
function anAnswerOfTheOldConnectionDoesNotTouchTheNewOne(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pair(TestAccount.TOKEN_A, "dev_a", "Arnold · aaaa", null);
    rig.healthSender.sendAll();                      // GET /device with the token of A is on its way
    Expect.equal(rig.sentTo("/device"), 1);
    // Meanwhile the watch is connected to B (the stored connection changes under the request).
    TestAccount.connect(rig.store, TestAccount.TOKEN_B, "dev_b", "Arnold · bbbb", null);
    rig.transport.respond(200, { "health_consent" => true, "account_key" => TestAccount.KEY_A });
    Test.assert(!rig.consent.isOn());                // A's consent is not B's
    Test.assert((new AuthStore(rig.store).load() as Credentials).accountKey == null);   // and A's key is not B's
    return true;
}

(:test)
function healthValuesOfAnotherAccountSurviveAMissingConsentAndGrowOld(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    var w = rig.strength();
    rig.signOut();
    rig.pairB();
    var mine = rig.strength();
    rig.health.clear();                              // B has no consent: only B's values go
    Test.assert(rig.health.contains(w) && !rig.health.contains(mine));
    rig.health.prune(rig.clock.now + 14 * 86400);    // its workout still waits for A: the values stay
    Test.assert(rig.health.contains(w));
    new Outbox(rig.store).remove(w);
    rig.health.prune(rig.clock.now + 28 * 86400);    // without it too old: gone, whoever they belong to
    Test.assert(!rig.health.contains(w));
    return true;
}

(:test)
function signingOutStillRemovesWhatTheWatchOnlyShows(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    rig.consent.set(true, rig.clock.now);
    rig.store.setValue(StoreKeys.PLAN, { "p" => "plv_1" });
    rig.signOut();
    Test.assert(!rig.store.values.hasKey(StoreKeys.PLAN));
    Test.assert(!rig.consent.isOn());
    return true;
}

(:test)
function aRefusalForTheWrongAccountHoldsTheTrainingInsteadOfDroppingIt(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    var w = rig.strength();
    var r = rig.run();
    var refusal = { "error" => { "code" => "ACCOUNT_MISMATCH", "retryable" => false, "message" => "x" } };
    rig.sender.sendAll();
    rig.transport.respond(409, refusal);
    rig.runSender.sendAll();
    rig.transport.respond(409, refusal);
    Expect.equal(rig.waiting(), 0);
    Expect.equal(rig.held(), 2);
    Test.assert(rig.outbox.contains(w) && rig.runs.contains(r));
    rig.clock.now += 15 * 86400;
    rig.runSender.sendAll();                         // refused runs are dropped after 14 days; a held one is not
    Test.assert(rig.runs.contains(r));
    Expect.equal(rig.uploads(), 2);                  // and neither is sent again
    return true;
}

(:test)
function aTrainingAnOlderAppVersionStartedIsAskedAboutWhenItIsFinishedNow(logger as Logger) as Boolean {
    var rig = new AccountRig();
    rig.pairA();
    // 0.3.0 started a run for another account and stopped; the app was updated and connected to A since.
    var id = Uuid.v4();
    new RunJournal(rig.store).begin(id, { "v" => 1 }, null);
    new Owners(rig.store).release(id);
    rig.runs.add(id, { "request_id" => "gr_" + id }, rig.clock.now);
    Expect.equal(rig.runs.ownerState(id), Owners.OWNER_UNKNOWN);
    rig.runSender.sendAll();
    Expect.equal(rig.sentTo("/runs"), 0);
    HeldTrainings.adoptUnknown(rig.store);
    rig.runSender.sendAll();
    Expect.equal(rig.sentTo("/runs"), 1);
    return true;
}

// ---- connecting again loads everything anew ----

// The start screen with its three loaders, as HomeView and Session wire them.
(:test)
class ReconnectRig {
    var pairing as PairingRig;
    var plan as PlanSync;
    var home as RunHome;
    var mobility as MobilitySync;

    function initialize() {
        pairing = new PairingRig(false);
        pairing.restartPaired();
        var rejected = pairing.controller.method(:onAuthRejected);
        plan = new PlanSync(pairing.client, new PlanCache(pairing.store), pairing.clock, rejected);
        home = new RunHome(new RunSync(pairing.client, new RunCache(pairing.store), pairing.clock, rejected), pairing.clock, new RecordingOpener());
        mobility = new MobilitySync(pairing.client, new MobilityCache(pairing.store), pairing.clock, rejected);
        home.mobility = mobility;
        pairing.controller.setObserver(method(:onChanged));
        plan.setObserver(method(:onChanged));
        home.sync.setObserver(method(:onChanged));
        mobility.setObserver(method(:onChanged));
        var wipe = new AccountWipe(plan.cache, home.sync.cache, new HealthConsent(pairing.store));
        wipe.setMobility(mobility.cache);
        wipe.setLoaders(plan, home.sync, mobility);
        pairing.controller.setWipeHook(wipe.method(:wipe));
        onChanged();
    }

    function onChanged() as Void {
        HomeLoads.start(pairing.controller, plan, home);
    }

    // Everything is loaded again after the watch was connected again.
    function reconnects() as Void {
        Test.assert(!pairing.controller.isPaired());
        pairing.showCode();
        pairing.tick(5);
        pairing.transport.respond(200, pairing.tokenAnswer());
        Test.assert(pairing.controller.isPaired());
        Test.assertMessage(plan.state == PlanSync.SYNC_LOADING, "plan " + plan.state);
        Test.assertMessage(home.sync.state == RunSync.RUN_LOADING, "runs " + home.sync.state);
        Test.assertMessage(mobility.state == MobilitySync.MOB_LOADING, "mobility " + mobility.state);
        // the requests really go out, one after the other
        var seen = "";
        for (var i = 0; i < 3; i++) {
            seen += pairing.lastUrl() + "|";
            pairing.transport.respond(500, null);
            pairing.client.kick();
            pairing.transport.respond(404, null);
        }
        Test.assertMessage(seen.find("/plan|") != null, seen);
    }
}

(:test)
function aRejectedTokenAndANewConnectionLoadEverythingWithoutARestart(logger as Logger) as Boolean {
    var rejection = { "error" => { "code" => "AUTH_REQUIRED", "retryable" => false } };
    // the plan is rejected first; runs and mobility still wait with the old token
    var rig = new ReconnectRig();
    var sent = rig.pairing.transport.sentCount();
    rig.pairing.transport.respond(401, rejection);
    Expect.equal(rig.pairing.transport.sentCount(), sent);           // nothing more goes out without a connection
    Expect.equal(rig.plan.problem, PlanSync.PROBLEM_AUTH);
    rig.reconnects();
    // everything was loaded, then a send is rejected: the caches are emptied with the new connection
    rig = new ReconnectRig();
    while (rig.pairing.client.isBusy()) {
        rig.pairing.transport.respond(404, null);
    }
    rig.plan.state = PlanSync.SYNC_DONE;
    rig.home.sync.state = RunSync.RUN_DONE;
    rig.mobility.state = MobilitySync.MOB_DONE;
    rig.pairing.controller.onAuthRejected();
    rig.reconnects();
    return true;
}
