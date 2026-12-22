import Toybox.Lang;

// When the next strength day is due, from its weekday in the plan (`wd` of the directory) and the date it was last
// done (`ld`, or what this watch noted). Without a weekday (no fixed days, an older server) it is always "today".
module StrengthDay {
    function due(day as Dictionary, localDay as Number, savedDay as Number or Null) as Number {
        var wd = day["wd"];
        if (!(wd instanceof Number)) {
            return HomeStop.DUE_TODAY;
        }
        var last = savedDay;
        if (day["ld"] instanceof String) {
            var told = RunDate.dayNumber(day["ld"] as String);
            if (told != null && (last == null || (told as Number) > (last as Number))) {
                last = told;
            }
        }
        if (last != null && CardioWeek.of(last as Number) == CardioWeek.of(localDay)) {
            return HomeStop.DUE_LATER;   // done this week: its day is next week
        }
        var today = CardioWeek.weekday(localDay);
        if ((wd as Number) == today) {
            return HomeStop.DUE_TODAY;
        }
        return (wd as Number) > today ? HomeStop.DUE_LATER : HomeStop.DUE_OPEN;
    }

    // The grey line of the card: "Today · Strength", "Tomorrow · Strength"; a long word stands alone ("Thursday",
    // "Still open"), the card shows by its exercises what it is about.
    function head(day as Dictionary, localDay as Number, state as Number) as String {
        var word = HomeScreen.text(Rez.Strings.HomeToday);
        if (state == HomeStop.DUE_OPEN) {
            return HomeScreen.text(Rez.Strings.DayOpen);
        } else if (state == HomeStop.DUE_LATER) {
            var wd = day["wd"] as Number;
            if (wd != CardioWeek.weekday(localDay + 1)) {
                return HomeScreen.text(name(wd));
            }
            word = HomeScreen.text(Rez.Strings.DayTomorrow);
        }
        return word + " · " + HomeScreen.text(Rez.Strings.CardStrength);
    }

    function name(wd as Number) as ResourceId {
        var names = [
            Rez.Strings.Day1, Rez.Strings.Day2, Rez.Strings.Day3, Rez.Strings.Day4,
            Rez.Strings.Day5, Rez.Strings.Day6, Rez.Strings.Day7
        ] as Array<ResourceId>;
        return names[(wd - 1) % 7];
    }
}
