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

    function initialize(store as KeyValueStore) {
        OwnedOutbox.initialize(store);
    }

    function indexKey() as String {
        return StoreKeys.HEALTH_INDEX;
    }

    function entryKey(id as String) as String {
        return StoreKeys.healthOutbox(id);
    }

    function store() as KeyValueStore {
        return _store;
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

    // Entries older than 14 days are dropped, whoever they belong to: the values lose their meaning.
    function prune(now as Number) as Void {
        var all = rawIds();
        for (var i = 0; i < all.size(); i++) {
            var entry = get(all[i]);
            if (entry == null || now - ((entry as Dictionary)["t"] as Number) >= STALE_AFTER_S) {
                remove(all[i]);
            }
        }
    }
}
