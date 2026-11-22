import SwiftUI

@main
struct TizaApp: App {
    /// What the build lacks to run; empty when Firebase is configured and sign-in can start.
    private let problems: [SetupProblem]
    @State private var session: Session?

    init() {
        let problems = FirebaseSetup.configure()
        self.problems = problems
        _session = State(initialValue: problems.isEmpty ? Session() : nil)
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if let session {
                    Shell()
                        .environment(session)
                        .onOpenURL { _ = session.auth.handle($0) }
                        .task { session.start() }
                } else {
                    SetupView(problems: problems)
                }
            }
            .preferredColorScheme(.light)
            .tint(Theme.chalk)
            .monospacedDigit()
        }
    }
}

/// The screen of a build that cannot run: what is missing and where the README explains it.
private struct SetupView: View {
    let problems: [SetupProblem]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(tr("setup.title"))
                    .font(.title.weight(.bold))
                    .foregroundStyle(Theme.ink)
                ForEach(problems, id: \.self) { problem in
                    Text(tr(problem == .missingFirebaseFile ? "setup.firebaseFile" : "setup.googleSignIn"))
                        .foregroundStyle(Theme.ink)
                        .textSelection(.enabled)
                }
            }
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Theme.paper)
    }
}
