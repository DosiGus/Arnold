import Toybox.Application;
import Toybox.Lang;

// Which account a training on this watch belongs to. Nothing recorded for one account may ever be sent with the
// token of another, and nothing may be lost because the watch was connected again.
//
// Every training gets a stamp when it starts: the key of the account the watch was connected to at that moment.
//
//   own:<uuid>   stamp of a training in progress (written before its journal, removed with it)
//   "o"          the same stamp, copied into each frozen request of an outbox
//
// A stamp is the account key of the server (24 hex characters, the same for every pairing of one account) or, for a
// pairing made with an older server, "L:" + the account label. An entry is sent only while its stamp names the
// account the watch is connected to now. Entries of another account stay on the watch untouched (the user is told and
// can throw them away); they go out again when their account is connected again. Entries of an older app version
// have no stamp: the watch cannot know whose they are, so it asks once before they are sent.
// Without a connection nothing is "mine" (fail closed).
module OwnerStamps {
    const NOT_MINE as String = "x";   // the user said an entry without a stamp is not theirs
}

class Owners {
    enum State {
        OWNER_MINE,      // stamped with the account connected now: may be sent
        OWNER_FOREIGN,   // stamped with another account: held
        OWNER_UNKNOWN    // no stamp (saved by an older app version): held until the user decides
    }

    const LABEL_PREFIX as String = "L:";
    const DEVICE_PREFIX as String = "D:";

    private var _store as KeyValueStore;

    function initialize(store as KeyValueStore) {
        _store = store;
    }

    // The stamp new trainings get, or null while the watch is not connected.
    function current() as String or Null {
        var auth = authEntry();
        if (auth == null) {
            return null;
        }
        var key = (auth as Dictionary)["account_key"];
        if (key instanceof String && (key as String).length() > 0) {
            return key as String;
        }
        var label = (auth as Dictionary)["account_label"];
        if (label instanceof String && (label as String).length() > 0) {
            return LABEL_PREFIX + (label as String);
        }
        return DEVICE_PREFIX + ((auth as Dictionary)["device_id"] as String);
    }

    // A training starts: it belongs to the account connected now. Written before the journal of the training.
    function claim(uuid as String) as Void {
        var stamp = current();
        if (stamp != null) {
            _store.setValue(StoreKeys.owner(uuid), stamp as String);
        }
    }

    // The stamp of a training in progress, or null (none: an older app version started it).
    function stampOf(uuid as String) as String or Null {
        var stamp = _store.getValue(StoreKeys.owner(uuid));
        return stamp instanceof String ? stamp as String : null;
    }

    function release(uuid as String) as Void {
        _store.deleteValue(StoreKeys.owner(uuid));
    }

    // Puts the stamp of the training into a new outbox entry. A training that has a journal but no stamp was started
    // by an older app version (or without a connection): nobody knows whose it is, so the entry stays without a stamp
    // and is asked about. A training nothing was journalled of is frozen in the moment it happens: it belongs to the
    // account connected now.
    function stamp(uuid as String, entry as Dictionary) as Void {
        var own = stampOf(uuid);
        if (own == null && !hasJournal(uuid)) {
            own = current();
        }
        if (own != null) {
            entry["o"] = own;
        }
    }

    // Where a stamp (the "o" of an outbox entry, or stampOf) stands against the account connected now.
    function stateOf(stamp as Object or Null) as State {
        if (!(stamp instanceof String)) {
            return OWNER_UNKNOWN;
        }
        return matches(stamp as String, authEntry()) ? OWNER_MINE : OWNER_FOREIGN;
    }

    function isMine(stamp as Object or Null) as Boolean {
        return stateOf(stamp) == OWNER_MINE;
    }

    // The value of X-Arnold-Account for an entry: its stamp when that is an account key of the server, else null.
    // The server refuses the request when the key is not the one of the token's account.
    static function headerOf(entry as Dictionary) as String or Null {
        var stamp = entry["o"];
        if (stamp instanceof String && isAccountKey(stamp as String)) {
            return stamp as String;
        }
        return null;
    }

    static function isAccountKey(text as String) as Boolean {
        if (text.length() != 24) {
            return false;
        }
        var chars = text.toCharArray();
        for (var i = 0; i < chars.size(); i++) {
            var c = chars[i];
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
                return false;
            }
        }
        return true;
    }

    hidden function hasJournal(uuid as String) as Boolean {
        return _store.getValue(StoreKeys.sessionHead(uuid)) != null || _store.getValue(StoreKeys.runHead(uuid)) != null
            || _store.getValue(StoreKeys.mobHead(uuid)) != null || _store.getValue(StoreKeys.cardioHead(uuid)) != null;
    }

    hidden function authEntry() as Dictionary or Null {
        var raw = _store.getValue(StoreKeys.AUTH);
        if (!(raw instanceof Dictionary)) {
            return null;
        }
        var auth = raw as Dictionary;
        var token = auth["token"];
        if (!(token instanceof String) || !(auth["device_id"] instanceof String)) {
            return null;
        }
        return auth;
    }

    hidden function matches(stamp as String, auth as Dictionary or Null) as Boolean {
        if (auth == null) {
            return false;
        }
        var a = auth as Dictionary;
        var key = a["account_key"];
        if (key instanceof String && (key as String).length() > 0 && stamp.equals(key as String)) {
            return true;
        }
        var label = a["account_label"];
        if (label instanceof String && (label as String).length() > 0 && stamp.equals(LABEL_PREFIX + (label as String))) {
            return true;
        }
        return stamp.equals(DEVICE_PREFIX + (a["device_id"] as String));
    }
}
