import Toybox.Lang;

// Model name sent at pairing, so the confirmation card in ChatGPT can say which
// watch it is. The SDK only reveals the part number, so the table maps the
// part numbers of the target devices (SDK device definitions) to names.
module DeviceNames {

    function label(partNumber as String) as String {
        var names = {
            "006-B3992-00" => "Forerunner 255",
            "006-B3993-00" => "Forerunner 255S",
            "006-B3990-00" => "Forerunner 255 Music",
            "006-B3991-00" => "Forerunner 255S Music",
            "006-B4257-00" => "Forerunner 265",
            "006-B4258-00" => "Forerunner 265S",
            "006-B4024-00" => "Forerunner 955",
            "006-B4315-00" => "Forerunner 965",
            "006-B3906-00" => "fenix 7",
            "006-B3909-00" => "fenix 7",
            "006-B3905-00" => "fenix 7S",
            "006-B3908-00" => "fenix 7S",
            "006-B3907-00" => "fenix 7X",
            "006-B3910-00" => "fenix 7X",
            "006-B4135-00" => "fenix 7X",
            "006-B4341-00" => "fenix 7X",
            "006-B4079-00" => "D2 Mach 1",
            "006-B4879-00" => "D2 Mach 2",
            "006-B5056-00" => "D2 Mach 2 Pro",
            "006-B4223-00" => "Descent Mk3i 51 mm",
            "006-B4222-00" => "Descent Mk3 43 mm",
            "006-B4588-00" => "Descent G2",
            "006-B4575-00" => "Enduro 3",
            "006-B5169-00" => "Enduro 4",
            "006-B3943-00" => "epix (Gen 2)",
            "006-B3944-00" => "epix (Gen 2)",
            "006-B4312-00" => "epix Pro 42 mm",
            "006-B4313-00" => "epix Pro 47 mm",
            "006-B4314-00" => "epix Pro 51 mm",
            "006-B4542-00" => "epix Pro 51 mm",
            "006-B4556-00" => "epix Pro 51 mm",
            "006-B4374-00" => "fenix 7S Pro",
            "006-B4375-00" => "fenix 7 Pro",
            "006-B4595-00" => "fenix 7 Pro",
            "006-B4376-00" => "fenix 7X Pro",
            "006-B4596-00" => "fenix 7X Pro",
            "006-B4534-00" => "fenix 8 43 mm",
            "006-B4536-00" => "fenix 8",
            "006-B4775-00" => "fenix 8",
            "006-B4631-00" => "fenix 8 Pro",
            "006-B4532-00" => "fenix 8 Solar 47 mm",
            "006-B4533-00" => "fenix 8 Solar 51 mm",
            "006-B4776-00" => "fenix 8 Solar 51 mm",
            "006-B5133-00" => "fenix 9 43 mm",
            "006-B5134-00" => "fenix 9",
            "006-B4952-00" => "fenix 9 Pro 43 mm",
            "006-B4953-00" => "fenix 9 Pro 47 mm",
            "006-B4954-00" => "fenix 9 Pro 51 mm",
            "006-B4955-00" => "fenix 9 Pro Solar 47 mm",
            "006-B4956-00" => "fenix 9 Pro Solar 51 mm",
            "006-B4666-00" => "fenix E",
            "006-B4916-00" => "Forerunner 70",
            "006-B5214-00" => "Forerunner 70",
            "006-B4432-00" => "Forerunner 165",
            "006-B4433-00" => "Forerunner 165 Music",
            "006-B4815-00" => "Forerunner 170",
            "006-B4814-00" => "Forerunner 170 Music",
            "006-B4574-00" => "Forerunner 570 42 mm",
            "006-B4570-00" => "Forerunner 570 47 mm",
            "006-B4565-00" => "Forerunner 970",
            "006-B4586-00" => "Instinct 3 AMOLED 45 mm",
            "006-B4587-00" => "Instinct 3 AMOLED 50 mm",
            "006-B4105-00" => "MARQ (Gen 2)",
            "006-B4472-00" => "MARQ (Gen 2)",
            "006-B4124-00" => "MARQ (Gen 2)",
            "006-B5000-00" => "MARQ (Gen 3)"
        } as Dictionary<String, String>;
        var name = names[partNumber];
        if (name instanceof String) {
            return name as String;
        }
        return partNumber.length() > 0 ? "Garmin " + partNumber : "Garmin";
    }
}
