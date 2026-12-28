import Toybox.Lang;

// Where the app talks to Arnold. Product builds always use the production address. The other builds do not contain it,
// so no test ever reaches the real server, however its .prg is started: builds with unit tests (:noServer) have an
// address that cannot exist (RFC 2606), builds for the mock server (:garminGate) take theirs from the ignored
// DebugConfig.mc.
module AuthConfig {
    (:garminProduct, :productServer)
    function baseUrl() as String {
        return "https://arnold-789221393068.europe-west1.run.app/api/watch/v1";
    }

    (:garminProduct, :noServer)
    function baseUrl() as String {
        return "https://arnold.invalid/api/watch/v1";
    }

    (:garminGate)
    function baseUrl() as String {
        return DebugConfig.URL + "/api/watch/v1";
    }
}
