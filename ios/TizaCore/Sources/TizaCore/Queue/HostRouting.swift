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
