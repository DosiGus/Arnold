import Toybox.Lang;
import Toybox.Test;

// SETUP_REQUIRED passes: the account is not set up at the moment. No training is given up for it, by none of the senders.

(:test)
module SetupRig {
    function refusal() as Dictionary {
        return { "error" => { "code" => "SETUP_REQUIRED", "retryable" => false, "message" => "x" } };
    }

    function paired() as AccountRig {
        var rig = new AccountRig();
        rig.pairA();
        return rig;
    }

    // What an older version of the app (or a refusal for another reason) left in the outbox.
    function refuse(box as OwnedOutbox, id as String, status as Number, code as String) as Void {
        var entry = box.get(id) as Dictionary;
        entry["s"] = status;
        entry["e"] = code;
        entry["m"] = "x";
        box.update(id, entry);
    }

    function lastId(rig as AccountRig) as String {
        return (rig.transport.requests[rig.transport.sentCount() - 1].body as Dictionary)["request_id"] as String;
    }

    // Two entries wait in `box`. The first gets the answer: both stay ready, nothing goes on by itself, and the next
    // occasion (also after more than 14 days) sends the same request again.
    function check(rig as AccountRig, box as OwnedOutbox, send as Method() as Void, path as String, id as String) as Void {
        send.invoke();
        Expect.equal(rig.sentTo(path), 1);
        var first = lastId(rig);
        rig.transport.respond(409, refusal());
        Expect.equal(rig.sentTo(path), 1);           // no loop, and the other one would get the same answer
        Expect.equal(box.count(), 2);
        Expect.field(box.get(id) as Dictionary, "s", 0);
        rig.clock.now += 15 * 86400;
        send.invoke();
        Expect.equal(box.count(), 2);
        Expect.equal(rig.sentTo(path), 2);
        Expect.equal(lastId(rig), first);            // the frozen request
        rig.transport.respond(200, SyncAnswers.stored());
        rig.transport.respond(200, SyncAnswers.stored());
        Expect.equal(box.count(), 0);
        Expect.equal(rig.sentTo(path), 3);
    }
}

(:test)
function aWorkoutWaitsUntilTheAccountIsSetUp(logger as Logger) as Boolean {
    var rig = SetupRig.paired();
    var id = rig.strength();
    rig.strength();
    SetupRig.check(rig, rig.outbox, rig.sender.method(:sendAll), "/workouts", id);
    return true;
}

(:test)
function aRunWaitsUntilTheAccountIsSetUp(logger as Logger) as Boolean {
    var rig = SetupRig.paired();
    var id = rig.run();
    rig.run();
    SetupRig.check(rig, rig.runs, rig.runSender.method(:sendAll), "/runs", id);
    return true;
}

(:test)
function aRoutineWaitsUntilTheAccountIsSetUp(logger as Logger) as Boolean {
    var rig = SetupRig.paired();
    var id = rig.routine();
    rig.routine();
    SetupRig.check(rig, rig.mobility, rig.mobilitySender.method(:sendAll), "/mobility", id);
    return true;
}

// An older version of the app gave these up. After the update they go out by themselves, however old they are; an entry
// refused for its content does not, and is dropped after 14 days as before.
(:test)
function whatAnOlderVersionGaveUpForTheSetupIsSentAfterTheUpdate(logger as Logger) as Boolean {
    var rig = SetupRig.paired();
    var w = rig.strength();
    var r = rig.run();
    var m = rig.routine();
    var badRun = rig.run();
    var badRoutine = rig.routine();
    SetupRig.refuse(rig.outbox, w, Outbox.STATUS_REJECTED, "SETUP_REQUIRED");
    SetupRig.refuse(rig.runs, r, RunOutbox.STATUS_REJECTED, "SETUP_REQUIRED");
    SetupRig.refuse(rig.mobility, m, MobilityOutbox.STATUS_REJECTED, "SETUP_REQUIRED");
    SetupRig.refuse(rig.runs, badRun, RunOutbox.STATUS_REJECTED, "VALIDATION_ERROR");
    SetupRig.refuse(rig.mobility, badRoutine, MobilityOutbox.STATUS_REJECTED, "VALIDATION_ERROR");
    rig.clock.now += 20 * 86400;
    Expect.equal(rig.runs.stale(rig.clock.now).size(), 1);
    Expect.equal(rig.mobility.stale(rig.clock.now).size(), 1);
    rig.restart();
    rig.sender.sendAll();
    rig.transport.respond(200, SyncAnswers.stored());
    rig.runSender.sendAll();
    rig.transport.respond(201, {});
    rig.mobilitySender.sendAll();
    rig.transport.respond(201, {});
    Expect.equal(rig.uploads(), 3);
    Expect.equal(rig.waiting(), 0);
    Test.assert(!rig.runs.contains(badRun) && !rig.mobility.contains(badRoutine));
    return true;
}

// Waking up never reaches the entries of another account.
(:test)
function anotherAccountNeverWakesTheRefusedTrainings(logger as Logger) as Boolean {
    var rig = SetupRig.paired();
    var w = rig.strength();
    var r = rig.run();
    var m = rig.routine();
    SetupRig.refuse(rig.outbox, w, Outbox.STATUS_REJECTED, "SETUP_REQUIRED");
    SetupRig.refuse(rig.runs, r, RunOutbox.STATUS_REJECTED, "SETUP_REQUIRED");
    SetupRig.refuse(rig.mobility, m, MobilityOutbox.STATUS_REJECTED, "SETUP_REQUIRED");
    rig.signOut();
    rig.pairB();
    rig.clock.now += 20 * 86400;
    rig.sendEverything();
    Expect.equal(Uploads.waiting(rig.sender, rig.runSender, rig.mobilitySender), 0);
    Uploads.sendNow(rig.sender, rig.runSender, rig.mobilitySender);
    Expect.equal(rig.uploads(), 0);
    Expect.equal(rig.held(), 3);
    Expect.field(rig.runs.get(r) as Dictionary, "s", RunOutbox.STATUS_REJECTED);
    return true;
}

// "Send now" counts and tries everything that waits, also what was refused and is older than 14 days.
(:test)
function sendNowTriesRefusedRunsAndRoutinesToo(logger as Logger) as Boolean {
    var rig = SetupRig.paired();
    SetupRig.refuse(rig.runs, rig.run(), RunOutbox.STATUS_REJECTED, "VALIDATION_ERROR");
    SetupRig.refuse(rig.mobility, rig.routine(), MobilityOutbox.STATUS_REJECTED, "VALIDATION_ERROR");
    Expect.equal(Uploads.waiting(rig.sender, rig.runSender, rig.mobilitySender), 2);
    rig.sendEverything();
    Expect.equal(rig.uploads(), 0);                  // not by themselves
    rig.clock.now += 15 * 86400;
    Uploads.sendNow(rig.sender, rig.runSender, rig.mobilitySender);
    rig.transport.respond(201, {});
    rig.transport.respond(201, {});
    Expect.equal(rig.sentTo("/runs"), 1);
    Expect.equal(rig.sentTo("/mobility"), 1);
    Expect.equal(rig.waiting(), 0);
    return true;
}

(:test)
function healthValuesWaitUntilTheAccountIsSetUp(logger as Logger) as Boolean {
    var h = new HealthRig(true);
    h.health.add("w1", { "calories_kcal" => 300 }, 1);
    h.health.add("w2", { "calories_kcal" => 200 }, 1);
    h.sender.sendAll();
    h.rig.transport.respond(200, HealthAnswers.device(true));
    var sent = h.rig.transport.sentCount();
    h.rig.transport.respond(409, SetupRig.refusal());
    Expect.equal(h.health.count(), 2);
    Expect.equal(h.rig.transport.sentCount(), sent);   // the second one waits as well
    h.sender.sendAll();
    h.rig.transport.respond(200, HealthAnswers.device(true));
    h.rig.transport.respond(200, HealthAnswers.stored());
    Expect.equal(h.health.count(), 1);
    return true;
}
