import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Position;
import Toybox.Test;
import Toybox.WatchUi;

// "Start without GPS?": only the yes starts, once; "No" and BACK leave the screen as it was.
(:test)
function theGpsQuestionStartsOnlyAfterAYes(logger as Logger) as Boolean {
    var rig = new PreStartRig(PreStartRig.planned(0, "Zone 2", 45, PreStartRig.threeSegments()));
    rig.sensors.quality = Position.QUALITY_NOT_AVAILABLE;
    var nav = FakeRunNav.catchQuestions();
    var keys = new PreStartDelegate(rig.model, rig.sensors, rig.starter);
    keys.onSelect();
    Expect.equal(nav.last().labels()[nav.last().first()], HomeScreen.text(Rez.Strings.RunNo));
    nav.choose(0);
    keys.onSelect();
    nav.last().onCancel();
    Expect.equal(rig.starter.started.size(), 0);
    keys.onSelect();
    nav.choose(1);
    FakeRunNav.release();
    Expect.equal(rig.starter.started.size(), 1);
    Expect.equal(nav.count("pop"), 3);              // the question is closed before the run display opens
    return true;
}

// The summary after a workout scrolls: a long list keeps every line, the position stays within the lines,
// a short list looks as before.
(:test)
function theSummaryScrollsWithinItsLines(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var many = [] as Array<PairingLine>;
    for (var i = 0; i < 30; i++) {
        many.add(new PairingLine("Zeile " + i, Graphics.FONT_SMALL, Graphics.COLOR_WHITE));
    }
    var end = PairingLayout.drawFrom(dc, many, 1000);
    Test.assertMessage(end > 0 && end < 30, "end " + end);
    Expect.equal(PairingLayout.drawFrom(dc, many, -3), 0);
    Expect.equal(PairingLayout.drawFrom(dc, many, 2), 2);
    var few = [new PairingLine("Gespeichert", Graphics.FONT_MEDIUM, Graphics.COLOR_WHITE)] as Array<PairingLine>;
    Expect.equal(PairingLayout.drawFrom(dc, few, 5), 0);
    SummaryScroll.first = 0;
    SummaryScroll.by(-1);
    Expect.equal(SummaryScroll.first, 0);
    SummaryScroll.by(2);
    Expect.equal(SummaryScroll.first, 2);
    SummaryScroll.first = 0;
    return true;
}
