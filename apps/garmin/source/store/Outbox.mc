import Toybox.Application;
import Toybox.Lang;

// Finished workouts waiting to be sent (UMSETZUNG 7.3, 07 D-08). Each entry holds
// the upload request, built once and frozen: a repeated send is the same request,
// so the server never stores a workout twice. An entry is removed only after the
// server confirmed it (or the user discarded the workout).
//
//   out:index   ids (the workout uuids), oldest first
//   out:<id>    { "u": uuid, "b": request, "t": saved at, "n": tries, "s": status,
//                 "e": error code, "m": error text, "q": asked about it at, "o": account stamp }
class Outbox extends OwnedOutbox {
    enum Status {
        STATUS_READY,       // to be sent (again)
        STATUS_DUPLICATE,   // the server has the same workout already: ask the user
        STATUS_UNUSUAL,     // unusual values: ask the user
        STATUS_REJECTED     // the server refused it; shown, sent again on "Send now"
    }

    const STALE_AFTER_S as Number = 14 * 24 * 3600;

    function initialize(store as KeyValueStore) {
        OwnedOutbox.initialize(store);
    }

    function indexKey() as String {
        return StoreKeys.OUTBOX_INDEX;
    }

    function entryKey(id as String) as String {
        return StoreKeys.outbox(id);
    }

    function readable(entry as Dictionary) as Boolean {
        if (entry["b"] instanceof Dictionary && entry["t"] instanceof Number && entry["s"] instanceof Number) {
            return true;
        }
        return false;
    }

    // Saves a new entry with a frozen request: the entry first, then the index.
    // Nothing happens if the workout is in the outbox already (saving twice never builds a second request).
    function add(id as String, request as Dictionary, now as Number) as Boolean {
        if (contains(id)) {
            return false;
        }
        put(id, { "u" => id, "b" => request, "t" => now, "n" => 0, "s" => STATUS_READY, "q" => now });
        return true;
    }

    // Entries that waited longer than 14 days since they were saved or last asked about.
    function stale(now as Number) as Array<String> {
        var out = [] as Array<String>;
        var all = ids();
        for (var i = 0; i < all.size(); i++) {
            var entry = get(all[i]) as Dictionary;
            var asked = entry["q"] instanceof Number ? entry["q"] as Number : entry["t"] as Number;
            if (now - asked >= STALE_AFTER_S) {
                out.add(all[i]);
            }
        }
        return out;
    }
}
