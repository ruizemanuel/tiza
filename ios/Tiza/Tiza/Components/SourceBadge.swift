import SwiftUI
import TizaCore

/// The tasks whose output carries a source badge on iOS. iOS writes no tickets, so there is no `generate`.
enum SourceTask: String, Sendable {
    case read, plan, note, template, message, classify
}

/// The badge of the real source of an AI output, as web/src/app/components/SourceBadge.tsx: "On a device" or "In the
/// cloud" (a stored output shows on every device of the teacher, so the label names none). Tapping it shows why that route was used, what was sent for the task and, in the cloud, the model.
/// "Recorded reading" does not exist on iOS, and a teacher's own reading is not an AI output: for those sources the
/// badge shows nothing.
struct SourceBadge: View {
    let source: InferenceSource
    let task: SourceTask
    let model: String?
    /// The readings this badge summarizes were also read on a device (only for the cloud badge of a reading).
    let alsoOnDevice: Bool
    @State private var open = false

    init(source: InferenceSource, task: SourceTask, model: String?, alsoOnDevice: Bool = false) {
        self.source = source
        self.task = task
        self.model = model
        self.alsoOnDevice = alsoOnDevice
    }

    var body: some View {
        if let route = Route(source) {
            VStack(alignment: .leading, spacing: 2) {
                Button {
                    open.toggle()
                } label: {
                    // The visible pill is 30 pt; the tappable area around it is 44 pt, as in the web.
                    pill(route)
                        .frame(minHeight: Theme.target)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if open { details(route) }
            }
        }
    }

    private func pill(_ route: Route) -> some View {
        HStack(spacing: 7) {
            Circle()
                .fill(route.color)
                .frame(width: 8, height: 8)
                .accessibilityHidden(true)
            Text(tr("source.\(route.rawValue)"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.ink)
            Image(systemName: "chevron.down")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.ink)
                .rotationEffect(.degrees(open ? 180 : 0))
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 30)
        .background(route.soft, in: RoundedRectangle(cornerRadius: Theme.radius))
        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(route.color.opacity(0.45), lineWidth: 1))
    }

    private func details(_ route: Route) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            row(tr("source.why"), sentence(tr(Self.reasonKey(route, task, alsoOnDevice: alsoOnDevice))))
            row(tr("source.sent"), sentence(tr(Self.sentKey(route, task))))
            if route == .inCloud, let model, !model.isEmpty {
                row(tr("source.model"), model, monospaced: true)
            }
        }
        .padding(.vertical, 12)
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.line, lineWidth: 1))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: Theme.radius, bottomLeadingRadius: Theme.radius)
                .fill(route.color)
                .frame(width: 3)
        }
    }

    private func row(_ term: String, _ text: String, monospaced: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(term)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.slate)
            Text(text)
                .font(monospaced ? .subheadline.monospaced() : .subheadline)
                .foregroundStyle(Theme.ink)
        }
        .accessibilityElement(children: .combine)
    }

    /// The texts of "what was sent" follow their title as a phrase: here they start with a capital, as in the web.
    private func sentence(_ text: String) -> String {
        text.prefix(1).uppercased() + text.dropFirst()
    }

    // MARK: - Keys

    /// The two sources an AI output can have on iOS, named as the web's keys.
    enum Route: String {
        case onDevice = "ON_DEVICE", inCloud = "IN_CLOUD"

        init?(_ source: InferenceSource) {
            switch source {
            case .onDevice: self = .onDevice
            case .inCloud: self = .inCloud
            case .teacher, .recorded: return nil
            }
        }

        var color: Color { self == .onDevice ? Theme.chalk : Theme.slate }
        var soft: Color { self == .onDevice ? Theme.chalkSoft : Theme.slateSoft }
    }

    /// Why that route, true for the task: the tasks that always use the cloud have their own reason; the class message
    /// says whether Apple's model answered. A saved note, or a template's note, records neither the device that wrote
    /// it nor the model, and the web writes them too (with Gemini Nano, on a computer), so its texts name no device
    /// (rulings R15c and R15d): a student's note takes the web's `source.why.note`, device-neutral since web 8efd66b;
    /// a template's keeps the iOS text, since the web's `source.why.template` still says its names were filled in on
    /// "this device". Readings take the reason of their source: one read on a device may have been read by the
    /// teacher's computer, so that reason holds on any device that shows it. A cloud reading of something a device also
    /// read (`alsoOnDevice`) cannot say that there was no local model: it was added to the device's readings, as the
    /// arbiter of a disputed box, as reading 2, because the teacher asked for the cloud, or because a device lost Nano
    /// (web 668414f).
    static func reasonKey(_ route: Route, _ task: SourceTask, alsoOnDevice: Bool = false) -> String {
        switch (route, task) {
        case (.inCloud, .read) where alsoOnDevice: "source.why.read.IN_CLOUD.withDevice"
        case (.inCloud, .classify), (.inCloud, .plan): "source.why.\(task.rawValue)"
        case (.inCloud, .template): "source.why.template.stored.ios"
        case (.onDevice, .note): "source.why.note"
        case (_, .message): "source.why.message.\(route.rawValue).ios"
        default: "source.why.\(route.rawValue)"
        }
    }

    /// What was sent, by task. The class message written on the device sent nothing, like a note, whose web text names
    /// no device (ruling R15d, web 8efd66b); a reading on a device went to no cloud model.
    static func sentKey(_ route: Route, _ task: SourceTask) -> String {
        switch (route, task) {
        case (.onDevice, .message): "source.sent.message.ON_DEVICE"
        case (.onDevice, .read): "source.sent.read.ON_DEVICE"
        case (_, .note): "source.sent.note"
        default: "source.sent.\(task.rawValue)"
        }
    }
}

/// One badge per real source of some readings (slipSources; for the readings of one box, that box's boxSources), as
/// the web's SourceBadges: the cloud's names the cloud models of those readings. Without machine readings, nothing.
/// When a device also read them, the cloud's says so in its reason.
struct SourceBadges: View {
    let readings: [BoxReading]

    var body: some View {
        let summary = slipSources(readings)
        let cloudModels = summary.models.filter { m in
            readings.contains { $0.reading.source == .inCloud && $0.reading.model.utf16.elementsEqual(m.utf16) }
        }.joined(separator: ", ")
        let alsoOnDevice = summary.sources.contains(.onDevice)
        if !summary.sources.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(summary.sources, id: \.self) { source in
                    SourceBadge(
                        source: source, task: .read,
                        model: source == .inCloud && !cloudModels.isEmpty ? cloudModels : nil,
                        alsoOnDevice: alsoOnDevice)
                }
            }
        }
    }
}

/// The badge of some suggestions, as the web's SuggestionBadge: their source (always the cloud) with their models,
/// without repeats. Without suggestions, nothing.
struct SuggestionBadge: View {
    let suggestions: [SuggestionDoc]

    var body: some View {
        if let first = suggestions.first {
            SourceBadge(source: first.source, task: .classify, model: models)
        }
    }

    private var models: String {
        var out: [String] = []
        for s in suggestions where !out.contains(where: { $0.utf16.elementsEqual(s.model.utf16) }) { out.append(s.model) }
        return out.joined(separator: ", ")
    }
}
