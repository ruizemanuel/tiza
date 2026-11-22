import SwiftUI

/// The look of Tiza (plan D18): light appearance only, with the web's palette (web/src/app/theme.css), the system font
/// with tabular digits, Dynamic Type through text styles, and touch targets of at least 44 pt.
enum Theme {
    static let paper = Color(hex: 0xFAF8F3)
    static let ink = Color(hex: 0x1E2933)
    static let chalk = Color(hex: 0x2F6B4F)
    static let slate = Color(hex: 0x5B6B7A)
    static let warn = Color(hex: 0xB7791F)
    static let error = Color(hex: 0xB23B3B)

    /// The soft tones behind notices and source badges, and the card and line colours, as in the web.
    static let card = Color(hex: 0xFFFEFB)
    static let chalkSoft = Color(hex: 0xE6EFE9)
    static let slateSoft = Color(hex: 0xEDF0F3)
    static let warnSoft = Color(hex: 0xF8EEDB)
    static let errorSoft = Color(hex: 0xF6E5E3)
    static let line = ink.opacity(0.14)

    static let radius: CGFloat = 8
    /// The smallest touch target.
    static let target: CGFloat = 44
}

extension Color {
    fileprivate init(hex: UInt32) {
        self.init(
            .sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
    }
}

/// The interface text of `key` from Localizable.xcstrings, with each %@ and %lld filled from `args`. The language is
/// the one iOS picks for the app (plan D7): the system's, or the one chosen for Tiza in iOS Settings; Spanish for any
/// Spanish, English otherwise.
func tr(_ key: String, _ args: any CVarArg...) -> String {
    let format = Bundle.main.localizedString(forKey: key, value: nil, table: nil)
    return args.isEmpty ? format : String(format: format, locale: Locale.current, arguments: args)
}

/// The language of the interface, written in that language (the web's LANGUAGE_NAMES, not translated).
func interfaceLanguageName() -> String {
    Bundle.main.preferredLocalizations.first == "es" ? "Español" : "English"
}

/// The main action of a screen: chalk green, full width, at least 44 pt high.
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: Theme.target)
            .padding(.horizontal, 16)
            .foregroundStyle(.white)
            .background(
                RoundedRectangle(cornerRadius: Theme.radius)
                    .fill(Theme.chalk.opacity(isEnabled ? (configuration.isPressed ? 0.85 : 1) : 0.5)))
    }
}
