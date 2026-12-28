import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Timer;
import Toybox.WatchUi;

// What the mobility player shows (MOB-009), in the Instrument design. The middle is always the time. Before an exercise
// its name and the whole cue, that is when one looks; during it "5 von 12" and the name at the top, the side and the
// repetitions small below the time, and at the arc what BACK goes on to. The ring is the whole routine, one segment
// per exercise.
// An announcement runs out by itself: no key is due, so no arc stands there. Plain data, so tests read it.
module MobilityScreen {
    function face(player as MobilityPlayer) as InstrumentFace {
        var f = new InstrumentFace();
        var ex = player.exercise();
        var name = ex["n"] as String;
        if (player.phase == MobilityPlayer.PH_NEXT) {
            f.top = [MobilityPreviewScreen.text(player.exIdx == 0 ? Rez.Strings.MobReady : Rez.Strings.MobNext), name] as Array<String>;
            f.hero = player.remain.toString();
            f.foot = ex["h"] instanceof String ? ex["h"] as String : null;
        } else {
            var place = Lang.format(MobilityPreviewScreen.text(Rez.Strings.RunOfTotal), [player.exIdx + 1, player.exerciseCount()]);
            f.top = [place, name] as Array<String>;
            if (player.phase == MobilityPlayer.PH_SWITCH) {
                f.hero = player.remain.toString();
                f.sub = MobilityPreviewScreen.text(Rez.Strings.MobSwitch);
                f.bottom = TrainingText.sideText(PlannedSet.SIDE_RIGHT);
                f.bottomColor = Instrument.LABEL;
            } else {
                f.hero = TrainingText.clock(player.remain);
                f.sub = sideAndReps(player);
                f.bottom = onBack(player);
                f.bottomColor = Graphics.COLOR_WHITE;
                f.backMark = true;
            }
        }
        f.topColor = Graphics.COLOR_WHITE;
        f.ring = InstrumentFace.RING_SEGMENTS;
        f.segments = player.exerciseCount();
        f.done = player.exIdx;
        f.part = player.exercisePart();
        return f;
    }

    // "BACK: change sides", "BACK: hip flexor", or "BACK: done" in the last exercise.
    function onBack(player as MobilityPlayer) as String {
        var next = player.sides() == 2 && player.side == 0 ? MobilityPreviewScreen.text(Rez.Strings.MobSwitch) : player.nextName();
        return Lang.format(MobilityPreviewScreen.text(Rez.Strings.MobBack), [next == null ? MobilityPreviewScreen.text(Rez.Strings.MobBackDone) : next]);
    }

    // "Left", "8 reps", "Left · 8 reps"; null for one side without repetitions.
    function sideAndReps(player as MobilityPlayer) as String or Null {
        var side = player.sides() == 2 ? TrainingText.sideText(player.side == 0 ? PlannedSet.SIDE_LEFT : PlannedSet.SIDE_RIGHT) : null;
        var count = player.reps();
        var reps = count == null ? null : Lang.format(TrainingText.text(Rez.Strings.TrRepsOnly), [count as Number]);
        if (side != null && reps != null) {
            return (side as String) + " · " + (reps as String);
        }
        return side != null ? side : reps;
    }

    // The end card: minutes and exercises done, one ring segment per exercise. Null without anything to save.
    function end(player as MobilityPlayer) as InstrumentFace or Null {
        if (!player.canSave()) {
            return null;
        }
        var f = EndCard.face(player.name, Rez.Strings.MobDone);
        var done = player.countOf("done");
        EndCard.pair(f, player.elapsedSeconds(), done, done == 1 ? Rez.Strings.CardExerciseOne : Rez.Strings.CardExercises);
        f.ring = InstrumentFace.RING_SEGMENTS;
        f.segments = player.exerciseCount();
        f.done = done;
        if (player.isSaved()) {
            EndCard.saved(f);
        } else {
            EndCard.open(f);
        }
        return f;
    }
}

// The player screen. A timer every second moves the countdown; while the menu covers the view the timer is off
// (the menu pauses the player).
class MobilityView extends WatchUi.View {
    var player as MobilityPlayer;
    private var _timer as Timer.Timer or Null;

    function initialize(routinePlayer as MobilityPlayer) {
        View.initialize();
        player = routinePlayer;
        _timer = null;
    }

    function onShow() as Void {
        var timer = new Timer.Timer();
        timer.start(method(:onTick), 1000, true);
        _timer = timer;
        player.tick();
    }

    function onHide() as Void {
        if (_timer != null) {
            (_timer as Timer.Timer).stop();
            _timer = null;
        }
    }

    function onTick() as Void {
        player.tick();
        WatchUi.requestUpdate();
    }

    function onUpdate(dc as Dc) as Void {
        if (player.phase == MobilityPlayer.PH_END) {
            var card = MobilityScreen.end(player);
            if (card != null) {
                Instrument.draw(dc, card as InstrumentFace);
            }
        } else {
            Instrument.draw(dc, MobilityScreen.face(player));
        }
    }
}
