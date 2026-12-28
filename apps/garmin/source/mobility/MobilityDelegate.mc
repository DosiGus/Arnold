import Toybox.Lang;
import Toybox.WatchUi;

// Keys of the mobility player (MOB-009). START: pause and go on (on the summary: save). DOWN: leave the
// exercise out, with a question; a swipe never does (it happens by itself on the floor). BACK: end the routine, with a question (on the summary: discard, with a question).
// A question pauses the player; "no" goes on again unless the user had paused it already.
class MobilityDelegate extends TouchDelegate {
    private var _player as MobilityPlayer;

    function initialize(player as MobilityPlayer) {
        TouchDelegate.initialize();
        _player = player;
    }

    function pressStart() as Boolean {
        if (_player.phase != MobilityPlayer.PH_END) {
            _player.toggle();
        } else if (_player.isSaved()) {
            close();
        } else if (_player.save()) {
            // saved: the summary says so, the next key leaves
        } else {
            _player.discard();
            close();
        }
        WatchUi.requestUpdate();
        return true;
    }

    function pressDown() as Boolean {
        if (_player.phase != MobilityPlayer.PH_END) {
            askSkip();
        }
        return true;
    }

    hidden var _resume as Boolean = false;   // the routine runs on after the question

    hidden function askSkip() as Void {
        _resume = !_player.isPaused();
        _player.pause();
        Ask.yesNo(Rez.Strings.MobPromptSkip, method(:onSkip));
    }

    // Yes: on with the next exercise. No: on with this one.
    function onSkip(yes as Boolean) as Void {
        if (_resume) {
            _player.resume();
        }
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
            _resume = !_player.isPaused();
            _player.pause();
            Ask.screens().openChoices(new MobilityEndChoices(self, Ask.screens()));
        } else if (_player.isSaved()) {
            close();
        } else {
            Ask.discard(Rez.Strings.MobPromptDiscard, method(:onDiscard));
        }
        return true;
    }

    function onEnd(yes as Boolean) as Void {
        if (yes) {
            _player.endEarly();
        } else if (_resume) {
            _player.resume();
        }
        WatchUi.requestUpdate();
    }

    function onDiscard(yes as Boolean) as Void {
        if (yes) {
            _player.discard();
            close();
        }
    }

    function close() as Void {
        Ask.screens().pop();
    }

    // A tap during the routine is swallowed (hands and sleeves touch the display on the floor); on the summary it is START.
    function touch(x as Number, y as Number) as Boolean {
        return _player.phase != MobilityPlayer.PH_END ? true : TouchDelegate.touch(x, y);
    }

    function swipe(direction as WatchUi.SwipeDirection) as Boolean {
        return _player.phase != MobilityPlayer.PH_END && direction != WatchUi.SWIPE_RIGHT ? true : TouchDelegate.swipe(direction);
    }
}

// "End mobility?": No first. A watch without a DOWN key finds "Skip exercise" here, because a swipe never skips.
class MobilityEndChoices extends Question {
    private var _delegate as MobilityDelegate;

    function initialize(delegate as MobilityDelegate, nav as RunNav) {
        Question.initialize(nav, HomeScreen.text(Rez.Strings.MobPromptEnd), HomeScreen.text(Rez.Strings.RunYes), delegate.method(:onEnd));
        _delegate = delegate;
    }

    function labels() as Array<String> {
        var out = Question.labels();
        if (Touch.only()) {
            out.add(HomeScreen.text(Rez.Strings.MobSkip));
        }
        return out;
    }

    function onChoose(index as Number) as Void {
        if (index < 2) {
            Question.onChoose(index);
            return;
        }
        _nav.pop();
        _delegate.onSkip(true);
    }
}
