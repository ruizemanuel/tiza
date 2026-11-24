// Port of shared/src/layout/qrPayload.ts. The vectors in shared/vectors/qr.json are the contract.

public struct QrPayload: Equatable, Sendable {
    public enum Corner: String, Sendable {
        case a = "A"
        case b = "B"
    }

    public let ticketId: String
    public let seat: Int
    public let corner: Corner

    public init(ticketId: String, seat: Int, corner: Corner) {
        self.ticketId = ticketId
        self.seat = seat
        self.corner = corner
    }
}

/// Crockford alphabet: digits and capital letters without I, L, O or U.
private func isCrockford(_ byte: UInt8) -> Bool {
    switch byte {
    case UInt8(ascii: "0")...UInt8(ascii: "9"): return true
    case UInt8(ascii: "I"), UInt8(ascii: "L"), UInt8(ascii: "O"), UInt8(ascii: "U"): return false
    case UInt8(ascii: "A")...UInt8(ascii: "Z"): return true
    default: return false
    }
}

/// The format is `^T1:([0-9A-HJKMNP-TV-Z]{8}):([1-9][0-9]?):([AB])$` over the whole string:
/// an extra space or line break, at the start or the end, gives nil.
public func decodeQr(_ text: String) -> QrPayload? {
    let bytes = Array(text.utf8)
    let colon = UInt8(ascii: ":")
    // "T1:" + 8 + ":" + 1 or 2 digits + ":" + corner
    guard bytes.count == 15 || bytes.count == 16,
        bytes[0] == UInt8(ascii: "T"), bytes[1] == UInt8(ascii: "1"), bytes[2] == colon,
        bytes[3..<11].allSatisfy(isCrockford), bytes[11] == colon
    else { return nil }

    let seatDigits = bytes[12..<(bytes.count - 2)]
    guard (UInt8(ascii: "1")...UInt8(ascii: "9")).contains(seatDigits[seatDigits.startIndex]),
        seatDigits.allSatisfy({ (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }),
        bytes[bytes.count - 2] == colon,
        let corner = QrPayload.Corner(rawValue: String(UnicodeScalar(bytes[bytes.count - 1])))
    else { return nil }

    let seat = seatDigits.reduce(0) { $0 * 10 + Int($1 - UInt8(ascii: "0")) }
    return QrPayload(ticketId: String(decoding: bytes[3..<11], as: UTF8.self), seat: seat, corner: corner)
}
