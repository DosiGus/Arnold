import Toybox.Application;
import Toybox.Lang;

// Finished runs waiting to be sent (RUN-018), after the outbox of the strength part: each entry holds the request of
// POST /runs, built once and frozen, so a repeated send is the same request and Arnold never gets a run twice.
// An entry is removed only after the server confirmed it (or said it has the run already).
//
//   rout:index   ids (the run uuids), oldest first
//   rout:<id>    { "u": uuid, "b": request, "t": saved at, "n": tries, "s": status, "e": error code, "m": error text,
//                  "o": account stamp }
class RunOutbox extends OwnedOutbox {
    enum Status {
        STATUS_READY,       // to be sent (again)
        STATUS_REJECTED     // the server refused it for good; shown, dropped after 14 days
    }

    const STALE_AFTER_S as Number = 14 * 24 * 3600;

    function initialize(store as KeyValueStore) {
        OwnedOutbox.initialize(store);
    }

    function indexKey() as String {
        return StoreKeys.RUN_OUTBOX_INDEX;
    }

    function entryKey(id as String) as String {
        return StoreKeys.runOutbox(id);
    }

    function readable(entry as Dictionary) as Boolean {
        if (entry["b"] instanceof Dictionary && entry["t"] instanceof Number && entry["s"] instanceof Number && entry["n"] instanceof Number) {
            return true;
        }
        return false;
    }

    // Saves a new entry with the frozen request: the entry first, then the index. Nothing happens when the run is in
    // the outbox already (building the result twice never makes a second request).
    function add(id as String, request as Dictionary, now as Number) as Boolean {
        if (contains(id)) {
            return false;
        }
        put(id, { "u" => id, "b" => request, "t" => now, "n" => 0, "s" => STATUS_READY });
        return true;
    }

    // Refused entries older than 14 days; never one that only waits for the account to be set up.
    function stale(now as Number) as Array<String> {
        var out = [] as Array<String>;
        var all = ids();
        for (var i = 0; i < all.size(); i++) {
            var entry = get(all[i]) as Dictionary;
            if ((entry["s"] as Number) == STATUS_REJECTED && !needsSetup(entry["e"] as Object or Null) && now - (entry["t"] as Number) >= STALE_AFTER_S) {
                out.add(all[i]);
            }
        }
        return out;
    }
}
