import CryptoKit
import Foundation
import Testing
@testable import TizaCore

// crypto.json is the contract with web/src/crypto/{envelope,linkPayload,recoveryCode}.ts: the iPhone and the web open
// each other's envelopes and read each other's link QR and recovery code (R7). Every failure names its case.

// MARK: - JSON shapes

private struct EnvelopeVector: Decodable {
    let name: String
    let keyHex: String
    let nonceHex: String
    let aad: String
    let plaintext: String
    let envelopeHex: String
}

private struct TamperedVector: Decodable {
    let name: String
    let keyHex: String
    let aad: String
    let envelopeHex: String
    let expectError: String
}

private struct RecoveryVector: Decodable {
    let name: String
    let keyHex: String
    let code: String
}

private struct RecoveryAliasVector: Decodable {
    let name: String
    let input: String
    let keyHex: String
}

private struct BadRecoveryVector: Decodable {
    let name: String
    let code: String
}

private struct LinkVector: Decodable {
    let name: String
    let classId: String
    let keyHex: String
    let payload: String
}

private struct BadLinkVector: Decodable {
    let name: String
    let text: String
}

private struct CryptoVectors: Decodable {
    let envelopes: [EnvelopeVector]
    let tampered: [TamperedVector]
    let recovery: [RecoveryVector]
    let recoveryAliases: [RecoveryAliasVector]
    let badRecovery: [BadRecoveryVector]
    let link: [LinkVector]
    let badLink: [BadLinkVector]
}

// MARK: - Helpers

/// The class of the vectors: the roster is bound to it, and the notes to it, a ticket and a seat.
private let vectorClassId = "q7Hc2LmX9vRt4KpN8sWd"
private let rosterVectorName = "lista con nombres no ASCII"

private func cryptoVectors() throws -> CryptoVectors {
    try decodeVectors("crypto")
}

private struct MalformedHex: Error {}

/// The bytes of a lowercase hex string, as the vectors write them.
private func dataFromHex(_ hex: String) throws -> Data {
    let digits = Array(hex.utf8)
    guard digits.count.isMultiple(of: 2) else { throw MalformedHex() }
    var out = Data(capacity: digits.count / 2)
    for at in stride(from: 0, to: digits.count, by: 2) {
        guard let high = nibble(digits[at]), let low = nibble(digits[at + 1]) else { throw MalformedHex() }
        out.append(high << 4 | low)
    }
    return out
}

private func nibble(_ digit: UInt8) -> UInt8? {
    switch digit {
    case UInt8(ascii: "0")...UInt8(ascii: "9"): digit - UInt8(ascii: "0")
    case UInt8(ascii: "a")...UInt8(ascii: "f"): digit - UInt8(ascii: "a") + 10
    default: nil
    }
}

private func hexString(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
}

/// Runs one case: an error it throws is recorded with the case's name, and the next case still runs.
private func check(_ name: String, _ body: () throws -> Void) {
    do {
        try body()
    } catch {
        Issue.record(error, "\(name)")
    }
}

/// Seat and name, scalar by scalar: the synthesized `==` on `Roster` accepts canonical equivalence.
private func rosterSummary(_ roster: Roster) -> [String] {
    roster.names.sorted { $0.key < $1.key }.map { "\($0.key)=\(escapedScalars($0.value))" }
}

/// An envelope around arbitrary bytes, sealed with CryptoKit directly: `seal` only takes a `String`.
private func rawEnvelope(key: Data, plaintext: Data, aad: String) throws -> Data {
    let box = try AES.GCM.seal(plaintext, using: SymmetricKey(data: key), authenticating: Data(aad.utf8))
    return Data([envelopeVersion]) + (try #require(box.combined))
}

/// 54 Crockford symbols in 9 groups of 6.
private func hasRecoveryShape(_ code: String) -> Bool {
    let alphabet = Set("0123456789ABCDEFGHJKMNPQRSTVWXYZ".unicodeScalars)
    let groups = code.unicodeScalars.split(separator: "-", omittingEmptySubsequences: false)
    return groups.count == 9 && groups.allSatisfy { $0.count == 6 && $0.allSatisfy(alphabet.contains) }
}

// MARK: - Tests

@Suite struct CryptoVectorTests {
    // MARK: Vector sections

    @Test func envelopesMatchVectors() throws {
        let cases = try cryptoVectors().envelopes
        #expect(cases.count >= 3)
        for v in cases {
            check(v.name) {
                let key = try dataFromHex(v.keyHex)
                let sealed = try seal(key: key, plaintext: v.plaintext, aad: v.aad, nonce: dataFromHex(v.nonceHex))
                #expect(hexString(sealed) == v.envelopeHex, "\(v.name)")
                let opened = try open(key: key, envelope: dataFromHex(v.envelopeHex), aad: v.aad)
                #expect(escapedScalars(opened) == escapedScalars(v.plaintext), "\(v.name)")
            }
        }
    }

    @Test func tamperedEnvelopesFail() throws {
        let cases = try cryptoVectors().tampered
        #expect(cases.count >= 10)
        for v in cases {
            check(v.name) {
                guard let expected = EnvelopeError(rawValue: v.expectError) else {
                    Issue.record("\(v.name): unknown error \(v.expectError)")
                    return
                }
                let key = try dataFromHex(v.keyHex)
                let envelope = try dataFromHex(v.envelopeHex)
                #expect(throws: expected, "\(v.name)") { try open(key: key, envelope: envelope, aad: v.aad) }
            }
        }
    }

    @Test func recoveryCodesMatchVectors() throws {
        let cases = try cryptoVectors().recovery
        #expect(cases.count >= 5)
        for v in cases {
            check(v.name) {
                let code = try encodeRecoveryCode(dataFromHex(v.keyHex))
                #expect(code == v.code, "\(v.name)")
                #expect(decodeRecoveryCode(v.code).map(hexString) == v.keyHex, "\(v.name)")
            }
        }
    }

    @Test func recoveryAliasesDecode() throws {
        let cases = try cryptoVectors().recoveryAliases
        #expect(cases.count >= 5)
        for v in cases {
            #expect(decodeRecoveryCode(v.input).map(hexString) == v.keyHex, "\(v.name)")
        }
    }

    @Test func badRecoveryCodesGiveNil() throws {
        let cases = try cryptoVectors().badRecovery
        #expect(cases.count >= 11)
        for v in cases {
            #expect(decodeRecoveryCode(v.code) == nil, "\(v.name)")
        }
    }

    @Test func linkPayloadsMatchVectors() throws {
        let cases = try cryptoVectors().link
        #expect(cases.count >= 4)
        for v in cases {
            check(v.name) {
                let payload = try encodeLinkPayload(classId: v.classId, key: dataFromHex(v.keyHex))
                #expect(payload == v.payload, "\(v.name)")
                let link = decodeLinkPayload(v.payload)
                #expect(escapedScalars(link?.classId) == escapedScalars(v.classId), "\(v.name)")
                #expect(link.map { hexString($0.key) } == v.keyHex, "\(v.name)")
            }
        }
    }

    @Test func badLinkPayloadsGiveNil() throws {
        let cases = try cryptoVectors().badLink
        #expect(cases.count >= 16)
        for v in cases {
            #expect(decodeLinkPayload(v.text) == nil, "\(v.name)")
        }
    }

    // MARK: Roster and associated data

    @Test func sealRosterIsByteExact() throws {
        let v = try #require(try cryptoVectors().envelopes.first(where: { $0.name == rosterVectorName }))
        // Keys 1, 2, 10: numeric order puts 10 last, where text order would put it second.
        let roster = Roster(names: [
            1: "Sof\u{ED}a G\u{F3}mez", 2: "\u{D1}and\u{FA} Ben\u{ED}tez", 10: "Juan P\u{E9}rez",
        ])
        let key = try dataFromHex(v.keyHex)
        #expect(escapedScalars(try rosterJson(roster)) == escapedScalars(v.plaintext))
        let envelope = try sealRoster(key: key, classId: vectorClassId, roster: roster, nonce: dataFromHex(v.nonceHex))
        #expect(hexString(envelope) == v.envelopeHex)
        let opened = try openRoster(key: key, classId: vectorClassId, envelope: dataFromHex(v.envelopeHex))
        #expect(rosterSummary(opened) == rosterSummary(roster))
    }

    @Test func noteAadRejectsNonPositiveSeat() throws {
        for seat in [0, -1, Int.min] {
            #expect(throws: CryptoInputError.seatNotPositive, "seat \(seat)") {
                try noteAad(classId: "abc", ticketId: "TEST0001", seat: seat)
            }
        }
        #expect(try noteAad(classId: "abc", ticketId: "TEST0001", seat: 1) == "tiza:note:v1:abc:TEST0001:1")
    }

    @Test func vectorAadsComeFromTheBuilders() throws {
        let envelopes = try cryptoVectors().envelopes
        func aad(_ name: String) -> String? { envelopes.first(where: { $0.name == name })?.aad }
        #expect(rosterAad(classId: vectorClassId) == aad(rosterVectorName))
        #expect(try noteAad(classId: vectorClassId, ticketId: "K3F9X2A7", seat: 17) == aad("nota de un alumno"))
        #expect(
            try noteAad(classId: vectorClassId, ticketId: "K3F9X2A7", seat: 3)
                == aad("texto vac\u{ED}o: el sobre m\u{ED}nimo de 29 bytes"))
        #expect(rosterAad(classId: "abc") == "tiza:roster:v1:abc")
    }

    @Test func rosterJsonEscapesLikeJsonStringify() throws {
        // The expected text comes from Node: JSON.stringify of every key and name, keys in numeric order.
        let name = "\"Ana\" \\ a/b \u{8}\u{C}\n\r\t\r\n\u{0}\u{1}\u{1F}\u{7F} \u{E9} \u{1F600} \u{2028}\u{FEFF}"
        let roster = Roster(names: [3: name, 1: "Bo", 10: "Cy"])
        let expected =
            #"{"names":{"1":"Bo","3":"\"Ana\" \\ a/b \b\f\n\r\t\r\n\u0000\u0001\u001f"#
            + "\u{7F} \u{E9} \u{1F600} \u{2028}\u{FEFF}" + #"","10":"Cy"}}"#
        #expect(escapedScalars(try rosterJson(roster)) == escapedScalars(expected))
        #expect(try rosterJson(Roster(names: [:])) == #"{"names":{}}"#)
        #expect(throws: CryptoInputError.rosterSeat(0)) { try rosterJson(Roster(names: [0: "Ana"])) }
        #expect(throws: CryptoInputError.rosterSeat(-3)) {
            try rosterJson(Roster(names: [-3: "Ana", 1: "Bo", -1: "Cy"]))
        }
        #expect(throws: CryptoInputError.rosterSeat(0)) {
            try sealRoster(key: generateClassKey(), classId: vectorClassId, roster: Roster(names: [0: "Ana"]))
        }
    }

    @Test func rosterRoundTrip() throws {
        let key = generateClassKey()
        let roster = Roster(names: [1: "Ana", 2: "\u{D1}and\u{FA}", 30: "e\u{301}"])
        let envelope = try sealRoster(key: key, classId: vectorClassId, roster: roster)
        let opened = try openRoster(key: key, classId: vectorClassId, envelope: envelope)
        #expect(rosterSummary(opened) == rosterSummary(roster))

        let empty = try sealRoster(key: key, classId: vectorClassId, roster: Roster(names: [:]))
        #expect(try open(key: key, envelope: empty, aad: rosterAad(classId: vectorClassId)) == #"{"names":{}}"#)
        #expect(try openRoster(key: key, classId: vectorClassId, envelope: empty) == Roster(names: [:]))

        #expect(throws: EnvelopeError.authFailed) { try openRoster(key: key, classId: "otroCurso", envelope: envelope) }
    }

    @Test func openRosterRejectsWhatIsNotARoster() throws {
        let key = generateClassKey()
        let aad = rosterAad(classId: vectorClassId)
        // A field next to `names` is ignored, as in the reference.
        let extra = try seal(key: key, plaintext: #"{"names":{"1":"Ana"},"v":2}"#, aad: aad)
        #expect(rosterSummary(try openRoster(key: key, classId: vectorClassId, envelope: extra)) == ["1=\"Ana\""])

        let notRosters = [
            "[]", "null", "{}", #"{"names":null}"#, #"{"names":[]}"#, #"{"names":{"1":2}}"#, #"{"names":"#,
            // Keys rosterJson never writes: a seat is 1, 2, … without leading zeros, and it fits an Int.
            #"{"names":{"07":"Ana"}}"#, #"{"names":{"0":"Ana"}}"#, #"{"names":{"-1":"Ana"}}"#,
            #"{"names":{"+1":"Ana"}}"#, #"{"names":{"a":"Ana"}}"#, #"{"names":{"":"Ana"}}"#,
            #"{"names":{"99999999999999999999":"Ana"}}"#,
        ]
        for text in notRosters {
            let envelope = try seal(key: key, plaintext: text, aad: aad)
            #expect(throws: CryptoInputError.notARoster, "\(text)") {
                try openRoster(key: key, classId: vectorClassId, envelope: envelope)
            }
        }
    }

    // MARK: Envelope

    @Test func sealDrawsAFreshNonceAndKeepsTheTextAsIs() throws {
        let key = generateClassKey()
        #expect(key.count == 32)
        #expect(key != generateClassKey())

        let a = try seal(key: key, plaintext: "hola", aad: "tiza:test")
        let b = try seal(key: key, plaintext: "hola", aad: "tiza:test")
        #expect(a.count == 1 + 12 + 4 + 16)
        #expect(a.first == envelopeVersion)
        #expect(a.prefix(13) != b.prefix(13))
        #expect(try open(key: key, envelope: a, aad: "tiza:test") == "hola")
        #expect(try open(key: key, envelope: b, aad: "tiza:test") == "hola")

        // A leading byte order mark survives the round trip.
        let bom = "\u{FEFF}hola"
        let opened = try open(key: key, envelope: seal(key: key, plaintext: bom, aad: "tiza:test"), aad: "tiza:test")
        #expect(escapedScalars(opened) == escapedScalars(bom))

        // Slices of a larger buffer, whose indices do not start at 0.
        let keySlice = (Data([0xAA]) + key).dropFirst()
        let envelopeSlice = (Data([0xAA]) + a).dropFirst()
        #expect(try open(key: keySlice, envelope: envelopeSlice, aad: "tiza:test") == "hola")
        // The version is the slice's first byte, not byte 0 of the buffer underneath.
        let shifted = (Data([envelopeVersion, 0x02]) + a.dropFirst()).dropFirst()
        #expect(throws: EnvelopeError.badVersion) { try open(key: key, envelope: shifted, aad: "tiza:test") }
    }

    @Test func openRejectsTextThatIsNotUtf8() throws {
        let key = generateClassKey()
        let aad = "tiza:test"
        // A stray byte, an overlong '/', an encoded surrogate, a cut sequence, past U+10FFFF, a lone continuation byte.
        let invalid: [[UInt8]] = [
            [0xFF], [0xC0, 0xAF], [0xED, 0xA0, 0x80], [0xE2, 0x82], [0xF4, 0x90, 0x80, 0x80], [0x68, 0x80],
        ]
        for bytes in invalid {
            let envelope = try rawEnvelope(key: key, plaintext: Data(bytes), aad: aad)
            #expect(throws: CryptoInputError.notUtf8, "\(bytes)") { try open(key: key, envelope: envelope, aad: aad) }
        }
        // Valid UTF-8 that only looks odd.
        for bytes: [UInt8] in [[0xEF, 0xBF, 0xBD], [0xF4, 0x8F, 0xBF, 0xBF], [0xEF, 0xBB, 0xBF]] {
            let envelope = try rawEnvelope(key: key, plaintext: Data(bytes), aad: aad)
            #expect(Array(try open(key: key, envelope: envelope, aad: aad).utf8) == bytes, "\(bytes)")
        }
    }

    @Test func inputLengthsAreChecked() throws {
        let key = generateClassKey()
        let envelope = try seal(key: key, plaintext: "x", aad: "tiza:test")
        #expect(throws: CryptoInputError.keyLength(16)) {
            try seal(key: Data(count: 16), plaintext: "x", aad: "tiza:test")
        }
        for count in [0, 11, 13] {
            #expect(throws: CryptoInputError.nonceLength(count)) {
                try seal(key: key, plaintext: "x", aad: "tiza:test", nonce: Data(count: count))
            }
        }
        // As in the reference: the nonce before the key in seal; length and version before the key in open.
        #expect(throws: CryptoInputError.nonceLength(11)) {
            try seal(key: Data(count: 16), plaintext: "x", aad: "tiza:test", nonce: Data(count: 11))
        }
        #expect(throws: CryptoInputError.keyLength(16)) {
            try open(key: Data(count: 16), envelope: envelope, aad: "tiza:test")
        }
        #expect(throws: EnvelopeError.tooShort) {
            try open(key: Data(count: 16), envelope: Data([1]), aad: "tiza:test")
        }
        #expect(throws: EnvelopeError.badVersion) {
            try open(key: Data(count: 16), envelope: Data([2]) + envelope.dropFirst(), aad: "tiza:test")
        }
        #expect(throws: CryptoInputError.keyLength(31)) { try encodeRecoveryCode(Data(count: 31)) }
        #expect(throws: CryptoInputError.keyLength(33)) { try encodeLinkPayload(classId: "abc", key: Data(count: 33)) }
    }

    // MARK: Link payload and recovery code

    @Test func encodeLinkPayloadRejectsAClassIdOutOfFormat() throws {
        let key = generateClassKey()
        for classId in ["", "a-b", "clas\u{E9}7", "abc\n", String(repeating: "a", count: 65)] {
            #expect(throws: CryptoInputError.classIdFormat, "\(escapedScalars(classId))") {
                try encodeLinkPayload(classId: classId, key: key)
            }
        }
        let longest = String(repeating: "a", count: 64)
        #expect(try decodeLinkPayload(encodeLinkPayload(classId: longest, key: key))?.classId == longest)
    }

    @Test func randomKeysRoundTrip() throws {
        for _ in 0..<100 {
            let key = generateClassKey()

            let payload = try encodeLinkPayload(classId: vectorClassId, key: key)
            #expect(payload.hasPrefix("TIZAKEY1:\(vectorClassId):") && payload.utf8.count == 9 + 20 + 1 + 43)
            let link = decodeLinkPayload(payload)
            #expect(link?.classId == vectorClassId)
            #expect(link?.key == key)

            let code = try encodeRecoveryCode(key)
            #expect(hasRecoveryShape(code))
            #expect(decodeRecoveryCode(code) == key)
            #expect(decodeRecoveryCode(code.lowercased()) == key)
            let aliased = String(
                code.enumerated().map { at, symbol in
                    symbol == "0" ? "O" : symbol == "1" ? (at.isMultiple(of: 2) ? "L" : "I") : symbol
                })
            #expect(decodeRecoveryCode(aliased) == key)

            let otherLast: Character = code.last == "Z" ? "Y" : "Z"
            #expect(decodeRecoveryCode(String(code.dropLast()) + String(otherLast)) == nil)
            #expect(decodeRecoveryCode("U" + code.dropFirst()) == nil)
            #expect(decodeRecoveryCode(String(code.dropLast())) == nil)
            #expect(decodeRecoveryCode(code + "0") == nil)
        }
    }
}
