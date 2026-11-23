import SwiftUI

/// The frame of the whole app, as web/src/app/Shell.tsx: the project-wide notices on top (no connection, cloud images
/// off for the project, a change the server rejected), and below them the sign-in screen or the tabs. It also tells
/// the session whether the app is in the foreground (the heartbeat) and whether it is in the background (the reading
/// engine).
struct Shell: View {
    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(spacing: 0) {
            notices
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Theme.paper)
        .animation(.default, value: session.online)
        .animation(.default, value: session.config.cloudImagesEnabled)
        .animation(.default, value: WriteErrors.shared.failed)
        .onChange(of: scenePhase, initial: true) {
            session.scenePhaseActive = scenePhase == .active
            session.scenePhaseBackground = scenePhase == .background
        }
    }

    private var notices: some View {
        VStack(spacing: 8) {
            if !session.online {
                Banner(tone: .info, text: tr("shell.offline"))
            }
            if !session.config.cloudImagesEnabled {
                Banner(tone: .warning, text: tr("shell.cloudImagesOff"))
            }
            if WriteErrors.shared.failed {
                Banner(tone: .error, text: tr("shell.writeError.ios")) { WriteErrors.shared.dismiss() }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, hasNotices ? 8 : 0)
    }

    private var hasNotices: Bool {
        !session.online || !session.config.cloudImagesEnabled || WriteErrors.shared.failed
    }

    @ViewBuilder private var content: some View {
        if !session.authResolved {
            ProgressView()
        } else if session.user == nil {
            SignInView()
        } else {
            TabView {
                Tab(tr("nav.home"), systemImage: "house") { HomeView() }
                Tab(tr("nav.settings"), systemImage: "gearshape") { SettingsView() }
            }
        }
    }
}

/// A notice: a coloured edge on a soft background, as `.tz-banner` of the web, with a dismiss button if it has one.
private struct Banner: View {
    enum Tone { case info, warning, error }

    let tone: Tone
    let text: String
    var onDismiss: (() -> Void)?

    var body: some View {
        HStack(spacing: 12) {
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Theme.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 6)
            if let onDismiss {
                Button(action: onDismiss) {
                    Text(tr("common.dismiss"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                        .frame(minWidth: Theme.target, minHeight: Theme.target)
                        .contentShape(Rectangle())
                }
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .background(soft, in: RoundedRectangle(cornerRadius: Theme.radius))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: Theme.radius, bottomLeadingRadius: Theme.radius)
                .fill(edge)
                .frame(width: 4)
        }
        .transition(.opacity)
    }

    private var edge: Color {
        switch tone {
        case .info: Theme.slate
        case .warning: Theme.warn
        case .error: Theme.error
        }
    }

    private var soft: Color {
        switch tone {
        case .info: Theme.slateSoft
        case .warning: Theme.warnSoft
        case .error: Theme.errorSoft
        }
    }
}
