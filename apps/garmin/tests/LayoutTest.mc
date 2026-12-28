import Toybox.Application;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.Position;
import Toybox.System;
import Toybox.Test;

// Layouts on every display size and the dark AMOLED look (GAR-B3-07). The tests draw into a
// bitmap of the real display size of the device the test runs on, so each target device is checked.

(:test)
class LayoutRig {
    static function dc() as Dc {
        var settings = System.getDeviceSettings();
        var bitmap = Graphics.createBufferedBitmap({
            :width => settings.screenWidth,
            :height => settings.screenHeight
        }).get() as BufferedBitmap;
        return bitmap.getDc();
    }

    // Upper bound of the lit area in percent: the boxes of all drawn text lines. The SDK has no
    // pixel readout; the background is cleared to black and nothing but text is drawn (PairingLayout.draw).
    static function litShare(dc as Dc, lines as Array<PairingLine>) as Number {
        var drawn = PairingLayout.arrange(dc, lines);
        var area = 0;
        for (var i = 0; i < drawn.size(); i++) {
            area += dc.getTextWidthInPixels(drawn[i].text, drawn[i].font) * dc.getFontHeight(drawn[i].font);
        }
        return area * 100 / (dc.getWidth() * dc.getHeight());
    }

    // Every wide (main number) line of the screen is at least a third of the display height.
    static function mainNumbersAreBig(dc as Dc, lines as Array<PairingLine>) as Boolean {
        var found = false;
        for (var i = 0; i < lines.size(); i++) {
            if (lines[i].wide) {
                found = true;
                // The Instrument digit fonts (PairingLayout.numberLine) are the designed main-number size, narrower than a third of the height.
                var instrument = lines[i].font == Instrument.bigFont() || lines[i].font == Instrument.midFont() || lines[i].font == Instrument.smallFont();
                if (!instrument && !PairingLayout.isBig(dc, lines[i].font)) {
                    return false;
                }
            }
        }
        return found;
    }

    // The text of the first line marked to stay on one line (PairingLine.shrinks) that was wrapped or dropped
    // anyway; "" if none. Other lines (main values, error sentences) may wrap on purpose.
    static function wrapped(dc as Dc, lines as Array<PairingLine>) as String {
        var drawn = PairingLayout.arrange(dc, lines);
        for (var j = 0; j < lines.size(); j++) {
            if (lines[j].smaller == null) {
                continue;
            }
            var found = false;
            for (var i = 0; i < drawn.size(); i++) {
                found = found || drawn[i].text.equals(lines[j].text);
            }
            if (!found) {
                return lines[j].text;
            }
        }
        return "";
    }

    static function fits(dc as Dc, lines as Array<PairingLine>) as Boolean {
        return PairingLayout.blockHeight(dc, PairingLayout.arrange(dc, lines)) <= PairingLayout.maxBlockHeight(dc);
    }
}

(:test)
function mainNumbersTakeAThirdOfTheDisplay(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var values = ["8", "12", "62.5", "62,5", "100", "125,5", "2:05", "15:00", "0:09"];
    for (var i = 0; i < values.size(); i++) {
        var font = PairingLayout.bigFont(dc, values[i]);
        var message = values[i] + " on " + dc.getHeight() + " px: font height " + dc.getFontHeight(font);
        logger.debug(message);
        Test.assertMessage(PairingLayout.isBig(dc, font), message);
        Test.assertMessage(dc.getTextWidthInPixels(values[i], font) <= PairingLayout.bigWidth(dc), message);
    }
    return true;
}

(:test)
function bigLinesWithAUnitUseATextFont(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var numberFonts = [Graphics.FONT_NUMBER_MILD, Graphics.FONT_NUMBER_MEDIUM, Graphics.FONT_NUMBER_HOT, Graphics.FONT_NUMBER_THAI_HOT] as Array<Graphics.FontType>;
    var values = [RunText.distance(1234, false), RunText.distance(0, false), RunText.distance(12345678, true), "5 km", "(geschätzt)"];
    for (var i = 0; i < values.size(); i++) {
        var font = PairingLayout.bigFont(dc, values[i]);
        var message = values[i] + " on " + dc.getHeight() + " px";
        logger.debug(message);
        for (var f = 0; f < numberFonts.size(); f++) {
            Test.assertMessage(font != numberFonts[f], message + " uses a number font");
        }
        Test.assertMessage(dc.getTextWidthInPixels(values[i], font) <= PairingLayout.bigWidth(dc) || font == Graphics.FONT_TINY, message);
    }
    // plain numbers keep the number fonts
    Test.assert(PairingLayout.numeralOnly("12,5"));
    Test.assert(PairingLayout.numeralOnly("2:05"));
    Test.assert(!PairingLayout.numeralOnly("12,5 km"));
    return true;
}

(:test)
function setRestAndEditScreensAreBigAndFit(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = new PlayerRig(true);
    // preview
    var preview = PreviewScreen.lines(dc, rig.session);
    Test.assert(LayoutRig.fits(dc, preview));
    // set (weight is the main number)
    rig.session.confirmPreview();
    // (set and rest are Instrument faces now: they draw with the numeral fonts; see InstrumentFaceTest)
    Instrument.draw(dc, SetScreen.face(rig.session));
    rig.session.confirmSet();
    Instrument.draw(dc, RestScreen.face(rig.session, null));
    Instrument.draw(dc, RestScreen.face(rig.session, 188));
    // adjust (reps and weight)
    rig.session.endRest();
    var adjust = new SetAdjust(rig.session.currentSet() as PlannedSet, rig.session.exercise(), SetAdjust.FIELD_REPS);
    var editReps = EditScreen.lines(dc, rig.session, adjust);
    Test.assertMessage(LayoutRig.mainNumbersAreBig(dc, editReps) && LayoutRig.fits(dc, editReps), "edit reps");
    adjust.next();
    var editLoad = EditScreen.lines(dc, rig.session, adjust);
    Test.assertMessage(LayoutRig.mainNumbersAreBig(dc, editLoad) && LayoutRig.fits(dc, editLoad), "edit load");
    return true;
}

(:test)
function summaryAndOtherScreensFitTheDisplay(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = new PlayerRig(false);
    rig.finishDay();
    Instrument.draw(dc, SummaryScreen.face(rig.session, null, 0) as InstrumentFace);
    var answer = {
        "records" => ["Bankdrücken 62,5 kg Rekord", "Kreuzheben 140 kg", "Klimmzüge +10 kg"],
        "next" => [{ "exercise_id" => "x", "message" => "Nächstes Mal 65 kg × 8" }, { "message" => "Bankdrücken nächstes Mal 65 kg" }]
    };
    for (var page = 0; page < 3; page++) {
        Instrument.draw(dc, SummaryScreen.sentFace(rig.session, answer, page));
    }
    var nothing = new PlayerRig(false);
    Test.assertMessage(LayoutRig.fits(dc, SummaryScreen.lines(dc, nothing.session, null)), "nothing to save");
    return true;
}

// AMOLED (fr265, fr265s, fr965) and every other device: black background, no large lit
// area (burn-in protection). Only text is lit: the text boxes (ink is about a third of a box) cover at most 35 % of the display.
(:test)
function screensAreDarkWithoutLitAreas(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = new PlayerRig(true);
    var names = ["preview", "edit", "nothing to save"];   // set, rest, start and end draw with Instrument: text and ring lines on black only
    var screens = [] as Array<Array<PairingLine>>;
    screens.add(PreviewScreen.lines(dc, rig.session));
    rig.session.confirmPreview();
    screens.add(EditScreen.lines(dc, rig.session, new SetAdjust(rig.session.currentSet() as PlannedSet, rig.session.exercise(), SetAdjust.FIELD_LOAD)));
    screens.add(SummaryScreen.lines(dc, new PlayerRig(false).session, null));
    for (var i = 0; i < screens.size(); i++) {
        var share = LayoutRig.litShare(dc, screens[i]);
        logger.debug(names[i] + " on " + dc.getWidth() + " px: lit " + share + " %");
        Test.assertMessage(share <= 35, names[i] + " lit " + share + " %");
    }
    return true;
}

// The exercise name on every training screen (GAR-B3-09). Long names are cut with "...", umlauts survive,
// the main number stays at least a third of the display and the screen still fits.
(:test)
module NameRig {
    const LONG as String = "Überzüge am Kabelzug mit breitem Griff, schräg sitzend, Äußere Variante";

    // A day whose first exercise has the given name and the second one the other name.
    function rig(first as String, second as String) as PlayerRig {
        var day = PlayerRig.dayBody(true);
        PlayerRig.change(day, "cat", 0, "n", first);
        PlayerRig.change(day, "cat", 1, "n", second);
        var rig = new PlayerRig(true);
        rig.session = TrainingSession.start(day, rig.journal, rig.clock, rig.signals);
        return rig;
    }

    function firstText(lines as Array<PairingLine>) as String {
        return lines[0].text;
    }

    // The first line of an Instrument face is the exercise name (cut with "…" when too long), as wide as the top allows.
    function faceNameOnTop(dc as Dc, face as InstrumentFace, expectCut as Boolean, shortPart as String) as Boolean {
        if (face.top.size() == 0 || face.top[0].find(shortPart) != 0) {
            return false;
        }
        for (var i = 0; i < face.top.size(); i++) {
            if (dc.getTextWidthInPixels(face.top[i], Graphics.FONT_TINY) > Instrument.scale(dc, 190)) {
                return false;
            }
        }
        var cut = face.top[face.top.size() - 1].find("…") != null;
        return cut == expectCut;
    }

    // The exercise name is the first line drawn (never dropped), at most as wide as the name area.
    function nameOnTop(dc as Dc, lines as Array<PairingLine>, expectCut as Boolean, shortPart as String) as Boolean {
        var drawn = PairingLayout.arrange(dc, lines);
        var top = drawn[0].text;
        if (dc.getTextWidthInPixels(top, drawn[0].font) > PairingLayout.nameWidth(dc)) {
            return false;
        }
        if (expectCut) {
            return top.length() >= 4 && (top.substring(top.length() - 3, top.length()) as String).equals("...") && top.find(shortPart) == 0;
        }
        return top.find(shortPart) == 0 && top.find("...") == null;
    }
}

(:test)
function exerciseNameIsOnTopOfSetRestAndEditScreens(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var names = ["Dips", "Bankdrücken", NameRig.LONG];
    var next = ["Rudern", "Klimmzüge", NameRig.LONG];
    for (var i = 0; i < names.size(); i++) {
        var rig = NameRig.rig(names[i], next[i]);
        var cut = names[i].length() > 20 && dc.getTextWidthInPixels(names[i], Graphics.FONT_TINY) > PairingLayout.nameWidth(dc);
        var prefix = names[i].substring(0, 3) as String;
        var tag = names[i] + " on " + dc.getWidth() + " px";
        rig.session.confirmPreview();
        var set = SetScreen.face(rig.session);
        Test.assertMessage(NameRig.faceNameOnTop(dc, set, cut, prefix), "set " + tag);
        Instrument.draw(dc, set);
        // edit
        var adjust = new SetAdjust(rig.session.currentSet() as PlannedSet, rig.session.exercise(), SetAdjust.FIELD_REPS);
        var edit = EditScreen.lines(dc, rig.session, adjust);
        Test.assertMessage(NameRig.nameOnTop(dc, edit, cut, prefix), "edit " + tag);
        Test.assertMessage(LayoutRig.mainNumbersAreBig(dc, edit) && LayoutRig.fits(dc, edit), "edit big+fits " + tag);
        // rest after a set of the same exercise: the name of the exercise the rest belongs to
        rig.session.confirmSet();
        var rest = RestScreen.face(rig.session, null);
        Test.assertMessage(rest.top[0].equals(TrainingText.text(Rez.Strings.TrRest)), "rest title " + tag);
        Test.assertMessage(rest.bottom != null && (rest.bottom as String).length() <= 16, "rest bottom " + tag);
        Instrument.draw(dc, rest);
        logger.debug(tag + ": ok");
    }
    return true;
}

(:test)
function restBeforeTheNextExerciseShowsBothNames(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = NameRig.rig("Bankdrücken", NameRig.LONG);
    rig.toFirstSet();
    rig.setAndRest();
    rig.setAndRest();
    rig.session.confirmSet();   // last set of the first exercise: the rest belongs to it, the next exercise comes after
    Test.assert(rig.session.state == TrainingSession.STATE_REST);
    Test.assert(!rig.session.nextIsSameExercise());
    var face = RestScreen.face(rig.session, 120);
    var width = Instrument.scale(dc, Instrument.CARD_TITLE_WIDTH);
    var drawn = Instrument.fitText(dc, face.sub as String, Graphics.FONT_SMALL, Graphics.FONT_TINY, width);   // as drawHero does
    logger.debug(dc.getWidth() + " px next: " + drawn);
    Test.assertMessage(drawn.find("Überz") != null, "next exercise name on the rest screen");
    Test.assertMessage(dc.getTextWidthInPixels(drawn, Graphics.FONT_TINY) <= width, "next name width");
    Instrument.draw(dc, face);
    return true;
}

(:test)
function swappedExerciseShowsTheNewName(logger as Logger) as Boolean {
    var rig = NameRig.rig("Bankdrücken", "Rudern");
    rig.toFirstSet();
    var before = SetScreen.face(rig.session);
    Test.assert(before.top[0].find("Bankdrücken") == 0);
    var swapped = rig.session.exercise();
    swapped.name = "Fliegende";
    var after = SetScreen.face(rig.session);
    Test.assert(after.top[0].find("Fliegende") == 0);
    return true;
}

(:test)
function ellipsizeKeepsUmlautsWholeAndFits(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var font = Graphics.FONT_TINY;
    var width = PairingLayout.nameWidth(dc);
    Test.assert(PairingLayout.ellipsize(dc, "Dips", font, width).equals("Dips"));
    var cut = PairingLayout.ellipsize(dc, NameRig.LONG, font, width);
    Test.assert(dc.getTextWidthInPixels(cut, font) <= width);
    Test.assert((cut.substring(cut.length() - 3, cut.length()) as String).equals("..."));
    Test.assert(cut.find("Überzüge") == 0);
    Test.assert(PairingLayout.ellipsize(dc, "Überzüge", font, 5).equals("..."));
    // the short form for system views (dialogs, list title)
    Test.assert(TrainingText.shortName("Dips", 20).equals("Dips"));
    var system = TrainingText.shortName(NameRig.LONG, 20);
    Test.assert(system.length() == 20 && (system.substring(17, 20) as String).equals("..."));
    return true;
}

// The start screen (RUN-012, cards since 30.11.2026): one Instrument card per row, the selected one shown, dots
// for the rows. Every card draws on this display, the free runs are always there, the dots match the rows.
(:test)
module HomeRig {
    const LONG_RUN as String = "Langer Dauerlauf mit Steigerungen am Ende, Äußere Runde";

    function entries(rig as RunRig, count as Number, name as String) as Array {
        var runs = [] as Array;
        for (var i = 0; i < count; i++) {
            runs.add(rig.entry("r" + i.toString(), 0, name, 45 + i, 1));
        }
        return runs;
    }

    // the card and every entry of the list draw; "Run: free" is always one of them, the settings come last
    function ok(dc as Dc, rig as RunRig, tag as String) as Boolean {
        var picker = new SessionPicker();
        var now = rig.plan.pairing.clock.nowSeconds();
        for (var pending = 0; pending < 3; pending += 2) {
            var card = HomeCards.card(rig.plan.sync, rig.home, picker, now, pending, 0);
            Instrument.draw(dc, card);
            Test.assertMessage(HomeCards.joined(card).length() > 0 && card.more != null, tag + " card has text");
        }
        var keys = new RunKeys(rig);
        keys.use(rig.home);
        keys.down();
        var list = keys.open as RunChoices;
        var view = list.view() as ListChoiceView;
        var labels = list.labels();
        for (var i = 0; i < labels.size(); i++) {
            Test.assertMessage(labels[i].length() > 0, tag + " entry " + i + " has text");
            view.onUpdate(dc);
            view.move(1);
        }
        Test.assertMessage(labels.indexOf(HomeScreen.text(Rez.Strings.HomeRowFree)) >= 0, tag + " free run on " + dc.getWidth() + " px");
        Expect.equal(labels[labels.size() - 1], HomeScreen.text(Rez.Strings.MenuSettings));
        return true;
    }
}

(:test)
function startScreenFitsTheDisplayWithRunsPlanAndWithout(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    // training and one run today
    var both = new RunRig();
    both.plan.loadAll();
    Test.assert(both.cache.putUpcoming(both.upcoming(HomeRig.entries(both, 1, "Zone 2"), true), both.plan.pairing.clock.now, 0));
    Test.assert(HomeRig.ok(dc, both, "training+run"));
    // training and three runs today, long names, unknown minutes
    var many = new RunRig();
    many.plan.loadAll();
    var runs = HomeRig.entries(many, 2, HomeRig.LONG_RUN);
    runs.add(many.entry("r9", 0, "Langer Lauf", null, 1));
    Test.assert(many.cache.putUpcoming(many.upcoming(runs, true), many.plan.pairing.clock.now, 0));
    Test.assert(HomeRig.ok(dc, many, "three runs"));
    // a run that was cut off, with three runs, long names and the pending line
    many.home.journal = new RunSim(null, 0, false).parts.journal;
    Test.assertEqual(many.card().kind, HomeStop.STOP_RUN_RESUME);
    Test.assert(HomeRig.ok(dc, many, "resume card"));
    // the plan only (no run), no plan and offline, no plan and setup open
    var planOnly = new RunRig();
    planOnly.plan.loadAll();
    Test.assert(HomeRig.ok(dc, planOnly, "training only"));
    var offline = new RunRig();
    offline.plan.begin();
    offline.plan.exhaustRetries();
    Test.assert(HomeRig.ok(dc, offline, "no plan offline"));
    var loading = new RunRig();
    loading.plan.begin();
    Test.assert(HomeRig.ok(dc, loading, "no plan loading"));
    var setup = new RunRig();
    setup.plan.begin();
    setup.plan.pairing.transport.respond(409, setup.plan.errorBody("SETUP_REQUIRED", false));
    Test.assert(HomeRig.ok(dc, setup, "setup open"));
    return true;
}

(:test)
function startScreenCutsLongRunNamesAndKeepsUmlauts(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = new RunRig();
    rig.plan.loadAll();
    Test.assert(rig.cache.putUpcoming(rig.upcoming(HomeRig.entries(rig, 1, HomeRig.LONG_RUN), true), rig.plan.pairing.clock.now, 0));
    var rows = rig.home.today(rig.plan.sync, new SessionPicker());
    var found = false;
    for (var i = 0; i < rows.size(); i++) {
        if (rows[i].kind == HomeStop.STOP_RUN) {
            found = true;
            var card = HomeCards.face(rows[i], rig.plan.sync, new SessionPicker(), 0);
            Test.assert(card.sub != null && (card.sub as String).equals(HomeRig.LONG_RUN));   // the card holds the whole name
            var width = Instrument.scale(dc, Instrument.CARD_TITLE_WIDTH);
            var shown = Instrument.fitText(dc, card.sub as String, Graphics.FONT_SMALL, Graphics.FONT_TINY, width);
            logger.debug(dc.getWidth() + " px: " + shown);
            Test.assert((shown.substring(shown.length() - 3, shown.length()) as String).equals("..."));
            Test.assert(dc.getTextWidthInPixels(shown, Instrument.fitFont(dc, card.sub as String, Graphics.FONT_SMALL, Graphics.FONT_TINY, width)) <= width);
            Instrument.draw(dc, card);
        }
    }
    Test.assertMessage(found, "the run has a card");
    return true;
}

// The pre-start screen (RUN-025) on every display: all lines at their longest (24-character name, the
// longest run type, battery warning) still fit, in each environment and for each GPS quality.
(:test)
function thePreStartScreenFitsOnEveryDisplay(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var body = { "k" => 5, "n" => "Schwellenintervalle 6x6m", "e" => 0, "s" => PreStartRig.threeSegments() };
    var qualities = [Position.QUALITY_NOT_AVAILABLE, Position.QUALITY_LAST_KNOWN, Position.QUALITY_POOR, Position.QUALITY_USABLE, Position.QUALITY_GOOD] as Array<Number>;
    for (var e = 0; e < 3; e++) {
        for (var q = 0; q < qualities.size(); q++) {
            var request = new PreStartRequest(PreStartRequest.MODE_PLANNED, "r1", body).with(300, true);
            var model = new PreStartModel(request);
            model.environment = e;
            var lines = PreStartScreen.lines(dc, model, qualities[q], 187, 5);   // 5 % battery: the warning is there
            var message = "env " + e + " quality " + qualities[q] + " on " + dc.getHeight() + " px";
            Test.assertMessage(LayoutRig.fits(dc, lines), message);
            Test.assertMessage(LayoutRig.litShare(dc, lines) <= 60, message + " lit " + LayoutRig.litShare(dc, lines));
            // the essentials are never dropped: name, environment, GPS, heart rate, battery
            var drawn = PairingLayout.arrange(dc, lines);
            var text = "";
            for (var i = 0; i < drawn.size(); i++) {
                text += drawn[i].text + "|";
            }
            Test.assertMessage(text.find(PreStartScreen.environmentText(e)) != null, message + " env text");
            Test.assertMessage(text.find(PreStartScreen.gpsText(model, qualities[q])) != null, message + " gps text");
            Test.assertMessage(text.find("187") != null, message + " heart rate");
            Test.assertMessage(text.find(HomeScreen.text(Rez.Strings.PreBattery).substring(0, 4) as String) != null, message + " battery");
            // the screen and the ring draw without an error
            PairingLayout.draw(dc, lines);
            if (model.usesGps()) {
                PreStartScreen.drawRing(dc, qualities[q]);
            }
        }
    }
    // a free run in the shortest form
    var free = new PreStartModel(PreStartRig.free());
    Test.assert(LayoutRig.fits(dc, PreStartScreen.lines(dc, free, Position.QUALITY_NOT_AVAILABLE, null, 100)));
    return true;
}

// MOB-008: the start screen with the mobility rows. The open morning routine is the card, today's routines
// are in the list after the runs, then the entry "Mobility"; everything fits every display and long names are cut.
(:test)
function startScreenFitsWithMobilityAndHasNoCommaOrLargeLitArea(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = MobHomeRig.rigWithRun();
    MobHomeRig.load(rig, [MobHomeRig.morning(false)] as Array);
    var rows = MobHomeRig.rows(rig);
    Expect.equal(rows[0].kind, HomeStop.STOP_STRENGTH);
    Expect.equal(rows[2].kind, HomeStop.STOP_MOBILITY);
    Test.assert(rows[2].morning && rig.card().morning);
    Test.assert(HomeRig.ok(dc, rig, "morning+strength+run"));
    // long names, a routine after the strength session and one for another day (the row "Mobility"), a run cut off
    var more = MobHomeRig.rigWithRun();
    MobHomeRig.load(more, [MobHomeRig.morning(false), MobHomeRig.entry(2, "s", MobHomeRig.LONG_NAME, 127, "d2", false), MobHomeRig.entry(3, "s", "Montag", 1, null, false)] as Array);
    more.home.journal = new RunSim(null, 0, false).parts.journal;
    var all = MobHomeRig.rows(more);
    Expect.equal(MobHomeRig.count(all, HomeStop.STOP_MOBILITY), 2);
    Test.assert(HomeRig.ok(dc, more, "long mobility names"));
    var cut = false;
    for (var j = 0; j < all.size(); j++) {
        var card = HomeCards.face(all[j], more.plan.sync, new SessionPicker(), 0);
        Test.assertMessage(card.hero == null || (card.hero as String).find(",") == null, "no comma in the big number");   // the number font has none
        if (all[j].kind == HomeStop.STOP_MOBILITY && card.sub != null && (card.sub as String).equals(MobHomeRig.LONG_NAME)) {
            var width = Instrument.scale(dc, Instrument.CARD_TITLE_WIDTH);
            var shown = Instrument.fitText(dc, card.sub as String, Graphics.FONT_SMALL, Graphics.FONT_TINY, width);
            cut = true;                                // the long name is cut with "...", umlauts whole
            Test.assert((shown.substring(shown.length() - 3, shown.length()) as String).equals("..."));
            Test.assertMessage(shown.find("Äußere") != null || MobHomeRig.LONG_NAME.find("Äußere") == null, "umlauts stay whole: " + shown);
        }
    }
    Test.assert(cut);
    // no plan and no run: the rows fit as well
    var bare = new RunRig();
    bare.plan.begin();
    bare.plan.exhaustRetries();
    MobHomeRig.load(bare, [MobHomeRig.morning(false), MobHomeRig.entry(2, "s", "Hüfte", 127, null, false)] as Array);
    Test.assert(HomeRig.ok(dc, bare, "mobility without plan"));
    return true;
}

(:test)
function startScreenMorningRuleFollowsTheLocalTime(logger as Logger) as Boolean {
    var checks = [[3 * 3600 + 59 * 60, false], [4 * 3600, true], [11 * 3600 + 59 * 60, true], [12 * 3600, false]] as Array;
    for (var i = 0; i < checks.size(); i++) {
        var check = checks[i] as Array;
        var rig = MobHomeRig.rigWithRun();
        MobHomeRig.setTime(rig, check[0] as Number);
        MobHomeRig.load(rig, [MobHomeRig.morning(false)] as Array);
        var rows = MobHomeRig.rows(rig);
        var expected = check[1] as Boolean;
        Expect.equal(rows[2].morning, expected);
        Expect.equal(MobHomeRig.count(rows, HomeStop.STOP_MOBILITY), 1);   // out of the morning it is a normal entry of today
        var selected = rig.card();
        Test.assert(expected ? selected.morning : selected.kind == HomeStop.STOP_RUN);
    }
    var rig = new RunRig();                                // local time, not UTC: 02:00 UTC is 04:00 at +02:00
    rig.plan.loadAll();
    MobHomeRig.setTime(rig, 2 * 3600);
    rig.plan.pairing.clock.offsetMinutes = 120;
    MobHomeRig.load(rig, [MobHomeRig.morning(false)] as Array);
    Test.assert(rig.card().morning);
    MobHomeRig.setTime(rig, 2 * 3600 - 1);
    Test.assert(!rig.card().morning);
    return true;
}

(:test)
function startScreenMorningRoutineIsNotOnTopWhenDoneOrNotToday(logger as Logger) as Boolean {
    var served = MobHomeRig.rigWithRun();                  // done by the server (dn), the list is of today
    MobHomeRig.load(served, [MobHomeRig.morning(true)] as Array);
    var rows = MobHomeRig.rows(served);
    Test.assert(rows[2].done && !rows[2].morning);         // it stays in the list, with a tick
    Expect.equal(served.card().kind, HomeStop.STOP_RUN);
    var local = MobHomeRig.rigWithRun();                   // done on this watch (dn is still false)
    MobHomeRig.load(local, [MobHomeRig.morning(false)] as Array);
    Test.assert(local.card().morning);
    var written = [new MobilityRig().id(1)] as Array<Application.Storage.ValueType>;
    local.plan.pairing.store.setValue(StoreKeys.mobDone(local.TODAY), written as Application.Storage.ValueType);
    Test.assert(!local.card().morning);
    var old = MobHomeRig.rigWithRun();                     // dn of an old list does not count
    MobHomeRig.loadFor(old, [MobHomeRig.morning(true)] as Array, "2026-11-13");
    Test.assert(old.card().morning);
    var monday = MobHomeRig.rigWithRun();                  // Mondays only: no morning routine on a Saturday
    MobHomeRig.load(monday, [MobHomeRig.entry(1, "m", "Morgenroutine", 1, null, false)] as Array);
    Test.assert(!monday.card().morning);
    return true;
}

(:test)
function startScreenShowsAnAfterStrengthRoutineOnlyOnTheMatchingStrengthDay(logger as Logger) as Boolean {
    var id = new MobilityRig().id(2);                      // the next session of the plan is d2
    var match = MobHomeRig.rigWithRun();
    MobHomeRig.load(match, [MobHomeRig.entry(2, "s", "Nach Kraft", 127, "d2", false)] as Array);
    var rows = MobHomeRig.rows(match);
    Expect.equal(MobHomeRig.count(rows, HomeStop.STOP_MOBILITY), 1);
    Expect.equal(rows[MobHomeRig.indexOfKind(rows, HomeStop.STOP_MOBILITY)].id, id);
    var other = MobHomeRig.rigWithRun();                   // another session: not today, "Mobility" keeps it reachable
    MobHomeRig.load(other, [MobHomeRig.entry(2, "s", "Nach Kraft", 127, "d1", false)] as Array);
    var otherRows = MobHomeRig.rows(other);
    Expect.equal(MobHomeRig.count(otherRows, HomeStop.STOP_MOBILITY), 0);
    Expect.equal(MobHomeRig.count(other.list(), HomeStop.STOP_MOBILITY_PICK), 1);
    var bare = new RunRig();                               // no plan on the watch: the strength day is unknown
    bare.plan.begin();
    bare.plan.exhaustRetries();
    MobHomeRig.load(bare, [MobHomeRig.entry(2, "s", "Nach Kraft", 127, "d2", false)] as Array);
    Expect.equal(MobHomeRig.count(MobHomeRig.rows(bare), HomeStop.STOP_MOBILITY), 0);
    return true;
}

(:test)
function theListHasTheMobilityEntryWheneverThePlanHasRoutines(logger as Logger) as Boolean {
    var rig = MobHomeRig.rigWithRun();
    MobHomeRig.load(rig, [MobHomeRig.entry(1, "s", "Hüfte", 127, null, false), MobHomeRig.entry(3, "s", "Montag", 1, null, false)] as Array);
    var rows = rig.list();
    Expect.equal(MobHomeRig.count(rows, HomeStop.STOP_MOBILITY), 1);      // today's by name
    var pick = MobHomeRig.indexOfKind(rows, HomeStop.STOP_MOBILITY_PICK);   // all of them, at the fixed place
    Expect.equal(rows[pick].text, HomeScreen.text(Rez.Strings.HomeMobPick));
    Expect.equal(rows[pick - 1].kind, HomeStop.STOP_ZONE2);
    Expect.equal(rows[pick + 1].kind, HomeStop.STOP_SETTINGS);
    // without a loader and with an empty list there is none
    var plain = MobHomeRig.rigWithRun();
    var before = plain.list().size();
    Expect.equal(plain.home.mobilityStops(plain.plan.sync).size(), 0);
    MobHomeRig.load(plain, [] as Array);
    Expect.equal(plain.list().size(), before);
    Expect.equal(MobHomeRig.count(plain.list(), HomeStop.STOP_MOBILITY_PICK), 0);
    return true;
}

(:test)
function mobilityPreviewShowsTheRoutineOrSaysItIsNotLoaded(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = new RunRig();
    var cache = MobHomeRig.load(rig, [MobHomeRig.morning(false)] as Array);
    var text = "";
    var lines = MobilityPreviewScreen.lines(cache, new MobilityRig().id(1));
    for (var i = 0; i < lines.size(); i++) {
        text += lines[i].text + "|";
    }
    Test.assert(text.find("Morgenroutine") == 0 && text.find(",") == null && text.find(HomeScreen.text(Rez.Strings.HomeDayNotLoaded)) == null);
    Test.assert(text.find("Katze-Kuh · " + Lang.format(HomeScreen.text(Rez.Strings.MobSeconds), [85])) != null);
    Test.assert(text.find("Katze-Kuh · " + Lang.format(HomeScreen.text(Rez.Strings.MobSecondsSides), [50])) != null);
    PairingLayout.draw(dc, lines);
    var empty = new MobilityCache(new RunRig().plan.pairing.store);        // an entry whose routine is not loaded, an unknown one
    Test.assert(empty.putToday(new MobilityRig().list([MobHomeRig.morning(false)] as Array, "9f3a1c5e7b2d4a60"), 10));
    var missing = MobilityPreviewScreen.lines(empty, new MobilityRig().id(1));
    Expect.equal(missing[missing.size() - 1].text, HomeScreen.text(Rez.Strings.HomeDayNotLoaded));
    var unknown = MobilityPreviewScreen.lines(empty, "gone");
    Expect.equal(unknown.size(), 1);
    PairingLayout.draw(dc, missing);
    PairingLayout.draw(dc, unknown);
    return true;
}

(:test)
function theMobilityPreviewIsACardAndDownShowsTheList(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var cache = MobHomeRig.load(new RunRig(), [MobHomeRig.morning(false)] as Array);
    var id = new MobilityRig().id(1);
    var f = MobilityPreviewScreen.face(cache, id) as InstrumentFace;
    Expect.equal(f.title, "Morgenroutine");
    Expect.equal(f.left as String, ((cache.routine(id) as Dictionary)["ex"] as Array).size().toString());
    Expect.equal(f.right as String, ((cache.item(id) as Dictionary)["m"] as Number).toString());
    Test.assert(f.startMark && f.more != null);
    Expect.equal(f.bottom, MobilityPreviewScreen.text(Rez.Strings.MobStart));       // the arc has its word
    Test.assert(dc.getTextWidthInPixels(f.bottom as String, Graphics.FONT_XTINY) <= Instrument.scale(dc, 200));
    var view = new MobilityPreviewView(cache, id);
    var keys = new MobilityPreviewDelegate(view, new MobilityOpener(), cache, id);
    view.onUpdate(dc);
    Test.assert(!view.showsList());
    keys.onNextPage();
    Test.assert(view.showsList());
    view.onUpdate(dc);
    keys.onPreviousPage();
    Test.assert(!view.showsList());
    keys.onNextPage();
    keys.onBack();                                    // from the list to the card, not out of the routine
    Test.assert(!view.showsList());
    Test.assert(MobilityPreviewScreen.face(cache, "gone") == null);     // not loaded: the text says so
    return true;
}

// 28.12.2026: "1 | 0" over "Min. | Übungen" read as ten, and the unit crossed the line.
(:test)
function theUnitsOfAPairStayOnTheirSide(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var f = new InstrumentFace();
    EndCard.pair(f, 65, 0, Rez.Strings.CardExercises);
    var wide = [dc.getTextWidthInPixels(f.leftUnit, Graphics.FONT_TINY), dc.getTextWidthInPixels(f.rightUnit, Graphics.FONT_TINY)] as Array<Number>;
    var at = Instrument.pairPlaces(dc, f, dc.getTextWidthInPixels("1", Instrument.bigFont()), dc.getTextWidthInPixels("0", Instrument.bigFont()));
    Test.assert(at[0] + wide[0] / 2 < at[1]);
    Test.assert(at[2] - wide[1] / 2 > at[1]);
    // and inside the ring
    Test.assert(at[0] - wide[0] / 2 > Instrument.scale(dc, 25));
    Test.assert(at[2] + wide[1] / 2 < Instrument.scale(dc, 235));
    return true;
}

// 28.12.2026: on the end card of a cardio session "Gespeichert" ran into the number.
(:test)
function theNumberOfACardStaysBelowItsTitle(logger as Logger) as Boolean {
    var card = EndCard.face("Cardio", Rez.Strings.CardioDone);
    card.hero = "38";
    card.heroUnit = "min";
    Test.assert(Instrument.heroFontOf(card) == Instrument.bigFont());
    card.title = null;
    Test.assert(Instrument.heroFontOf(card) == Instrument.heroFont());     // the start card has no title
    return true;
}

// MOB-009: the mobility player on every display, in every state, with long German texts.
(:test)
module MobPlayLayout {
    const LONG as String = "Hüftschließer im Gehen";                        // the longest the server sends: 22 characters
    const CUE as String = "Fersen drücken, Becken hoch, kurz halten";     // 40 characters

    function rig(sides as Number, reps as Number or Null) as MobPlayRig {
        var r = new MobPlayRig([[sides, 20, reps], [1, 5, null]] as Array);
        var ex = r.player.exercise();
        ex["n"] = LONG;
        ex["h"] = CUE;
        return r;
    }

    function check(dc as Dc, f as InstrumentFace, tag as String) as Void {
        var message = tag + " on " + dc.getWidth() + " px";
        for (var i = 0; i < f.top.size(); i++) {
            Test.assertMessage(dc.getTextWidthInPixels(f.top[i], Graphics.FONT_XTINY) <= Instrument.scale(dc, i == 0 ? Instrument.TOP_WIDTH : Instrument.TOP_SECOND_WIDTH), message + " top " + f.top[i]);
        }
        if (f.sub != null) {
            Test.assertMessage(dc.getTextWidthInPixels(f.sub as String, Graphics.FONT_SMALL) <= Instrument.scale(dc, 190), message + " sub " + f.sub);
        }
        if (f.bottom != null) {
            Test.assertMessage(dc.getTextWidthInPixels(f.bottom as String, Graphics.FONT_XTINY) <= Instrument.scale(dc, 176), message + " bottom " + f.bottom);
        }
        if (f.foot != null) {
            var foot = Instrument.footLines(dc, f.foot as String);
            var shown = foot[0];
            for (var n = 1; n < foot.size(); n++) {
                shown += " " + foot[n];
            }
            // the whole cue, nothing cut
            Test.assertMessage(foot.size() <= Instrument.FOOT_LINES && shown.equals(f.foot), message + " cue " + shown + " | " + dc.getTextWidthInPixels(foot[0], Graphics.FONT_XTINY) + " + " + dc.getTextWidthInPixels(f.foot as String, Graphics.FONT_XTINY) + " px");
            for (var k = 0; k < foot.size(); k++) {
                // inside the ring, down to the lower edge of the line
                var below = Instrument.scale(dc, Instrument.FOOT_Y + k * Instrument.BODY_STEP) + dc.getFontHeight(Graphics.FONT_XTINY) * 2 / 5 - dc.getHeight() / 2;
                var radius = Instrument.scale(dc, 117);
                var half = Math.sqrt((radius * radius - below * below).toFloat());
                Test.assertMessage(dc.getTextWidthInPixels(foot[k], Graphics.FONT_XTINY) <= 2 * half, message + " cue line " + k + " " + foot[k]);
            }
        }
        var hero = f.hero as String;
        Test.assertMessage(hero.find(",") == null && dc.getTextWidthInPixels(hero, Instrument.heroFont()) <= Instrument.scale(dc, 212), message + " hero " + hero);
        Instrument.draw(dc, f);
    }

    function summaryFits(dc as Dc, r as MobPlayRig, tag as String) as Void {
        r.player.name = LONG;
        var card = MobilityScreen.end(r.player) as InstrumentFace;
        Test.assertMessage(dc.getTextWidthInPixels(card.title as String, Graphics.FONT_TINY) <= Instrument.scale(dc, Instrument.CARD_TITLE_WIDTH), tag + " on " + dc.getWidth() + " px");
        Test.assert(Instrument.pairFits(dc, card.left as String, card.right as String, Instrument.smallFont()));
        Instrument.draw(dc, card);
    }
}

(:test)
function mobilityPlayerStatesFitEveryDisplay(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var two = MobPlayLayout.rig(2, null);
    MobPlayLayout.check(dc, MobilityScreen.face(two.player), "next");
    two.go(5 + 7);
    MobPlayLayout.check(dc, MobilityScreen.face(two.player), "left");
    two.go(13);
    MobPlayLayout.check(dc, MobilityScreen.face(two.player), "switch");
    two.go(3 + 1);
    MobPlayLayout.check(dc, MobilityScreen.face(two.player), "right");
    var reps = MobPlayLayout.rig(2, 12);
    reps.go(5 + 1);
    MobPlayLayout.check(dc, MobilityScreen.face(reps.player), "reps left");
    MobPlayLayout.check(dc, MobilityScreen.face(MobPlayLayout.rig(1, 30).player), "reps only");
    // the end: done, ended early with a skipped one, saved, nothing to save
    var done = MobPlayLayout.rig(1, null);
    done.go(5 + 20 + 5 + 5);
    MobPlayLayout.summaryFits(dc, done, "done");
    Test.assert(done.player.save());
    MobPlayLayout.summaryFits(dc, done, "saved");
    var early = MobPlayLayout.rig(1, null);
    early.go(2);
    early.player.next();
    early.player.next();
    early.go(5 + 2);
    early.player.endEarly();
    MobPlayLayout.summaryFits(dc, early, "early");
    var none = MobPlayLayout.rig(1, null);
    none.player.endEarly();
    Test.assert(MobilityScreen.end(none.player) == null);
    return true;
}

// What the keys do stays inside the ring and is never cut.
(:test)
function theKeyHintsStayInsideTheRing(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var words = [Rez.Strings.WordGo, Rez.Strings.WordNext, Rez.Strings.WordSetDone, Rez.Strings.WordHold, Rez.Strings.WordHoldEnd] as Array<ResourceId>;
    for (var i = 0; i < words.size(); i++) {
        var hint = "START: " + HomeScreen.text(words[i]);
        var font = Instrument.fitFont(dc, hint, Graphics.FONT_TINY, Graphics.FONT_XTINY, Instrument.scale(dc, Instrument.BOTTOM_WIDTH));
        var width = dc.getTextWidthInPixels(hint, font) * 260 / dc.getWidth();
        var low = 206 - 130 + dc.getFontHeight(font) * 260 / dc.getWidth() / 3;      // the lower edge of the letters
        var free = 2 * Math.sqrt(120 * 120 - low * low);
        logger.debug(hint + ": " + width + " of " + free.toNumber());
        Test.assert(width <= free);
    }
    return true;
}
