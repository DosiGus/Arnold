import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Timer;
import Toybox.WatchUi;

// The beat of a run: once a second the session counts, then the screen is drawn once. It lives as long as the
// run, not as long as one view: a menu on top of the run display must not stop the counting.
class RunTicker {
    private var _session as RunSession;
    private var _timer as Timer.Timer or Null;
    private var _guide as RunGuideView or Null = null;   // the drills on top of the run display

    function initialize(session as RunSession) {
        _session = session;
        _timer = null;
    }

    function start() as Void {
        if (_timer == null) {
            _timer = new Timer.Timer();
            (_timer as Timer.Timer).start(method(:onSecond), 1000, true);
        }
    }

    function stop() as Void {
        if (_timer != null) {
            (_timer as Timer.Timer).stop();
            _timer = null;
        }
    }

    // The guided drills get their seconds from here while they are on screen.
    function follow(guide as RunGuideView or Null) as Void {
        _guide = guide;
    }

    function isRunning() as Boolean {
        return _timer != null;
    }

    // One second.
    function onSecond() as Void {
        _session.tick();
        if (_guide != null) {
            (_guide as RunGuideView).onTick();
        }
        WatchUi.requestUpdate();
    }
}

// Shows the run: page by page (UP and DOWN), once a second. Burn-in needs no picture of its own: only watch faces are
// told about the energy saving mode; for an app the watch dims an AMOLED display itself.
class RunView extends WatchUi.View {
    private var _session as RunSession;
    private var _ticker as RunTicker;
    private var _page as Number;

    function initialize(session as RunSession) {
        View.initialize();
        _session = session;
        _ticker = new RunTicker(session);
        _page = 0;
    }

    function ticker() as RunTicker {
        return _ticker;
    }

    function page() as Number {
        return _page;
    }

    // delta = +1 for DOWN, -1 for UP; wraps around.
    function movePage(delta as Number) as Void {
        var count = RunPages.pageCount(_session);
        _page = ((_page + delta) % count + count) % count;
    }

    function onShow() as Void {
        _ticker.start();
    }

    function onUpdate(dc as Dc) as Void {
        if (_page == 0) {
            Instrument.draw(dc, RunFaces.first(_session));
            return;
        }
        var page = RunPages.build(dc, _session, _page);
        RunLayout.draw(dc, page.lines, page.zone);
    }
}
