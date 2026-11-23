import AVFoundation
import FirebaseFirestore
import Observation
import SwiftUI
import TizaCore
import UIKit

/// The capture page of an approved ticket, as the web's (web/src/app/pages/Capture.tsx) with the iPhone's camera:
///
/// - On top, "Submitted 12 of 14" over the ticket's slips, this iPhone's unconfirmed writes included (so offline it
///   counts what was captured here); tapping it shows who is missing, by name if this iPhone opens the roster.
/// - The camera, with the auto-shutter (plan D11) and a shutter button that is always there. Without a camera (the
///   simulator, or the camera not allowed) the page says why and the rest still works. While the camera runs and the
///   app is active, the screen does not lock on its own: hands-free capture of a class touches nothing for minutes.
/// - On the sample ticket, "Use sample photos" passes the 12 sample photos through the same steps, one at a time.
/// - Below, one line per capture, newest first: the number and name saved, the boxes that go to review (with "Take it
///   again"), or why it was not saved and what to do. A slip in view of another ticket, or with a seat outside the
///   class, is never photographed on its own: it gets one line each time it comes into view (ruling R12a).
struct CaptureView: View {
    let ticketId: String
    let ticket: TicketDoc

    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var model = CaptureModel()
    @State private var showMissing = false

    var body: some View {
        Group {
            if let c = session.roster.classes[ticket.classId] {
                content(c)
                    .onChange(of: target(c), initial: true) { model.target = target(c) }
            } else {
                Text(tr("capture.classMissing"))
                    .foregroundStyle(Theme.slate)
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .background(Theme.paper)
        .navigationTitle(tr("ticket.page.capture"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .onChange(of: session.repo?.uid, initial: true) {
            model.start(session.repo, deviceId: session.deviceId, ticketId: ticketId)
        }
        .onAppear { model.startCamera() }
        .onDisappear { model.stopCamera() }
        .onChange(of: scenePhase, initial: true) {
            model.sceneActive = scenePhase == .active
            // Back from iOS Settings, where the camera may have been allowed.
            if scenePhase == .active && model.camera == .denied { model.startCamera() }
        }
        .onChange(of: model.lastFinished) {
            if let entry = model.entries.first(where: { $0.id == model.lastFinished }) {
                AccessibilityNotification.Announcement(announcement(entry)).post()
            }
        }
    }

    private func target(_ c: ClassDoc) -> CaptureTicket {
        CaptureTicket(ticketId: ticketId, boxCount: ticket.content.questions.count, seatCount: c.seatCount)
    }

    private func content(_ c: ClassDoc) -> some View {
        VStack(spacing: 0) {
            summary(c)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            cameraArea
                .padding(.horizontal, 16)
            results
        }
    }

    // MARK: - Submitted and missing

    @ViewBuilder private func summary(_ c: ClassDoc) -> some View {
        switch model.slips {
        case .loading:
            Text(tr("common.loading"))
                .foregroundStyle(Theme.slate)
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
        case .failed:
            Text(tr("capture.slipsLoadError"))
                .foregroundStyle(Theme.error)
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
        case .ready(let list):
            let counts = submission(seatCount: c.seatCount, capturedSeats: list.map(\.doc.seat))
            Button {
                showMissing.toggle()
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(tr("capture.submitted.ios", counts.submitted, c.seatCount))
                            .font(.headline)
                            .foregroundStyle(Theme.ink)
                        Spacer(minLength: 8)
                        if !counts.missing.isEmpty {
                            Image(systemName: showMissing ? "chevron.up" : "chevron.down")
                                .foregroundStyle(Theme.slate)
                                .accessibilityHidden(true)
                        }
                    }
                    if showMissing && !counts.missing.isEmpty {
                        Text(tr("capture.missing", missingList(counts.missing)))
                            .font(.subheadline)
                            .foregroundStyle(Theme.ink)
                            .multilineTextAlignment(.leading)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(counts.missing.isEmpty)
        }
    }

    /// "No. 13 · Mason D., No. 14 · Nora F.", or only the numbers when this iPhone does not open the roster.
    private func missingList(_ seats: [Int]) -> String {
        seats.map { session.roster.displayName(classId: ticket.classId, seat: $0) }.joined(separator: ", ")
    }

    // MARK: - Camera

    @ViewBuilder private var cameraArea: some View {
        switch model.camera {
        case .starting, .running:
            ZStack {
                if let camera = model.controller {
                    CameraPreview(camera: camera, running: model.camera == .running)
                } else {
                    Color.black
                }
                if model.camera == .starting {
                    ProgressView().tint(.white)
                }
                VStack(spacing: 8) {
                    Text(tr("capture.lead"))
                        .font(.footnote)
                        .foregroundStyle(Theme.ink)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Theme.card.opacity(0.9), in: RoundedRectangle(cornerRadius: Theme.radius))
                    Spacer()
                    shutterButton
                    Text(tr("capture.auto.ios"))
                        .font(.caption)
                        .foregroundStyle(Theme.ink)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Theme.card.opacity(0.9), in: RoundedRectangle(cornerRadius: Theme.radius))
                }
                .padding(10)
            }
            .aspectRatio(3 / 4, contentMode: .fit)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
            .frame(maxWidth: .infinity, maxHeight: 440)
        case .denied:
            VStack(alignment: .leading, spacing: 8) {
                Text(tr("capture.camera.denied.ios"))
                    .foregroundStyle(Theme.ink)
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                } label: {
                    Text(tr("link.scan.openSettings.ios"))
                        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                        .contentShape(Rectangle())
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
        case .unavailable:
            Text(tr("capture.camera.unavailable.ios"))
                .foregroundStyle(Theme.slate)
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
        }
    }

    private var shutterButton: some View {
        Button {
            model.takePhoto()
        } label: {
            Circle()
                .strokeBorder(.white, lineWidth: 4)
                .background(Circle().fill(Theme.chalk))
                .frame(width: 68, height: 68)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(model.camera != .running)
        .opacity(model.camera == .running ? 1 : 0.5)
        .accessibilityLabel(tr("capture.takePhoto"))
    }

    // MARK: - Captures

    private var results: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 8) {
                if SampleSeeder.isSampleTicket(ticketId, classId: ticket.classId) {
                    sampleControl
                }
                ForEach(model.entries) { entry in
                    row(entry)
                }
            }
            .padding(16)
        }
    }

    private var sampleControl: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button(tr("capture.sample")) {
                model.useSamplePhotos()
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(model.sampling)
            Text(tr("capture.sampleHint"))
                .font(.footnote)
                .foregroundStyle(Theme.slate)
        }
        .padding(.bottom, 8)
    }

    private func row(_ entry: CaptureModel.Entry) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            switch entry.state {
            case .processing:
                HStack(spacing: 8) {
                    ProgressView()
                    Text(tr("capture.card.processing")).foregroundStyle(Theme.slate)
                }
            case .saved(let slip):
                let boxes = flaggedBoxes(slip)
                if boxes.isEmpty {
                    Text(tr("capture.saved.ios", name(slip.seat)))
                        .foregroundStyle(Theme.ink)
                } else {
                    Text(verbatim: name(slip.seat))
                        .foregroundStyle(Theme.ink)
                    Text(flaggedText(boxes))
                        .foregroundStyle(Theme.warn)
                    if !entry.sample && model.camera == .running {
                        Button {
                            model.takePhoto()
                        } label: {
                            Text(tr("capture.retake.ios"))
                                .frame(minHeight: Theme.target)
                                .contentShape(Rectangle())
                        }
                    }
                }
                Text(syncStatus(slip))
                    .font(.caption)
                    .foregroundStyle(Theme.slate)
            case .rejected(let rejection):
                Text(tr("capture.card.rejected"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.error)
                Text(tip(rejection))
                    .foregroundStyle(Theme.ink)
            case .failed(let failure):
                Text(tr(failure == .save ? "capture.card.saveError" : "capture.card.processError"))
                    .foregroundStyle(Theme.error)
            case .notice(let notice):
                Text(tip(notice))
                    .foregroundStyle(Theme.warn)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
        .accessibilityElement(children: .combine)
    }

    private func name(_ seat: Int) -> String {
        session.roster.displayName(classId: ticket.classId, seat: seat)
    }

    /// The boxes whose crop goes to review, from 1.
    private func flaggedBoxes(_ slip: SlipDoc) -> [Int] {
        slip.cropFlags.indices.filter { slip.cropFlags[$0] }.map { $0 + 1 }
    }

    private func flaggedText(_ boxes: [Int]) -> String {
        boxes.count == 1
            ? tr("capture.flagged.one.ios", boxes[0])
            : tr("capture.flagged.other.ios", boxes.map(String.init).joined(separator: ", "))
    }

    /// Whether the server has this capture yet, or a later one of the same seat replaced it.
    private func syncStatus(_ slip: SlipDoc) -> String {
        guard case .ready(let list) = model.slips,
            let current = list.first(where: { $0.id == slipId(ticketId: slip.ticketId, seat: slip.seat) })
        else { return tr("capture.card.local") }
        if current.doc.captureId != slip.captureId { return tr("capture.card.superseded") }
        return tr(current.hasPendingWrites ? "capture.card.local" : "capture.card.synced")
    }

    /// The tip of a rejection, as the web's ADVICE with the iPhone's texts for a camera.
    private func tip(_ rejection: CaptureRejection) -> String {
        switch rejection {
        case .rectify(.noQr), .rectify(.oneQr): tr("capture.reject.qrs.ios")
        case .rectify(.tooSmall): tr("capture.reject.tooSmall")
        case .rectify(.outOfFrame): tr("capture.reject.outOfFrame.ios")
        case .rectify(.multipleSlips): tr("capture.reject.multiple.ios")
        case .rectify(.badGeometry): tr("capture.reject.geometry")
        case .rectify(.badPayload): tr("capture.reject.notTiza")
        case .otherTicket(let id): tr("capture.reject.otherTicket", id)
        case .seatOutOfRange(let seat): tr("capture.reject.seat", seat)
        case .imagesTooLarge: tr("capture.reject.imagesTooLarge")
        case .decodeFailed: tr("capture.reject.decode")
        case .photoTooLarge: tr("capture.reject.photoTooLarge")
        }
    }

    private func announcement(_ entry: CaptureModel.Entry) -> String {
        switch entry.state {
        case .processing: tr("capture.card.processing")
        case .saved(let slip):
            flaggedBoxes(slip).isEmpty
                ? tr("capture.saved.ios", name(slip.seat)) : "\(name(slip.seat)). \(flaggedText(flaggedBoxes(slip)))"
        case .rejected(let rejection): "\(tr("capture.card.rejected")). \(tip(rejection))"
        case .failed(let failure): tr(failure == .save ? "capture.card.saveError" : "capture.card.processError")
        case .notice(let notice): tip(notice)
        }
    }
}

/// The capture page's state: the ticket's slips, the camera and the captures of this visit, processed one at a time in
/// the order they come (camera photos and sample photos alike), as the web's capture queue.
@MainActor @Observable final class CaptureModel {
    enum Slips {
        case loading, failed
        case ready(FirestoreRepo.SlipEntries)
    }

    enum Camera {
        case starting, running, denied, unavailable
    }

    struct Entry: Identifiable {
        enum State {
            case processing
            case saved(SlipDoc)
            case rejected(CaptureRejection)
            case failed(CaptureOutcome.Failure)
            /// A slip in view the auto-shutter did not photograph: `otherTicket` or `seatOutOfRange`.
            case notice(CaptureRejection)
        }

        let id: Int
        let sample: Bool
        var state: State
    }

    private(set) var slips: Slips = .loading
    private(set) var camera: Camera = .starting {
        didSet { syncIdleTimer() }
    }
    /// The app is active (the scene phase): the screen stays on only then.
    @ObservationIgnored var sceneActive = false {
        didSet { syncIdleTimer() }
    }
    /// Newest first.
    private(set) var entries: [Entry] = []
    /// The id of the capture that finished last, for VoiceOver.
    private(set) var lastFinished: Int?
    private(set) var samplesPending = 0
    var sampling: Bool { samplesPending > 0 }
    /// The ticket and class the captures are for; nil until the class is known. The auto-shutter takes only its slips.
    @ObservationIgnored var target: CaptureTicket? {
        didSet {
            guard let target, target != oldValue else { return }
            controller?.expect(ticketId: target.ticketId, seatCount: target.seatCount)
        }
    }
    @ObservationIgnored private(set) var controller: CameraController?

    private enum Input {
        case camera(Data?)
        case sample(URL)
    }

    @ObservationIgnored private var service: CaptureService?
    @ObservationIgnored private var uid: String?
    @ObservationIgnored private var listener: (any ListenerRegistration)?
    @ObservationIgnored private var queue: [(id: Int, input: Input)] = []
    @ObservationIgnored private var running = false
    @ObservationIgnored private var added = 0
    @ObservationIgnored private var wantsCamera = false
    /// This page turned iOS's idle timer off.
    @ObservationIgnored private var idleTimerHeld = false

    /// Listens to the ticket's slips for `repo`'s user; nil stops.
    func start(_ repo: FirestoreRepo?, deviceId: String, ticketId: String) {
        listener?.remove()
        listener = nil
        slips = .loading
        uid = repo?.uid
        service = repo.map { CaptureService(repo: $0, deviceId: deviceId) }
        guard let repo else { return }
        let uid = repo.uid
        listener = repo.subscribeSlips(
            ticketId: ticketId,
            { [weak self] list in Task { @MainActor in self?.slipsArrived(.ready(list), uid: uid) } },
            onError: { [weak self] in Task { @MainActor in self?.slipsArrived(.failed, uid: uid) } })
    }

    isolated deinit {
        listener?.remove()
        controller?.stop()
        if idleTimerHeld { UIApplication.shared.isIdleTimerDisabled = false }
    }

    private func slipsArrived(_ s: Slips, uid: String) {
        guard self.uid == uid else { return }
        slips = s
    }

    // MARK: - Camera

    /// Starts the camera if this device has one and the teacher allows it, asking the first time.
    func startCamera() {
        wantsCamera = true
        syncIdleTimer()
        guard CameraController.hasCamera else {
            camera = .unavailable
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            runCamera()
        case .notDetermined:
            Task {
                let allowed = await AVCaptureDevice.requestAccess(for: .video)
                if !allowed {
                    camera = .denied
                } else if wantsCamera {
                    runCamera()
                }
            }
        default:
            camera = .denied
        }
    }

    func stopCamera() {
        wantsCamera = false
        controller?.stop()
        syncIdleTimer()
    }

    /// The screen stays on (iOS's idle timer off) while the capture camera runs and the app is active, and goes back to
    /// iOS's Auto-Lock when the camera stops, the page goes away or the app leaves the foreground. Only this page turns
    /// it off, so it gives it back as false.
    private func syncIdleTimer() {
        let hold = wantsCamera && camera == .running && sceneActive
        guard hold != idleTimerHeld else { return }
        idleTimerHeld = hold
        UIApplication.shared.isIdleTimerDisabled = hold
    }

    func takePhoto() {
        guard camera == .running else { return }
        controller?.takePhoto()
    }

    private func runCamera() {
        let controller =
            controller
            ?? CameraController(
                onPhoto: { [weak self] data in self?.enqueue([.camera(data)]) },
                onNotice: { [weak self] notice in self?.noticeArrived(notice) })
        if self.controller == nil, let target {
            controller.expect(ticketId: target.ticketId, seatCount: target.seatCount)
        }
        self.controller = controller
        if camera != .running { camera = .starting }
        controller.start { [weak self] ready in
            guard let self, self.wantsCamera else { return }
            self.camera = ready ? .running : .unavailable
        }
    }

    // MARK: - Captures

    func useSamplePhotos() {
        guard !sampling else { return }
        enqueue(SampleSeeder.photoURLs().map { .sample($0) })
    }

    private func enqueue(_ inputs: [Input]) {
        guard !inputs.isEmpty else { return }
        for input in inputs {
            added += 1
            let sample = if case .sample = input { true } else { false }
            if sample { samplesPending += 1 }
            entries.insert(Entry(id: added, sample: sample, state: .processing), at: 0)
            queue.append((added, input))
        }
        Task { await pump() }
    }

    private func pump() async {
        guard !running else { return }
        running = true
        defer { running = false }
        while !queue.isEmpty {
            let (id, input) = queue.removeFirst()
            let state = await process(input)
            if case .sample = input { samplesPending -= 1 }
            finish(id, state)
        }
    }

    private func process(_ input: Input) async -> Entry.State {
        switch input {
        case .camera(let data):
            guard let data, let service, let target else { return .failed(.process) }
            let outcome = await service.capture(CapturePhoto(data: data, sample: false), ticket: target)
            if case .saved(let slip) = outcome { controller?.saved(ticketId: slip.ticketId, seat: slip.seat) }
            return Entry.State(outcome)
        case .sample(let url):
            guard let service, let target, let data = try? Data(contentsOf: url) else { return .failed(.process) }
            return Entry.State(await service.capture(CapturePhoto(data: data, sample: true), ticket: target))
        }
    }

    /// Puts the result on its line.
    private func finish(_ id: Int, _ state: Entry.State) {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return }
        entries[index].state = state
        lastFinished = id
    }

    /// A slip in view that the auto-shutter refused (another ticket's, or a seat outside the class): a line of its
    /// own, without a photo.
    private func noticeArrived(_ notice: CaptureRejection) {
        added += 1
        entries.insert(Entry(id: added, sample: false, state: .notice(notice)), at: 0)
        lastFinished = added
    }
}

extension CaptureModel.Entry.State {
    init(_ outcome: CaptureOutcome) {
        switch outcome {
        case .saved(let slip): self = .saved(slip)
        case .rejected(let rejection): self = .rejected(rejection)
        case .failed(let failure): self = .failed(failure)
        }
    }
}
