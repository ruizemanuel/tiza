import FirebaseAuth
import FirebaseCore
import GoogleSignIn
import UIKit

enum AuthServiceError: Error {
    /// GoogleService-Info.plist has no CLIENT_ID.
    case noClientID
    /// No window to present Google's sheet from.
    case noPresenter
    /// Google answered without an ID token.
    case noIDToken
}

/// Sign-in with Google into Firebase Auth. Google's sheet uses the OAuth client of GoogleService-Info.plist, and comes
/// back to the app through the URL scheme of `TIZA_REVERSED_CLIENT_ID` (Local.xcconfig, Info.plist). The user itself
/// reaches the app through `Auth`'s state listener, in `Session`.
@MainActor final class AuthService {
    /// Signs in; false if the teacher closed Google's sheet, which is not an error to show.
    func signInWithGoogle() async throws -> Bool {
        guard let clientID = FirebaseApp.app()?.options.clientID else { throw AuthServiceError.noClientID }
        guard let presenter = Self.presentingViewController() else { throw AuthServiceError.noPresenter }
        GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: clientID)

        let tokens: (idToken: String, accessToken: String)
        do {
            tokens = try await withCheckedThrowingContinuation { continuation in
                // The completion runs on the main queue.
                GIDSignIn.sharedInstance.signIn(withPresenting: presenter) { result, error in
                    if let result, let idToken = result.user.idToken?.tokenString {
                        continuation.resume(returning: (idToken, result.user.accessToken.tokenString))
                    } else {
                        continuation.resume(throwing: error ?? AuthServiceError.noIDToken)
                    }
                }
            }
        } catch let error as GIDSignInError where error.code == .canceled {
            return false
        }

        let credential = GoogleAuthProvider.credential(withIDToken: tokens.idToken, accessToken: tokens.accessToken)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            Auth.auth().signIn(with: credential) { _, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
        return true
    }

    /// Signs out of Firebase and then of Google, so the next sign-in asks for the account again.
    func signOut() throws {
        try Auth.auth().signOut()
        GIDSignIn.sharedInstance.signOut()
    }

    /// Hands Google's redirect back to the SDK; true if it was one.
    func handle(_ url: URL) -> Bool {
        GIDSignIn.sharedInstance.handle(url)
    }

    /// The view controller on top of the active window.
    private static func presentingViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        var top = scene?.keyWindow?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}
