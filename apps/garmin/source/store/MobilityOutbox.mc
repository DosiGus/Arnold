import Toybox.Application;
import Toybox.Lang;

// Finished mobility routines waiting to be sent (MOB-010), after RunOutbox: each entry holds the request of
// POST /mobility, built once and frozen (request_id "gm_" + uuid), so a repeated send is the same request.
// An entry is removed only after the server confirmed it (or said it has the routine already).
//
//   mout:index   uuids, oldest first
//   mout:<uuid>  { "u": uuid, "b": request, "t": saved at, "n": tries, "s": status, "i": session id, "d": local date,
//                  "e": error code, "m": error text, "o": account stamp }
class MobilityOutbox extends OwnedOutbox {
    enum Status {
        STATUS_READY,       // to be sent (again)
        STATUS_REJECTED     // the server refused it for good; dropped after 14 days
    }

    const STALE_AFTER_S as Number = 14 * 24 * 3600;

    function initialize(store as KeyValueStore) {
        OwnedOutbox.initialize(store);
    }

    function indexKey() as String {
        return StoreKeys.MOB_OUTBOX_INDEX;
    }

    function entryKey(id as String) as String {
        return StoreKeys.mobOutbox(id);
    }

    function readable(entry as Dictionary) as Boolean {
        if (entry["b"] instanceof Dictionary && entry["t"] instanceof Number && entry["s"] instanceof Number && entry["n"] instanceof Number) {
            return true;
        }
        return false;
    }

    // Freezes the request of a result (once; a second call with the same uuid does nothing): the entry first, then the index.
    function addResult(result as Dictionary, now as Number) as Boolean {
        var id = result["session_uuid"] as String;
        if (get(id) != null) {
            return false;
        }
        put(id, { "u" => id, "b" => MobilityHandover.request(result), "t" => now, "n" => 0, "s" => STATUS_READY,
            "i" => result["session_id"], "d" => result["workout_date_local"] } as Dictionary);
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
