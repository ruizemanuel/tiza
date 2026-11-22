import CoreGraphics

// The auto-shutter of the iPhone camera (plan D11, spec §6.3): it takes the photo by itself when a slip is still and in
// focus, and never twice in a row for the same slip. It sees only what the frame analysis found; the camera, Vision
// and the shutter button are the app's.

/// What the analysis found in one camera frame: the slip QR codes with their centres, in frame pixels; how many other
/// QR codes there were (a link code, say); the frame's size; whether focus or exposure were still adjusting; and when,
/// in seconds on a monotonic clock (the same one `AutoShutter.captured` gets).
public struct FrameObservation: Sendable {
    public var payloads: [(payload: QrPayload, center: CGPoint)]
    public var otherQrCount: Int
    public var frameSize: CGSize
    public var adjusting: Bool
    public var at: Double

    public init(
        payloads: [(payload: QrPayload, center: CGPoint)], otherQrCount: Int, frameSize: CGSize, adjusting: Bool,
        at: Double
    ) {
        self.payloads = payloads
        self.otherQrCount = otherQrCount
        self.frameSize = frameSize
        self.adjusting = adjusting
        self.at = at
    }

    /// The observation of a frame's detections (`detectQrCodes`): a text that `decodeQr` reads is a slip QR code,
    /// centred on the mean of its corners; any other counts in `otherQrCount`.
    public init(detections: [QrDetection], frameSize: CGSize, adjusting: Bool, at: Double) {
        var payloads: [(payload: QrPayload, center: CGPoint)] = []
        var others = 0
        for detection in detections {
            if let payload = decodeQr(detection.text), !detection.corners.isEmpty {
                payloads.append((payload, meanPoint(detection.corners)))
            } else {
                others += 1
            }
        }
        self.init(payloads: payloads, otherQrCount: others, frameSize: frameSize, adjusting: adjusting, at: at)
    }
}

private func meanPoint(_ points: [CGPoint]) -> CGPoint {
    let n = Double(points.count)
    return CGPoint(x: points.reduce(0) { $0 + Double($1.x) } / n, y: points.reduce(0) { $0 + Double($1.y) } / n)
}

public enum ShutterDecision: Equatable, Sendable {
    case wait
    case fire(ticketId: String, seat: Int)
}

/// Analysed frames in a row that a slip must hold still to fire.
private let steadyFrames = 3
/// Largest move of a QR centre between two analysed frames, as a fraction of the frame's larger side.
private let maxMove = 0.015
/// How long none of a captured slip's QR codes must be seen before it may fire again, in seconds.
private let clearSeconds = 1.0

/// A slip: its ticket and its seat number.
private struct SlipKey: Hashable, Sendable {
    let ticketId: String
    let seat: Int

    init(_ payload: QrPayload) {
        self.init(ticketId: payload.ticketId, seat: payload.seat)
    }

    init(ticketId: String, seat: Int) {
        self.ticketId = ticketId
        self.seat = seat
    }
}

/// Fires when the same slip (ticket and seat) shows both its QR codes, A and B, in 3 analysed frames in a row, each
/// centre moving less than 1.5 % of the frame's larger side from one frame to the next, focus and exposure not
/// adjusting, and no QR code of another slip in the frame. Other QR codes (a link code) neither stop it nor fire it.
/// A frame that breaks any of this starts the count again, and so does firing: the next shot needs 3 new frames.
///
/// After `captured` for a slip, that slip does not fire on its own until none of its QR codes has been seen for 1 s;
/// another slip fires right away. The shutter button does not go through here.
public struct AutoShutter: Sendable {
    private struct Streak: Sendable {
        let key: SlipKey
        var a: CGPoint
        var b: CGPoint
        var frames: Int
    }

    private var streak: Streak?
    /// The captured slips that may not fire yet, with the last time one of their QR codes was seen.
    private var held: [SlipKey: Double] = [:]

    public init() {}

    public mutating func observe(_ f: FrameObservation) -> ShutterDecision {
        release(seenIn: f)
        guard let (key, a, b) = singleSlip(f), !f.adjusting else {
            streak = nil
            return .wait
        }
        let limit = maxMove * Double(max(f.frameSize.width, f.frameSize.height))
        if var s = streak, s.key == key, distance(s.a, a) < limit, distance(s.b, b) < limit {
            s.a = a
            s.b = b
            s.frames += 1
            streak = s
        } else {
            streak = Streak(key: key, a: a, b: b, frames: 1)
        }
        guard let s = streak, s.frames >= steadyFrames, held[key] == nil else { return .wait }
        streak = nil
        return .fire(ticketId: key.ticketId, seat: key.seat)
    }

    /// The slip `seat` of `ticketId` was captured at `at`: it waits until it has been out of the frame for 1 s.
    public mutating func captured(ticketId: String, seat: Int, at: Double) {
        let key = SlipKey(ticketId: ticketId, seat: seat)
        held[key] = max(held[key] ?? at, at)
        if streak?.key == key { streak = nil }
    }

    /// Marks the held slips seen in the frame, and lets go of those not seen for 1 s.
    private mutating func release(seenIn f: FrameObservation) {
        guard !held.isEmpty else { return }
        let seen = Set(f.payloads.map { SlipKey($0.payload) })
        for (key, lastSeen) in held {
            if seen.contains(key) {
                held[key] = max(lastSeen, f.at)
            } else if f.at - lastSeen >= clearSeconds {
                held[key] = nil
            }
        }
    }

    /// The slip of the frame and the centres of its QR codes A and B, if the frame's slip QR codes are exactly one A
    /// and one B of the same slip.
    private func singleSlip(_ f: FrameObservation) -> (SlipKey, CGPoint, CGPoint)? {
        guard f.payloads.count == 2, let first = f.payloads.first, let last = f.payloads.last else { return nil }
        let key = SlipKey(first.payload)
        guard SlipKey(last.payload) == key else { return nil }
        switch (first.payload.corner, last.payload.corner) {
        case (.a, .b): return (key, first.center, last.center)
        case (.b, .a): return (key, last.center, first.center)
        default: return nil
        }
    }
}

private func distance(_ p: CGPoint, _ q: CGPoint) -> Double {
    hypot(Double(p.x - q.x), Double(p.y - q.y))
}
