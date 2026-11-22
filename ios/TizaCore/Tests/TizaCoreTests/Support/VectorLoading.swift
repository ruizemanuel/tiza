import Foundation
import Testing

// Shared helpers for the tests that decode `Vectors/`, copies of `shared/vectors` (`npm run vectors:sync`) that are
// never edited on the Swift side. `VectorTests.swift` keeps private `loadVectors` and `escaped` of its own, and Swift
// rejects an internal function with the same signature, hence the different names.

func vectorURL(_ name: String) throws -> URL {
    try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Vectors"))
}

func decodeVectors<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(contentsOf: vectorURL(name)))
}

/// Non-ASCII and control scalars as `\u{…}`: two escaped strings are equal only if their scalars are.
func escapedScalars(_ s: String?) -> String {
    guard let s else { return "null" }
    let body = s.unicodeScalars.map { $0.isASCII && $0.value >= 0x20 ? String($0) : String(format: "\\u{%04X}", $0.value) }
    return "\"" + body.joined() + "\""
}
