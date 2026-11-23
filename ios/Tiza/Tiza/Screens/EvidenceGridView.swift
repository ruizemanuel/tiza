import SwiftUI
import TizaCore

/// The evidence behind a count of the results (spec §6.6), as the web's EvidenceGrid: the crop of each box of the row,
/// with the value read, the badges of its readings' real sources (never the recipe), "Reviewed" if the teacher settled
/// it and, if its error is a suggestion, "Suggested" with that suggestion's source. Tapping a crop opens the review's
/// options for that box (`ReviewControls`); the choice is saved as a teacher reading (plan D13) and the box moves to the
/// row it belongs to now. The grid follows the documents live, so a box that moves away leaves it.
struct EvidenceGridView: View {
    let model: TicketDataModel
    let ticketId: String
    let question: Question
    let rowKey: String

    @Environment(Session.self) private var session
    /// The box whose options are open.
    @State private var open: ReviewItem?
    @State private var failed = false

    /// A box of the grid.
    private struct Box {
        let item: ReviewItem
        let readings: [BoxReading]
        let suggestion: SuggestionDoc?
    }

    var body: some View {
        Group {
            if case .ready(let docs) = model.feeds, let ticket = docs.ticket,
                let classDoc = session.roster.classes[ticket.classId]
            {
                content(ticket, model.results(ticket, seatCount: classDoc.seatCount, policy: session.policy))
            } else {
                Text(tr("common.loading"))
                    .foregroundStyle(Theme.slate)
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .background(Theme.paper)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .sheet(item: Binding(get: { open.map { OpenBox(item: $0) } }, set: { open = $0?.item })) { box in
            editor(box.item)
        }
    }

    private func content(_ ticket: TicketDoc, _ results: TicketResults) -> some View {
        let row = resultRows(question, results: results).first { $0.key.utf16.elementsEqual(rowKey.utf16) }
        let boxes = (row?.seats ?? []).compactMap { seat -> Box? in
            guard let slip = results.slip(seat: seat),
                let item = reviewItem(toReviewSlip(slip), question: question.n, images: model.images)
            else { return nil }
            return Box(
                item: item, readings: slip.readings.filter { $0.box == question.n }, suggestion: row?.suggested[seat])
        }
        let slipIds = Set(boxes.map(\.item.slipId))
        let title = tr("results.evidence.title", question.n, row.map { rowLabel($0, ticket) } ?? "")
        return ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if failed {
                    Banner(tone: .error, text: tr("review.saveError")) { failed = false }
                }
                if boxes.isEmpty {
                    Text(tr("results.evidence.empty")).foregroundStyle(Theme.slate)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12, alignment: .top)], spacing: 12) {
                    ForEach(boxes, id: \.item.key) { box in
                        cell(box, ticket)
                    }
                }
            }
            .padding(16)
        }
        .navigationTitle(title)
        .onChange(of: slipIds, initial: true) { model.follow(images: slipIds) }
    }

    private func cell(_ box: Box, _ ticket: TicketDoc) -> some View {
        let seat = tr("roster.seat", box.item.seat)
        return VStack(alignment: .leading, spacing: 6) {
            Button {
                open = box.item
            } label: {
                CropView(crop: box.item.crop, label: tr("review.crop", question.n, seat))
                    .frame(maxWidth: .infinity, minHeight: 80, maxHeight: 140)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(tr("results.evidence.review", question.n, seat))
            Text(session.roster.displayName(classId: ticket.classId, seat: box.item.seat))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.ink)
            Text(value(box.item.state))
                .font(.title3.monospacedDigit())
                .foregroundStyle(Theme.ink)
            SourceBadges(readings: box.readings)
            if box.item.state.status == .reviewed {
                Tag(text: tr("read.status.reviewed"))
            }
            if let suggestion = box.suggestion {
                Tag(text: tr("results.suggested"), tone: .pending)
                SuggestionBadge(suggestions: [suggestion])
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.line, lineWidth: 1))
    }

    /// What the box says, as the web's BoxValue: its value, blank, illegible or, unresolved, what the readings read.
    private func value(_ state: BoxState) -> String {
        if state.illegible { return tr("review.illegible") }
        if state.blank { return tr("review.blank") }
        if let value = state.value { return value }
        return state.candidates.isEmpty ? tr("results.evidence.noValue") : state.candidates.joined(separator: " / ")
    }

    /// The review of one box: its crop, whose it is, and the options.
    private func editor(_ item: ReviewItem) -> some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    CropView(crop: item.crop, label: tr("review.crop", item.question, tr("roster.seat", item.seat)))
                        .frame(maxWidth: .infinity, minHeight: 120, maxHeight: 260)
                    if case .ready(let docs) = model.feeds, let ticket = docs.ticket {
                        Text(session.roster.displayName(classId: ticket.classId, seat: item.seat))
                            .font(.headline)
                            .foregroundStyle(Theme.ink)
                    }
                    ReviewControls(item: item) { raw, illegible in save(item, raw: raw, illegible: illegible) }
                }
                .padding(16)
            }
            .background(Theme.paper)
            .navigationTitle(tr("results.evidence.review", item.question, tr("roster.seat", item.seat)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("results.evidence.cancel")) { open = nil }
                }
            }
        }
        .tint(Theme.chalk)
    }

    /// Adds the teacher's batch and closes the options without waiting for it to come back. Only a batch that does not
    /// hold up throws, before writing.
    private func save(_ item: ReviewItem, raw: String, illegible: Bool) {
        open = nil
        failed = false
        guard let repo = session.repo else { return }
        do {
            try repo.appendReadings(
                teacherBatch(
                    ticketId: ticketId, item, deviceId: session.deviceId, raw: raw, illegible: illegible,
                    now: epochMilliseconds()))
        } catch {
            failed = true
        }
    }
}

/// The box whose options are open, for `sheet(item:)`.
private struct OpenBox: Identifiable {
    let item: ReviewItem
    var id: String { item.key }
}
