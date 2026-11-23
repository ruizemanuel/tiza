import Foundation

// Port of web/src/app/act/fillTemplate.ts. The `act.fillTemplate` cases of web.json are the contract.

private let placeholder = "{name}"

/// A student's note from their group's template, on this iPhone: each `{name}` becomes `name`. If the template has
/// none, `name + ": "` goes first. The search is literal, by UTF-16 code units as the web's `includes` and `split`, and
/// the name goes as it is: nothing in it is read as a pattern.
public func fillTemplate(_ template: String, name: String) -> String {
    guard template.range(of: placeholder, options: .literal) != nil else { return "\(name): \(template)" }
    return template.replacingOccurrences(of: placeholder, with: name, options: .literal)
}
