import Toybox.Lang;
import Toybox.WatchUi;

// The questions the sending can ask the user (UMSETZUNG 3.1, PRD S-04): the same
// workout is in the history already; unusual values; a workout that was never sent
// for 14 days. Each question is asked once per run of the app and entry.
module SyncPrompts {
    var asked as Dictionary = {};

    // Asks what the outbox needs answered. Called when a screen shows or the sending changes.
    function check(sender as OutboxSender) as Void {
        var outbox = sender.outbox();
        var ids = outbox.ids();
        for (var i = 0; i < ids.size(); i++) {
            var entry = outbox.get(ids[i]) as Dictionary;
            var status = entry["s"] as Number;
            var key = ids[i] + ":" + status.toString();
            if (asked.hasKey(key)) {
                continue;
            }
            if (status == Outbox.STATUS_DUPLICATE) {
                asked[key] = true;
                ask(Rez.Strings.PromptDuplicate, new SyncAnswerDelegate(sender, ids[i], SyncAnswerDelegate.KIND_DUPLICATE));
                return;
            }
            if (status == Outbox.STATUS_UNUSUAL) {
                asked[key] = true;
                ask(Rez.Strings.PromptUnusual, new SyncAnswerDelegate(sender, ids[i], SyncAnswerDelegate.KIND_UNUSUAL));
                return;
            }
        }
    }

    // A workout that waited 14 days without being sent: keep or discard.
    function checkStale(sender as OutboxSender, now as Number) as Void {
        var stale = sender.outbox().stale(now);
        for (var i = 0; i < stale.size(); i++) {
            var key = "stale:" + stale[i];
            if (asked.hasKey(key)) {
                continue;
            }
            asked[key] = true;
            ask(Rez.Strings.PromptStale, new SyncAnswerDelegate(sender, stale[i], SyncAnswerDelegate.KIND_STALE));
            return;
        }
    }

    function ask(message as ResourceId, delegate as SyncAnswerDelegate) as Void {
        WatchUi.pushView(new WatchUi.Confirmation(WatchUi.loadResource(message) as String), delegate, WatchUi.SLIDE_UP);
    }
}

class SyncAnswerDelegate extends WatchUi.ConfirmationDelegate {
    enum Kind {
        KIND_DUPLICATE,
        KIND_UNUSUAL,
        KIND_STALE
    }

    private var _sender as OutboxSender;
    private var _uuid as String;
    private var _kind as Number;

    function initialize(sender as OutboxSender, uuid as String, kind as Number) {
        ConfirmationDelegate.initialize();
        _sender = sender;
        _uuid = uuid;
        _kind = kind;
    }

    function onResponse(response as WatchUi.Confirm) as Boolean {
        answer(response == WatchUi.CONFIRM_YES);
        return true;
    }

    // yes: save anyway / the values are right / discard the old workout.
    function answer(yes as Boolean) as Void {
        if (_kind == KIND_DUPLICATE) {
            if (yes) {
                _sender.confirmDuplicate(_uuid);
            } else {
                _sender.discard(_uuid);
            }
        } else if (_kind == KIND_UNUSUAL) {
            if (yes) {
                _sender.confirmUnusual(_uuid);
            } else {
                _sender.backToSummary(_uuid);
            }
        } else if (yes) {
            _sender.discard(_uuid);
        } else {
            _sender.keep(_uuid);
        }
    }
}

// The questions about trainings that are not sent because they do not belong to the account connected now
// (Owners). Trainings saved by an older app version carry no account: the watch asks once whether they go to the
// connected account. Trainings of another account stay on the watch; the user is told and can delete them.
module OwnerPrompts {
    var askedUnknown as Boolean = false;

    // Asks at most one question. True when one was asked.
    function check(store as KeyValueStore, label as String, now as Number) as Boolean {
        var unknown = HeldTrainings.count(store, Owners.OWNER_UNKNOWN);
        if (unknown > 0 && !askedUnknown) {
            askedUnknown = true;
            var text = Lang.format(WatchUi.loadResource(Rez.Strings.PromptOwnerUnknown) as String, [label]);
            WatchUi.pushView(new WatchUi.Confirmation(text), new OwnerAnswerDelegate(store, true), WatchUi.SLIDE_UP);
            return true;
        }
        var foreign = HeldTrainings.count(store, Owners.OWNER_FOREIGN);
        if (HeldTrainings.shouldAskForeign(store, foreign, now)) {
            HeldTrainings.markAsked(store, foreign, now);
            var question = Lang.format(WatchUi.loadResource(Rez.Strings.PromptOwnerForeign) as String, [foreign]);
            WatchUi.pushView(new WatchUi.Confirmation(question), new OwnerAnswerDelegate(store, false), WatchUi.SLIDE_UP);
            return true;
        }
        return false;
    }
}

class OwnerAnswerDelegate extends WatchUi.ConfirmationDelegate {
    private var _store as KeyValueStore;
    private var _unknown as Boolean;

    function initialize(store as KeyValueStore, unknown as Boolean) {
        ConfirmationDelegate.initialize();
        _store = store;
        _unknown = unknown;
    }

    function onResponse(response as WatchUi.Confirm) as Boolean {
        answer(response == WatchUi.CONFIRM_YES);
        return true;
    }

    // Without a stamp: yes sends them to the connected account, no keeps them as another account's.
    // Another account's: yes deletes them, no keeps them.
    function answer(yes as Boolean) as Void {
        if (_unknown) {
            if (yes) {
                HeldTrainings.adoptUnknown(_store);
            } else {
                HeldTrainings.disownUnknown(_store);
            }
        } else if (yes) {
            HeldTrainings.discardForeign(_store);
        }
    }
}
