import FirebaseAppCheck
import FirebaseCore
import FirebaseFirestore
import Foundation

/// What the build lacks to run against Firebase. The app shows them instead of starting.
enum SetupProblem: Equatable {
    /// GoogleService-Info.plist is not in the bundle (it is not in git; the build copies it only when it is there).
    case missingFirebaseFile
    /// Google sign-in cannot start: the plist has no CLIENT_ID, or Info.plist does not register its reversed form as a
    /// URL scheme (`TIZA_REVERSED_CLIENT_ID` in Local.xcconfig). GoogleSignIn would raise an exception.
    case googleSignInNotSetUp
}

/// Firebase at launch: App Check with the debug provider, installed before `FirebaseApp.configure()` in every build
/// (there is no App Attest; each install has its own debug token, registered by hand in the Firebase console), and
/// Firestore with its persistent cache (iOS's default, 100 MB).
enum FirebaseSetup {
    /// Configures Firebase once and prints this install's debug token. Returns what is missing, empty if nothing.
    @MainActor static func configure() -> [SetupProblem] {
        guard Bundle.main.url(forResource: "GoogleService-Info", withExtension: "plist") != nil else {
            return [.missingFirebaseFile]
        }
        AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
        FirebaseApp.configure()

        let firestore = Firestore.firestore()
        let settings = firestore.settings
        settings.cacheSettings = PersistentCacheSettings()
        firestore.settings = settings

        print("Tiza App Check debug token: \(debugToken() ?? "unavailable")")
        return googleSignInReady() ? [] : [.googleSignInNotSetUp]
    }

    /// This install's App Check debug token, which the Firebase console must list before cloud calls work.
    @MainActor static func debugToken() -> String? {
        guard let app = FirebaseApp.app() else { return nil }
        return AppCheckDebugProvider(app: app)?.currentDebugToken()
    }

    /// Whether GoogleSignIn will find its callback scheme: the client id reversed by its dots, lowercase, among the
    /// URL schemes of Info.plist (GIDSignInCallbackSchemes in GoogleSignIn does the same check, and raises).
    private static func googleSignInReady() -> Bool {
        guard let clientID = FirebaseApp.app()?.options.clientID, !clientID.isEmpty else { return false }
        let scheme = clientID.split(separator: ".", omittingEmptySubsequences: false).reversed().joined(separator: ".")
            .lowercased()
        let types = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]] ?? []
        let schemes = types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }.map { $0.lowercased() }
        return schemes.contains(scheme)
    }
}
