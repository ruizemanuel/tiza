import CoreGraphics
import Testing
@testable import TizaCore

// The auto-shutter of plan D11: it fires when the same slip shows both QR codes, steady, in 3 analysed frames in a row,
// with focus and exposure settled and no QR code of another slip in the frame; after a capture, that slip does not fire
// on its own again until none of its QR codes has been seen for 1 s.

@Suite struct AutoShutterTests {}

private let ticket = "DEM00001"
/// A preview-sized frame: 1.5 % of its larger side is 28.8 px.
private let frame = CGSize(width: 1920, height: 1440)
/// The analysis rate, 6 frames per second at most.
private let step = 1.0 / 6

private typealias Payloads = [(payload: QrPayload, center: CGPoint)]

/// Both QR codes of a slip at height `y`, A on the left and B on the right, moved `dx` px to the right (or B alone
/// `dxB`).
private func slip(_ seat: Int, ticketId: String = ticket, y: Double = 700, dx: Double = 0, dxB: Double = 0) -> Payloads {
    [
        (QrPayload(ticketId: ticketId, seat: seat, corner: .a), CGPoint(x: 500 + dx, y: y)),
        (QrPayload(ticketId: ticketId, seat: seat, corner: .b), CGPoint(x: 1400 + dx + dxB, y: y)),
    ]
}

private func only(_ corner: QrPayload.Corner, seat: Int, ticketId: String = ticket, y: Double = 700) -> Payloads {
    slip(seat, ticketId: ticketId, y: y).filter { $0.payload.corner == corner }
}

/// Feeds `count` frames `step` apart from `start`, each with `payloads(i)`, and returns the decisions.
private func feed(
    _ shutter: inout AutoShutter, from start: Double, count: Int, adjusting: Bool = false, other: Int = 0,
    _ payloads: (Int) -> Payloads
) -> [ShutterDecision] {
    (0..<count).map { i in
        shutter.observe(FrameObservation(
            payloads: payloads(i), otherQrCount: other, frameSize: frame, adjusting: adjusting,
            at: start + Double(i) * step))
    }
}

private func waits(_ count: Int) -> [ShutterDecision] {
    Array(repeating: .wait, count: count)
}

/// Two waits and then the shot: three steady frames.
private func firesOnThird(_ seat: Int) -> [ShutterDecision] {
    waits(2) + [.fire(ticketId: ticket, seat: seat)]
}

/// The corners of a QR code of side 100 px centred on `center`, in the order TL, TR, BR, BL.
private func corners(_ center: CGPoint) -> [CGPoint] {
    [(-50, -50), (50, -50), (50, 50), (-50, 50)].map { CGPoint(x: center.x + $0.0, y: center.y + $0.1) }
}

extension AutoShutterTests {
    @Test func firesAfterThreeSteadyFrames() {
        var shutter = AutoShutter()
        // A few pixels per frame is a steady hand.
        #expect(feed(&shutter, from: 0, count: 3) { slip(3, dx: Double($0) * 5) } == firesOnThird(3))
    }

    @Test func doesNotFireWhileAdjusting() {
        var shutter = AutoShutter()
        #expect(feed(&shutter, from: 0, count: 6, adjusting: true) { _ in slip(3) } == waits(6))
        // Once focus and exposure settle, three steady frames.
        #expect(feed(&shutter, from: 1, count: 3) { _ in slip(3) } == firesOnThird(3))
        // An adjusting frame in the middle starts the count again.
        var again = AutoShutter()
        #expect(feed(&again, from: 0, count: 2) { _ in slip(3) } == waits(2))
        #expect(feed(&again, from: 2 * step, count: 1, adjusting: true) { _ in slip(3) } == waits(1))
        #expect(feed(&again, from: 3 * step, count: 3) { _ in slip(3) } == firesOnThird(3))
    }

    @Test func doesNotFireWhenMoving() {
        var shutter = AutoShutter()
        // 40 px per frame is 2.1 % of the larger side.
        #expect(feed(&shutter, from: 0, count: 8) { slip(3, dx: Double($0) * 40) } == waits(8))
        // One QR code moving is enough to wait.
        #expect(feed(&shutter, from: 2, count: 8) { slip(3, dxB: Double($0) * 40) } == waits(8))
        // Still again: it fires.
        #expect(feed(&shutter, from: 4, count: 3) { _ in slip(3) } == firesOnThird(3))
    }

    @Test func doesNotFireWithOnlyOneQr() {
        var shutter = AutoShutter()
        #expect(feed(&shutter, from: 0, count: 6) { _ in only(.a, seat: 3) } == waits(6))
        #expect(feed(&shutter, from: 1, count: 6) { _ in only(.b, seat: 3) } == waits(6))
    }

    @Test func doesNotFireWithTwoSlips() {
        var shutter = AutoShutter()
        #expect(feed(&shutter, from: 0, count: 6) { _ in slip(3) + slip(4, y: 1200) } == waits(6))
        // A single QR code of another slip is enough.
        #expect(feed(&shutter, from: 1, count: 6) { _ in slip(3) + only(.a, seat: 4, y: 1200) } == waits(6))
        // The same seat of another ticket is another slip.
        #expect(feed(&shutter, from: 2, count: 6) { _ in slip(3) + only(.b, seat: 3, ticketId: "TEST0001", y: 1200) } == waits(6))
    }

    @Test func ignoresNonSlipQr() {
        let link = QrDetection(text: "TIZAKEY1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8", corners: corners(CGPoint(x: 900, y: 300)))
        let a = QrDetection(text: "T1:\(ticket):3:A", corners: corners(CGPoint(x: 500, y: 700)))
        let b = QrDetection(text: "T1:\(ticket):3:B", corners: corners(CGPoint(x: 1400, y: 700)))
        func observation(_ detections: [QrDetection], at: Double) -> FrameObservation {
            FrameObservation(detections: detections, frameSize: frame, adjusting: false, at: at)
        }

        let seen = observation([link, a, b], at: 0)
        #expect(seen.otherQrCount == 1)
        #expect(seen.payloads.map(\.payload) == [
            QrPayload(ticketId: ticket, seat: 3, corner: .a), QrPayload(ticketId: ticket, seat: 3, corner: .b),
        ])
        #expect(seen.payloads.map(\.center) == [CGPoint(x: 500, y: 700), CGPoint(x: 1400, y: 700)])

        // A link code next to the slip does not keep it from firing.
        var shutter = AutoShutter()
        let withLink = (0..<3).map { shutter.observe(observation([link, a, b], at: Double($0) * step)) }
        #expect(withLink == firesOnThird(3))

        // On its own it never fires.
        var alone = AutoShutter()
        #expect((0..<12).map { alone.observe(observation([link], at: Double($0) * step)) } == waits(12))
    }

    @Test func sameSeatWaitsUntilOutOfFrameForOneSecond() {
        var shutter = AutoShutter()
        #expect(feed(&shutter, from: 0, count: 3) { _ in slip(3) } == firesOnThird(3))
        shutter.captured(ticketId: ticket, seat: 3, at: 0.5)

        // Still in front of the camera, for two seconds: nothing.
        #expect(feed(&shutter, from: 0.5, count: 12) { _ in slip(3) } == waits(12))
        // Out of the frame for half a second (last seen at 2.33 s, frames up to 2.83 s), then back: still nothing.
        #expect(feed(&shutter, from: 2.5, count: 3) { _ in [] } == waits(3))
        #expect(feed(&shutter, from: 3, count: 6) { _ in slip(3) } == waits(6))
        // A single one of its QR codes counts as seen.
        #expect(feed(&shutter, from: 4, count: 6) { _ in only(.b, seat: 3) } == waits(6))
        // Out of the frame for over a second (last seen at 4.83 s, frames up to 6 s), then back: it fires again.
        #expect(feed(&shutter, from: 5, count: 7) { _ in [] } == waits(7))
        #expect(feed(&shutter, from: 6.2, count: 3) { _ in slip(3) } == firesOnThird(3))
    }

    @Test func otherSeatFiresRightAway() {
        var shutter = AutoShutter()
        #expect(feed(&shutter, from: 0, count: 3) { _ in slip(3) } == firesOnThird(3))
        shutter.captured(ticketId: ticket, seat: 3, at: 0.5)

        // The next slip, without waiting for a second.
        #expect(feed(&shutter, from: 0.6, count: 3) { _ in slip(4) } == firesOnThird(4))
        shutter.captured(ticketId: ticket, seat: 4, at: 1.1)
        // Seat 3 is still waiting: it was out of the frame for less than a second.
        #expect(feed(&shutter, from: 1.2, count: 3) { _ in slip(3) } == waits(3))
    }

    // Ruling R12a: no capture loops. A slip that is not of the open ticket's class is never photographed on its own:
    // the teacher is told once per appearance. A slip whose photo was rejected waits as a saved one does.

    @Test func otherTicketNeverFires() {
        var shutter = AutoShutter(ticketId: ticket, seatCount: 14)
        let other = { (_: Int) in slip(3, ticketId: "TEST0001") }
        // Once steady it is refused, once, and never photographed while it stays.
        #expect(feed(&shutter, from: 0, count: 3, other) == waits(2) + [.refuse(.otherTicket("TEST0001"))])
        #expect(feed(&shutter, from: 0.5, count: 18, other) == waits(18))
        // Out of the frame for over a second and back: refused once more.
        #expect(feed(&shutter, from: 3.5, count: 7) { _ in [] } == waits(7))
        #expect(feed(&shutter, from: 4.7, count: 3, other) == waits(2) + [.refuse(.otherTicket("TEST0001"))])
        // A slip of the open ticket still fires.
        #expect(feed(&shutter, from: 5.5, count: 3) { _ in slip(4) } == firesOnThird(4))
        // Another ticket's id is checked before its seat, as captureFromPixels does.
        var both = AutoShutter(ticketId: ticket, seatCount: 14)
        #expect(feed(&both, from: 0, count: 3) { _ in slip(40, ticketId: "TEST0001") } == waits(2) + [.refuse(.otherTicket("TEST0001"))])
    }

    @Test func seatOutOfRangeNeverFires() {
        var shutter = AutoShutter(ticketId: ticket, seatCount: 14)
        #expect(feed(&shutter, from: 0, count: 3) { _ in slip(15) } == waits(2) + [.refuse(.seatOutOfRange(15))])
        #expect(feed(&shutter, from: 0.5, count: 12) { _ in slip(15) } == waits(12))
        // The last seat of the class fires.
        #expect(feed(&shutter, from: 2.5, count: 3) { _ in slip(14) } == firesOnThird(14))
        // A class without students has no seat to fire for.
        var empty = AutoShutter(ticketId: ticket, seatCount: 0)
        #expect(feed(&empty, from: 0, count: 3) { _ in slip(1) } == waits(2) + [.refuse(.seatOutOfRange(1))])
        // The open ticket and class can change: then the new ones count.
        var changed = AutoShutter(ticketId: "TEST0001", seatCount: 2)
        changed.expect(ticketId: ticket, seatCount: 14)
        #expect(feed(&changed, from: 0, count: 3) { _ in slip(3) } == firesOnThird(3))
    }

    @Test func rejectedSeatWaitsUntilOutOfFrame() {
        var shutter = AutoShutter(ticketId: ticket, seatCount: 14)
        // The photo of seat 3 was rejected: nothing reports it as captured.
        #expect(feed(&shutter, from: 0, count: 3) { _ in slip(3) } == firesOnThird(3))
        // Still in front of the camera, for three seconds: nothing.
        #expect(feed(&shutter, from: 0.5, count: 18) { _ in slip(3) } == waits(18))
        // Out of the frame for over a second, then back: it fires again.
        #expect(feed(&shutter, from: 3.5, count: 7) { _ in [] } == waits(7))
        #expect(feed(&shutter, from: 4.7, count: 3) { _ in slip(3) } == firesOnThird(3))
    }

    @Test func shutterButtonHoldsTheSlipInView() {
        var shutter = AutoShutter(ticketId: ticket, seatCount: 14)
        #expect(feed(&shutter, from: 0, count: 2) { _ in slip(3) } == waits(2))
        // The teacher takes the photo by hand: the auto-shutter does not take that slip again while it stays.
        shutter.shutterPressed(at: 0.4)
        #expect(feed(&shutter, from: 0.5, count: 12) { _ in slip(3) } == waits(12))
        // Another slip, not in view when the button was pressed, fires right away.
        #expect(feed(&shutter, from: 2.5, count: 3) { _ in slip(4) } == firesOnThird(4))
        // Seat 3, once out of the frame for over a second, fires again.
        #expect(feed(&shutter, from: 3.5, count: 7) { _ in [] } == waits(7))
        #expect(feed(&shutter, from: 4.7, count: 3) { _ in slip(3) } == firesOnThird(3))
    }
}
