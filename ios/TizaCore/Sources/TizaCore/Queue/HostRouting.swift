// What the iPhone hands the router, as routingOf in web/src/app/reading/useEngine.ts, for the engine host and the read
// page. On the iPhone the only recipe is the cloud one (plan D5): `deviceCanReadLocal` is false here, whatever the
// caller knows (ruling R9c), so `chooseRecipe` gives `cloud`, `wait` or `none`.

/// The routing input of the iPhone now.
///
/// - `preference`: the saved one; nil until the settings arrive (or if their listener fails), and then "Only my
///   devices", so no image goes to the cloud on an assumed preference.
/// - `devices`: the teacher's devices by id. This device counts with what it can do now (it never reads locally), not
///   with what its card says, so an old card does not leave it waiting for itself.
public func iosRouting(
    preference: ImagePreference?, config: TizaConfig, devices: [String: DeviceDoc], deviceId: String, online: Bool,
    forceCloud: Bool, now: Double
) -> RoutingInput {
    let docs = devices.map { id, doc in
        var d = doc
        if codeUnitEqual(id, deviceId) { d.canReadLocal = false }
        return d
    }
    return RoutingInput(
        preference: preference ?? .devicesOnly, cloudImagesEnabled: config.cloudImagesEnabled,
        localReading2: config.localReading2, deviceCanReadLocal: false,
        localReaderActiveWithin24h: localReaderActiveWithin24h(docs, now: now), online: online, forceCloud: forceCloud)
}

/// The first instant at which `localReaderActiveWithin24h` turns false by time alone, with these devices: just after
/// the last active local reader's 24 hours (the window includes its edge). An earlier reader's end changes nothing, so
/// this is the earliest instant the flag can change. This device's card does not count, as in `iosRouting`. nil if
/// no local reader is active now.
public func computerWindowEnd(devices: [String: DeviceDoc], deviceId: String, now: Double) -> Double? {
    devices.compactMap { id, d -> Double? in
        guard !codeUnitEqual(id, deviceId), d.canReadLocal, d.lastActiveAt >= now - dayMs else { return nil }
        return d.lastActiveAt + dayMs + 1
    }.max()
}

/// What the iPhone's engine host follows from the session.
public struct EngineHostInputs: Equatable, Sendable {
    public var uid: String?
    /// The app is not in the background. Inactive (Control Center, the app switcher, a system alert) is awake: the
    /// engine keeps running through it.
    public var awake: Bool
    public var settingsLoaded: Bool
    public var preference: ImagePreference
    public var config: TizaConfig
    public var configLoaded: Bool
    public var online: Bool
    /// The teacher's devices, by id.
    public var devices: [String: DeviceDoc]

    public init(
        uid: String?, awake: Bool, settingsLoaded: Bool, preference: ImagePreference, config: TizaConfig,
        configLoaded: Bool, online: Bool, devices: [String: DeviceDoc]
    ) {
        self.uid = uid
        self.awake = awake
        self.settingsLoaded = settingsLoaded
        self.preference = preference
        self.config = config
        self.configLoaded = configLoaded
        self.online = online
        self.devices = devices
    }

    public static let none = EngineHostInputs(
        uid: nil, awake: false, settingsLoaded: false, preference: .auto, config: .defaults, configLoaded: false,
        online: true, devices: [:])
}

/// What the engine host does at a step.
public struct EngineHostStep: Equatable, Sendable {
    /// The user whose engine should run now; nil: no engine. A different user than the running engine's, or nil,
    /// stops it; an engine that starts reads the queue anyway.
    public var runFor: String?
    /// The running engine should look at the queue again: what decides its recipe changed.
    public var poke: Bool
    /// Whether a computer that reads locally was active in the last 24 hours, now. The host keeps it for its next step.
    public var computerActive: Bool
    /// When to step again with the same inputs: the end of the computer's window (computerWindowEnd), when "Automatic"
    /// stops waiting for it; nil if no computer is active.
    public var wakeAt: Double?

    public init(runFor: String?, poke: Bool, computerActive: Bool, wakeAt: Double?) {
        self.runFor = runFor
        self.poke = poke
        self.computerActive = computerActive
        self.wakeAt = wakeAt
    }
}

/// The engine host's step from `previous` (nil the first time) to `next` at `now`, as useEngine's effects in the web.
/// The engine runs while there is a user, their settings and the config have arrived, and the app is awake. It is
/// poked when the connection, the preference (or whether it arrived) or the config changes, or when the computer's
/// flag differs from the one the host kept (`computerWasActive`): so its 24 h lapsing by time alone, seen at the
/// step of `wakeAt` or by any later step, pokes too. A change of the device list that keeps the flag does not.
public func engineHostStep(
    from previous: EngineHostInputs?, computerWasActive: Bool, to next: EngineHostInputs, deviceId: String,
    now: Double
) -> EngineHostStep {
    let computerActive = iosRouting(
        preference: nil, config: next.config, devices: next.devices, deviceId: deviceId, online: next.online,
        forceCloud: false, now: now
    ).localReaderActiveWithin24h
    let runs = next.uid != nil && next.awake && next.settingsLoaded && next.configLoaded
    let poke =
        previous.map {
            $0.preference != next.preference || $0.settingsLoaded != next.settingsLoaded || $0.config != next.config
                || $0.online != next.online || computerActive != computerWasActive
        } ?? false
    return EngineHostStep(
        runFor: runs ? next.uid : nil, poke: poke, computerActive: computerActive,
        wakeAt: computerWindowEnd(devices: next.devices, deviceId: deviceId, now: now))
}
