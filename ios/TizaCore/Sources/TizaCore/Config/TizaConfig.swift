import Foundation

// Port of parseConfig and configValues in web/src/data/remoteConfig.ts: the project-wide switches and values (spec
// §9), with the same Remote Config keys and defaults as CONFIG_DEFAULTS. The `config` cases of web.json are the
// contract.

public struct TizaConfig: Equatable, Sendable {
    /// cloud_images_enabled: off, everyone is as "Only my devices".
    public var cloudImagesEnabled: Bool
    /// arbiter_auto_accept: the automatic tie-break.
    public var arbiterAutoAccept: Bool
    /// local_reading2_source: where reading 2 of the local recipe comes from.
    public var localReading2: LocalReading2
    /// cloud_reader1_models, cloud_reader2_models, arbiter_models.
    public var models: ModelLists
    /// text_models: writing tickets, classifying, planning, the note templates and the class message.
    public var textModels: [String]
    /// retention_days: from 1 to 90.
    public var retentionDays: Int
    /// demo_daily_call_limit: from 0 to 1000 calls a day per demo user.
    public var demoDailyCallLimit: Int

    public init(
        cloudImagesEnabled: Bool, arbiterAutoAccept: Bool, localReading2: LocalReading2, models: ModelLists,
        textModels: [String], retentionDays: Int, demoDailyCallLimit: Int
    ) {
        self.cloudImagesEnabled = cloudImagesEnabled
        self.arbiterAutoAccept = arbiterAutoAccept
        self.localReading2 = localReading2
        self.models = models
        self.textModels = textModels
        self.retentionDays = retentionDays
        self.demoDailyCallLimit = demoDailyCallLimit
    }

    /// The web's CONFIG_DEFAULTS.
    public static let defaults = TizaConfig(
        cloudImagesEnabled: true, arbiterAutoAccept: false, localReading2: .nano,
        models: ModelLists(
            reader1: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"],
            reader2: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
            arbiter: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]),
        textModels: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"], retentionDays: 7, demoDailyCallLimit: 80)
}

/// The Remote Config keys.
private enum Key {
    static let cloudImagesEnabled = "cloud_images_enabled"
    static let arbiterAutoAccept = "arbiter_auto_accept"
    static let localReading2 = "local_reading2_source"
    static let reader1Models = "cloud_reader1_models"
    static let reader2Models = "cloud_reader2_models"
    static let arbiterModels = "arbiter_models"
    static let textModels = "text_models"
    static let retentionDays = "retention_days"
    static let demoDailyCallLimit = "demo_daily_call_limit"
}

private enum Parsed<T> {
    case value(T)
    case problem(String)
}

private func parseBoolean(_ raw: String) -> Parsed<Bool> {
    if codeUnitEqual(raw, "true") { return .value(true) }
    if codeUnitEqual(raw, "false") { return .value(false) }
    return .problem("must be true or false")
}

private func parseLocalReading2(_ raw: String) -> Parsed<LocalReading2> {
    if codeUnitEqual(raw, "nano") { return .value(.nano) }
    if codeUnitEqual(raw, "cloud") { return .value(.cloud) }
    return .problem("must be nano or cloud")
}

/// `/^-?\d+$/` (ASCII digits) and within `min...max`.
private func integerBetween(_ min: Int, _ max: Int) -> (String) -> Parsed<Int> {
    { raw in
        var digits = raw.unicodeScalars[...]
        if digits.first == "-" { digits = digits.dropFirst() }
        if !digits.isEmpty, digits.allSatisfy({ ("0"..."9").contains($0) }), let value = Int(raw),
            (min...max).contains(value)
        {
            return .value(value)
        }
        return .problem("must be an integer from \(min) to \(max)")
    }
}

/// A JSON array of model ids: trimmed and without repeats, in order; empty does not count. Each id passes the same
/// rule as `parseReading`'s cloud model (`isCloudModel`): otherwise its readings would be dropped.
private func parseModelList(_ raw: String) -> Parsed<[String]> {
    guard let json = try? JSONSerialization.jsonObject(with: Data(raw.utf8), options: .fragmentsAllowed) else {
        return .problem("is not JSON")
    }
    guard let items = json as? [Any] else { return .problem("must be a JSON array of strings") }
    var list: [String] = []
    for item in items {
        guard let text = item as? String else { return .problem("must be a JSON array of strings") }
        let id = jsTrimmed(text)
        if id.isEmpty { return .problem("has an empty string") }
        if !isCloudModel(id) { return .problem("\(jsonStringLiteral(id)) is not a cloud model id") }
        if !list.contains(id) { list.append(id) }
    }
    return list.isEmpty ? .problem("the list is empty") : .value(list)
}

/// The config from the Remote Config values, as text. Each key on its own: absent, it takes its default; malformed,
/// too, and it adds `key: reason` to `problems`.
public func parseConfig(_ values: [String: String]) -> (config: TizaConfig, problems: [String]) {
    var problems: [String] = []
    func read<T>(_ key: String, _ parse: (String) -> Parsed<T>, _ fallback: T) -> T {
        guard let raw = values[key] else { return fallback }
        switch parse(raw) {
        case .value(let value):
            return value
        case .problem(let problem):
            problems.append("\(key): \(problem)")
            return fallback
        }
    }
    let d = TizaConfig.defaults
    // Read in the reference's order, so the problems come in its order.
    let config = TizaConfig(
        cloudImagesEnabled: read(Key.cloudImagesEnabled, parseBoolean, d.cloudImagesEnabled),
        arbiterAutoAccept: read(Key.arbiterAutoAccept, parseBoolean, d.arbiterAutoAccept),
        localReading2: read(Key.localReading2, parseLocalReading2, d.localReading2),
        models: ModelLists(
            reader1: read(Key.reader1Models, parseModelList, d.models.reader1),
            reader2: read(Key.reader2Models, parseModelList, d.models.reader2),
            arbiter: read(Key.arbiterModels, parseModelList, d.models.arbiter)),
        textModels: read(Key.textModels, parseModelList, d.textModels),
        retentionDays: read(Key.retentionDays, integerBetween(1, 90), d.retentionDays),
        demoDailyCallLimit: read(Key.demoDailyCallLimit, integerBetween(0, 1000), d.demoDailyCallLimit))
    return (config, problems)
}

/// The inverse of `parseConfig`: the values as text, the lists as compact JSON.
public func configValues(_ config: TizaConfig) -> [String: String] {
    func list(_ ids: [String]) -> String { "[" + ids.map(jsonStringLiteral).joined(separator: ",") + "]" }
    return [
        Key.cloudImagesEnabled: String(config.cloudImagesEnabled),
        Key.arbiterAutoAccept: String(config.arbiterAutoAccept),
        Key.localReading2: config.localReading2.rawValue,
        Key.reader1Models: list(config.models.reader1),
        Key.reader2Models: list(config.models.reader2),
        Key.arbiterModels: list(config.models.arbiter),
        Key.textModels: list(config.textModels),
        Key.retentionDays: String(config.retentionDays),
        Key.demoDailyCallLimit: String(config.demoDailyCallLimit),
    ]
}
