import Foundation

// Port of the roster in web/src/crypto/envelope.ts: the class's names, sealed with the class key and bound to the class
// by `rosterAad`. Both sides write the same JSON for the same roster, byte for byte.

/// The names of the class roster, by seat number.
public struct Roster: Equatable, Sendable {
    public var names: [Int: String]

    public init(names: [Int: String]) {
        self.names = names
    }
}

/// `JSON.stringify` of a string: quote, backslash and the control characters escaped (`\b \f \n \r \t` by letter, the
/// rest as `\u00xx` in lowercase); `/` and everything from U+0020 up, non-ASCII included, as is.
private func jsonStringLiteral(_ s: String) -> String {
    var out = "\""
    for scalar in s.unicodeScalars {
        switch scalar {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\u{8}": out += "\\b"
        case "\u{C}": out += "\\f"
        case "\n": out += "\\n"
        case "\r": out += "\\r"
        case "\t": out += "\\t"
        case _ where scalar.value < 0x20:
            let digits = String(scalar.value, radix: 16)
            out += "\\u" + String(repeating: "0", count: 4 - digits.count) + digits
        default: out.unicodeScalars.append(scalar)
        }
    }
    return out + "\""
}

/// `{"names":{…}}` with the seats in ascending numeric order, written by hand to fix the order, as the reference does.
/// Throws `rosterSeat` for a seat below 1 (the lowest one).
public func rosterJson(_ roster: Roster) throws -> String {
    let entries = roster.names.sorted { $0.key < $1.key }
    if let bad = entries.first(where: { $0.key < 1 }) { throw CryptoInputError.rosterSeat(bad.key) }
    let body = entries.map { "\"\($0.key)\":" + jsonStringLiteral($0.value) }.joined(separator: ",")
    return "{\"names\":{\(body)}}"
}

public func sealRoster(key: Data, classId: String, roster: Roster) throws -> Data {
    try sealRoster(key: key, classId: classId, roster: roster, nonce: nil)
}

/// `sealRoster` with a fixed nonce, for the vectors.
func sealRoster(key: Data, classId: String, roster: Roster, nonce: Data?) throws -> Data {
    try seal(key: key, plaintext: rosterJson(roster), aad: rosterAad(classId: classId), nonce: nonce)
}

private struct RosterJSON: Decodable {
    let names: [String: String]
}

/// A seat key as `rosterJson` writes it: digits without a leading zero, up to `Int.max`.
private func seatNumber(_ key: String) -> Int? {
    let digits = Array(key.utf8)
    guard let first = digits.first, first != UInt8(ascii: "0"),
        digits.allSatisfy({ (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) })
    else { return nil }
    return Int(key)
}

/// Opens a roster from `sealRoster`. Besides the envelope's errors, throws `notARoster` unless the text is an object
/// whose `names` maps seat keys, as `rosterJson` writes them, to strings. Other fields are ignored, as in the
/// reference.
public func openRoster(key: Data, classId: String, envelope: Data) throws -> Roster {
    let text = try open(key: key, envelope: envelope, aad: rosterAad(classId: classId))
    // JSONDecoder and the reference's JSON.parse differ only on texts no writer produces: a repeated key (the first
    // wins here, the last there), a leading byte order mark (accepted here) and an escaped lone surrogate (rejected).
    guard let parsed = try? JSONDecoder().decode(RosterJSON.self, from: Data(text.utf8)) else {
        throw CryptoInputError.notARoster
    }
    var names: [Int: String] = [:]
    for (seatKey, name) in parsed.names {
        guard let seat = seatNumber(seatKey) else { throw CryptoInputError.notARoster }
        names[seat] = name
    }
    return Roster(names: names)
}
