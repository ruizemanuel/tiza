import Foundation
import TizaCore

/// Now, in whole milliseconds since the epoch, as the web's `Date.now()`; TizaCore stores it as an integer.
func epochMilliseconds() -> Double {
    (Date().timeIntervalSince1970 * 1000).rounded(.down)
}

/// This iPhone's card in `devices/{deviceId}`, as `startHeartbeat` of web/src/data/device.ts: written when the app
/// comes to the foreground (or a teacher signs in with it there) and every 5 minutes while it stays there. iOS never
/// reads locally (plan D5), so `canReadLocal` is always false.
@MainActor final class DeviceHeartbeat {
    private static let deviceIdKey = "tiza.deviceId"
    private static let interval: Duration = .seconds(5 * 60)

    /// This install's id: a UUID made once and kept in `UserDefaults` (`tiza.deviceId`), lowercase like the web's
    /// `crypto.randomUUID()`.
    static func deviceId(_ defaults: UserDefaults = .standard) -> String {
        if let id = defaults.string(forKey: deviceIdKey), !id.isEmpty { return id }
        let id = UUID().uuidString.lowercased()
        defaults.set(id, forKey: deviceIdKey)
        return id
    }

    private let deviceId: String
    private var repo: FirestoreRepo?
    private var active = false
    private var timer: Task<Void, Never>?

    init(deviceId: String) {
        self.deviceId = deviceId
    }

    /// Follows the signed-in user and whether the app is in the foreground. A change of either restarts the beat, which
    /// writes at once when there is a user and the app is in the foreground.
    func update(repo: FirestoreRepo?, active: Bool) {
        guard repo?.uid != self.repo?.uid || active != self.active else { return }
        self.repo = repo
        self.active = active
        timer?.cancel()
        timer = nil
        guard let repo, active else { return }
        let deviceId = deviceId
        timer = Task {
            while !Task.isCancelled {
                repo.upsertDevice(deviceId, DeviceDoc(kind: .ios, canReadLocal: false, lastActiveAt: epochMilliseconds()))
                try? await Task.sleep(for: Self.interval)
            }
        }
    }
}
