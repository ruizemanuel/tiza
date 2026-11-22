import Foundation
import Observation
import os

private let log = Logger(subsystem: "app.tiza", category: "writes")

/// Writes the server rejected after the app had moved on. A Firestore write counts as done once it is in the local
/// cache: on iOS the completion of `setData` or `commit` arrives only with the server's answer, so nothing waits for
/// it (Global Constraints). A rejection that comes later (permissions, App Check, an update of a missing document)
/// turns on the Shell's notice; the detail goes to the system log. Offline, a write does not fail: it waits in the
/// cache, so a completion with an error is always the server's.
@MainActor @Observable final class WriteErrors {
    static let shared = WriteErrors()

    /// Some write was rejected since the notice was last dismissed.
    private(set) var failed = false

    private init() {}

    func dismiss() {
        failed = false
    }

    /// The completion to hand to a Firestore write of `path` made by the repository function `op`.
    nonisolated static func completion(op: String, path: String) -> @Sendable ((any Error)?) -> Void {
        { error in
            guard let error else { return }
            let ns = error as NSError
            log.error(
                "\(op, privacy: .public): the server rejected the write of \(path, privacy: .private) (\(ns.domain, privacy: .public) \(ns.code)): \(ns.localizedDescription, privacy: .private)"
            )
            Task { @MainActor in WriteErrors.shared.failed = true }
        }
    }
}
