import Foundation

/// A JSON value: the schema of a task, and the object a model answers with. Numbers are doubles, as in JavaScript.
public enum JSONValue: Equatable, Sendable, Codable {
    case null, bool(Bool), number(Double), string(String), array([JSONValue]), object([String: JSONValue])

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let bool = try? container.decode(Bool.self) {
            self = .bool(bool)
        } else if let number = try? container.decode(Double.self) {
            self = .number(number)
        } else if let string = try? container.decode(String.self) {
            self = .string(string)
        } else if let array = try? container.decode([JSONValue].self) {
            self = .array(array)
        } else if let object = try? container.decode([String: JSONValue].self) {
            self = .object(object)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "not a JSON value")
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let bool): try container.encode(bool)
        case .number(let number): try container.encode(number)
        case .string(let string): try container.encode(string)
        case .array(let array): try container.encode(array)
        case .object(let object): try container.encode(object)
        }
    }
}

extension JSONValue {
    var stringValue: String? {
        if case .string(let string) = self { string } else { nil }
    }

    var boolValue: Bool? {
        if case .bool(let bool) = self { bool } else { nil }
    }

    /// JavaScript's `Number.isInteger`, as an `Int`. nil past the range of `Int`, where the reference would still
    /// take the number: no task output carries an integer that large.
    var integerValue: Int? {
        if case .number(let number) = self { Int(exactly: number) } else { nil }
    }

    /// An array whose items are all objects, as the reference's `arrayOf` wants them; nil otherwise.
    var objectsValue: [[String: JSONValue]]? {
        guard case .array(let items) = self else { return nil }
        var objects: [[String: JSONValue]] = []
        for item in items {
            guard case .object(let object) = item else { return nil }
            objects.append(object)
        }
        return objects
    }

    /// What JSONSerialization returns, as a JSONValue. A CFBoolean is a bool, never a number.
    init?(foundation value: Any) {
        switch value {
        case is NSNull:
            self = .null
        case let number as NSNumber:
            self = CFGetTypeID(number) == CFBooleanGetTypeID() ? .bool(number.boolValue) : .number(number.doubleValue)
        case let string as String:
            self = .string(string)
        case let array as [Any]:
            var items: [JSONValue] = []
            for item in array {
                guard let value = JSONValue(foundation: item) else { return nil }
                items.append(value)
            }
            self = .array(items)
        case let object as [String: Any]:
            var fields: [String: JSONValue] = [:]
            for (key, item) in object {
                guard let value = JSONValue(foundation: item) else { return nil }
                fields[key] = value
            }
            self = .object(fields)
        default:
            return nil
        }
    }
}

/// The text as a JSON object, parsed strictly: JSONSerialization without fragments, nothing around the object but
/// spaces. nil if it is not exactly that. The parse of a cloud answer, which the schema binds.
func strictJsonObject(_ text: String) -> [String: JSONValue]? {
    guard let parsed = try? JSONSerialization.jsonObject(with: Data(text.utf8)), let object = parsed as? [String: Any],
        case .object(let value)? = JSONValue(foundation: object)
    else { return nil }
    return value
}

/// The object of a model's answer: the text without the spaces around it and without one Markdown fence around it
/// (```` ```json ```` or ```` ``` ````, opening and closing), parsed strictly. nil if what is left is not a JSON
/// object. The parse of an answer from the device, whose session may write the JSON as Markdown.
public func extractJsonObject(_ text: String) -> [String: JSONValue]? {
    unfenced(text).flatMap { strictJsonObject(String($0)) }
}

/// The text without the spaces around it and without one Markdown fence around it; nil if it opens a fence and does
/// not end by closing it.
private func unfenced(_ text: String) -> Substring? {
    var body = Substring(text.trimmingCharacters(in: .whitespacesAndNewlines))
    if body.hasPrefix("```") {
        body = body.dropFirst(3)
        if body.prefix(4).lowercased() == "json" { body = body.dropFirst(4) }
        guard body.hasSuffix("```") else { return nil }
        body = body.dropLast(3)
    }
    return body
}

/// Why an answer that is not a JSON object alone is not one, by name, for the log (never the answer itself): it opens
/// a fence and does not end by closing it (`fenced`, the device's answers); it has no object (`no_json_object`); an
/// object parses inside it, with other text around (`text_around_object`); or what lies between its first `{` and
/// its last `}` does not parse (`malformed_json`; a line break typed inside a string is one).
func noJsonObjectRule(_ text: String, fenced: Bool) -> String {
    guard let body = fenced ? unfenced(text) : Substring(text) else { return "fence_not_closed" }
    guard let open = body.firstIndex(of: "{"), let close = body.lastIndex(of: "}"), open < close else {
        return "no_json_object"
    }
    return strictJsonObject(String(body[open...close])) != nil ? "text_around_object" : "malformed_json"
}
