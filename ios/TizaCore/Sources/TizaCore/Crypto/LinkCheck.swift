import Foundation

// The checks before the phone keeps a class key (plan task 11), as `adopt` and `keyOpensRoster` of
// web/src/app/pages/LinkDevice.tsx and web/src/app/classes/roster.ts: a key is kept only for a class of the account,
// and only if it opens that class's roster. A class without a roster (`roster` null: an old or a demo class) has
// nothing to check a key against, so it accepts any well-formed key.

/// Why a link code or a recovery code was not accepted, with codes that can be logged: none carries the key.
public enum LinkProblem: String, Error, Sendable {
    /// A QR that is not a link code (it may be a slip), or a recovery code that does not decode.
    case notALinkCode = "not_a_link_code"
    /// A link code of a class that is not in the signed-in account.
    case classNotInAccount = "class_not_in_account"
    /// A key that does not open the class's roster.
    case keyDoesNotOpenRoster = "key_does_not_open_roster"
}

/// Whether `key` opens the roster of `classDoc`, bound to `classId`; true for a class without a roster.
public func keyOpensRoster(_ key: Data, classId: String, classDoc: ClassDoc) -> Bool {
    guard let envelope = classDoc.roster else { return key.count == keyBytes }
    return (try? openRoster(key: key, classId: classId, envelope: envelope)) != nil
}

/// The class and key of a scanned QR, checked against the account's classes, by id: `notALinkCode` unless the text is
/// a link code, `classNotInAccount` unless its class is one of `classes`, `keyDoesNotOpenRoster` unless its key opens
/// that class's roster.
public func checkLink(payload: String, classes: [String: ClassDoc]) -> Result<(classId: String, key: Data), LinkProblem> {
    guard let link = decodeLinkPayload(payload) else { return .failure(.notALinkCode) }
    guard let classDoc = classes[link.classId] else { return .failure(.classNotInAccount) }
    guard keyOpensRoster(link.key, classId: link.classId, classDoc: classDoc) else {
        return .failure(.keyDoesNotOpenRoster)
    }
    return .success(link)
}

/// The key of a typed recovery code for the class `classId`: `notALinkCode` if the code does not decode,
/// `keyDoesNotOpenRoster` unless the key opens that class's roster. As in the web, line breaks and tabs count as
/// spaces, so a code pasted over several lines also decodes.
public func checkRecoveryCode(_ code: String, classId: String, classDoc: ClassDoc) -> Result<Data, LinkProblem> {
    var spaced = String.UnicodeScalarView()
    for scalar in code.unicodeScalars {
        spaced.append(scalar == "\r" || scalar == "\n" || scalar == "\t" ? " " : scalar)
    }
    guard let key = decodeRecoveryCode(String(spaced)) else { return .failure(.notALinkCode) }
    guard keyOpensRoster(key, classId: classId, classDoc: classDoc) else { return .failure(.keyDoesNotOpenRoster) }
    return .success(key)
}
