import Toybox.Lang;
import Toybox.Test;

// Finding 5 of the audit of 22.12.2026, with nothing but what the app had then: a workout and a free run wait on the
// watch (no phone), the watch is disconnected and connected to another account. Before the fix both requests went
// out with the token of the second account.
(:test)
function aWaitingWorkoutAndRunAreNotSentAfterConnectingAnotherAccount(logger as Logger) as Boolean {
    var rig = new PairingRig(false);
    rig.restartPaired();                                         // account "Arnold · ab12"
    var journal = new Journal(rig.store);
    var outbox = new Outbox(rig.store);
    var rejected = new CallCounter();
    var sender = new OutboxSender(rig.client, outbox, journal, rig.clock, rejected.method(:onCall));
    var runs = new RunOutbox(rig.store);
    var runSender = new RunSender(rig.client, runs, new RunJournal(rig.store), rig.clock, rejected.method(:onCall));
    outbox.add("11111111-1111-4111-8111-111111111111", { "request_id" => "gw_1" }, rig.clock.now);
    runs.add("22222222-2222-4222-8222-222222222222", { "request_id" => "gr_2" }, rig.clock.now);

    rig.controller.signOut();
    rig.transport.respond(200, { "unpaired" => true });
    rig.showCode();
    rig.tick(5);
    var other = rig.tokenAnswer();
    other["access_token"] = "arn_w_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    other["device_id"] = "dev_2";
    other["account_label"] = "Arnold · cd34";
    rig.transport.respond(200, other);
    Test.assert(rig.controller.isPaired());

    var before = rig.transport.sentCount();
    sender.sendAll();
    runSender.sendAll();
    Expect.equal(rig.transport.sentCount(), before);             // nothing of the first account goes out
    Test.assert(outbox.contains("11111111-1111-4111-8111-111111111111"));   // and nothing is lost
    Test.assert(runs.contains("22222222-2222-4222-8222-222222222222"));
    return true;
}
