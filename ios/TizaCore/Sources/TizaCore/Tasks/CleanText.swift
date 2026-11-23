import Foundation

// Port of parseCleanText and withoutSignOff in shared/src/tasks/registry.ts: a text for a family carries no marker
// copied from the instructions, and a letter sign-off at its end is taken off. The `outputs` cases of registry.json
// are the contract. Indices and comparisons are UTF-16 code units, as in JavaScript.

/// JavaScript's `trim()`.
func jsTrimmed(_ s: String) -> String {
    let scalars = s.unicodeScalars
    guard let first = scalars.firstIndex(where: { !$0.isJSWhitespace }),
        let last = scalars.lastIndex(where: { !$0.isJSWhitespace })
    else { return "" }
    return String(scalars[first...last])
}

/// JavaScript's `trimEnd()`.
private func jsTrimmedEnd(_ s: String) -> String {
    let scalars = s.unicodeScalars
    guard let last = scalars.lastIndex(where: { !$0.isJSWhitespace }) else { return "" }
    return String(scalars[...last])
}

/// JavaScript's `\s`, as an ICU set.
private let jsSpace = "[\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]"

/// The closing of a letter at the start of a line, in English or in Spanish: "Sincerely", "Atentamente"…
private let closing = try! NSRegularExpression(
    pattern: "^(?:sincerely(?: yours)?|yours (?:sincerely|truly)|best(?: regards| wishes)?|kind regards"
        + "|warm(?:est)? regards|regards|warmly|warm wishes|atentamente|cordialmente|un (?:cordial |afectuoso )?saludo"
        + "|saludos(?: cordiales)?|cari[ñn]os|con cari[ñn]o)(?![\\p{L}])",
    options: [.caseInsensitive])

/// A proper name of up to four words, each with a capital: "Ms. Lopez", "Sra. López". Case sensitive.
private let properName = try! NSRegularExpression(
    pattern: "^\\p{Lu}[\\p{L}.'’\\-]*(?:\(jsSpace)+\\p{Lu}[\\p{L}.'’\\-]*){0,3}\\z")

/// The end of a sentence and the spaces after it.
private let sentenceEnd = try! NSRegularExpression(pattern: "[.!?…]\(jsSpace)+")

private func matches(_ regex: NSRegularExpression, _ s: String) -> Bool {
    regex.firstMatch(in: s, range: NSRange(location: 0, length: s.utf16.count)) != nil
}

/// `/^[,.!]?$/`.
private func isBarePunctuation(_ s: String) -> Bool {
    let units = Array(s.utf16)
    return units.isEmpty || (units.count == 1 && [0x2C, 0x2E, 0x21].contains(units[0]))
}

/// `/^\[[^\]\n]*\]$/`: a line that is only a blank between brackets, as "[Teacher's Name]".
private func isPlaceholderLine(_ s: String) -> Bool {
    let units = Array(s.utf16)
    guard units.count >= 2, units.first == 0x5B, units.last == 0x5D else { return false }
    return !units[1..<(units.count - 1)].contains { $0 == 0x5D || $0 == 0x0A }
}

/// What follows the closing that `line` starts with, trimmed; nil if it starts with none.
private func afterClosing(_ line: String) -> String? {
    guard let head = closing.firstMatch(in: line, range: NSRange(location: 0, length: line.utf16.count)) else {
        return nil
    }
    return jsTrimmed((line as NSString).substring(from: head.range.length))
}

/// Whether `line` is only the closing, with no name and no blank: "Best,", "Saludos".
private func bareClosing(_ line: String) -> Bool {
    afterClosing(line).map(isBarePunctuation) ?? false
}

/// Whether `line` is a whole sign-off: the closing alone ("Sincerely,", "Saludos cordiales."), with a blank
/// ("Sincerely, [Teacher's Name]", "Regards [Teacher]") or with a comma and a name ("Best, Ms. Lopez"). "Saludos a la
/// familia." is not one.
private func isSignOff(_ line: String) -> Bool {
    guard let rest = afterClosing(line) else { return false }
    if isBarePunctuation(rest) { return true }
    // `rest.replace(/^[,.!]?\s*/, '')`
    var blank = rest.unicodeScalars[...]
    if let first = blank.first, ",.!".unicodeScalars.contains(first) { blank = blank.dropFirst() }
    while let first = blank.first, first.isJSWhitespace { blank = blank.dropFirst() }
    if isPlaceholderLine(String(blank)) { return true }
    return rest.unicodeScalars.first == "," && matches(properName, jsTrimmed(String(rest.unicodeScalars.dropFirst())))
}

/// The text without the letter sign-off it ends with, if it has one: the last lines that are only a blank
/// ("[Teacher's Name]", "[School Name]"), and then a sign-off line (`isSignOff`), or a bare closing followed by a line
/// with a name ("Best," and "Ms. Lopez"), or a sign-off after the last sentence ("Keep it up! Sincerely, [Teacher's
/// Name]"). The rest stays as it is; a text with no sign-off comes back unchanged, untrimmed.
func withoutSignOff(_ text: String) -> String {
    let trimmed = jsTrimmedEnd(text)
    // `split('\n')`: by the scalar, so "\r\n" splits too.
    var lines = trimmed.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false).map { String($0) }
    var end = lines.count
    func at(_ i: Int) -> String { jsTrimmed(lines[i]) }
    func skipBlank() {
        while end > 0 && at(end - 1).isEmpty { end -= 1 }
    }
    while end > 0 && isPlaceholderLine(at(end - 1)) {
        end -= 1
        skipBlank()
    }
    if end > 0 && isSignOff(at(end - 1)) {
        end -= 1
    } else if end > 1 && matches(properName, at(end - 1)) && bareClosing(at(end - 2)) {
        end -= 2
    } else if end > 0 {
        // A sign-off stuck to the last sentence: what follows the end of a sentence is a whole sign-off.
        let last = lines[end - 1] as NSString
        for boundary in sentenceEnd.matches(in: lines[end - 1], range: NSRange(location: 0, length: last.length)) {
            let cut = boundary.range.location + boundary.range.length
            if isSignOff(jsTrimmed(last.substring(from: cut))) {
                lines[end - 1] = last.substring(to: boundary.range.location + 1)
                break
            }
        }
    }
    skipBlank()
    if end == lines.count && codeUnitEqual(lines.joined(separator: "\n"), trimmed) { return text }
    return jsTrimmedEnd(lines[0..<end].joined(separator: "\n"))
}

/// `/\[[^\]]*\]/`: a stretch between brackets somewhere in the text.
private func hasBracketed(_ s: String) -> Bool {
    guard let open = s.utf16.firstIndex(of: 0x5B) else { return false }
    return s.utf16[open...].contains(0x5D)
}

/// `text.match(/\{[^}]*\}/g)`: every stretch between braces, in order.
private func bracedMarkers(_ s: String) -> [String] {
    let units = Array(s.utf16)
    var markers: [String] = []
    var i = 0
    while let open = units[i...].firstIndex(of: 0x7B) {
        guard let close = units[(open + 1)...].firstIndex(of: 0x7D) else { break }
        markers.append(String(decoding: units[open...close], as: UTF16.self))
        i = close + 1
    }
    return markers
}

/// The rule of `parseCleanText` a text breaks, named for the log (it never carries the text): no string `text`, only a
/// sign-off, a stretch between brackets, or a stretch between braces that is not allowed.
enum CleanTextRule: String, Error {
    case noText = "no_text", onlySignOff = "only_sign_off", bracketed, bracedMarker = "braced_marker"
}

/// A text for a family, with no marker: a stretch between brackets, or between braces other than those in `allowed`
/// (`{name}` in a template), is an instruction or a blank that the model copied, and the output is bad (the runner:
/// `bad_json`). The letter sign-off at the end is taken off first (`withoutSignOff`), with its signature or its blank:
/// a bracket anywhere else is still a bad output, and so is a text that was only the sign-off.
func parseCleanText(_ json: [String: JSONValue], allowed: [String]) -> TextOutput? {
    try? cleanText(json, allowed: allowed).get()
}

/// The name of the rule `parseCleanText` refuses the text by; nil if it takes it.
func cleanTextRejection(_ json: [String: JSONValue], allowed: [String]) -> String? {
    guard case .failure(let rule) = cleanText(json, allowed: allowed) else { return nil }
    return rule.rawValue
}

private func cleanText(_ json: [String: JSONValue], allowed: [String]) -> Result<TextOutput, CleanTextRule> {
    guard let original = json["text"]?.stringValue else { return .failure(.noText) }
    let text = withoutSignOff(original)
    if !codeUnitEqual(text, original) && jsTrimmed(text).isEmpty { return .failure(.onlySignOff) }
    if hasBracketed(text) { return .failure(.bracketed) }
    guard bracedMarkers(text).allSatisfy({ codeUnitContains(allowed, $0) }) else { return .failure(.bracedMarker) }
    return .success(TextOutput(text: text))
}
