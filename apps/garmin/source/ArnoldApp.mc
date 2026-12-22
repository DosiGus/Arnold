import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

// Entry point of the Arnold watch app.
class ArnoldApp extends Application.AppBase {

    function initialize() {
        AppBase.initialize();
    }

    function onStart(state as Dictionary?) as Void {
    }

    function onStop(state as Dictionary?) as Void {
    }

    (:garminProduct, :productEntry)
    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        return HomeFlow.views();
    }

    (:garminGate)
    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        return [DebugMenu.build(), new DebugDelegate()];
    }

    (:designGallery)
    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        var view = new DesignGalleryView();
        return [view, new DesignGalleryDelegate(view)];
    }
}

function getApp() as ArnoldApp {
    return Application.getApp() as ArnoldApp;
}
