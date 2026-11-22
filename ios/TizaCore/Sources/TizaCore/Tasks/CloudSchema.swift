// The registry's JSON schemas in the subset that Firebase AI Logic iOS 12.19.3 takes for a cloud call. Its public API
// has only `Schema` (the OpenAPI subset): the standard JSON Schema initializer of GenerationConfig is internal there.
// The app maps a CloudSchema to `Schema` one to one.
//
// An `enum` of integers becomes a plain integer, since `Schema` has enums of strings only: the boxes view's numbering
// is still checked by readView. Anything outside the subset gives nil, so the call fails instead of losing a rule.

/// A schema of the converted subset.
public indirect enum CloudSchema: Equatable, Sendable {
    case string
    /// A string among `values`, in their order.
    case enumeration([String])
    case integer
    case number
    case boolean
    case array(CloudSchema)
    /// The properties by name in code-unit order (JSONValue does not keep the registry's order, and the API orders
    /// them by name by default), with the names `required` leaves out.
    case object([CloudProperty], optional: [String])
}

public struct CloudProperty: Equatable, Sendable {
    public var name: String
    public var schema: CloudSchema

    public init(_ name: String, _ schema: CloudSchema) {
        self.name = name
        self.schema = schema
    }
}

private let allowedKeys: [String: Set<String>] = [
    "string": ["type", "enum"], "integer": ["type", "enum"], "number": ["type"], "boolean": ["type"],
    "array": ["type", "items"], "object": ["type", "properties", "required"],
]

/// The schema in the subset: `type` one of string, integer, number, boolean, array (with `items`) or object (with
/// `properties` and, optionally, `required`); `enum` of strings on a string, of integers on an integer. nil for
/// anything else: another key (`anyOf`, `minLength`…), a list of types, an `enum` that does not fit.
public func cloudSchema(_ json: JSONValue) -> CloudSchema? {
    guard case .object(let fields) = json, let type = fields["type"]?.stringValue, let allowed = allowedKeys[type],
        fields.keys.allSatisfy(allowed.contains)
    else { return nil }
    switch type {
    case "string":
        guard let values = fields["enum"] else { return .string }
        guard case .array(let items) = values else { return nil }
        let strings = items.compactMap(\.stringValue)
        return strings.count == items.count ? .enumeration(strings) : nil
    case "integer":
        guard let values = fields["enum"] else { return .integer }
        guard case .array(let items) = values, items.allSatisfy({ $0.integerValue != nil }) else { return nil }
        return .integer
    case "number": return .number
    case "boolean": return .boolean
    case "array":
        guard let items = fields["items"], let item = cloudSchema(items) else { return nil }
        return .array(item)
    default:  // object
        guard case .object(let props)? = fields["properties"] else { return nil }
        var properties: [CloudProperty] = []
        for name in props.keys.sorted(by: codeUnitLess) {
            guard let value = props[name], let schema = cloudSchema(value) else { return nil }
            properties.append(CloudProperty(name, schema))
        }
        var required: [String] = []
        if let list = fields["required"] {
            guard case .array(let items) = list else { return nil }
            required = items.compactMap(\.stringValue)
            guard required.count == items.count, required.allSatisfy({ props[$0] != nil }) else { return nil }
        }
        let optional = properties.map(\.name).filter { name in !required.contains { codeUnitEqual($0, name) } }
        return .object(properties, optional: optional)
    }
}
