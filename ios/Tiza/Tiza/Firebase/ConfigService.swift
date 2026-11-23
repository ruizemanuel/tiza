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
///
/// The real-time listener does not outlive a lost connection on its own (TizaCore's ConfigRecovery.swift, from the
/// SDK's RCNConfigRealtime.m): after it fails, it is added again when the connection comes back (`resume`), or after
/// `realtimeConfigRetryMs` while online, never at once and never offline; and at each resume (the connection back,
/// the app back from the background) the values are downloaded again, without the minimum interval if the listener
/// had failed, so a project switch published meanwhile arrives without restarting the app.
@MainActor final class ConfigService {
    private var onChange: ((TizaConfig) -> Void)?
    private var registration: ConfigUpdateListenerRegistration?
    private var realtime = RealtimeConfigState()
    /// Goes up with each listener added: the error of a listener already removed does not count.
    private var generation = 0
    /// The wait before the listener is added again by itself; one at a time.
    private var retryTask: Task<Void, Never>?
    /// The app's connection now, for the decisions taken from the listener's error.
    private var online: () -> Bool = { true }

    func start(online: @escaping () -> Bool, _ onChange: @escaping (TizaConfig) -> Void) {
        guard self.onChange == nil else { return }
        self.onChange = onChange
        self.online = online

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

        subscribe()
    }

    /// The connection came back (`foreground` false) or the app returned from the background (`foreground` true), with
    /// `online` the connection now: TizaCore's RealtimeConfigState decides what to do.
    func resume(online: Bool, foreground: Bool) {
        guard onChange != nil else { return }
        let step = realtime.resume(online: online, foreground: foreground)
        if step.resubscribe || step.fetch {
            retryTask?.cancel()
            retryTask = nil
        }
        if step.resubscribe {
            log.notice("Remote Config: the real-time listener is added again (the connection came back)")
            subscribe()
        }
        if step.fetch { fetchAndActivate(ignoringInterval: step.ignoreFetchInterval) }
    }

    /// Adds the real-time listener, removing the one before: one registration at a time.
    private func subscribe() {
        registration?.remove()
        generation += 1
        let mine = generation
        registration = RemoteConfig.remoteConfig().addOnConfigUpdateListener { update, error in
            if let error {
                log.warning("Remote Config: the real-time listener failed: \(error.localizedDescription, privacy: .public)")
                Task { @MainActor in self.listenerFailed(generation: mine) }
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

    /// The listener `generation` failed: online it is added again after a wait, offline when the connection comes back.
    private func listenerFailed(generation mine: Int) {
        guard mine == generation else { return }
        guard let waitMs = realtime.listenerFailed(online: online()) else { return }
        retryTask?.cancel()
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(waitMs))
            guard !Task.isCancelled, let self else { return }
            retryTask = nil
            guard realtime.retryDue(online: online()) else { return }
            log.notice("Remote Config: the real-time listener is added again (after a wait)")
            subscribe()
        }
    }

    /// Downloads and activates the values; `ignoringInterval`, without the minimum interval between downloads.
    private func fetchAndActivate(ignoringInterval: Bool = false) {
        let remoteConfig = RemoteConfig.remoteConfig()
        guard ignoringInterval else {
            remoteConfig.fetchAndActivate { status, error in
                guard status != .error else { return Self.downloadFailed(error) }
                Task { @MainActor in self.emit() }
            }
            return
        }
        remoteConfig.fetch(withExpirationDuration: 0) { status, error in
            guard status == .success else { return Self.downloadFailed(error) }
            RemoteConfig.remoteConfig().activate { _, error in
                if let error {
                    log.warning("Remote Config: the download could not be activated: \(error.localizedDescription, privacy: .public)")
                    return
                }
                Task { @MainActor in self.emit() }
            }
        }
    }

    private nonisolated static func downloadFailed(_ error: (any Error)?) {
        let reason = error?.localizedDescription ?? "no error"
        log.warning("Remote Config: the download failed, the last activated values or the defaults stay: \(reason, privacy: .public)")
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
