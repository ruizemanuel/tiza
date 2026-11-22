import SwiftUI
import TizaCore
import UIKit
import os

private let log = Logger(subsystem: "app.tiza", category: "link")

/// Typing the recovery code of a class, as the web's form in LinkDevice.tsx. The code is the class key written out,
/// so its field takes no corrections or suggestions, cannot be copied, cut or shared from, and is covered while the
/// app is not in the foreground (the app switcher's snapshot). The key is kept only if it opens this class's roster.
struct RecoveryCodeView: View {
    let classId: String
    /// The key was saved: the class screen says so.
    let onSaved: () -> Void

    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var code = ""
    @State private var notice: LinkNotice?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(tr("recovery.codeLabel"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                    CodeField(text: $code, label: tr("recovery.codeLabel"))
                        .frame(minHeight: 110)
                        .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.line, lineWidth: 1))
                        .overlay {
                            if scenePhase != .active {
                                RoundedRectangle(cornerRadius: Theme.radius).fill(Theme.card)
                            }
                        }
                        .privacySensitive()
                    Text(tr("recovery.sheet.chars"))
                        .font(.subheadline)
                        .foregroundStyle(Theme.slate)
                    Button(tr("link.useCode"), action: submit)
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    if let notice {
                        Text(tr(notice.key))
                            .foregroundStyle(Theme.error)
                    }
                }
                .padding(16)
            }
            .background(Theme.paper)
            .navigationTitle(tr("link.type"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("common.cancel")) { dismiss() }
                }
            }
        }
        .onChange(of: notice) {
            if let notice { AccessibilityNotification.Announcement(tr(notice.key)).post() }
        }
    }

    private func submit() {
        guard let doc = session.roster.classes[classId] else { return }
        let result = check(doc)
        log.info("recovery code: \(result.code, privacy: .public)")
        guard result == .done else {
            notice = result
            return
        }
        code = ""
        onSaved()
        dismiss()
    }

    /// Keeps the key of the code if it opens this class's roster.
    private func check(_ doc: ClassDoc) -> LinkNotice {
        switch checkRecoveryCode(code, classId: classId, classDoc: doc) {
        case .failure(.keyDoesNotOpenRoster):
            return .wrongKey
        case .failure:
            return .invalidCode
        case .success(let key):
            do {
                try session.roster.adopt(key, classId: classId)
                return .done
            } catch {
                return .saveError
            }
        }
    }
}

/// A multi-line field for the code with every text aid off: no autocorrection, spell checking, predictions, smart
/// dashes or quotes, or Writing Tools, an ASCII keyboard in capitals, and no copy, cut or share.
private struct CodeField: UIViewRepresentable {
    @Binding var text: String
    let label: String

    func makeCoordinator() -> Coordinator {
        Coordinator(text: $text)
    }

    func makeUIView(context: Context) -> CodeTextView {
        let view = CodeTextView()
        view.delegate = context.coordinator
        view.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 17, weight: .regular))
        view.adjustsFontForContentSizeCategory = true
        view.textColor = UIColor(Theme.ink)
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 12, left: 8, bottom: 12, right: 8)
        view.autocapitalizationType = .allCharacters
        view.autocorrectionType = .no
        view.spellCheckingType = .no
        view.smartQuotesType = .no
        view.smartDashesType = .no
        view.smartInsertDeleteType = .no
        view.inlinePredictionType = .no
        view.mathExpressionCompletionType = .no
        view.writingToolsBehavior = .none
        view.keyboardType = .asciiCapable
        view.textContentType = nil
        view.dataDetectorTypes = []
        // Dragging the selection out would copy the code into another app.
        view.textDragInteraction?.isEnabled = false
        view.accessibilityLabel = label
        return view
    }

    func updateUIView(_ view: CodeTextView, context: Context) {
        if view.text != text { view.text = text }
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        private let text: Binding<String>

        init(text: Binding<String>) {
            self.text = text
        }

        func textViewDidChange(_ textView: UITextView) {
            text.wrappedValue = textView.text
        }
    }
}

/// A text view that lets the teacher paste into it, select and delete, but not copy, cut, share or look up its text.
private final class CodeTextView: UITextView {
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        switch action {
        case #selector(paste(_:)), #selector(select(_:)), #selector(selectAll(_:)), #selector(delete(_:)):
            super.canPerformAction(action, withSender: sender)
        default:
            false
        }
    }
}
