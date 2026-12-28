import Toybox.Application;
import Toybox.Lang;

// What the four outboxes share (workouts, runs, mobility, health values): an index of ids, oldest first, and one
// frozen request per id. Every entry carries the stamp of the account it was recorded for ("o", see Owners).
//
// ids() and count() only know the entries of the account connected now, so nothing that sends, counts or asks can
// reach an entry of another account. held() lists the rest: entries of another account and entries without a stamp.
// get(), contains() and remove() work on any entry (saving twice must still find the first one).
class OwnedOutbox {
    protected var _store as KeyValueStore;
    protected var _owners as Owners;

    function initialize(store as KeyValueStore) {
        _store = store;
        _owners = new Owners(store);
    }

    // The storage key of the index and of one entry; each outbox names its own.
    function indexKey() as String {
        return "";
    }

    function entryKey(id as String) as String {
        return id;
    }

    // Whether a stored value is a readable entry of this outbox.
    function readable(entry as Dictionary) as Boolean {
        if (entry["b"] instanceof Dictionary && entry["t"] instanceof Number) {
            return true;
        }
        return false;
    }

    function store() as KeyValueStore {
        return _store;
    }

    function owners() as Owners {
        return _owners;
    }

    function get(id as String) as Dictionary or Null {
        var raw = _store.getValue(entryKey(id));
        if (!(raw instanceof Dictionary) || !readable(raw as Dictionary)) {
            return null;
        }
        return raw as Dictionary;
    }

    function contains(id as String) as Boolean {
        return get(id) != null;
    }

    // Ids of the readable entries of the account connected now, oldest first.
    function ids() as Array<String> {
        return select(true);
    }

    // Ids of the readable entries that are not sent: another account's, or without a stamp.
    function held() as Array<String> {
        return select(false);
    }

    function count() as Number {
        return ids().size();
    }

    function ownerState(id as String) as Owners.State {
        var entry = get(id);
        return _owners.stateOf(entry == null ? null : (entry as Dictionary)["o"] as Object or Null);
    }

    function update(id as String, entry as Dictionary) as Void {
        _store.setValue(entryKey(id), entry as Application.Storage.ValueType);
    }

    // The server refused because the account is not set up at the moment. That passes: such an entry is never given up.
    static function needsSetup(code as Object or Null) as Boolean {
        return code instanceof String && (code as String).equals("SETUP_REQUIRED");
    }

    // Makes refused entries of the account connected now ready again, with the same frozen request: all of them, or
    // only those an older version of the app gave up because the account was not set up.
    function wake(rejected as Number, ready as Number, all as Boolean) as Void {
        var mine = ids();
        for (var i = 0; i < mine.size(); i++) {
            var entry = get(mine[i]) as Dictionary;
            var status = entry["s"];
            if (status instanceof Number && (status as Number) == rejected && (all || needsSetup(entry["e"] as Object or Null))) {
                entry["s"] = ready;
                entry.remove("e");
                entry.remove("m");
                update(mine[i], entry);
            }
        }
    }

    // Changes the stamp of an entry (the user answered whose it is, or the server named the account key).
    function setStamp(id as String, stamp as String) as Void {
        var entry = get(id);
        if (entry != null) {
            (entry as Dictionary)["o"] = stamp;
            update(id, entry as Dictionary);
        }
    }

    function remove(id as String) as Void {
        var list = rawIds();
        list.remove(id);
        if (list.size() == 0) {
            _store.deleteValue(indexKey());
        } else {
            _store.setValue(indexKey(), list as Application.Storage.ValueType);
        }
        _store.deleteValue(entryKey(id));
    }

    // Every id of the index, readable or not, of any account.
    function rawIds() as Array<String> {
        var raw = _store.getValue(indexKey());
        var list = [] as Array<String>;
        if (raw instanceof Array) {
            for (var i = 0; i < (raw as Array).size(); i++) {
                if ((raw as Array)[i] instanceof String) {
                    list.add((raw as Array)[i] as String);
                }
            }
        }
        return list;
    }

    // Saves a new entry with the stamp of its training: the entry first, then the index.
    protected function put(id as String, entry as Dictionary) as Void {
        _owners.stamp(id, entry);
        _store.setValue(entryKey(id), entry as Application.Storage.ValueType);
        var list = rawIds();
        list.add(id);
        _store.setValue(indexKey(), list as Application.Storage.ValueType);
    }

    hidden function select(mine as Boolean) as Array<String> {
        var all = rawIds();
        var list = [] as Array<String>;
        for (var i = 0; i < all.size(); i++) {
            var entry = get(all[i]);
            if (entry != null && _owners.isMine((entry as Dictionary)["o"] as Object or Null) == mine) {
                list.add(all[i]);
            }
        }
        return list;
    }
}
