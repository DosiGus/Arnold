import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

// Fingers instead of UP and DOWN. Two things live here:
//  - Watches without UP and DOWN (Venu, vivoactive) get what they need to be operated: "-" and "+" beside a value,
//    three dots at the right edge that open the menu, hints that name a gesture instead of a key. START and BACK
//    exist on every watch. Watches with five buttons keep their screens as they are.
//  - The rule for every touch watch: while a training runs, a tap never counts as START (a sleeve or a drop of
//    sweat must not confirm a set). See TouchDelegate.
// The zones are plain numbers, so tests tap without an event.
module Touch {
    enum Zone {
        ZONE_NONE,
        ZONE_MINUS,   // left edge, middle height
        ZONE_PLUS,    // right edge, middle height (also the menu dots on a training screen)
        ZONE_OK       // the bottom line: what START does
    }

    const EDGE_PERCENT as Number = 26;        // how far the edge zones reach in
    const MENU_PERCENT as Number = 20;        // the menu dots: narrower, a training screen is touched by accident
    const TOP_PERCENT as Number = 30;
    const BOTTOM_PERCENT as Number = 72;
    const NUMBER_PERCENT as Number = 62;      // width left for the number between "-" and "+"

    var forced as Boolean or Null = null;     // tests: as if the watch had no UP and DOWN (or had them)
    var forcedScreen as Boolean or Null = null;   // tests: as if the display took fingers
    var _only as Boolean or Null = null;

    // True on a watch without UP and DOWN.
    function only() as Boolean {
        if (forced != null) {
            return forced as Boolean;
        }
        if (_only == null) {
            var need = System.BUTTON_INPUT_UP | System.BUTTON_INPUT_DOWN;
            _only = ((System.getDeviceSettings().inputButtons as Number) & need) != need;
        }
        return _only as Boolean;
    }

    // What a tap at x, y means on a display of this size, on a screen with a value to change.
    function zone(x as Number, y as Number, width as Number, height as Number) as Zone {
        if (y * 100 >= height * BOTTOM_PERCENT) {
            return ZONE_OK;
        }
        if (y * 100 < height * TOP_PERCENT) {
            return ZONE_NONE;
        }
        if (x * 100 <= width * EDGE_PERCENT) {
            return ZONE_MINUS;
        }
        return x * 100 >= width * (100 - EDGE_PERCENT) ? ZONE_PLUS : ZONE_NONE;
    }

    // True if the tap is on the menu dots.
    function onMenuDots(x as Number, y as Number, width as Number, height as Number) as Boolean {
        return x * 100 >= width * (100 - MENU_PERCENT) && y * 100 >= height * 36 && y * 100 <= height * 64;
    }

    function zoneAt(x as Number, y as Number) as Zone {
        var settings = System.getDeviceSettings();
        return zone(x, y, settings.screenWidth, settings.screenHeight);
    }

    function isMenuTap(x as Number, y as Number) as Boolean {
        var settings = System.getDeviceSettings();
        return only() && onMenuDots(x, y, settings.screenWidth, settings.screenHeight);
    }

    // True if the tap is on the small line at the bottom ("Other", Instrument.drawMore).
    function isMoreTap(y as Number) as Boolean {
        return y * 100 >= System.getDeviceSettings().screenHeight * 84;
    }

    // True while the display takes fingers. Asked every time: the user can switch touch off.
    function screen() as Boolean {
        return forcedScreen != null ? forcedScreen as Boolean : System.getDeviceSettings().isTouchScreen;
    }

    // A swipe on a value: up is more, down is less. (As a page turn up would be "next page", so less.) 0: no such swipe.
    function stepOf(direction as WatchUi.SwipeDirection) as Number {
        if (direction == WatchUi.SWIPE_UP) {
            return 1;
        }
        return direction == WatchUi.SWIPE_DOWN ? -1 : 0;
    }

    // The hint for this watch: with keys, or with gestures.
    function hint(keys as ResourceId, gesture as ResourceId) as String {
        return WatchUi.loadResource(only() ? gesture : keys) as String;
    }

    // Width for the number of a screen with a value to change.
    function numberWidth(dc as Dc) as Number {
        return only() ? dc.getWidth() * NUMBER_PERCENT / 100 : PairingLayout.bigWidth(dc);
    }

    // "-" and "+" at the edges, drawn as lines (no font needed). Nothing on a watch with UP and DOWN.
    function drawSteps(dc as Dc) as Void {
        if (!only()) {
            return;
        }
        var y = dc.getHeight() / 2;
        var inset = Instrument.scale(dc, 25);
        sign(dc, inset, y, false);
        sign(dc, dc.getWidth() - inset, y, true);
    }

    function sign(dc as Dc, x as Number, y as Number, plus as Boolean) as Void {
        var arm = Instrument.scale(dc, 8);
        dc.setColor(Instrument.TRACK, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth(Instrument.scale(dc, 2));
        dc.drawCircle(x, y, Instrument.scale(dc, 17));
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth(Instrument.scale(dc, 3));
        dc.drawLine(x - arm, y, x + arm, y);
        if (plus) {
            dc.drawLine(x, y - arm, x, y + arm);
        }
        dc.setPenWidth(1);
    }

    // Three dots at the right edge, inside the ring: a tap on them opens the menu.
    function drawMenuDots(dc as Dc) as Void {
        if (!only()) {
            return;
        }
        var x = dc.getWidth() - Instrument.scale(dc, 19);
        var y = dc.getHeight() / 2;
        var step = Instrument.scale(dc, 9);
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        for (var i = -1; i <= 1; i++) {
            dc.fillCircle(x, y + i * step, Instrument.scale(dc, 2) + 1);
        }
    }
}

// Keys and fingers told apart. A watch reports a tap as onSelect and a swipe as onNextPage or onPreviousPage before
// anything else; a delegate that takes those can no longer tell a sleeve from the START key, and its onTap is never
// called. So on a touch display this class refuses them, and the watch then reports what really happened: onKey,
// onTap or onSwipe. Screens define pressStart, pressUp and pressDown, and `touch` or `swipe` where fingers mean
// something else than those. Without a touch display everything is as in a BehaviorDelegate.
class TouchDelegate extends WatchUi.BehaviorDelegate {
    function initialize() {
        BehaviorDelegate.initialize();
    }

    function pressStart() as Boolean {
        return false;
    }

    function pressUp() as Boolean {
        return false;
    }

    function pressDown() as Boolean {
        return false;
    }

    // A tap: START.
    function touch(x as Number, y as Number) as Boolean {
        return pressStart();
    }

    // A swipe turns the page: up is DOWN, down is UP.
    function swipe(direction as WatchUi.SwipeDirection) as Boolean {
        if (direction == WatchUi.SWIPE_UP) {
            return pressDown();
        }
        return direction == WatchUi.SWIPE_DOWN ? pressUp() : false;
    }

    // `touch` of a screen with a value to change. Without UP and DOWN: "-", "+" and the bottom line, elsewhere nothing.
    function touchStep(x as Number, y as Number) as Boolean {
        if (!Touch.only()) {
            return pressStart();
        }
        var zone = Touch.zoneAt(x, y);
        if (zone == Touch.ZONE_PLUS) {
            return pressUp();
        }
        if (zone == Touch.ZONE_MINUS) {
            return pressDown();
        }
        return zone == Touch.ZONE_OK ? pressStart() : true;
    }

    // `swipe` of a screen with a value to change: up is more, down is less.
    function swipeStep(direction as WatchUi.SwipeDirection) as Boolean {
        var step = Touch.stepOf(direction);
        if (step == 0) {
            return false;
        }
        return step > 0 ? pressUp() : pressDown();
    }

    function onSelect() as Boolean {
        return Touch.screen() ? false : pressStart();
    }

    function onNextPage() as Boolean {
        return Touch.screen() ? false : pressDown();
    }

    function onPreviousPage() as Boolean {
        return Touch.screen() ? false : pressUp();
    }

    function onKey(event as WatchUi.KeyEvent) as Boolean {
        return Touch.screen() ? key(event.getKey()) : false;
    }

    function key(code as WatchUi.Key) as Boolean {
        if (code == WatchUi.KEY_ENTER) {
            return pressStart();
        }
        if (code == WatchUi.KEY_DOWN) {
            return pressDown();
        }
        return code == WatchUi.KEY_UP ? pressUp() : false;
    }

    function onTap(event as WatchUi.ClickEvent) as Boolean {
        var at = event.getCoordinates();
        return touch(at[0], at[1]);
    }

    function onSwipe(event as WatchUi.SwipeEvent) as Boolean {
        return swipe(event.getDirection());
    }
}
