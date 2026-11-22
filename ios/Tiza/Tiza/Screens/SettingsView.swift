import SwiftUI
import TizaCore
import UIKit
import os

private let log = Logger(subsystem: "app.tiza", category: "settings")

/// Settings, as web/src/app/pages/Settings.tsx: the image preference (spec §6.4), the interface language (plan D7:
/// the system's, changed in iOS Settings; iOS does not read or write `uiLanguage`), the account, and a Developer
/// section with this install's App Check debug token. A change of preference is saved when chosen; "Saved" means it is
/// on this device, and it goes up when there is a connection.
struct SettingsView: View {
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL
    @State private var saved = false
    @State private var signOutFailed = false
    @State private var token: String?
    @State private var copied = false

    private static let preferences: [ImagePreference] = [.devicesOnly, .auto, .cloud]

    var body: some View {
        NavigationStack {
            Form {
                images
                language
                account
                developer
            }
            .scrollContentBackground(.hidden)
            .background(Theme.paper)
            .navigationTitle(tr("nav.settings"))
        }
        .onAppear { token = FirebaseSetup.debugToken() }
    }

    // MARK: - Images

    private var images: some View {
        Section {
            ForEach(Self.preferences, id: \.self) { preference in
                Button {
                    session.repo?.saveImagePreference(preference)
                    saved = true
                } label: {
                    preferenceRow(preference, selected: session.settings.imagePreference == preference)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(session.settings.imagePreference == preference ? .isSelected : [])
            }
        } header: {
            sectionTitle("settings.images.title")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                Text(tr("settings.images.hint"))
                if saved { Text(tr("settings.saved")).foregroundStyle(Theme.chalk) }
            }
        }
    }

    private func preferenceRow(_ preference: ImagePreference, selected: Bool) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                .font(.title3)
                .foregroundStyle(selected ? Theme.chalk : Theme.slate)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text(tr("settings.images.\(preference.rawValue).title"))
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                    if preference == .auto {
                        Text(tr("settings.images.default"))
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Theme.chalkSoft, in: RoundedRectangle(cornerRadius: 4))
                            .foregroundStyle(Theme.chalk)
                    }
                }
                Text(tr("settings.images.\(preference.rawValue).body"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
                if preference == .auto && !session.config.arbiterAutoAccept {
                    Text(tr("settings.images.auto.tiebreakOff"))
                        .font(.subheadline)
                        .foregroundStyle(Theme.slate)
                }
            }
        }
        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
        .contentShape(Rectangle())
    }

    // MARK: - Language

    private var language: some View {
        Section {
            Text(interfaceLanguageName())
                .foregroundStyle(Theme.ink)
            Button(tr("settings.language.open")) {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
            .frame(minHeight: Theme.target)
        } header: {
            sectionTitle("settings.language.title")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                Text(tr("settings.language.system"))
                Text(tr("settings.language.hint"))
            }
        }
    }

    // MARK: - Account

    private var account: some View {
        Section {
            if let name = session.user?.displayName, !name.isEmpty {
                Text(tr("settings.account.google", name))
            } else {
                Text(tr("settings.account.googleNoName"))
            }
            Button(tr("settings.signOut"), role: .destructive) {
                signOut()
            }
            .frame(minHeight: Theme.target)
        } header: {
            sectionTitle("settings.account.title")
        } footer: {
            if signOutFailed { Text(tr("settings.signOutError")).foregroundStyle(Theme.error) }
        }
    }

    private func signOut() {
        signOutFailed = false
        do {
            try session.auth.signOut()
        } catch {
            log.error("could not sign out: \(String(describing: error), privacy: .private)")
            signOutFailed = true
        }
    }

    // MARK: - Developer

    private var developer: some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(tr("settings.developer.token"))
                    .font(.subheadline.weight(.semibold))
                Text(token ?? tr("settings.developer.tokenUnavailable"))
                    .font(.footnote.monospaced())
                    .textSelection(.enabled)
            }
            if let token {
                Button(copied ? tr("settings.developer.copied") : tr("settings.developer.copy")) {
                    UIPasteboard.general.string = token
                    copied = true
                }
                .frame(minHeight: Theme.target)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(tr("settings.developer.deviceId"))
                    .font(.subheadline.weight(.semibold))
                Text(session.deviceId)
                    .font(.footnote.monospaced())
                    .textSelection(.enabled)
            }
        } header: {
            sectionTitle("settings.developer.title")
        } footer: {
            Text(tr("settings.developer.tokenHint"))
        }
    }

    private func sectionTitle(_ key: String) -> some View {
        Text(tr(key))
            .font(.headline)
            .foregroundStyle(Theme.ink)
            .textCase(nil)
    }
}
