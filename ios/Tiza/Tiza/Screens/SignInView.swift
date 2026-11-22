import SwiftUI
import os

private let log = Logger(subsystem: "app.tiza", category: "signin")

/// Sign-in with Google, as web/src/app/pages/SignIn.tsx without the demo (iOS has the sample class instead) and
/// without the language switch (plan D7: iOS uses the system's). Once Auth reports the user, the Shell shows the tabs.
struct SignInView: View {
    @Environment(Session.self) private var session
    @State private var phase: Phase = .idle

    private enum Phase { case idle, working, failed }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Text(verbatim: "Tiza")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Theme.chalk)
                VStack(alignment: .leading, spacing: 12) {
                    Text(tr("signin.title"))
                        .font(.largeTitle.weight(.bold))
                        .foregroundStyle(Theme.ink)
                    Text(tr("signin.lead"))
                        .font(.title3)
                        .foregroundStyle(Theme.slate)
                }
                boxes
                Button(tr("signin.google")) {
                    Task { await signIn() }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(phase == .working)
                if phase == .working {
                    Text(tr("signin.working"))
                        .foregroundStyle(Theme.slate)
                }
                if phase == .failed {
                    Text(tr("signin.error"))
                        .foregroundStyle(Theme.error)
                }
            }
            .padding(24)
            .frame(maxWidth: 560, alignment: .leading)
        }
    }

    /// The empty answer boxes of a slip: what the teacher prints.
    private var boxes: some View {
        HStack(spacing: 8) {
            ForEach(0..<5, id: \.self) { _ in
                RoundedRectangle(cornerRadius: 4)
                    .stroke(Theme.ink.opacity(0.5), lineWidth: 1.5)
                    .background(RoundedRectangle(cornerRadius: 4).fill(Theme.card))
                    .frame(height: 40)
            }
        }
        .accessibilityHidden(true)
    }

    private func signIn() async {
        phase = .working
        do {
            _ = try await session.auth.signInWithGoogle()
            phase = .idle
        } catch {
            log.error("could not sign in: \(String(describing: error), privacy: .private)")
            phase = .failed
        }
    }
}
