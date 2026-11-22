import Foundation

// Port of web/src/crypto/linkPayload.ts: the QR text that carries the class key to the phone,
// `TIZAKEY1:<classId>:<key in base64url without padding>`. shared/vectors/crypto.json fixes what both sides accept.

private let linkPrefix = Array("TIZAKEY1:".utf8)
private let maxClassIdBytes = 64
/// ceil(256 / 6) = 43 characters: 258 bits, the last 2 zero.
private let encodedKeyBytes = 43
private let base64UrlAlphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".utf8)

/// `[A-Za-z0-9]{1,64}`, over UTF-8 bytes: a non-ASCII character never passes.
private func isClassId<Bytes: Collection<UInt8>>(_ bytes: Bytes) -> Bool {
    (1...maxClassIdBytes).contains(bytes.count)
        && bytes.allSatisfy { byte in
            switch byte {
            case UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "a")...UInt8(ascii: "z"),
                UInt8(ascii: "0")...UInt8(ascii: "9"):
                true
            default: false
            }
        }
}

private func toBase64Url(_ key: Data) -> String {
    var out: [UInt8] = []
    var acc = 0
    var bits = 0
    for byte in key {
        acc = (acc << 8) | Int(byte)
        bits += 8
        while bits >= 6 {
            bits -= 6
            out.append(base64UrlAlphabet[(acc >> bits) & 63])
        }
        acc &= (1 << bits) - 1
    }
    if bits > 0 { out.append(base64UrlAlphabet[acc << (6 - bits)]) }
    return String(decoding: out, as: UTF8.self)
}

/// The bytes of base64url characters, or nil for a character outside the alphabet or spare bits that are not zero.
private func fromBase64Url<Bytes: Collection<UInt8>>(_ text: Bytes) -> Data? {
    var key = Data(capacity: keyBytes)
    var acc = 0
    var bits = 0
    for symbol in text {
        guard let value = base64UrlAlphabet.firstIndex(of: symbol) else { return nil }
        acc = (acc << 6) | value
        bits += 6
        if bits >= 8 {
            bits -= 8
            key.append(UInt8((acc >> bits) & 0xFF))
        }
        acc &= (1 << bits) - 1
    }
    return acc == 0 ? key : nil
}

/// Throws `classIdFormat` unless `classId` is 1 to 64 ASCII letters or digits, and `keyLength` unless the key is
/// 32 bytes.
public func encodeLinkPayload(classId: String, key: Data) throws -> String {
    guard isClassId(classId.utf8) else { throw CryptoInputError.classIdFormat }
    try checkClassKey(key)
    return String(decoding: linkPrefix, as: UTF8.self) + classId + ":" + toBase64Url(key)
}

/// Class and key of the text, or nil unless the whole text is `TIZAKEY1:([A-Za-z0-9]{1,64}):([A-Za-z0-9_-]{43})` with
/// a canonical last character: a space or a line break at either end gives nil.
public func decodeLinkPayload(_ text: String) -> (classId: String, key: Data)? {
    let bytes = Array(text.utf8)
    // A class id has no colon, so its length is what the prefix, the colon and the key leave.
    let idStart = linkPrefix.count
    let idEnd = bytes.count - 1 - encodedKeyBytes
    guard idEnd > idStart, bytes.starts(with: linkPrefix), isClassId(bytes[idStart..<idEnd]),
        bytes[idEnd] == UInt8(ascii: ":"), let key = fromBase64Url(bytes[(idEnd + 1)...])
    else { return nil }
    return (String(decoding: bytes[idStart..<idEnd], as: UTF8.self), key)
}
