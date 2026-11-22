import AVFoundation
import SwiftUI
import TizaCore
import UIKit
import VisionKit
import os

private let log = Logger(subsystem: "app.tiza", category: "link")

/// The screen of a class, as the class page of the web (web/src/app/pages/ClassPage.tsx, LinkDevice.tsx): whether
/// this iPhone is linked and, if not, the two ways to bring the key (scan the link code shown on the computer, or type
/// the recovery code), then the seat numbers with the names this iPhone can open.
///
/// - A link code is checked against all the account's classes: one of another class of the account is not kept here
///   (open that class to link it), and one of a class outside the account is rejected. Neither saves anything.
/// - A key is kept only if it opens the roster of this class; it replaces the one this iPhone had.
/// - Without a camera that can scan (the simulator, or no camera access), the recovery code is still offered, with
///   the reason instead of a scanner that cannot start.
struct ClassView: View {
    let classId: String

    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var camera = CameraAccess.notAsked
    @State private var scanning = false
    @State private var typing = false
    @State private var notice: LinkNotice?

    var body: some View {
        Group {
            if let doc = session.roster.classes[classId] {
                content(doc)
            } else {
                Text(tr("class.notFound"))
                    .foregroundStyle(Theme.slate)
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .background(Theme.paper)
        .navigationTitle(session.roster.classes[classId]?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: scenePhase, initial: true) {
            // Also when coming back from iOS Settings, where the camera may have been allowed.
            if scenePhase == .active { camera = CameraAccess.current() }
        }
        .onChange(of: notice) {
            if let notice { AccessibilityNotification.Announcement(tr(notice.key)).post() }
        }
        .fullScreenCover(isPresented: $scanning) {
            LinkScannerView(onPayload: scanned, onUnavailable: {
                scanning = false
                camera = CameraAccess.current()
            })
        }
        .sheet(isPresented: $typing) {
            RecoveryCodeView(classId: classId) {
                notice = .done
            }
        }
    }

    private func content(_ doc: ClassDoc) -> some View {
        let status = session.roster.status(of: classId)
        return List {
            Section {
                Text(verbatim: summary(doc))
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
                if doc.roster != nil && status == .noKey {
                    Text(tr("class.noKey")).foregroundStyle(Theme.ink)
                }
                if status == .badKey {
                    Label {
                        Text(tr("class.badKey")).foregroundStyle(Theme.ink)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.warn)
                    }
                }
            }
            linkSection(status)
            students(doc, status: status)
        }
        .scrollContentBackground(.hidden)
    }

    /// "Grade: 5 · 28 students".
    private func summary(_ c: ClassDoc) -> String {
        let students = tr(c.seatCount == 1 ? "class.students.one" : "class.students.other", c.seatCount)
        return "\(tr("class.grade", c.grade)) · \(students)"
    }

    // MARK: - Link

    /// Linked: the label. Not linked (no key, or one that does not open the names): the two ways to link.
    @ViewBuilder private func linkSection(_ status: RosterService.Status) -> some View {
        if status == .linked {
            Section {
                LinkStatusLabel(linked: true)
                    .frame(minHeight: Theme.target, alignment: .leading)
                noticeText
            }
        } else {
            Section {
                Text(tr("link.noKey"))
                    .foregroundStyle(Theme.ink)
                scanControl
                Button {
                    notice = nil
                    typing = true
                } label: {
                    Text(tr("link.type"))
                        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                        .contentShape(Rectangle())
                }
                noticeText
            } header: {
                Text(tr("link.title.ios"))
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                    .textCase(nil)
            }
        }
    }

    @ViewBuilder private var noticeText: some View {
        if let notice {
            Text(tr(notice.key))
                .foregroundStyle(notice == .done ? Theme.chalk : Theme.error)
        }
    }

    /// The scan button, or why this iPhone cannot scan.
    @ViewBuilder private var scanControl: some View {
        switch camera {
        case .ready, .notAsked:
            Button {
                notice = nil
                Task { await startScanning() }
            } label: {
                Text(tr("link.scan"))
                    .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                    .contentShape(Rectangle())
            }
        case .unsupported:
            Text(tr("link.scan.unsupported.ios"))
                .font(.subheadline)
                .foregroundStyle(Theme.slate)
        case .denied:
            Text(tr("link.scan.noCamera.ios"))
                .font(.subheadline)
                .foregroundStyle(Theme.slate)
            Button {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            } label: {
                Text(tr("link.scan.openSettings.ios"))
                    .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                    .contentShape(Rectangle())
            }
        }
    }

    /// Asks for the camera the first time, then opens the scanner if it can run.
    private func startScanning() async {
        if camera == .notAsked {
            _ = await AVCaptureDevice.requestAccess(for: .video)
        }
        camera = CameraAccess.current()
        scanning = camera == .ready
    }

    /// What a scanned QR does: true once it is decided, and the scanner closes. A QR that is not a link code (a slip,
    /// say) does nothing. Nothing is saved unless the code is this class's and its key opens the roster.
    private func scanned(_ payload: String) -> Bool {
        guard let result = decide(payload) else { return false }
        log.info("link code: \(result.code, privacy: .public)")
        notice = result
        scanning = false
        return true
    }

    /// The notice for a scanned QR, or nil if it is not a link code.
    private func decide(_ payload: String) -> LinkNotice? {
        switch checkLink(payload: payload, classes: session.roster.classes) {
        case .failure(.notALinkCode):
            return nil
        case .failure(.classNotInAccount):
            return .notInAccount
        case .failure(.keyDoesNotOpenRoster):
            // "Does not open the names of this class" is true only of this class's code.
            return decodeLinkPayload(payload)?.classId == classId ? .wrongKey : .otherClass
        case .success(let link) where link.classId != classId:
            return .otherClass
        case .success(let link):
            do {
                try session.roster.adopt(link.key, classId: classId)
                return .done
            } catch {
                return .saveError
            }
        }
    }

    // MARK: - Students

    /// A seat number has at most two digits on the slip's QR, so no class shows more than 99.
    private static let maxSeats = 99

    private func students(_ doc: ClassDoc, status: RosterService.Status) -> some View {
        Section {
            if doc.roster == nil || (status == .linked && session.roster.names(for: classId) == nil) {
                Text(tr("class.students.noNames"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
            }
            if doc.seatCount >= 1 {
                ForEach(1...min(doc.seatCount, Self.maxSeats), id: \.self) { seat in
                    Text(verbatim: session.roster.displayName(classId: classId, seat: seat))
                        .foregroundStyle(Theme.ink)
                        .frame(minHeight: Theme.target, alignment: .leading)
                }
            }
        } header: {
            Text(tr("class.students.title"))
                .font(.headline)
                .foregroundStyle(Theme.ink)
                .textCase(nil)
        }
    }
}

/// What linking said last, as the web's notices. Each has a code for the log, which never carries the key.
enum LinkNotice: Equatable {
    case done, otherClass, notInAccount, wrongKey, invalidCode, saveError

    var key: String {
        switch self {
        case .done: "link.done"
        case .otherClass: "link.otherClass"
        case .notInAccount: "link.notInAccount.ios"
        case .wrongKey: "link.wrongKey"
        case .invalidCode: "link.invalidCode"
        case .saveError: "link.saveError.ios"
        }
    }

    var code: String {
        switch self {
        case .done: "done"
        case .otherClass: "other_class"
        case .notInAccount: LinkProblem.classNotInAccount.rawValue
        case .wrongKey: LinkProblem.keyDoesNotOpenRoster.rawValue
        case .invalidCode: LinkProblem.notALinkCode.rawValue
        case .saveError: "save_error"
        }
    }
}

/// Whether this iPhone can scan a link code now. `DataScannerViewController.isSupported` is false on the simulator
/// and on devices without the hardware; `isAvailable` is false until the teacher allows the camera.
enum CameraAccess: Equatable {
    case ready, notAsked, denied, unsupported

    @MainActor static func current() -> CameraAccess {
        guard DataScannerViewController.isSupported else { return .unsupported }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .notDetermined: return .notAsked
        case .authorized: return DataScannerViewController.isAvailable ? .ready : .denied
        default: return .denied
        }
    }
}

/// "Linked" with a check in chalk green, or "Link this phone" in slate.
struct LinkStatusLabel: View {
    let linked: Bool

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: linked ? "checkmark.circle.fill" : "link")
                .foregroundStyle(linked ? Theme.chalk : Theme.slate)
                .accessibilityHidden(true)
            Text(linked ? tr("link.linked.ios") : tr("link.title.ios"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(linked ? Theme.chalk : Theme.slate)
        }
    }
}
