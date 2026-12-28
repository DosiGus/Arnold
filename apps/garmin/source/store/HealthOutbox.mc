import Toybox.Application;
import Toybox.Lang;

// Health values of finished workouts waiting to be sent (GAR-B4-02, UMSETZUNG 3.4).
// Same idea as the workout outbox, but separate: a problem here never touches the
// workout upload. Each entry holds the frozen request body.
//
//   hout:index   ids (the workout uuids), oldest first
//   hout:<id>    { "u": uuid, "b": request, "t": saved at, "n": tries, "o": account stamp }
class HealthOutbox extends OwnedOutbox {
    const STALE_AFTER_S as Number = 14 * 24 * 3600;
    const RENEW_AFTER_S as Number = 24 * 3600;

    function initialize(store as KeyValueStore) {
        OwnedOutbox.initialize(store);
    }

    function indexKey() as String {
        return StoreKeys.HEALTH_INDEX;
    }

    function entryKey(id as String) as String {
        return StoreKeys.healthOutbox(id);
    }

    // Saving twice never builds a second entry (a workout saved again from the summary).
    function add(id as String, request as Dictionary, now as Number) as Boolean {
        if (contains(id)) {
            return false;
        }
        put(id, { "u" => id, "b" => request, "t" => now, "n" => 0 });
        return true;
    }

    function countTry(id as String) as Void {
        var entry = get(id);
        if (entry != null) {
            (entry as Dictionary)["n"] = ((entry as Dictionary)["n"] as Number) + 1;
            update(id, entry as Dictionary);
        }
    }

    // The account connected now gave no consent (or withdrew it): its values go. Values of another account stay
    // until that account decides, or until they are too old.
    function clear() as Void {
        var mine = ids();
        for (var i = 0; i < mine.size(); i++) {
            remove(mine[i]);
        }
    }

    // Entries older than 14 days are dropped, whoever they belong to: the values lose their meaning. Not while their
    // training still waits on the watch: the server takes the values only after it, so the 14 days begin once it is gone.
    function prune(now as Number) as Void {
        var all = rawIds();
        for (var i = 0; i < all.size(); i++) {
            var entry = get(all[i]);
            if (entry == null) {
                remove(all[i]);
                continue;
            }
            var age = now - ((entry as Dictionary)["t"] as Number);
            if (trainingWaits(all[i])) {
                if (age >= RENEW_AFTER_S) {
                    (entry as Dictionary)["t"] = now;
                    update(all[i], entry as Dictionary);
                }
            } else if (age >= STALE_AFTER_S) {
                remove(all[i]);
            }
        }
    }

    // The strength or cardio workout or the run of these values is still in its outbox (of any account).
    hidden function trainingWaits(id as String) as Boolean {
        return new Outbox(_store).contains(id) || new RunOutbox(_store).contains(id);
    }
}
