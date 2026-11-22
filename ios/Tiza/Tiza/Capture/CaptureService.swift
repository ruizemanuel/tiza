import Foundation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "capture")

/// A photo of a slip: the bytes as the camera or the file gives them (JPEG or HEIC), and whether it is one of the
/// sample photos ("Use sample photos").
struct CapturePhoto: Sendable {
    let data: Data
    let sample: Bool
}

/// What a capture needs of its ticket and class: the ticket id of the QR codes, the boxes per slip (its questions) and
/// the students of the class.
struct CaptureTicket: Sendable, Equatable {
    let ticketId: String
    let boxCount: Int
    let seatCount: Int
}

enum CaptureOutcome: Sendable {
    /// Saved: the slip as written (in the local cache, the server may not have it yet).
    case saved(SlipDoc)
    /// Not saved, for a reason of the photo.
    case rejected(CaptureRejection)
    /// Not saved: the photo could not be processed (Vision or the JPEG encoder failed), or the documents did not fit.
    case failed(Failure)

    enum Failure: Sendable {
        case process, save
    }
}

/// From a photo to a saved slip, as the web's capture queue (web/src/app/pages/Capture.tsx): decode, rectify and encode
/// with `captureFromPixels`, then `putCapture`. The photo stays in memory until this returns and is never saved.
///
/// The heavy part (decoding, QR detection on the photo, rectifying, JPEG) runs on a serial queue of its own, never on
/// the main thread or the Swift cooperative pool (ruling R5a). Each capture logs one line in the `capture` category
/// with its seat, whether it is a sample, `refined`, `cropFlags`, `boxFit` and the milliseconds of decode + rectify and
/// of JPEG, so a run on the device can be compared with the web's. The line carries no names, no ticket content and no
/// image bytes.
struct CaptureService: Sendable {
    let repo: FirestoreRepo
    let deviceId: String

    /// One capture at a time: a 12 MP photo takes some 50 MB decoded.
    private static let queue = DispatchQueue(label: "app.tiza.capture", qos: .userInitiated)

    func capture(_ photo: CapturePhoto, ticket: CaptureTicket) async -> CaptureOutcome {
        let deviceId = deviceId
        let processed = await withCheckedContinuation { (continuation: CheckedContinuation<Processed, Never>) in
            Self.queue.async { continuation.resume(returning: Self.process(photo, ticket, deviceId: deviceId)) }
        }
        switch processed {
        case .failed:
            return .failed(.process)
        case .rejected(let rejection):
            return .rejected(rejection)
        case .captured(let slip, let images):
            do {
                try repo.putCapture(slip, images)
            } catch {
                log.error("putCapture did not write: \(String(describing: error), privacy: .public)")
                return .failed(.save)
            }
            return .saved(slip)
        }
    }

    private enum Processed: Sendable {
        case captured(SlipDoc, SlipImagesDoc)
        case rejected(CaptureRejection)
        case failed
    }

    /// Synchronous and heavy: only on `queue`.
    private static func process(_ input: CapturePhoto, _ ticket: CaptureTicket, deviceId: String) -> Processed {
        let clock = ContinuousClock()
        let start = clock.now
        var jpeg = Duration.zero
        let result: Result<CapturedSlip, CaptureRejection>
        do {
            let photo = try pixelBuffer(fromImageData: input.data)
            guard let image = photo.cgImage() else { throw CaptureRejection.decodeFailed }
            let ctx = CaptureContext(
                ticketId: ticket.ticketId, boxCount: ticket.boxCount, seatCount: ticket.seatCount, deviceId: deviceId,
                now: epochMilliseconds(), sample: input.sample, newId: { UUID().uuidString.lowercased() })
            result = try captureFromPixels(
                photo, image: image, ctx: ctx, detect: detectQrCodes(in:),
                encode: { buffer, quality in
                    let started = clock.now
                    defer { jpeg += clock.now - started }
                    return try encodeJpeg(buffer, quality: quality)
                })
        } catch let rejection as CaptureRejection {
            result = .failure(rejection)
        } catch {
            log.error("capture failed: \(String(describing: error), privacy: .public)")
            return .failed
        }
        let total = clock.now - start
        let rectifyMs = milliseconds(total - jpeg)
        let jpegMs = milliseconds(jpeg)
        switch result {
        case .failure(let rejection):
            log.info(
                "capture rejected=\(rejection.code, privacy: .public) sample=\(input.sample, privacy: .public) decodeRectifyMs=\(rectifyMs, privacy: .public) jpegMs=\(jpegMs, privacy: .public)"
            )
            return .rejected(rejection)
        case .success(let captured):
            let slip = captured.slip
            let images = captured.images
            let bytes = images.boxesView.count + images.boxesViewReversed.count + images.boxes.reduce(0) { $0 + $1.count }
            let flags = String(slip.cropFlags.map { $0 ? "1" : "0" })
            let fit = String(slip.boxFit.map { $0 == .box ? "b" : "s" })
            log.info(
                "capture seat=\(slip.seat, privacy: .public) sample=\(slip.sample, privacy: .public) refined=\(slip.refined, privacy: .public) cropFlags=\(flags, privacy: .public) boxFit=\(fit, privacy: .public) decodeRectifyMs=\(rectifyMs, privacy: .public) jpegMs=\(jpegMs, privacy: .public) imageBytes=\(bytes, privacy: .public)"
            )
            return .captured(slip, images)
        }
    }

    private static func milliseconds(_ d: Duration) -> Int {
        let (seconds, attoseconds) = d.components
        return Int((Double(seconds) * 1000 + Double(attoseconds) / 1e15).rounded())
    }
}

extension CaptureRejection {
    /// The web's code of the rejection (CaptureRejection of web/src/capture/captureSlip.ts), for the log.
    var code: String {
        switch self {
        case .rectify(let failure): failure.rawValue
        case .decodeFailed: "decode_failed"
        case .photoTooLarge: "photo_too_large"
        case .otherTicket: "other_ticket"
        case .seatOutOfRange: "seat_out_of_range"
        case .imagesTooLarge: "images_too_large"
        }
    }
}
