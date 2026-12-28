import Toybox.Lang;

// Every question of the app looks and works the same (the list of the run display, RunChoices): the question on top,
// "No" big and selected first, the yes below it. START takes the selected line. BACK always means "No".
class Question extends RunChoices {
    private var _title as String;
    private var _yes as String;
    private var _answer as Method(yes as Boolean) as Void;

    // `answer` is called once the question is closed, with true only for the yes.
    function initialize(nav as RunNav, question as String, yes as String, answer as Method(yes as Boolean) as Void) {
        RunChoices.initialize(nav);
        _title = question;
        _yes = yes;
        _answer = answer;
    }

    function title() as String {
        return _title;
    }

    function labels() as Array<String> {
        return [HomeScreen.text(Rez.Strings.RunNo), _yes] as Array<String>;
    }

    function onChoose(index as Number) as Void {
        _nav.pop();
        _answer.invoke(index == 1);
    }

    function onCancel() as Void {
        _nav.pop();
        _answer.invoke(false);
    }
}

// Asks questions from anywhere. Tests put their own `nav` in and answer what was opened.
module Ask {
    var nav as RunNav or Null = null;

    function screens() as RunNav {
        if (nav == null) {
            nav = new RunNav();
        }
        return nav as RunNav;
    }

    // A plain "Yes" below the "No".
    function yesNo(question as ResourceId, answer as Method(yes as Boolean) as Void) as Void {
        open(HomeScreen.text(question), HomeScreen.text(Rez.Strings.RunYes), answer);
    }

    // "Yes, discard": the word stands on the line that cannot be undone.
    function discard(question as ResourceId, answer as Method(yes as Boolean) as Void) as Void {
        open(HomeScreen.text(question), HomeScreen.text(Rez.Strings.AskYesDiscard), answer);
    }

    function open(question as String, yes as String, answer as Method(yes as Boolean) as Void) as Void {
        screens().openChoices(new Question(screens(), question, yes, answer));
    }
}
