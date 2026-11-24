import Foundation
import Testing
@testable import TizaCore

// The checks before a key is saved on the phone (plan task 11): a link QR is accepted only for a class of the account
// whose roster it opens, and a recovery code only if it opens the roster of the open class. A class without a roster
// accepts any well-formed key. The keys, codes, payloads and the roster come from crypto.json, so they are the web's.

// MARK: - Vectors

private struct LinkCheckVectors: Decodable {
    struct Envelope: Decodable {
        let name: String
        let keyHex: String
        let envelopeHex: String
    }

    struct Tampered: Decodable {
        let name: String
        let keyHex: String
    }

    struct Recovery: Decodable {
        let name: String
        let keyHex: String
        let code: String
    }

    struct Link: Decodable {
        let name: String
        let classId: String
        let keyHex: String
        let payload: String
    }

    struct BadLink: Decodable {
        let name: String
        let text: String
    }

    let envelopes: [Envelope]
    let tampered: [Tampered]
    let recovery: [Recovery]
    let link: [Link]
    let badLink: [BadLink]
}

private struct SlipQrVector: Decodable {
    let text: String
}

/// The class of the vectors, whose roster is sealed with key A.
private let classA = "q7Hc2LmX9vRt4KpN8sWd"
/// Another class id of the vectors (the associated data of "associated data from another class").
private let classB = "Zp3Rk8Wq1Nf6Yt0Lb5Dx"

/// What the tests take from crypto.json: key A and the roster it opens, key B ("another key"), the recovery code of
/// each key, and the link payloads.
private struct Fixture {
    let keyA: Data
    let keyB: Data
    let roster: Data
    let codeA: String
    let codeB: String
    let links: [LinkCheckVectors.Link]
    let badLinks: [LinkCheckVectors.BadLink]

    init() throws {
        let v: LinkCheckVectors = try decodeVectors("crypto")
        let sealed = try #require(v.envelopes.first { $0.name == "roster with non-ASCII names" })
        let other = try #require(v.tampered.first { $0.name == "another key" })
        #expect(sealed.keyHex != other.keyHex)
        keyA = try dataFromHex(sealed.keyHex)
        roster = try dataFromHex(sealed.envelopeHex)
        keyB = try dataFromHex(other.keyHex)
        codeA = try #require(v.recovery.first { $0.keyHex == sealed.keyHex }).code
        codeB = try #require(v.recovery.first { $0.keyHex == other.keyHex }).code
        links = v.link
        badLinks = v.badLink
    }

    /// The payload of the vectors for class A with key A.
    func linkA() throws -> String {
        try #require(links.first { $0.classId == classA && $0.keyHex == hexString(keyA) }).payload
    }
}

private func classDoc(roster: Data?) -> ClassDoc {
    ClassDoc(name: "5.º B", grade: "5", language: .es, seatCount: 28, roster: roster, createdAt: 1, demo: false)
}

/// The key a check accepted, or the problem as text: a failure names what came back.
private func outcome(_ result: Result<(classId: String, key: Data), LinkProblem>) -> String {
    switch result {
    case .success(let link): "ok \(link.classId) \(hexString(link.key))"
    case .failure(let problem): problem.rawValue
    }
}

private func outcome(_ result: Result<Data, LinkProblem>) -> String {
    switch result {
    case .success(let key): "ok \(hexString(key))"
    case .failure(let problem): problem.rawValue
    }
}

// MARK: - Tests

@Suite struct LinkCheckTests {
    @Test func linkForAClassOfTheAccountIsAccepted() throws {
        let f = try Fixture()
        let classes = [classA: classDoc(roster: f.roster), classB: classDoc(roster: nil)]
        #expect(outcome(checkLink(payload: try f.linkA(), classes: classes)) == "ok \(classA) \(hexString(f.keyA))")
    }

    @Test func foreignClassIsRejected() throws {
        let f = try Fixture()
        let payload = try f.linkA()
        // A well-formed link of a class that is not in the account, even with a roster that its key would open.
        for classes in [[:], [classB: classDoc(roster: f.roster)], [classB: classDoc(roster: nil)]] {
            #expect(outcome(checkLink(payload: payload, classes: classes)) == "class_not_in_account", "\(classes.keys)")
        }
        // The class id is compared as is: a class whose id differs only in case is another class.
        let other = [classA.lowercased(): classDoc(roster: nil), classA.uppercased(): classDoc(roster: nil)]
        #expect(outcome(checkLink(payload: payload, classes: other)) == "class_not_in_account")
    }

    @Test func wrongKeyIsRejected() throws {
        let f = try Fixture()
        // Key B does not open the roster sealed with key A.
        let withRoster = [classA: classDoc(roster: f.roster)]
        let linkB = try encodeLinkPayload(classId: classA, key: f.keyB)
        #expect(outcome(checkLink(payload: linkB, classes: withRoster)) == "key_does_not_open_roster")
        // Key A opens that envelope only for class A: the roster is bound to its class.
        let movedRoster = [classB: classDoc(roster: f.roster)]
        let linkAForB = try encodeLinkPayload(classId: classB, key: f.keyA)
        #expect(outcome(checkLink(payload: linkAForB, classes: movedRoster)) == "key_does_not_open_roster")
        // Bytes that are not an envelope are not opened by any key.
        let broken = [classA: classDoc(roster: Data([1, 2, 3]))]
        #expect(outcome(checkLink(payload: try f.linkA(), classes: broken)) == "key_does_not_open_roster")
        // The same through a recovery code.
        #expect(outcome(checkRecoveryCode(f.codeB, classId: classA, classDoc: classDoc(roster: f.roster)))
            == "key_does_not_open_roster")
    }

    @Test func classWithoutRosterAcceptsKey() throws {
        let f = try Fixture()
        #expect(f.links.count >= 4)
        // Every link of the vectors, each for its class, when that class has no roster to check the key against.
        for link in f.links {
            let classes = [link.classId: classDoc(roster: nil)]
            #expect(outcome(checkLink(payload: link.payload, classes: classes)) == "ok \(link.classId) \(link.keyHex)",
                "\(link.name)")
        }
        // Key B, which does not open class A's roster, is accepted once the class has no roster.
        let linkB = try encodeLinkPayload(classId: classA, key: f.keyB)
        #expect(outcome(checkLink(payload: linkB, classes: [classA: classDoc(roster: nil)]))
            == "ok \(classA) \(hexString(f.keyB))")
        for (code, key) in [(f.codeA, f.keyA), (f.codeB, f.keyB)] {
            #expect(outcome(checkRecoveryCode(code, classId: classA, classDoc: classDoc(roster: nil)))
                == "ok \(hexString(key))")
        }
    }

    @Test func slipQrIsNotALinkCode() throws {
        let f = try Fixture()
        let classes = [classA: classDoc(roster: f.roster), classB: classDoc(roster: nil)]
        // The QR codes of a slip, valid or not, and every text the link codec rejects.
        let slips: [SlipQrVector] = try decodeVectors("qr")
        #expect(slips.count >= 14)
        #expect(slips.contains { decodeQr($0.text) != nil })
        #expect(f.badLinks.count >= 16)
        for text in slips.map(\.text) + f.badLinks.map(\.text) {
            #expect(outcome(checkLink(payload: text, classes: classes)) == "not_a_link_code", "\(escapedScalars(text))")
        }
        // A recovery code is not a link code either, nor is a link code a recovery code.
        #expect(outcome(checkLink(payload: f.codeA, classes: classes)) == "not_a_link_code")
        #expect(outcome(checkRecoveryCode(try f.linkA(), classId: classA, classDoc: classDoc(roster: f.roster)))
            == "not_a_link_code")
    }

    @Test func recoveryCodeForOtherClassIsRejected() throws {
        let f = try Fixture()
        let doc = classDoc(roster: f.roster)
        // Code B is the recovery code of another class: it does not open this roster, and nothing is accepted.
        #expect(outcome(checkRecoveryCode(f.codeB, classId: classA, classDoc: doc)) == "key_does_not_open_roster")
        // Code A is this class's own, but not class B's, even when class B's document carries the same bytes.
        #expect(outcome(checkRecoveryCode(f.codeA, classId: classB, classDoc: doc)) == "key_does_not_open_roster")
        #expect(outcome(checkRecoveryCode(f.codeA, classId: classA, classDoc: doc)) == "ok \(hexString(f.keyA))")
    }

    @Test func recoveryCodeIsReadAsTheWebReadsIt() throws {
        let f = try Fixture()
        let doc = classDoc(roster: f.roster)
        let ok = "ok \(hexString(f.keyA))"
        // Lowercase, spaces instead of hyphens, and the groups split over lines or tabs, as when it is pasted.
        let groups = f.codeA.split(separator: "-").map(String.init)
        for code in [
            f.codeA.lowercased(), groups.joined(separator: " "), groups.joined(separator: "\n"),
            groups.joined(separator: "\r\n"), groups.joined(separator: "\t"), " \(f.codeA)\n",
        ] {
            #expect(outcome(checkRecoveryCode(code, classId: classA, classDoc: doc)) == ok, "\(escapedScalars(code))")
        }
        // A code that does not decode is not a code at all.
        for code in ["", "R6F8JB", String(f.codeA.dropLast()) + "Q", f.codeA + "-0", "\u{0131}" + f.codeA.dropFirst()] {
            #expect(outcome(checkRecoveryCode(code, classId: classA, classDoc: doc)) == "not_a_link_code",
                "\(escapedScalars(code))")
        }
    }

    @Test func problemsCarryTheirCodes() {
        #expect(LinkProblem.notALinkCode.rawValue == "not_a_link_code")
        #expect(LinkProblem.classNotInAccount.rawValue == "class_not_in_account")
        #expect(LinkProblem.keyDoesNotOpenRoster.rawValue == "key_does_not_open_roster")
    }
}
