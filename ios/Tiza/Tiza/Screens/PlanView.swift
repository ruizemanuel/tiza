import FirebaseFirestore
import Observation
import SwiftUI
import TizaCore

/// The reteach plan of the ticket, if the computer wrote one and its groups pass plan_reteach's parser (spec §6.7):
/// each group with its 10-minute activity and its two exercises, and the "In the cloud" badge with its model. As the
/// web's readPlan, the draft of the next ticket is set aside before parsing, so a damaged draft does not hide the plan;
/// iOS does not open that draft. iOS never writes a plan (plan D14): without one, or with one that does not parse,
/// nothing shows. The results screen listens to the plan (`PlanModel`), so the listener lives even while nothing shows.
struct PlanView: View {
    let ticket: TicketDoc
    let plan: PlanDoc?

    var body: some View {
        if let plan, let groups = PlanReteachTask.parseOutput(plan.plan.merging(["nextTicket": .null]) { _, new in new })?.groups {
            Section {
                SourceBadge(source: plan.source, task: .plan, model: plan.model)
                ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                    groupView(group)
                }
            } header: {
                Text(tr("act.plan.title"))
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                    .textCase(nil)
            }
        }
    }

    private func groupView(_ group: PlanReteachOutput.Group) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label(group.key))
                .font(.headline)
                .foregroundStyle(Theme.ink)
            Text(tr("act.plan.activity"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.slate)
            Text(group.activity).foregroundStyle(Theme.ink)
            Text(tr("act.plan.exercises"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.slate)
            ForEach(Array(group.exercises.enumerated()), id: \.offset) { i, exercise in
                Text(verbatim: "\(i + 1). \(exercise)").foregroundStyle(Theme.ink)
            }
        }
        .padding(.vertical, 4)
    }

    /// The groups the page knows how to name, as the web's labelOf; a plan could bring another key, shown as it is.
    private func label(_ key: String) -> String {
        switch GroupKey(rawValue: key) {
        case .ready?: tr("results.group.ready")
        case .closeLook?: tr("results.group.close_look")
        case .misconception(let id)?: misconceptionName(id, ticket)
        default: key
        }
    }
}

/// The listener of the ticket's plan, for the signed-in user.
@MainActor @Observable final class PlanModel {
    private(set) var plan: PlanDoc?

    @ObservationIgnored private var uid: String?
    @ObservationIgnored private var listener: (any ListenerRegistration)?

    func start(_ repo: FirestoreRepo?, ticketId: String) {
        listener?.remove()
        listener = nil
        plan = nil
        uid = repo?.uid
        guard let repo else { return }
        let uid = repo.uid
        listener = repo.subscribePlan(ticketId: ticketId) { [weak self] doc in
            Task { @MainActor in self?.arrived(doc, uid: uid) }
        }
    }

    isolated deinit {
        listener?.remove()
    }

    private func arrived(_ doc: PlanDoc?, uid: String) {
        guard self.uid == uid else { return }
        plan = doc
    }
}
