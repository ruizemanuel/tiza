// Port of shared/src/reading/routing.ts. The vectors of shared/vectors/routing.json are the contract.

/// The teacher's preference about images (spec §6.4, in settings).
public enum ImagePreference: String, Sendable, Codable {
    case devicesOnly = "devices_only", auto, cloud
}

/// Who makes reading 2 in the local recipe (a Remote Config switch).
public enum LocalReading2: String, Sendable {
    case nano, cloud
}

public enum WaitReason: String, Sendable {
    case waitingForComputer = "waiting_for_computer", offline
}

/// The recipe for reading a slip on this device. `none` is the web's `{ recipe: 'none', why: 'no_reader' }`.
public enum RecipeDecision: Equatable, Sendable {
    case local(reading2: LocalReading2, arbiter: Bool), cloud, wait(WaitReason), none
}

public struct RoutingInput: Sendable {
    public var preference: ImagePreference
    /// The project-wide switch (Remote Config).
    public var cloudImagesEnabled: Bool
    /// The local recipe's switch (Remote Config).
    public var localReading2: LocalReading2
    public var deviceCanReadLocal: Bool
    /// Some device with local reading was active in the last 24 h, this one included.
    public var localReaderActiveWithin24h: Bool
    public var online: Bool
    /// The "read now in the cloud" button.
    public var forceCloud: Bool

    public init(
        preference: ImagePreference, cloudImagesEnabled: Bool, localReading2: LocalReading2, deviceCanReadLocal: Bool,
        localReaderActiveWithin24h: Bool, online: Bool, forceCloud: Bool
    ) {
        self.preference = preference
        self.cloudImagesEnabled = cloudImagesEnabled
        self.localReading2 = localReading2
        self.deviceCanReadLocal = deviceCanReadLocal
        self.localReaderActiveWithin24h = localReaderActiveWithin24h
        self.online = online
        self.forceCloud = forceCloud
    }
}

/// Whether any image may go to a cloud model. With the switch off, everything is "Only my devices".
public func imagesToCloud(preference: ImagePreference, cloudImagesEnabled: Bool) -> Bool {
    cloudImagesEnabled && preference != .devicesOnly
}

/// The recipe for reading a slip on this device. The first rule that holds wins; the numbers are the plan's.
public func chooseRecipe(_ i: RoutingInput) -> RecipeDecision {
    let toCloud = imagesToCloud(preference: i.preference, cloudImagesEnabled: i.cloudImagesEnabled)  // 1
    let cloudNow: RecipeDecision = i.online ? .cloud : .wait(.offline)
    let waitComputer: RecipeDecision = .wait(.waitingForComputer)
    if i.forceCloud && toCloud { return cloudNow }  // 2
    if i.preference == .cloud && toCloud { return cloudNow }  // 3
    if i.deviceCanReadLocal { return .local(reading2: toCloud ? i.localReading2 : .nano, arbiter: toCloud) }  // 4
    if i.preference == .auto && toCloud { return i.localReaderActiveWithin24h ? waitComputer : cloudNow }  // 5
    return i.localReaderActiveWithin24h ? waitComputer : RecipeDecision.none  // 6
}
