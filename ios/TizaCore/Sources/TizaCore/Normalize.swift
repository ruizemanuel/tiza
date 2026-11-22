import Foundation

// Port de shared/src/answers/normalize.ts. Los vectores de shared/vectors/normalize.json son el contrato.
//
// Todo el texto se procesa como escalares Unicode, igual que el código de referencia: un `Character`
// de Swift agrupa escalares (un dígito con una marca combinante, `\r\n`) que TypeScript ve separados.

public enum AnswerType: String, Codable, Sendable {
    case integer, decimal, fraction, percent, choice, word
}

public enum Normalized: Equatable, Sendable {
    case blank
    case value(String)
    case invalid(String)
}

private typealias Scalars = [Unicode.Scalar]

extension Unicode.Scalar {
    /// El `\s` de JavaScript, que es también lo que recorta `trim()`. Incluye U+FEFF y no incluye
    /// U+0085, al revés que `Character.isWhitespace`.
    var isJSWhitespace: Bool {
        switch value {
        case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
            return true
        default:
            return false
        }
    }
}

private extension Unicode.Scalar {
    /// Caracteres de fracción admitidos: ¼ ½ ¾, U+2150–U+215E y U+2189.
    var isFractionChar: Bool {
        (0x00BC...0x00BE).contains(value) || (0x2150...0x215E).contains(value) || value == 0x2189
    }

    var isASCIIDigit: Bool { (0x30...0x39).contains(value) }
}

private let space: Unicode.Scalar = " "
private let slash: Unicode.Scalar = "/"
private let wrappers: Scalars = ["\"", "'", "`"]

private func string(_ scalars: some Sequence<Unicode.Scalar>) -> String {
    var view = String.UnicodeScalarView()
    view.append(contentsOf: scalars)
    return String(view)
}

private func trimmed(_ s: Scalars) -> Scalars {
    guard let first = s.firstIndex(where: { !$0.isJSWhitespace }),
        let last = s.lastIndex(where: { !$0.isJSWhitespace })
    else { return [] }
    return Array(s[first...last])
}

/// Cada tramo de espacios en blanco pasa a ser un espacio, y se recortan las puntas.
private func collapseSpaces(_ s: some Sequence<Unicode.Scalar>) -> Scalars {
    var out = Scalars()
    var pendingSpace = false
    for scalar in s {
        if scalar.isJSWhitespace {
            pendingSpace = true
            continue
        }
        if pendingSpace && !out.isEmpty { out.append(space) }
        pendingSpace = false
        out.append(scalar)
    }
    return out
}

/// Limpieza común. Su resultado es también el texto de un inválido.
private func cleanCommon(_ text: String) -> Scalars {
    let replaced = text.precomposedStringWithCompatibilityMapping.unicodeScalars.map { scalar -> Unicode.Scalar in
        switch scalar.value {
        case 0x2044, 0x2215: return slash  // barra de fracción, barra de división
        case 0x2212: return "-"  // signo menos
        default: return scalar
        }
    }
    var s = collapseSpaces(replaced)
    // Comillas o acentos graves envolventes, capa por capa y sin importar los espacios de afuera.
    while s.count >= 2, wrappers.contains(s[0]), s[s.count - 1] == s[0] {
        s = trimmed(Array(s[1..<(s.count - 1)]))
    }
    return s
}

private func withoutSpaces(_ s: Scalars) -> Scalars {
    s.filter { $0 != space }
}

/// `digits` son solo dígitos ASCII y no está vacío.
private func stripLeadingZeros(_ digits: ArraySlice<Unicode.Scalar>) -> String {
    var rest = digits
    while rest.count > 1, rest.first == "0" { rest = rest.dropFirst() }
    return string(rest)
}

/// Sin `+`, y sin `-` cuando la magnitud es cero.
private func withSign(_ sign: Unicode.Scalar?, _ magnitude: String) -> String {
    let nonZero = magnitude.unicodeScalars.contains { (0x31...0x39).contains($0.value) }
    return sign == "-" && nonZero ? "-" + magnitude : magnitude
}

/// Índice que sigue a un tramo de `range` dígitos ASCII que empieza en `start`; nil si el tramo tiene otro largo.
private func digitRun(_ s: Scalars, from start: Int, length range: ClosedRange<Int>) -> Int? {
    var end = start
    while end < s.count, s[end].isASCIIDigit { end += 1 }
    return range.contains(end - start) ? end : nil
}

private func leadingSign(_ s: Scalars) -> Unicode.Scalar? {
    guard let first = s.first, first == "+" || first == "-" else { return nil }
    return first
}

/// `^([+-]?)([0-9]{1,9})$` sin los espacios.
private func canonicalInteger(_ cleaned: Scalars) -> String? {
    let s = withoutSpaces(cleaned)
    let sign = leadingSign(s)
    let start = sign == nil ? 0 : 1
    guard let end = digitRun(s, from: start, length: 1...9), end == s.count else { return nil }
    return withSign(sign, stripLeadingZeros(s[start..<end]))
}

/// `^([+-]?)([0-9]{1,9})(?:\.([0-9]{1,6}))?$` sin los espacios y con la coma como punto.
private func canonicalDecimal(_ cleaned: Scalars) -> String? {
    let s = withoutSpaces(cleaned).map { $0 == "," ? "." : $0 }
    let sign = leadingSign(s)
    let start = sign == nil ? 0 : 1
    guard let integerEnd = digitRun(s, from: start, length: 1...9) else { return nil }
    var magnitude = stripLeadingZeros(s[start..<integerEnd])
    if integerEnd < s.count {
        guard s[integerEnd] == ".", let end = digitRun(s, from: integerEnd + 1, length: 1...6), end == s.count
        else { return nil }
        var decimals = s[(integerEnd + 1)..<end]
        while decimals.last == "0" { decimals = decimals.dropLast() }
        if !decimals.isEmpty { magnitude += "." + string(decimals) }
    }
    return withSign(sign, magnitude)
}

/// Un entero de hasta 4 dígitos, o `^(?:([0-9]{1,4}) )?([0-9]{1,4})\/([0-9]{1,4})$`, sin espacios alrededor de la barra.
private func canonicalFraction(_ cleaned: Scalars) -> String? {
    var s = Scalars()
    var afterSlash = false
    for scalar in cleaned {
        if scalar == slash {
            while s.last == space { s.removeLast() }
            s.append(scalar)
            afterSlash = true
        } else if !(afterSlash && scalar == space) {
            s.append(scalar)
            afterSlash = false
        }
    }

    guard let firstEnd = digitRun(s, from: 0, length: 1...4) else { return nil }
    if firstEnd == s.count { return stripLeadingZeros(s[0..<firstEnd]) }

    var whole: String?
    var numerator = 0..<firstEnd
    if s[firstEnd] == space {
        guard let end = digitRun(s, from: firstEnd + 1, length: 1...4) else { return nil }
        whole = stripLeadingZeros(s[0..<firstEnd])
        numerator = (firstEnd + 1)..<end
    }
    guard numerator.upperBound < s.count, s[numerator.upperBound] == slash,
        let end = digitRun(s, from: numerator.upperBound + 1, length: 1...4), end == s.count
    else { return nil }
    let denominator = stripLeadingZeros(s[(numerator.upperBound + 1)..<end])
    if denominator == "0" { return nil }
    let proper = stripLeadingZeros(s[numerator]) + "/" + denominator
    return whole.map { $0 + " " + proper } ?? proper
}

private func canonicalPercent(_ cleaned: Scalars) -> String? {
    var s = withoutSpaces(cleaned)
    if s.last == "%" { s.removeLast() }
    return canonicalDecimal(s)
}

/// Una letra de la A a la D, en mayúscula o minúscula, con un `.` o `)` final opcional.
private func canonicalChoice(_ cleaned: Scalars) -> String? {
    var s = withoutSpaces(cleaned)
    if s.last == "." || s.last == ")" { s.removeLast() }
    guard s.count == 1 else { return nil }
    switch s[0].value {
    case 0x41...0x44: return String(s[0])
    case 0x61...0x64: return String(Unicode.Scalar(s[0].value - 0x20)!)
    default: return nil
    }
}

/// Minúsculas sin tilde ni diéresis, con la ñ: `^[a-zñ]{1,24}$` y un punto final opcional.
private func canonicalWord(_ cleaned: Scalars) -> String? {
    var s = cleaned
    if s.last == "." { s.removeLast() }
    guard (1...24).contains(s.count) else { return nil }
    var word = Scalars()
    for scalar in s {
        switch scalar.value {
        case 0x61...0x7A, 0xF1: word.append(scalar)  // a-z, ñ
        case 0x41...0x5A: word.append(Unicode.Scalar(scalar.value + 0x20)!)  // A-Z
        case 0xD1: word.append("\u{F1}")  // Ñ
        case 0xC1, 0xE1: word.append("a")
        case 0xC9, 0xE9: word.append("e")
        case 0xCD, 0xED: word.append("i")
        case 0xD3, 0xF3: word.append("o")
        case 0xDA, 0xFA, 0xDC, 0xFC: word.append("u")
        default: return nil
        }
    }
    return string(word)
}

public func normalizeAnswer(_ type: AnswerType, _ raw: String?) -> Normalized {
    let original = Array((raw ?? "").unicodeScalars)
    // Cualquier otro carácter `No` (superíndices, subíndices, dígitos en círculo, U+215F) invalida la
    // respuesta: NFKC lo fundiría con los dígitos vecinos (7² → 72).
    if original.contains(where: { $0.properties.generalCategory == .otherNumber && !$0.isFractionChar }) {
        return .invalid(string(collapseSpaces(original)))
    }
    // Solo en fracciones: un espacio entre un dígito y un carácter de fracción que se tocan, de
    // cualquier lado y antes de NFKC. 1½ queda 1 1/2 (nunca 11/2) y ½3 queda 1/2 3 (nunca 1/23).
    var spaced = Scalars()
    for (index, scalar) in original.enumerated() {
        spaced.append(scalar)
        guard type == .fraction, index + 1 < original.count else { continue }
        let next = original[index + 1]
        let isDigit = scalar.properties.generalCategory == .decimalNumber
        let nextIsDigit = next.properties.generalCategory == .decimalNumber
        if (isDigit && next.isFractionChar) || (scalar.isFractionChar && nextIsDigit) { spaced.append(space) }
    }

    let cleaned = cleanCommon(string(spaced))
    if cleaned.isEmpty { return .blank }
    let canonical: String?
    switch type {
    case .integer: canonical = canonicalInteger(cleaned)
    case .decimal: canonical = canonicalDecimal(cleaned)
    case .fraction: canonical = canonicalFraction(cleaned)
    case .percent: canonical = canonicalPercent(cleaned)
    case .choice: canonical = canonicalChoice(cleaned)
    case .word: canonical = canonicalWord(cleaned)
    }
    return canonical.map(Normalized.value) ?? .invalid(string(cleaned))
}

/// true solo si ambos son blank, o ambos value con el mismo canónico. Un invalid nunca coincide.
public func sameReading(_ a: Normalized, _ b: Normalized) -> Bool {
    switch (a, b) {
    case (.blank, .blank): return true
    case (.value(let x), .value(let y)): return x == y
    default: return false
    }
}
