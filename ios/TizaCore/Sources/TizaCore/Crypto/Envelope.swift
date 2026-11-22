import CryptoKit
import Foundation

// Port of web/src/crypto/envelope.ts (the roster half is in Roster.swift). The class key seals the roster and every
// note with a name before they reach Firebase. Envelope: 0x01 ‖ nonce (12 B) ‖ AES-256-GCM ciphertext ‖ tag (16 B),
// that is, the version byte and CryptoKit's `combined`. shared/vectors/crypto.json fixes the format for both sides.

/// Why an envelope did not open, with the reference's codes as raw values.
public enum EnvelopeError: String, Error, Sendable {
    case tooShort = "too_short", badVersion = "bad_version", authFailed = "auth_failed"
}

/// An input out of format, where the reference throws `RangeError` or `TypeError`. No case carries a name.
public enum CryptoInputError: Error, Equatable, Sendable {
    case keyLength(Int), nonceLength(Int), seatNotPositive, rosterSeat(Int), notUtf8, notARoster
    /// `encodeLinkPayload` takes a class id of 1 to 64 ASCII letters or digits.
    case classIdFormat
}

public let envelopeVersion: UInt8 = 0x01

let keyBytes = 32
let nonceBytes = 12
let tagBytes = 16
/// The envelope of an empty text.
private let minEnvelopeBytes = 1 + nonceBytes + tagBytes

/// Throws `keyLength` unless the class key is 32 bytes. The envelope, the link payload and the recovery code use it.
func checkClassKey(_ key: Data) throws {
    guard key.count == keyBytes else { throw CryptoInputError.keyLength(key.count) }
}

private func randomBytes(_ count: Int) -> Data {
    var generator = SystemRandomNumberGenerator()
    return Data((0..<count).map { _ in UInt8.random(in: .min ... .max, using: &generator) })
}

/// 32 random bytes from the system generator.
public func generateClassKey() -> Data {
    randomBytes(keyBytes)
}

/// Seals `plaintext` (UTF-8) bound to `aad`. Each call draws a new nonce: `nonce` is there for tests and vectors only.
/// Checks the nonce's size (`nonceLength`), then the key's (`keyLength`).
public func seal(key: Data, plaintext: String, aad: String, nonce: Data? = nil) throws -> Data {
    let iv = nonce ?? randomBytes(nonceBytes)
    guard iv.count == nonceBytes else { throw CryptoInputError.nonceLength(iv.count) }
    try checkClassKey(key)
    let box = try AES.GCM.seal(
        Data(plaintext.utf8), using: SymmetricKey(data: key), nonce: AES.GCM.Nonce(data: iv),
        authenticating: Data(aad.utf8))
    // nonce ‖ ciphertext ‖ tag is `box.combined`, which is optional only for nonces of another size.
    return Data([envelopeVersion]) + iv + box.ciphertext + box.tag
}

/// Opens an envelope from `seal`. Checks, in this order: length (`tooShort`), version (`badVersion`), the key's size
/// (`keyLength`), and key, associated data and untouched bytes (`authFailed`); last, that the text is UTF-8
/// (`notUtf8`).
public func open(key: Data, envelope: Data, aad: String) throws -> String {
    guard envelope.count >= minEnvelopeBytes else { throw EnvelopeError.tooShort }
    guard envelope.first == envelopeVersion else { throw EnvelopeError.badVersion }
    try checkClassKey(key)
    let plain: Data
    do {
        let box = try AES.GCM.SealedBox(combined: Data(envelope.dropFirst()))
        plain = try AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: Data(aad.utf8))
    } catch {
        throw EnvelopeError.authFailed
    }
    // Decoding repairs invalid UTF-8 with U+FFFD, so the bytes are valid only if the text gives them back unchanged.
    // `String(data:encoding:)` would also drop a leading byte order mark, which this keeps, as the web does.
    let text = String(decoding: plain, as: UTF8.self)
    guard text.utf8.elementsEqual(plain) else { throw CryptoInputError.notUtf8 }
    return text
}

public func rosterAad(classId: String) -> String {
    "tiza:roster:v1:\(classId)"
}

/// Throws `seatNotPositive` unless `seat` is 1 or more.
public func noteAad(classId: String, ticketId: String, seat: Int) throws -> String {
    guard seat >= 1 else { throw CryptoInputError.seatNotPositive }
    return "tiza:note:v1:\(classId):\(ticketId):\(seat)"
}
