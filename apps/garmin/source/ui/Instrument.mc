import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.WatchUi;

// What one "Instrument" screen shows: a task at the top, one value or a pair of values in the middle,
// the state below, and progress as a fine ring at the edge. Plain data, so screens build it and tests read it.
class InstrumentFace {
    enum Ring {
        RING_NONE,
        RING_SEGMENTS,   // counts units: sets, repetitions
        RING_TIME        // a continuous line: time
    }

    var goal as String or Null = null;                   // small line above the top: "Goal 110 kg"
    var goalPermille as Number or Null = null;           // its bar (0..1000); null = unknown, no bar
    var top as Array<String> = [] as Array<String>;      // one or two lines
    var topColor as Graphics.ColorType = 0xAAAAAA;       // the second of two top lines
    var status as String or Null = null;                 // shown after the first top line: "Zone 2 · Im Ziel"
    var statusColor as Graphics.ColorType = Graphics.COLOR_WHITE;

    var left as String or Null = null;                   // the pair: two values with a line between them
    var right as String or Null = null;
    var leftUnit as String = "";
    var rightUnit as String = "";
    var leftColor as Graphics.ColorType = Graphics.COLOR_WHITE;
    var rightColor as Graphics.ColorType = Graphics.COLOR_WHITE;

    var hero as String or Null = null;                   // one value alone (the rest countdown)
    var heroColor as Graphics.ColorType = Graphics.COLOR_WHITE;
    var sub as String or Null = null;
    var foot as String or Null = null;                   // small text over two lines below the value, instead of sub and bottom

    var bottom as String or Null = null;
    var bottomColor as Graphics.ColorType = Graphics.COLOR_LT_GRAY;

    // The cards of the start screen and the end of a workout.
    var title as String or Null = null;                  // under the first grey top line: "Push A"
    var titleColor as Graphics.ColorType = Graphics.COLOR_WHITE;
    var center as String or Null = null;                 // a word in the middle when there is no number: "Zone 2"
    var centerColor as Graphics.ColorType = Graphics.COLOR_WHITE;
    var body as Array<String> = [] as Array<String>;     // short white lines in the middle: records, next time
    var startMark as Boolean = false;                    // a short thick arc at the START button
    var backMark as Boolean = false;                     // the same arc at the BACK button
    var heroUnit as String or Null = null;               // beside the one big value: "45" "min"
    var more as String or Null = null;                   // small, below the bottom line: what DOWN (or a swipe up) opens
    var pages as Number = 0;                             // dots at the left edge: how many cards, which one is shown
    var page as Number = 0;
    var menu as Boolean = false;                         // the menu dots stand at the right edge: the pair keeps clear of them

    var ring as Ring = RING_NONE;
    var segments as Number = 0;       // RING_SEGMENTS: how many, how many are done, how far the current one is (0..1000)
    var done as Number = 0;
    var part as Number = 0;
    var timeFrom as Number = 0;       // RING_TIME: degrees clockwise from twelve o'clock
    var timeLength as Number = 0;
    var ringColor as Graphics.ColorType = Graphics.COLOR_WHITE;

    function initialize() {
    }
}

// Draws an InstrumentFace. Every measure is given in the 260 px grid of the design and scaled to the display.
module Instrument {
    const TRACK as Number = 0x555555;     // the darkest neutral of the 64 colour palette that still shows on black
    const LABEL as Number = 0xAAAAAA;
    const OK as Number = 0x55FF55;        // only for "in target" / "done"
    const WARN as Number = 0xFFAA00;      // only for "attention", always with a word
    const PAIR_WIDTH as Number = 212;
    const PAIR_WIDTH_MENU as Number = 200;
    const PAIR_SHIFT_MENU as Number = 5;
    const PAIR_GAP as Number = 14;
    const BOTTOM_WIDTH as Number = 162;   // inside the ring at the height of the bottom line
    const BOTTOM_WIDTH_BACK as Number = 150;   // beside the arc at the BACK key
    // The goal above the task: its text, its bar, and the lower rows of the task then.
    const GOAL_Y as Number = 32;
    const GOAL_BAR_Y as Number = 45;
    const GOAL_BAR_WIDTH as Number = 80;
    const GOAL_BAR_HEIGHT as Number = 4;
    const GOAL_TOP_Y as Number = 60;
    const GOAL_TOP_SECOND_Y as Number = 82;
    const GOAL_TOP_ALONE_Y as Number = 72;
    // The cards: the grey line and the title under it, the middle word, the body lines, the START arc, the page dots.
    const CARD_TOP_Y as Number = 54;
    const CARD_TITLE_Y as Number = 82;
    const CARD_TITLE_WIDTH as Number = 176;
    const CENTER_Y as Number = 136;
    const CENTER_WIDTH as Number = 200;
    const BODY_Y as Number = 146;
    const BODY_STEP as Number = 22;
    const BODY_LINES as Number = 4;
    const BODY_WIDTH as Number = 184;
    const FOOT_Y as Number = 178;
    const FOOT_WIDTH as Number = 200;          // the first line; the display is narrower at the second
    const FOOT_SECOND_WIDTH as Number = 168;
    const FOOT_LINES as Number = 2;
    const START_FROM as Number = 40;      // degrees from twelve o'clock: the START button at the upper right
    const START_LENGTH as Number = 26;
    const KEY_GAP as Number = 6;          // degrees between that arc and the ring
    const BACK_FROM as Number = 114;      // the BACK button at the lower right
    const TOP_WIDTH as Number = 184;      // two top lines: the first and the second
    const TOP_SECOND_WIDTH as Number = 200;
    const MORE_Y as Number = 228;
    const MORE_WIDTH as Number = 112;
    const DOT_RADIUS as Number = 110;
    const DOT_STEP as Number = 8;         // degrees between two dots
    const DOT_MAX as Number = 9;

    var _hero as Graphics.FontType or Null = null;
    var _big as Graphics.FontType or Null = null;
    var _mid as Graphics.FontType or Null = null;
    var _small as Graphics.FontType or Null = null;

    function heroFont() as Graphics.FontType {
        if (_hero == null) {
            _hero = WatchUi.loadResource(Rez.Fonts.NumHero) as Graphics.FontType;
        }
        return _hero as Graphics.FontType;
    }

    function bigFont() as Graphics.FontType {
        if (_big == null) {
            _big = WatchUi.loadResource(Rez.Fonts.NumBig) as Graphics.FontType;
        }
        return _big as Graphics.FontType;
    }

    function midFont() as Graphics.FontType {
        if (_mid == null) {
            _mid = WatchUi.loadResource(Rez.Fonts.NumMid) as Graphics.FontType;
        }
        return _mid as Graphics.FontType;
    }

    function smallFont() as Graphics.FontType {
        if (_small == null) {
            _small = WatchUi.loadResource(Rez.Fonts.NumSmall) as Graphics.FontType;
        }
        return _small as Graphics.FontType;
    }

    // True if both values and the line between them fit inside the ring in this font.
    function pairFits(dc as Dc, left as String, right as String, font as Graphics.FontType) as Boolean {
        return pairFitsIn(dc, left, right, font, PAIR_WIDTH);
    }

    function pairFitsIn(dc as Dc, left as String, right as String, font as Graphics.FontType, width as Number) as Boolean {
        return dc.getTextWidthInPixels(left, font) + dc.getTextWidthInPixels(right, font) + 2 * scale(dc, PAIR_GAP) <= scale(dc, width);
    }

    // A measure of the 260 px grid on this display.
    function scale(dc as Dc, value as Number) as Number {
        return (value * dc.getWidth() + 130) / 260;
    }

    function draw(dc as Dc, face as InstrumentFace) as Void {
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);
        dc.clear();
        if (dc has :setAntiAlias) {
            dc.setAntiAlias(true);
        }
        drawRing(dc, face);
        if (face.startMark || face.backMark) {
            keyArc(dc, face.backMark);
        }
        drawDots(dc, face);
        if (face.menu) {
            Touch.drawMenuDots(dc);
        }
        drawGoal(dc, face);
        drawTop(dc, face);
        if (face.hero != null) {
            drawHero(dc, face);
        } else if (face.left != null && face.right != null) {
            drawPair(dc, face);
        } else if (face.center != null) {
            fitted(dc, scale(dc, CENTER_Y), face.center as String, Graphics.FONT_MEDIUM, Graphics.FONT_SMALL, scale(dc, CENTER_WIDTH), face.centerColor);
        } else if (face.body.size() > 0) {
            drawBody(dc, face);
        }
        if (face.bottom != null) {
            // Low on the dial the ring is narrow: a line that would touch it steps down to the smaller font.
            var bottom = face.bottom as String;
            var width = scale(dc, face.backMark ? BOTTOM_WIDTH_BACK : BOTTOM_WIDTH);
            var font = fitFont(dc, bottom, Graphics.FONT_TINY, Graphics.FONT_XTINY, width);
            text(dc, dc.getWidth() / 2, scale(dc, 206), font, face.bottomColor, PairingLayout.ellipsize(dc, bottom, font, width + scale(dc, 6)));
        }
        if (face.foot != null) {
            drawFoot(dc, face.foot as String);
        }
        if (face.more != null) {
            drawMore(dc, face.more as String);
        }
    }

    // At most two lines, clear of the arc at the BACK key; nothing the server sends needs a third (40 characters).
    function drawFoot(dc as Dc, value as String) as Void {
        var lines = footLines(dc, value);
        for (var i = 0; i < lines.size() && i < FOOT_LINES; i++) {
            text(dc, dc.getWidth() / 2, scale(dc, FOOT_Y + i * BODY_STEP), Graphics.FONT_XTINY, Graphics.COLOR_WHITE, lines[i]);
        }
    }

    function footLines(dc as Dc, value as String) as Array<String> {
        var all = PairingLayout.wrap(dc, value, Graphics.FONT_XTINY, scale(dc, FOOT_WIDTH));
        if (all.size() < FOOT_LINES) {
            return all;
        }
        // What is left goes on the second line; cut with dots rather than dropped in silence.
        var rest = value.substring(all[0].length() + 1, value.length()) as String;
        return [all[0], PairingLayout.ellipsize(dc, rest, Graphics.FONT_XTINY, scale(dc, FOOT_SECOND_WIDTH))] as Array<String>;
    }

    // The thick arc at the key that is due: START, or BACK. Text screens draw it over their lines. It is thicker than
    // the ring and stands free of it, so it is still seen when the ring around it is full.
    function keyArc(dc as Dc, back as Boolean) as Void {
        var from = back ? BACK_FROM : START_FROM;
        arc(dc, from - KEY_GAP, START_LENGTH + 2 * KEY_GAP, Graphics.COLOR_BLACK, scale(dc, 12));
        arc(dc, from, START_LENGTH, Graphics.COLOR_WHITE, scale(dc, 8));
    }

    // A small arrow and a word: down for the DOWN key, up for a swipe up on a watch without it.
    function drawMore(dc as Dc, word as String) as Void {
        var size = scale(dc, 5);
        var gap = scale(dc, 5);
        var label = PairingLayout.ellipsize(dc, word, Graphics.FONT_XTINY, scale(dc, MORE_WIDTH) - 2 * size - gap);
        var y = scale(dc, MORE_Y);
        var x = dc.getWidth() / 2 - (dc.getTextWidthInPixels(label, Graphics.FONT_XTINY) + 2 * size + gap) / 2;
        dc.setColor(LABEL, Graphics.COLOR_TRANSPARENT);
        triangle(dc, x + size, y, size, !Touch.only());
        dc.drawText(x + 2 * size + gap, y, Graphics.FONT_XTINY, label, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    function triangle(dc as Dc, x as Number, y as Number, size as Number, down as Boolean) as Void {
        var tip = down ? size : -size;
        dc.fillPolygon([[x - size, y - tip / 2], [x + size, y - tip / 2], [x, y + tip]]);
    }

    // Small arrows at the UP and DOWN keys: they change what stands in the middle. Nothing on a watch without them.
    function drawStepKeys(dc as Dc) as Void {
        if (Touch.only()) {
            return;
        }
        dc.setColor(LABEL, Graphics.COLOR_TRANSPARENT);
        triangle(dc, scale(dc, 20), scale(dc, 128), scale(dc, 6), false);
        triangle(dc, scale(dc, 34), scale(dc, 184), scale(dc, 6), true);
    }

    // Centred text (both ways) in a system font.
    function text(dc as Dc, x as Number, y as Number, font as Graphics.FontType, color as Graphics.ColorType, value as String) as Void {
        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, font, value, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    // The goal line with its thin bar; green only once the goal is reached.
    function drawGoal(dc as Dc, face as InstrumentFace) as Void {
        if (face.goal == null) {
            return;
        }
        var cx = dc.getWidth() / 2;
        text(dc, cx, scale(dc, GOAL_Y), Graphics.FONT_XTINY, LABEL, face.goal as String);
        var part = face.goalPermille;
        if (part == null) {
            return;
        }
        var width = scale(dc, GOAL_BAR_WIDTH);
        var height = scale(dc, GOAL_BAR_HEIGHT);
        var x = cx - width / 2;
        var y = scale(dc, GOAL_BAR_Y);
        dc.setColor(TRACK, Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(x, y, width, height);
        var filled = width * (part as Number > 1000 ? 1000 : part as Number) / 1000;
        if (filled > 0) {
            dc.setColor(part as Number >= 1000 ? OK : Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
            dc.fillRectangle(x, y, filled, height);
        }
    }

    function drawTop(dc as Dc, face as InstrumentFace) as Void {
        var font = Graphics.FONT_TINY;
        var goal = face.goal != null;
        if (face.title != null) {
            if (face.top.size() > 0) {
                topLine(dc, face, scale(dc, CARD_TOP_Y), font);
            }
            fitted(dc, scale(dc, CARD_TITLE_Y), face.title as String, Graphics.FONT_SMALL, Graphics.FONT_TINY, scale(dc, CARD_TITLE_WIDTH), face.titleColor);
            return;
        }
        if (face.top.size() >= 2) {
            fitted(dc, scale(dc, goal ? GOAL_TOP_Y : 52), face.top[0], font, Graphics.FONT_XTINY, scale(dc, TOP_WIDTH), LABEL);
            fitted(dc, scale(dc, goal ? GOAL_TOP_SECOND_Y : 76), face.top[1], font, Graphics.FONT_XTINY, scale(dc, TOP_SECOND_WIDTH), face.topColor);
            return;
        }
        if (face.top.size() == 0) {
            return;
        }
        topLine(dc, face, scale(dc, goal ? GOAL_TOP_ALONE_Y : 68), font);
    }

    // The first top line, with the state after it when there is one.
    function topLine(dc as Dc, face as InstrumentFace, y as Number, font as Graphics.FontType) as Void {
        var cx = dc.getWidth() / 2;
        var status = face.status;
        if (status == null) {
            text(dc, cx, y, font, LABEL, face.top[0]);
            return;
        }
        // "Zone 2 · Im Ziel": the name grey, the state in its colour, together centred.
        var head = face.top[0] + " · ";
        var headWidth = dc.getTextWidthInPixels(head, font);
        var x = cx - (headWidth + dc.getTextWidthInPixels(status, font)) / 2;
        dc.setColor(LABEL, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, font, head, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
        dc.setColor(face.statusColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x + headWidth, y, font, status, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    // The middle of the left value, the line, the middle of the right value. A column is as wide as its value or its unit,
    // whichever is wider: "1 | 0" over "min | exercises" stays two numbers, and no unit crosses the line.
    function pairPlaces(dc as Dc, face as InstrumentFace, leftWidth as Number, rightWidth as Number) as Array<Number> {
        var gap = scale(dc, PAIR_GAP);
        var left = wider(leftWidth, dc.getTextWidthInPixels(face.leftUnit, Graphics.FONT_TINY));
        var right = wider(rightWidth, dc.getTextWidthInPixels(face.rightUnit, Graphics.FONT_TINY));
        var x = dc.getWidth() / 2 - (left + right + 2 * gap) / 2 - (face.menu ? scale(dc, PAIR_SHIFT_MENU) : 0);
        return [x + left / 2, x + left + gap, x + left + 2 * gap + right / 2] as Array<Number>;
    }

    function wider(a as Number, b as Number) as Number {
        return a > b ? a : b;
    }

    // Two values, the line between them, a unit under each. The pair is centred as a whole;
    // values too long for the big digits use the smaller ones.
    function drawPair(dc as Dc, face as InstrumentFace) as Void {
        var left = face.left as String;
        var right = face.right as String;
        var room = face.menu ? PAIR_WIDTH_MENU : PAIR_WIDTH;
        var font = bigFont();
        if (!pairFitsIn(dc, left, right, font, room)) {
            font = midFont();
            if (!pairFitsIn(dc, left, right, font, room)) {
                font = smallFont();
            }
        }
        var leftWidth = dc.getTextWidthInPixels(left, font);
        var rightWidth = dc.getTextWidthInPixels(right, font);
        var ascent = Graphics.getFontAscent(font);
        var top = scale(dc, 158) - ascent;
        var at = pairPlaces(dc, face, leftWidth, rightWidth);
        var line = at[1];
        dc.setColor(face.leftColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(at[0] - leftWidth / 2, top, font, left, Graphics.TEXT_JUSTIFY_LEFT);
        dc.setColor(face.rightColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(at[2] - rightWidth / 2, top, font, right, Graphics.TEXT_JUSTIFY_LEFT);
        dc.setColor(TRACK, Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(line - 1, top + 2, 2, scale(dc, 188) - top - 2);
        var unitY = scale(dc, 178);
        text(dc, at[0], unitY, Graphics.FONT_TINY, LABEL, face.leftUnit);
        text(dc, at[2], unitY, Graphics.FONT_TINY, LABEL, face.rightUnit);
    }

    // One line in the larger font, or in the smaller one when it does not fit; cut with "..." if it still does not.
    function fitted(dc as Dc, y as Number, value as String, large as Graphics.FontType, small as Graphics.FontType, width as Number, color as Graphics.ColorType) as Void {
        var font = fitFont(dc, value, large, small, width);
        text(dc, dc.getWidth() / 2, y, font, color, PairingLayout.ellipsize(dc, value, font, width));
    }

    function fitFont(dc as Dc, value as String, large as Graphics.FontType, small as Graphics.FontType, width as Number) as Graphics.FontType {
        return dc.getTextWidthInPixels(value, large) <= width ? large : small;
    }

    // The text as `fitted` draws it (tests).
    function fitText(dc as Dc, value as String, large as Graphics.FontType, small as Graphics.FontType, width as Number) as String {
        return PairingLayout.ellipsize(dc, value, fitFont(dc, value, large, small, width), width);
    }

    // The body lines, wrapped to the width of the dial, at most BODY_LINES, centred around BODY_Y.
    function drawBody(dc as Dc, face as InstrumentFace) as Void {
        var font = Graphics.FONT_XTINY;
        var width = scale(dc, BODY_WIDTH);   // clear of the page dots at the left edge
        var shown = [] as Array<String>;
        for (var i = 0; i < face.body.size() && shown.size() < BODY_LINES; i++) {
            var parts = PairingLayout.wrap(dc, face.body[i], font, width);
            for (var j = 0; j < parts.size() && shown.size() < BODY_LINES; j++) {
                shown.add(PairingLayout.ellipsize(dc, parts[j], font, width));
            }
        }
        var step = scale(dc, BODY_STEP);
        var y = scale(dc, BODY_Y) - (shown.size() - 1) * step / 2;
        for (var k = 0; k < shown.size(); k++) {
            text(dc, dc.getWidth() / 2, y + k * step, font, Graphics.COLOR_WHITE, shown[k]);
        }
    }

    // Which card of several is shown: dots on an arc at the left edge, the current one larger and white.
    function drawDots(dc as Dc, face as InstrumentFace) as Void {
        var count = face.pages > DOT_MAX ? DOT_MAX : face.pages;
        if (count < 2) {
            return;
        }
        var current = face.page >= count ? count - 1 : face.page;
        var cx = dc.getWidth() / 2;
        var cy = dc.getHeight() / 2;
        var radius = scale(dc, DOT_RADIUS);
        var big = scale(dc, 4);
        var small = scale(dc, 2) + 1;
        for (var i = 0; i < count; i++) {
            // From above nine o'clock downwards; degrees clockwise from twelve o'clock as for the ring.
            var degrees = 270 + (count - 1) * DOT_STEP / 2 - i * DOT_STEP;
            var radians = Math.toRadians(degrees);
            var x = cx + (radius * Math.sin(radians)).toNumber();
            var y = cy - (radius * Math.cos(radians)).toNumber();
            dc.setColor(i == current ? Graphics.COLOR_WHITE : TRACK, Graphics.COLOR_TRANSPARENT);
            dc.fillCircle(x, y, i == current ? big : small);
        }
    }

    // The font of the big value has digits only. On a card the title stands right above it ("Gespeichert"): the number is
    // then as high as the pair on the other cards.
    function heroFontOf(face as InstrumentFace) as Graphics.FontType {
        var card = face.title != null && face.heroUnit != null;
        return card || (face.hero as String).equals(SetScreen.DASH) ? bigFont() : heroFont();
    }

    function drawHero(dc as Dc, face as InstrumentFace) as Void {
        var cx = dc.getWidth() / 2;
        var font = heroFontOf(face);
        dc.setColor(face.heroColor, Graphics.COLOR_TRANSPARENT);
        var hero = face.hero as String;
        if (face.heroUnit == null) {
            dc.drawText(cx, scale(dc, 160) - Graphics.getFontAscent(font), font, hero, Graphics.TEXT_JUSTIFY_CENTER);
        } else {
            // The unit stands on the same line as the digits, both together centred.
            var unit = face.heroUnit as String;
            var small = Graphics.FONT_SMALL;
            var gap = scale(dc, 6);
            var digits = dc.getTextWidthInPixels(hero, font);
            var x = cx - (digits + gap + dc.getTextWidthInPixels(unit, small)) / 2;
            dc.drawText(x, scale(dc, 160) - Graphics.getFontAscent(font), font, hero, Graphics.TEXT_JUSTIFY_LEFT);
            dc.setColor(LABEL, Graphics.COLOR_TRANSPARENT);
            dc.drawText(x + digits + gap, scale(dc, 160) - Graphics.getFontAscent(small), small, unit, Graphics.TEXT_JUSTIFY_LEFT);
        }
        if (face.sub != null) {
            fitted(dc, scale(dc, 181), face.sub as String, Graphics.FONT_SMALL, Graphics.FONT_TINY, scale(dc, CARD_TITLE_WIDTH), Graphics.COLOR_WHITE);
        }
    }

    function drawRing(dc as Dc, face as InstrumentFace) as Void {
        if (face.ring == InstrumentFace.RING_NONE) {
            return;
        }
        var thin = scale(dc, 2);
        var thick = scale(dc, 6);
        if (face.ring == InstrumentFace.RING_TIME) {
            arc(dc, 0, 360, TRACK, thin);
            if (face.timeLength > 0) {
                arc(dc, face.timeFrom, face.timeLength, face.ringColor, thick);
            }
            return;
        }
        var count = face.segments;
        if (count <= 0) {
            return;
        }
        // Thick = done, thin and bright = now, thin and dark = still to come.
        var gap = count > 1 ? 5 : 0;
        for (var i = 0; i < count; i++) {
            var from = i * 360 / count + gap / 2;
            var length = (i + 1) * 360 / count - i * 360 / count - gap;
            if (i < face.done) {
                arc(dc, from, length, face.ringColor, thick);
            } else if (i == face.done) {
                arc(dc, from, length, face.ringColor, thin);
                if (face.part > 0) {
                    arc(dc, from, length * face.part / 1000, face.ringColor, thick);
                }
            } else {
                arc(dc, from, length, TRACK, thin);
            }
        }
        dc.setPenWidth(1);
    }

    // An arc of the ring: `from` and `length` in degrees, clockwise from twelve o'clock.
    function arc(dc as Dc, from as Number, length as Number, color as Graphics.ColorType, pen as Number) as Void {
        if (length <= 0) {
            return;
        }
        var cx = dc.getWidth() / 2;
        var cy = dc.getHeight() / 2;
        var radius = scale(dc, 122);
        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth(pen < 1 ? 1 : pen);
        if (length >= 360) {
            dc.drawCircle(cx, cy, radius);
        } else {
            // drawArc counts degrees counter-clockwise from three o'clock.
            var start = ((90 - from) % 360 + 360) % 360;
            var end = ((90 - from - length) % 360 + 360) % 360;
            dc.drawArc(cx, cy, radius, Graphics.ARC_CLOCKWISE, start, end);
        }
        dc.setPenWidth(1);
    }
}
