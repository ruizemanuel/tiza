import CryptoKit
import Foundation

// Port of web/src/crypto/recoveryCode.ts: the printed recovery code of the class key, in Crockford's alphabet. The
// key's 256 bits, most significant first, with 4 zero bits at the end, give 52 symbols; 2 check symbols follow, the
// first 10 bits of the key's SHA-256. 54 symbols in 9 groups of 6 joined by '-'. shared/vectors/crypto.json fixes it.

private let crockford = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ".utf8)
/// ceil(256 / 5): 260 bits, the last 4 zero.
private let dataSymbols = 52
private let codeSymbols = dataSymbols + 2
private let groupSize = 6

/// The first 10 bits of the key's SHA-256.
private func checkBits(_ key: Data) -> Int {
    let digest = Array(SHA256.hash(data: key))
    return (Int(digest[0]) << 2) | (Int(digest[1]) >> 6)
}

/// The value of a symbol as it is read back: the alphabet, and O as 0, I and L as 1, the letters a copy confuses with
/// digits. Only a–z is uppercased: Unicode-wide uppercasing would read 'ı' as 'I' and 'ß' as "SS".
private func symbolValue(_ scalar: Unicode.Scalar) -> Int? {
    guard scalar.isASCII else { return nil }
    var byte = UInt8(scalar.value)
    if (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte) { byte -= 0x20 }
    switch byte {
    case UInt8(ascii: "O"): return 0
    case UInt8(ascii: "I"), UInt8(ascii: "L"): return 1
    default: return crockford.firstIndex(of: byte)
    }
}

/// Throws `keyLength` unless the key is 32 bytes.
public func encodeRecoveryCode(_ key: Data) throws -> String {
    try checkClassKey(key)
    var values: [Int] = []
    var acc = 0
    var bits = 0
    for byte in key {
        acc = (acc << 8) | Int(byte)
        bits += 8
        while bits >= 5 {
            bits -= 5
            values.append((acc >> bits) & 31)
        }
        acc &= (1 << bits) - 1
    }
    values.append(acc << (5 - bits))  // 256 = 51 · 5 + 1: the key's last bit and 4 zero bits of padding
    let check = checkBits(key)
    values += [check >> 5, check & 31]
    let symbols = values.map { crockford[$0] }
    return stride(from: 0, to: codeSymbols, by: groupSize)
        .map { String(decoding: symbols[$0..<($0 + groupSize)], as: UTF8.self) }
        .joined(separator: "-")
}

/// The key of the code, or nil. Skips '-' and ' ', reads a–z as A–Z (ASCII only), O as 0, and I and L as 1. Any other
/// character, another length, padding that is not zero or a check that does not match give nil.
public func decodeRecoveryCode(_ code: String) -> Data? {
    var values: [Int] = []
    for scalar in code.unicodeScalars where scalar != "-" && scalar != " " {
        guard let value = symbolValue(scalar) else { return nil }
        values.append(value)
    }
    guard values.count == codeSymbols else { return nil }

    var key = Data(capacity: keyBytes)
    var acc = 0
    var bits = 0
    for value in values.prefix(dataSymbols) {
        acc = (acc << 5) | value
        bits += 5
        if bits >= 8 {
            bits -= 8
            key.append(UInt8((acc >> bits) & 0xFF))
        }
        acc &= (1 << bits) - 1
    }
    guard acc == 0 else { return nil }  // the 4 padding bits
    let check = (values[dataSymbols] << 5) | values[dataSymbols + 1]
    return check == checkBits(key) ? key : nil
}
