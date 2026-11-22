// String comparison as JavaScript does it. Swift's `<` and `==` on `String` compare by canonical equivalence
// ("e\u{301}" == "\u{E9}"), while the TypeScript reference compares UTF-16 code units. The reading contracts use
// these two everywhere they compare strings.

/// JavaScript's `a < b`: lexicographic order of UTF-16 code units.
func codeUnitLess(_ a: String, _ b: String) -> Bool {
    a.utf16.lexicographicallyPrecedes(b.utf16)
}

/// JavaScript's `a === b`: the same UTF-16 code units (and so the same scalars).
func codeUnitEqual(_ a: String, _ b: String) -> Bool {
    a.utf16.elementsEqual(b.utf16)
}

/// JavaScript's `list.includes(s)` on strings.
func codeUnitContains(_ list: [String], _ s: String) -> Bool {
    list.contains { codeUnitEqual($0, s) }
}
