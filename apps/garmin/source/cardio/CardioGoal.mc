import Toybox.Lang;
import Toybox.WatchUi;

// What a cardio session on the watch is for: a session of the plan, the easy minutes after a strength day, or free.
class CardioGoal {
    var modality as String or Null = null;      // "bike", "cross_trainer", "rowing", "walking", "other"; null: not known
    var minutes as Number or Null = null;       // planned minutes; null: free
    var planVersion as String or Null = null;   // with `order`: the session of the plan (POST /cardio)
    var order as Number or Null = null;
    var afterStrength as Boolean = false;
    var weekday as Number or Null = null;

    function initialize() {
    }

    static function free(kind as String or Null) as CardioGoal {
        var goal = new CardioGoal();
        goal.modality = kind;
        return goal;
    }

    static function finisher(target as Number) as CardioGoal {
        var goal = new CardioGoal();
        goal.minutes = target;
        goal.afterStrength = true;
        return goal;
    }

    // An entry of the directory's `cardio`; without `o` (older server) it is a note only.
    static function planned(entry as Dictionary, version as String) as CardioGoal {
        var goal = new CardioGoal();
        goal.modality = entry["mod"] as String;
        goal.minutes = entry["m"] as Number;
        if (entry["o"] instanceof Number) {
            goal.planVersion = version;
            goal.order = entry["o"] as Number;
        }
        if (entry["wd"] instanceof Number) {
            goal.weekday = entry["wd"] as Number;
        }
        return goal;
    }

    function name() as String {
        return CardioText.modality(modality == null ? "" : modality as String);
    }
}

// What the start screen shows of the plan's cardio, and what was done on this watch.
//
// The server says when a planned session was last done (`ld`), but the directory is only loaded when the app opens.
// Until then the watch remembers it itself:
//   cardio:notes  { "p": plan version, "o": { order: local day }, "s": strength day saved last, "sd": its local day,
//                   "f": local day the cardio after strength was done }
class CardioNotes {
    private var _store as KeyValueStore;

    function initialize(store as KeyValueStore) {
        _store = store;
    }

    hidden function read() as Dictionary {
        var raw = _store.getValue(StoreKeys.CARDIO_NOTES);
        return raw instanceof Dictionary ? raw as Dictionary : {} as Dictionary;
    }

    hidden function write(notes as Dictionary) as Void {
        _store.setValue(StoreKeys.CARDIO_NOTES, notes as Toybox.Application.Storage.ValueType);
    }

    // A strength training was saved: the cardio after it is next.
    function strengthSaved(dayId as String, localDay as Number) as Void {
        var notes = read();
        notes["s"] = dayId;
        notes["sd"] = localDay;
        notes.remove("f");
        write(notes);
    }

    // The local day this strength day was last saved on this watch, or null.
    function strengthDay(dayId as String) as Number or Null {
        var notes = read();
        if (!dayId.equals(notes["s"] as Object or Null) || !(notes["sd"] instanceof Number)) {
            return null;
        }
        return notes["sd"] as Number;
    }

    function done(goal as CardioGoal, localDay as Number) as Void {
        var notes = read();
        if (goal.afterStrength) {
            notes["f"] = localDay;
        } else if (goal.order != null) {
            var version = goal.planVersion as String;
            var days = notes["o"] as Object or Null;
            if (!(days instanceof Dictionary) || !version.equals(notes["p"] as Object or Null)) {
                days = {} as Dictionary;
            }
            (days as Dictionary).put(goal.order as Number, localDay);
            notes["p"] = version;
            notes["o"] = days;
        } else {
            return;
        }
        write(notes);
    }

    // The strength day saved on this watch today whose cardio is still open, or null.
    function openAfter(localDay as Number) as String or Null {
        var notes = read();
        if (!(notes["s"] instanceof String) || !(notes["sd"] instanceof Number) || (notes["sd"] as Number) != localDay || notes["f"] instanceof Number) {
            return null;
        }
        return notes["s"] as String;
    }

    // Whether a session of the plan was done in the week of `localDay`, by the server's word or this watch's.
    function doneThisWeek(entry as Dictionary, version as String, localDay as Number) as Boolean {
        var last = entry["ld"];
        if (last instanceof String) {
            var number = RunDate.dayNumber(last as String);
            if (number != null && CardioWeek.of(number as Number) == CardioWeek.of(localDay)) {
                return true;
            }
        }
        var notes = read();
        var days = notes["o"] as Object or Null;
        if (!(days instanceof Dictionary) || !(entry["o"] instanceof Number) || !version.equals(notes["p"] as Object or Null)) {
            return false;
        }
        var noted = (days as Dictionary)[entry["o"] as Number];
        if (!(noted instanceof Number)) {
            return false;
        }
        return CardioWeek.of(noted as Number) == CardioWeek.of(localDay);
    }
}

// Weeks run from Monday to Sunday, like everywhere in Arnold. Day 0 (1970-01-01) was a Thursday.
module CardioWeek {
    function of(localDay as Number) as Number {
        return (localDay + 3) / 7;
    }

    // ISO weekday: 1 Monday to 7 Sunday.
    function weekday(localDay as Number) as Number {
        return (localDay + 3) % 7 + 1;
    }
}
