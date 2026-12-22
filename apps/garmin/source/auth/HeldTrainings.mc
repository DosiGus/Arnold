import Toybox.Application;
import Toybox.Lang;

// The trainings on the watch that are not sent because they do not belong to the account connected now (Owners):
// counting them, and what the user can decide about them. Health values follow their training silently.
module HeldTrainings {
    const ASK_AGAIN_S as Number = 14 * 24 * 3600;

    // The three outboxes of trainings, then the one of the health values.
    function outboxes(store as KeyValueStore) as Array<OwnedOutbox> {
        return [new Outbox(store), new RunOutbox(store), new MobilityOutbox(store), new HealthOutbox(store)] as Array<OwnedOutbox>;
    }

    // How many trainings wait in the given state (OWNER_FOREIGN or OWNER_UNKNOWN). Health values are not counted.
    function count(store as KeyValueStore, state as Owners.State) as Number {
        var boxes = outboxes(store);
        var n = 0;
        for (var b = 0; b < 3; b++) {
            var held = boxes[b].held();
            for (var i = 0; i < held.size(); i++) {
                if (boxes[b].ownerState(held[i]) == state) {
                    n++;
                }
            }
        }
        return n;
    }

    // "Yes, they are mine": the entries without a stamp get the stamp of the account connected now and go out.
    function adoptUnknown(store as KeyValueStore) as Void {
        var stamp = new Owners(store).current();
        if (stamp != null) {
            stampUnknown(store, stamp as String);
        }
    }

    // "No": the entries without a stamp count as another account's from now on. They stay on the watch.
    function disownUnknown(store as KeyValueStore) as Void {
        stampUnknown(store, OwnerStamps.NOT_MINE);
    }

    // The trainings of other accounts are thrown away, with their health values and what their journals still hold.
    function discardForeign(store as KeyValueStore) as Void {
        var boxes = outboxes(store);
        for (var b = 0; b < boxes.size(); b++) {
            var held = boxes[b].held();
            for (var i = 0; i < held.size(); i++) {
                if (boxes[b].ownerState(held[i]) != Owners.OWNER_FOREIGN) {
                    continue;
                }
                boxes[b].remove(held[i]);
                if (b == 0) {
                    new Journal(store).discard(held[i]);
                } else if (b == 1) {
                    new RunJournal(store).discard(held[i]);
                }
            }
        }
    }

    // The server named the account key of this pairing: what was stamped with its older stamp gets the key.
    function restamp(store as KeyValueStore, from as String, to as String) as Void {
        var boxes = outboxes(store);
        for (var b = 0; b < boxes.size(); b++) {
            var all = boxes[b].rawIds();
            for (var i = 0; i < all.size(); i++) {
                var entry = boxes[b].get(all[i]);
                if (entry != null && from.equals((entry as Dictionary)["o"] as Object or Null)) {
                    boxes[b].setStamp(all[i], to);
                }
            }
        }
        var active = [StoreKeys.ACTIVE_SESSION, StoreKeys.RUN_ACTIVE, StoreKeys.MOB_ACTIVE, StoreKeys.CARDIO_ACTIVE];
        for (var a = 0; a < active.size(); a++) {
            var id = store.getValue(active[a]);
            if (id instanceof String && from.equals(store.getValue(StoreKeys.owner(id as String)) as Object or Null)) {
                store.setValue(StoreKeys.owner(id as String), to);
            }
        }
    }

    // Whether the user should be asked (again) about the trainings of other accounts: once per connection and number
    // of trainings, and again after 14 days.
    function shouldAskForeign(store as KeyValueStore, foreign as Number, now as Number) as Boolean {
        if (foreign == 0) {
            return false;
        }
        var asked = store.getValue(StoreKeys.OWNER_ASKED);
        var mine = new Owners(store).current();
        if (!(asked instanceof Dictionary) || mine == null) {
            return mine != null;
        }
        var a = asked as Dictionary;
        if (!(mine as String).equals(a["k"] as Object or Null) || !(a["n"] instanceof Number) || (a["n"] as Number) != foreign) {
            return true;
        }
        if (!(a["t"] instanceof Number)) {
            return true;
        }
        return now - (a["t"] as Number) >= ASK_AGAIN_S;
    }

    function markAsked(store as KeyValueStore, foreign as Number, now as Number) as Void {
        var mine = new Owners(store).current();
        if (mine != null) {
            var entry = { "k" => mine as String, "n" => foreign, "t" => now } as Dictionary;
            store.setValue(StoreKeys.OWNER_ASKED, entry as Application.Storage.ValueType);
        }
    }

    function stampUnknown(store as KeyValueStore, stamp as String) as Void {
        var boxes = outboxes(store);
        var ids = [] as Array<String>;
        for (var b = 0; b < 3; b++) {
            var held = boxes[b].held();
            for (var i = 0; i < held.size(); i++) {
                if (boxes[b].ownerState(held[i]) == Owners.OWNER_UNKNOWN) {
                    boxes[b].setStamp(held[i], stamp);
                    ids.add(held[i]);
                }
            }
        }
        // Health values without a stamp follow the training they belong to; without one they stay held and grow old.
        for (var j = 0; j < ids.size(); j++) {
            if (boxes[3].ownerState(ids[j]) == Owners.OWNER_UNKNOWN && boxes[3].contains(ids[j])) {
                boxes[3].setStamp(ids[j], stamp);
            }
        }
    }
}
