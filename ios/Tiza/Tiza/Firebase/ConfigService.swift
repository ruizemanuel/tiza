import FirebaseRemoteConfig
import Foundation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "config")

/// The project's switches and values from Remote Config, as `subscribeConfig` of web/src/data/remoteConfig.ts does:
/// the defaults are TizaCore's `configValues(.defaults)` (the web's CONFIG_DEFAULTS), downloads wait at least 1 h
/// (0 in Debug builds), and `onChange` hears first the last activated values (or the defaults), then what
/// `fetchAndActivate` activates, then each real-time update, which is activated before it is announced. If a download
/// fails, the last activated values stay. Each problem `parseConfig` finds goes to the system log.
@MainActor final class ConfigService {
    private var onChange: ((TizaConfig) -> Void)?
    private var registration: ConfigUpdateListenerRegistration?

    func start(_ onChange: @escaping (TizaConfig) -> Void) {
        guard self.onChange == nil else { return }
        self.onChange = onChange

        let remoteConfig = RemoteConfig.remoteConfig()
        let settings = RemoteConfigSettings()
        #if DEBUG
            settings.minimumFetchInterval = 0
        #else
            settings.minimumFetchInterval = 3600
        #endif
        remoteConfig.configSettings = settings
        remoteConfig.setDefaults(configValues(.defaults).mapValues { NSString(string: $0) })

        // Until initialization ends the getters see only the defaults, not the last activated values.
        remoteConfig.ensureInitialized { error in
            if let error {
                log.warning("Remote Config: the last activated values could not be loaded: \(error.localizedDescription, privacy: .public)")
            }
            Task { @MainActor in
                self.emit()
                self.fetchAndActivate()
            }
        }

        registration = remoteConfig.addOnConfigUpdateListener { update, error in
            if let error {
                log.warning("Remote Config: the real-time listener failed: \(error.localizedDescription, privacy: .public)")
                return
            }
            guard update != nil else { return }
            RemoteConfig.remoteConfig().activate { _, error in
                if let error {
                    log.warning("Remote Config: the update could not be activated: \(error.localizedDescription, privacy: .public)")
                    return
                }
                Task { @MainActor in self.emit() }
            }
        }
    }

    private func fetchAndActivate() {
        RemoteConfig.remoteConfig().fetchAndActivate { status, error in
            guard status != .error else {
                let reason = error?.localizedDescription ?? "no error"
                log.warning("Remote Config: the download failed, the last activated values or the defaults stay: \(reason, privacy: .public)")
                return
            }
            Task { @MainActor in self.emit() }
        }
    }

    /// Reads every key (the defaults and the activated values) as text and announces the parsed config.
    private func emit() {
        let remoteConfig = RemoteConfig.remoteConfig()
        let keys = Set(remoteConfig.allKeys(from: .default)).union(remoteConfig.allKeys(from: .remote))
        var values: [String: String] = [:]
        for key in keys { values[key] = remoteConfig.configValue(forKey: key).stringValue }
        let (config, problems) = parseConfig(values)
        for problem in problems {
            log.warning("Remote Config: \(problem, privacy: .public); the default value applies")
        }
        onChange?(config)
    }
}
