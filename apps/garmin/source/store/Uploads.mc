import Toybox.Lang;

// "Send now" is for everything that waits on the watch: strength and cardio, runs, mobility.
module Uploads {
    function waiting(workouts as OutboxSender, runs as RunSender, mobility as MobilitySender) as Number {
        return workouts.pendingCount() + runs.pendingCount() + mobility.outbox().count();
    }

    function sendNow(workouts as OutboxSender, runs as RunSender, mobility as MobilitySender) as Void {
        workouts.sendNow();
        runs.sendNow();
        mobility.sendNow();
    }
}
