import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

// Fingers instead of UP and DOWN. Two things live here:
//  - Watches without UP and DOWN (Venu, vivoactive) get what they need to be operated: "-" and "+" beside a value,
//    three dots at the right edge that open the menu, hints that name a gesture instead of a key. START and BACK
//    exist on every watch. Watches with five buttons keep their screens as they are.
//  - The rule for every touch watch: while a training runs, a tap never counts as START (a sleeve or a drop of
//    sweat must not confirm a set). The delegates ask `Touch.zone` what was meant and swallow the rest.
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

    function zoneOf(event as WatchUi.ClickEvent) as Zone {
        var at = event.getCoordinates();
        var settings = System.getDeviceSettings();
        return zone(at[0], at[1], settings.screenWidth, settings.screenHeight);
    }

    function isMenuTap(event as WatchUi.ClickEvent) as Boolean {
        var at = event.getCoordinates();
        var settings = System.getDeviceSettings();
        return only() && onMenuDots(at[0], at[1], settings.screenWidth, settings.screenHeight);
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

// The input of a screen where a value is changed. The screen itself defines onPreviousPage (more), onNextPage (less)
// and onSelect (take it), as for the keys; this adds the fingers.
class StepDelegate extends WatchUi.BehaviorDelegate {
    function initialize() {
        BehaviorDelegate.initialize();
    }

    // False while the screen shows something else than a value: taps and swipes then keep their usual meaning.
    hidden function isStepping() as Boolean {
        return true;
    }

    // Up is more, down is less (as page turns they would be the other way round).
    function onSwipe(event as WatchUi.SwipeEvent) as Boolean {
        return swiped(event.getDirection());
    }

    function swiped(direction as WatchUi.SwipeDirection) as Boolean {
        var step = isStepping() ? Touch.stepOf(direction) : 0;
        if (step == 0) {
            return false;
        }
        return step > 0 ? onPreviousPage() : onNextPage();
    }

    // Without UP and DOWN: "-", "+" and the bottom line; a tap elsewhere does nothing.
    function onTap(event as WatchUi.ClickEvent) as Boolean {
        return Touch.only() && isStepping() ? tapped(Touch.zoneOf(event)) : false;
    }

    function tapped(zone as Touch.Zone) as Boolean {
        if (zone == Touch.ZONE_PLUS) {
            return onPreviousPage();
        }
        if (zone == Touch.ZONE_MINUS) {
            return onNextPage();
        }
        return zone == Touch.ZONE_OK ? onSelect() : true;
    }
}
