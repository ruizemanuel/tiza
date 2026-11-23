import SwiftUI
import TizaCore
import UIKit

/// The one-tap review of a ticket, as the web's (web/src/app/pages/Review.tsx, spec §6.5): one box at a time, by
/// question in number order and by seat within each, under "Question 1 · 7 left": the big crop of the box, the seat
/// and name, the badges of its readings' real sources, and the options. Each answer is a batch of its own with one
/// teacher reading of the slip's current capture and this iPhone's id (plan D13), and the screen moves to the next box
/// at once: the write is done once it is in the local cache. A box reviewed on another device leaves the queue when
/// its batch arrives.
///
/// `manual` is "Enter by hand" on the read page: the boxes still waiting for a reading come in too, without
/// candidates.
struct ReviewView: View {
    let ticketId: String
    let manual: Bool

    @Environment(Session.self) private var session
    @State private var model = TicketDataModel()
    /// The boxes answered here whose batch has not come back yet.
    @State private var saved: Set<String> = []
    @State private var failed = false
    /// The box on screen; if it is gone (reviewed here or on another device), the one that took its place.
    @State private var cursor = Cursor(key: nil, index: 0)

    private struct Cursor {
        var key: String?
        var index: Int
    }

    var body: some View {
        Group {
            switch model.feeds {
            case .loading:
                message(tr("common.loading"))
            case .failed:
                message(tr("read.loadError"))
            case .ready(let docs):
                if let ticket = docs.ticket {
                    content(ticket, docs)
                } else {
                    message(tr("ticket.notFound"))
                }
            }
        }
        .background(Theme.paper)
        .navigationTitle(tr("ticket.page.review"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .onChange(of: session.repo?.uid, initial: true) {
            model.start(session.repo, ticketId: ticketId, suggestions: false)
        }
    }

    private func message(_ text: String) -> some View {
        Text(text)
            .foregroundStyle(Theme.slate)
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func content(_ ticket: TicketDoc, _ docs: TicketDataModel.Docs) -> some View {
        let slips = ticketSlips(ticket, slips: docs.slips, batches: docs.batches, policy: session.policy)
        let reviewSlips = slips.map(toReviewSlip)
        // Only the slips with something to review need their images.
        let withItems = Set(reviewQueue(reviewSlips, images: [:], includePending: manual).flatMap { $0.items.map(\.slipId) })
        let items = reviewQueue(reviewSlips, images: model.images, includePending: manual)
            .flatMap(\.items)
            .filter { !saved.contains($0.key) }
        let found = cursor.key.flatMap { key in items.firstIndex { $0.key == key } }
        let index = found ?? min(cursor.index, items.count - 1)
        let item = items.indices.contains(index) ? items[index] : nil

        return ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if manual {
                    Text(tr("review.manual")).font(.subheadline).foregroundStyle(Theme.slate)
                }
                if failed {
                    Banner(tone: .error, text: tr("review.saveError")) { failed = false }
                }
                if let item {
                    let left = items.filter { $0.question == item.question }.count
                    let readings = slips.first { $0.id == item.slipId }?.readings.filter { $0.box == item.question } ?? []
                    Text(tr(left == 1 ? "review.group.one" : "review.group.other", item.question, left))
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                    VStack(alignment: .leading, spacing: 12) {
                        CropView(crop: item.crop, label: tr("review.crop", item.question, tr("roster.seat", item.seat)))
                            .frame(maxWidth: .infinity, minHeight: 120, maxHeight: 260)
                        Text(session.roster.displayName(classId: ticket.classId, seat: item.seat))
                            .font(.headline)
                            .foregroundStyle(Theme.ink)
                        SourceBadges(readings: readings)
                        ReviewControls(item: item, showsCandidates: !manual) { raw, illegible in
                            save(item, raw: raw, illegible: illegible, in: items)
                        }
                        .id(item.key)
                    }
                    .padding(14)
                    .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.line, lineWidth: 1))
                    navigation(index: index, items: items)
                } else {
                    Text(tr("review.empty")).foregroundStyle(Theme.slate)
                }
            }
            .padding(16)
        }
        .onChange(of: withItems, initial: true) { model.follow(images: withItems) }
    }

    private func navigation(index: Int, items: [ReviewItem]) -> some View {
        HStack {
            Button { go(-1, from: index, in: items) } label: { navLabel(tr("review.prev")) }
                .disabled(index == 0)
            Spacer()
            Text(tr("review.position", index + 1, items.count))
                .font(.subheadline.monospacedDigit())
                .foregroundStyle(Theme.slate)
            Spacer()
            Button { go(1, from: index, in: items) } label: { navLabel(tr("review.next")) }
                .disabled(index == items.count - 1)
        }
        .tint(Theme.chalk)
    }

    /// Previous and Next: the 44 pt target is the label's own frame, so the whole of it takes the tap (D18).
    private func navLabel(_ text: String) -> some View {
        Text(text)
            .frame(minWidth: Theme.target, minHeight: Theme.target)
            .contentShape(Rectangle())
    }

    private func go(_ delta: Int, from index: Int, in items: [ReviewItem]) {
        let next = max(0, min(items.count - 1, index + delta))
        guard items.indices.contains(next) else { return }
        cursor = Cursor(key: items[next].key, index: next)
    }

    /// Adds the teacher's batch and moves to the next box without waiting for it to come back from Firestore. Only a
    /// batch that does not hold up throws, before writing: then the box comes back with the notice.
    private func save(_ item: ReviewItem, raw: String, illegible: Bool, in items: [ReviewItem]) {
        guard let repo = session.repo else { return }
        let at = items.firstIndex { $0.key == item.key } ?? 0
        let after = items.indices.contains(at + 1) ? items[at + 1] : nil
        saved.insert(item.key)
        cursor = Cursor(key: after?.key, index: at)
        failed = false
        do {
            try repo.appendReadings(
                teacherBatch(
                    ticketId: ticketId, item, deviceId: session.deviceId, raw: raw, illegible: illegible,
                    now: epochMilliseconds()))
        } catch {
            saved.remove(item.key)
            failed = true
        }
    }
}

/// The crop of a box or, without an image (deleted by the retention, or of another capture), the web's notice.
struct CropView: View {
    let crop: Data?
    let label: String

    var body: some View {
        if let crop, let image = UIImage(data: crop) {
            Image(uiImage: image)
                .resizable()
                .interpolation(.medium)
                .scaledToFit()
                .frame(maxWidth: .infinity)
                .background(Color.white)
                .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
                .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.line, lineWidth: 1))
                .accessibilityLabel(label)
        } else {
            Text(tr("review.noCrop"))
                .font(.subheadline)
                .foregroundStyle(Theme.slate)
                .multilineTextAlignment(.center)
                .padding(12)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.slateSoft, in: RoundedRectangle(cornerRadius: Theme.radius))
        }
    }
}

/// The options of a box to review (spec §6.5), as the web's ReviewControls: the candidates in resolveBox's order,
/// "Other…", "Blank" and "Illegible", as big buttons. "Other…" opens the keyboard of the type: numbers and signs for
/// whole numbers, decimals, fractions and percentages, the four options A–D for multiple choice, letters for a word.
/// A text that does not normalize to the type asks before it is saved exactly as written. The caller keys it by the
/// box, so each box starts afresh: "Other…" closed and nothing asked. The evidence grid uses it too.
struct ReviewControls: View {
    let item: ReviewItem
    /// The manual entry shows no candidates.
    var showsCandidates = true
    let onSave: (_ raw: String, _ illegible: Bool) -> Void

    @State private var other = false
    @State private var text = ""
    /// The text of "Other…" that is not of the type, while the teacher is asked whether to save it as written.
    @State private var asking: String?
    @FocusState private var focused: Bool

    private static let choices = ["A", "B", "C", "D"]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(tr("review.ask"))
                .font(.headline)
                .foregroundStyle(Theme.ink)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 130), spacing: 10)], spacing: 10) {
                if showsCandidates {
                    ForEach(Array(item.state.candidates.enumerated()), id: \.offset) { _, candidate in
                        Button { onSave(candidate, false) } label: { Text(verbatim: candidate) }
                            .buttonStyle(OptionButtonStyle())
                    }
                }
                Button(tr("review.other")) { other = true }
                .buttonStyle(OptionButtonStyle(selected: other))
                .accessibilityAddTraits(other ? .isSelected : [])
                Button(tr("review.blank")) { onSave("", false) }
                    .buttonStyle(OptionButtonStyle())
                Button(tr("review.illegible")) { onSave("", true) }
                    .buttonStyle(OptionButtonStyle())
            }
            if other { otherAnswer }
        }
        .alert(
            tr("review.other.invalid.ios", asking ?? "", tr("answerType.\(item.type.rawValue)")),
            isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking
        ) { written in
            Button(tr("review.other.saveAsIs.ios")) { onSave(written, false) }
            Button(tr("common.cancel"), role: .cancel) {}
        }
    }

    @ViewBuilder private var otherAnswer: some View {
        if item.type == .choice {
            HStack(spacing: 10) {
                ForEach(Self.choices, id: \.self) { letter in
                    Button { onSave(letter, false) } label: { Text(verbatim: letter) }
                        .buttonStyle(OptionButtonStyle())
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 6) {
                Text(tr("review.other.label"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.slate)
                HStack(spacing: 10) {
                    TextField(tr("review.other.label"), text: $text)
                        .keyboardType(item.type == .word ? .default : .numbersAndPunctuation)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .focused($focused)
                        .onAppear { focused = true }
                        .onSubmit(submit)
                        .font(.title3)
                        .padding(.horizontal, 12)
                        .frame(minHeight: Theme.target)
                        .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.line, lineWidth: 1))
                    Button(tr("review.other.save"), action: submit)
                        .buttonStyle(PrimaryButtonStyle())
                        .fixedSize()
                }
            }
        }
    }

    /// As the web's submitOther: an empty text does nothing; one of the type is saved; another one asks first.
    private func submit() {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if checkOther(item.type, trimmed).valid {
            onSave(trimmed, false)
        } else {
            asking = trimmed
        }
    }
}

/// An option of the review: big, with a line, the selected one in the soft chalk tone.
private struct OptionButtonStyle: ButtonStyle {
    var selected = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.title3.weight(.semibold).monospacedDigit())
            .foregroundStyle(Theme.chalk)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 56)
            .padding(.horizontal, 8)
            .background(
                RoundedRectangle(cornerRadius: Theme.radius)
                    .fill(configuration.isPressed || selected ? Theme.chalkSoft : Theme.card))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.chalk.opacity(0.6), lineWidth: 1))
    }
}
