// Port of `matchesKey` in shared/src/answers/normalize.ts and of `EquivalenceOptions` in shared/src/answers/types.ts.

public struct EquivalenceOptions: Sendable {
    public var acceptEquivalentFractions: Bool

    public init(acceptEquivalentFractions: Bool) {
        self.acceptEquivalentFractions = acceptEquivalentFractions
    }
}

/// 1 to 4 ASCII digits as a number; nil otherwise.
private func smallNumber(_ units: ArraySlice<UInt16>) -> Int? {
    guard (1...4).contains(units.count) else { return nil }
    var number = 0
    for unit in units {
        guard (0x30...0x39).contains(unit) else { return nil }
        number = number * 10 + Int(unit - 0x30)
    }
    return number
}

/// Numerator and denominator of a fraction canonical: W N/D = (W·D+N)/D, N = N/1. The reference's
/// `^[0-9]{1,4}$` and `^(?:([0-9]{1,4}) )?([0-9]{1,4})\/([0-9]{1,4})$`, with a zero denominator rejected.
private func toRational(_ canonical: String) -> (numerator: Int, denominator: Int)? {
    let units = Array(canonical.utf16)
    if let whole = smallNumber(units[...]) { return (whole, 1) }
    guard let slash = units.firstIndex(of: 0x2F), let denominator = smallNumber(units[(slash + 1)...]), denominator != 0
    else { return nil }
    let head = units[..<slash]
    if let numerator = smallNumber(head) { return (numerator, denominator) }
    guard let space = head.firstIndex(of: 0x20), let whole = smallNumber(head[..<space]),
        let numerator = smallNumber(head[(space + 1)...])
    else { return nil }
    return (whole * denominator + numerator, denominator)
}

/// `value` and `key` are already canonicals of the same type. Equal code units always match; a fraction also matches
/// an equivalent one when the question accepts equivalents.
public func matchesKey(_ type: AnswerType, _ value: String, _ key: String, _ opts: EquivalenceOptions) -> Bool {
    if codeUnitEqual(value, key) { return true }
    guard type == .fraction, opts.acceptEquivalentFractions, let a = toRational(value), let b = toRational(key)
    else { return false }
    return a.numerator * b.denominator == b.numerator * a.denominator
}
