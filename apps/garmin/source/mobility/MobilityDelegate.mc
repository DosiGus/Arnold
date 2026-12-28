import Toybox.Lang;
import Toybox.WatchUi;

// Keys of the mobility player (MOB-009). START and BACK stop the routine and open "Stopped"; DOWN leaves the exercise
// out, with a question. Fingers do nothing while it runs (hands and sleeves touch the display on the floor).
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
        if (_player.phase != MobilityPlayer.PH_END) {
            _player.pause();
            Ask.yesNo(Rez.Strings.MobPromptSkip, method(:onSkip));
        }
        return true;
    }

    // Yes: on with the next exercise. No: on with this one.
    function onSkip(yes as Boolean) as Void {
        _player.resume();
        if (yes) {
            _player.skip();
        }
        WatchUi.requestUpdate();
    }

    function pressUp() as Boolean {
        return true;
    }

    function onBack() as Boolean {
        if (_player.phase != MobilityPlayer.PH_END) {
            stop();
        } else if (_player.isSaved()) {
            close();
        } else {
            Ask.screens().openChoices(new EndChoices(Ask.screens(), Rez.Strings.MobDone, Rez.Strings.MobPromptDiscard, method(:save), method(:discard)));
        }
        return true;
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
