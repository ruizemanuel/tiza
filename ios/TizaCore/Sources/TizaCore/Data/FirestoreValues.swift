import Foundation

// The boundary with the web's Firestore documents (web/src/data/schema.ts). The Firebase SDK hands a document over as
// [String: Any]: a number as an NSNumber (an Int64 or a Double), a boolean as an NSNumber too (a CFBoolean), bytes as
// Data, null as NSNull, a map as [String: Any] and an array as [Any]; on writing, it reads an NSNumber by its objCType.
// Each reader below takes one field and gives nil when the value is not of the field's type; each writer gives the
// value that the web's SDK would have stored for the same JavaScript value.

/// JavaScript's `Number.MAX_SAFE_INTEGER`: the web holds no larger integer exactly, and an integer field read up to it
/// can take a `+ 1` without overflowing (`recordAttempt` adds one to a stored count).
let maxSafeInteger: UInt64 = 9_007_199_254_740_991

/// A number that is not a boolean.
private func plainNumber(_ value: Any?) -> NSNumber? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    return number
}

/// An integer field (`seat`, `boxCount`, `seatCount`, `count`, `failures`, `box`, …): an Int64, or a Double with no
/// fractional part, within the web's safe integers.
func integerField(_ value: Any?) -> Int? {
    guard let number = plainNumber(value) else { return nil }
    if CFNumberIsFloatType(number as CFNumber) {
        let double = number.doubleValue
        guard double.isFinite, double.rounded(.towardZero) == double, double.magnitude <= Double(maxSafeInteger)
        else { return nil }
        return Int(double)
    }
    let integer = number.int64Value
    return integer.magnitude <= maxSafeInteger ? Int(integer) : nil
}

/// A time field (epoch ms: `capturedAt`, `at`, `until`, `nextAt`, `createdAt`, `lastActiveAt`, `deleteAfter`, …): any
/// finite number.
func timeField(_ value: Any?) -> Double? {
    guard let double = plainNumber(value)?.doubleValue, double.isFinite else { return nil }
    return double
}

/// A boolean, never a number.
func boolField(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
}

func stringField(_ value: Any?) -> String? {
    value as? String
}

/// The web's `isText`: a string that is not empty.
func textField(_ value: Any?) -> String? {
    guard let string = value as? String, !string.isEmpty else { return nil }
    return string
}

/// A bytes field: Firestore iOS hands one over as Data.
func bytesField(_ value: Any?) -> Data? {
    value as? Data
}

/// A map, never an array.
func objectField(_ value: Any?) -> [String: Any]? {
    value as? [String: Any]
}

/// An array whose every item `item` reads; nil if it is not an array or if one item does not read.
func arrayField<T>(_ value: Any?, _ item: (Any?) -> T?) -> [T]? {
    guard let values = value as? [Any] else { return nil }
    var items: [T] = []
    items.reserveCapacity(values.count)
    for value in values {
        guard let read = item(value) else { return nil }
        items.append(read)
    }
    return items
}

/// One of `cases`, by the UTF-16 code units of its raw value, like the web's `===`: `init(rawValue:)` would compare by
/// canonical equivalence.
func caseField<E: RawRepresentable>(_ value: Any?, of cases: [E]) -> E? where E.RawValue == String {
    guard let string = value as? String else { return nil }
    return cases.first { codeUnitEqual($0.rawValue, string) }
}

/// A field that the web declares `T | null`, which it always writes: `.some(nil)` for NSNull, `.some(value)` for a
/// value that `read` reads, and nil (the document does not read) when it is absent or of another type.
func nullableField<T>(_ value: Any?, _ read: (Any?) -> T?) -> T?? {
    guard let value else { return nil }
    if value is NSNull { return .some(nil) }
    return read(value).map { .some($0) }
}

/// An integer field, as an Int64.
func storedInteger(_ integer: Int) -> Any {
    Int64(integer)
}

/// A number the way the web's SDK stores a JavaScript number: a safe integer (not −0) as an Int64, any other as a
/// Double. So the times go as Int64, as `Date.now()` gives them, and a time with a fraction keeps it on the way back.
func storedNumber(_ double: Double) -> Any {
    if double.magnitude <= Double(maxSafeInteger), let integer = Int64(exactly: double),
        !(integer == 0 && double.sign == .minus)
    {
        return integer
    }
    return double
}

/// A `T | null` field: the value, or NSNull without one.
func storedNullable<T>(_ value: T?, _ write: (T) -> Any) -> Any {
    value.map(write) ?? NSNull()
}

/// A JSON value as Firestore stores it from the web.
func storedJSON(_ value: JSONValue) -> Any {
    switch value {
    case .null: NSNull()
    case .bool(let bool): bool
    case .number(let number): storedNumber(number)
    case .string(let string): string
    case .array(let items): items.map(storedJSON)
    case .object(let fields): fields.mapValues(storedJSON)
    }
}
