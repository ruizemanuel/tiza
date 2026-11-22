import Foundation
import TizaCore

// The iOS parity file, eval/results/DB-crops-ios-parity-<date>.json, holds the sections of two suites:
// ImagingParityTests writes the rectification parity (`kind`, `summary`, `differences`, …) and QrParityTests the `qr`
// section. Each one merges its own top-level keys and keeps every other one, so the file never loses a section,
// whichever runs first or alone. The merge runs under one lock: an unfiltered `TIZA_PARITY=1 swift test` runs both
// suites at the same time in the same process.

private let parityFileLock = NSLock()

private struct ParityFileError: Error, CustomStringConvertible {
    let description: String
}

/// The local date, as the file name carries it.
private func localDate() -> String {
    let c = Calendar.current.dateComponents([.year, .month, .day], from: .now)
    return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
}

/// eval/results/DB-crops-ios-parity-<local date>.json under the repository root: the file both suites write into.
func parityFileURL(root: URL) -> URL {
    root.appendingPathComponent("eval/results/DB-crops-ios-parity-\(localDate()).json")
}

/// Writes the top-level keys of `sections` (which must encode as a JSON object) into the parity file at `url`, keeping
/// every other top-level key as it was, and creates the file if there is none. Pretty-printed with sorted keys and a
/// final newline, as the file has always been written. Throws, without writing, if the file on disk is not a JSON
/// object or would not come back out byte for byte: the other suite's sections are never reformatted.
func mergeParitySections(_ sections: some Encodable, into url: URL) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    func text(_ object: [String: JSONValue]) throws -> Data {
        try encoder.encode(JSONValue.object(object)) + Data("\n".utf8)
    }
    guard case .object(let own) = try JSONDecoder().decode(JSONValue.self, from: encoder.encode(sections)) else {
        throw ParityFileError(description: "the sections for \(url.lastPathComponent) are not a JSON object")
    }
    try parityFileLock.withLock {
        var file: [String: JSONValue] = [:]
        if FileManager.default.fileExists(atPath: url.path) {
            let original = try Data(contentsOf: url)
            guard case .object(let existing) = try JSONDecoder().decode(JSONValue.self, from: original) else {
                throw ParityFileError(description: "\(url.lastPathComponent) is not a JSON object")
            }
            guard try text(existing) == original else {
                throw ParityFileError(description: "\(url.lastPathComponent) would not be written back as it is")
            }
            file = existing
        }
        file.merge(own) { _, new in new }
        try text(file).write(to: url, options: .atomic)
    }
}
