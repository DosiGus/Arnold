import Toybox.Lang;
import Toybox.WatchUi;

// Keys of the mobility player (MOB-009). START stops the routine and opens "Stopped"; BACK goes on to the next exercise;
// UP and DOWN make the side 15 s longer or shorter. Fingers do nothing while it runs (hands and sleeves touch the
// display on the floor), so BACK counts only as the key it is: "back" itself may be a swipe to the right.
// End card: START saves, BACK asks "save or discard". After "End and save" it is saved by itself.
class MobilityDelegate extends TouchDelegate {
    hidden var _player as MobilityPlayer;

    function initialize(player as MobilityPlayer) {
        TouchDelegate.initialize();
        _player = player;
    }

    function pressStart() as Boolean {
        if (_player.phase != MobilityPlayer.PH_END) {
            stop();
        } else if (_player.isSaved()) {
            close();
        } else {
            save();
        }
        WatchUi.requestUpdate();
        return true;
    }

    hidden function stop() as Void {
        _player.pause();
        Ask.screens().openChoices(menu());
    }

    hidden function menu() as RunChoices {
        return new MobilityStopped(_player, self, Ask.screens());
    }

    function pressDown() as Boolean {
        return adjust(-1);
    }

    function pressUp() as Boolean {
        return adjust(1);
    }

    hidden function adjust(direction as Number) as Boolean {
        _player.adjust(direction);
        WatchUi.requestUpdate();
        return true;
    }

    function onBack() as Boolean {
        if (_player.phase != MobilityPlayer.PH_END) {
            return false;   // the watch then reports the key (onKey) or the swipe
        }
        if (_player.isSaved()) {
            close();
        } else {
            Ask.screens().openChoices(new EndChoices(Ask.screens(), Rez.Strings.MobDone, Rez.Strings.MobPromptDiscard, method(:save), method(:discard)));
        }
        return true;
    }

    function onKey(event as WatchUi.KeyEvent) as Boolean {
        return backKey(event.getKey()) || TouchDelegate.onKey(event);
    }

    // The BACK key itself while the routine runs.
    function backKey(code as WatchUi.Key) as Boolean {
        if (code != WatchUi.KEY_ESC || _player.phase == MobilityPlayer.PH_END) {
            return false;
        }
        next();
        WatchUi.requestUpdate();
        return true;
    }

    hidden function next() as Void {
        _player.next();
    }

    // "End and save": the routine ends here, the exercise under way counts as far as it got.
    function finish() as Void {
        _player.endEarly();
        save();
    }

    function save() as Void {
        if (!_player.save()) {
            discard();   // nothing to save
        }
    }

    function discard() as Void {
        _player.discard();
        close();
    }

    function close() as Void {
        Ask.screens().pop();
    }

    function touch(x as Number, y as Number) as Boolean {
        return _player.phase != MobilityPlayer.PH_END ? true : TouchDelegate.touch(x, y);
    }

    function swipe(direction as WatchUi.SwipeDirection) as Boolean {
        return _player.phase != MobilityPlayer.PH_END ? true : TouchDelegate.swipe(direction);
    }
}

class MobilityStopped extends StoppedChoices {
    private var _player as MobilityPlayer;
    private var _keys as MobilityDelegate;

    function initialize(player as MobilityPlayer, keys as MobilityDelegate, nav as RunNav) {
        StoppedChoices.initialize(nav, Rez.Strings.MobPromptDiscard);
        _player = player;
        _keys = keys;
        addEnds(player.hasStarted());
        add(:discard, Rez.Strings.RunDiscard);
    }

    function goOn() as Void {
        _player.resume();
    }

    function save() as Void {
        _keys.finish();
    }

    function discard() as Void {
        _player.discard();
    }
}
