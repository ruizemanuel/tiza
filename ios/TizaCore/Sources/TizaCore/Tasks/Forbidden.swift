import Foundation

// Port of forbiddenMatcher and forbiddenField in web/src/ai/runTask.ts: the rule of `forbiddenTexts` (spec §8), which
// keeps the names of the class out of every call that may reach the cloud. The `forbidden` cases of web.json are the
// contract.

/// A forbidden text shorter than this is not searched: almost any text would contain it.
private let minForbiddenScalars = 3

/// To compare without case, with the accents composed one way only.
private func fold(_ text: String) -> String {
    text.precomposedStringWithCanonicalMapping.lowercased()
}

/// The text as a whole word: no letter nor digit (of any script) stuck before or after it, so "Ana" does not match
/// inside "banana" nor "explanation". The text is a literal: a name can carry `(`, `.` or `*`.
private func wholeWord(_ needle: String) -> NSRegularExpression {
    // An escaped pattern always compiles.
    try! NSRegularExpression(
        pattern: "(?<![\\p{L}\\p{N}])" + NSRegularExpression.escapedPattern(for: needle) + "(?![\\p{L}\\p{N}])")
}

/// Whether a text contains one of the forbidden texts of 3 or more characters (code points, after trimming) as a whole
/// word, without telling case apart (in NFC). The runner applies it to every text of the input; whoever builds an
/// input uses it to leave out beforehand what the runner would refuse.
public func forbiddenMatcher(_ forbidden: [String]) -> (String) -> Bool {
    let patterns = forbidden
        .map { fold(jsTrimmed($0)) }
        .filter { $0.unicodeScalars.count >= minForbiddenScalars }
        .map(wholeWord)
    return { text in
        guard !patterns.isEmpty else { return false }
        let folded = fold(text)
        let range = NSRange(location: 0, length: folded.utf16.count)
        return patterns.contains { $0.firstMatch(in: folded, range: range) != nil }
    }
}

/// The path of the first text of the input that `forbiddenMatcher` matches (as `input.topic`), or nil. Only the texts
/// of the input are searched, which is what the teacher wrote: never the fixed text of the instructions, where a short
/// name shows up inside other words. Never returns the text that matched: it may be a student's name.
func forbiddenField(_ input: Any, _ forbidden: [String]) -> String? {
    textField(input, path: "input", hit: forbiddenMatcher(forbidden))
}

/// The reference walks the input object with `Object.entries`; here it is the stored properties in declaration order,
/// through `Mirror`. A text is a `String` or an enum with a `String` raw value: on the web a box type or a language is
/// a string of the input like any other. Optionals are looked through.
private func textField(_ value: Any, path: String, hit: (String) -> Bool) -> String? {
    if let text = value as? String { return hit(text) ? path : nil }
    if let raw = value as? any RawRepresentable, let text = raw.rawValue as? String { return hit(text) ? path : nil }
    let mirror = Mirror(reflecting: value)
    switch mirror.displayStyle {
    case .optional:
        return mirror.children.first.flatMap { textField($0.value, path: path, hit: hit) }
    case .collection, .set:
        for (i, child) in mirror.children.enumerated() {
            if let found = textField(child.value, path: "\(path)[\(i)]", hit: hit) { return found }
        }
        return nil
    default:
        for (i, child) in mirror.children.enumerated() {
            let key = child.label ?? String(i)
            if let found = textField(child.value, path: "\(path).\(key)", hit: hit) { return found }
        }
        return nil
    }
}
