import Toybox.Lang;

// What the watch keeps after pairing (UMSETZUNG 7.3, key "auth").
class Credentials {
    var token as String;
    var deviceId as String;
    var accountLabel as String;
    var accountKey as String or Null;   // the server's key of the account (see Owners); null from an older server

    function initialize(watchToken as String, id as String, label as String) {
        token = watchToken;
        deviceId = id;
        accountLabel = label;
        accountKey = null;
    }
}
