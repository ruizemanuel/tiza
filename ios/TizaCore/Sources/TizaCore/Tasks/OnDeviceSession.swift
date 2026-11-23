import Foundation

// What the app's client sends Apple's on-device model through Firebase AI Logic's sessions (the notes, and the device
// side of the class message), kept here so the tests can measure it against Apple's window.

/// The tokens of one session of Apple's system language model: its instructions, its prompt and its answer together
/// (Apple's documentation: "the system model supports up to 4,096 tokens").
public let onDeviceContextTokens = 4_096

/// The most Apple's model may write in one answer (`GenerationOptions.maximumResponseTokens`). Without a limit, Apple's
/// model may write until the session's window is full, and only then it fails: the class message did so live, for
/// some 51 s, from a prompt of under a fifth of the window. 512 tokens are some 1,500 to 2,000 characters, about three
/// times the longest text the rules ask for (five sentences); an answer that runs on stops in seconds, cut short, and
/// the runner refuses it (`bad_json`).
public let onDeviceResponseTokenLimit = 512

/// The text of a session call: the task's text and then its schema, compact with sorted keys, which the task's
/// instructions ("Answer only with JSON that follows the schema") refer to. Apple's model takes a schema only as a
/// FoundationModels type, which the app never imports, so the schema goes in the prompt, as the SDK itself would put it.
public func onDeviceSessionPrompt(userText: String, schema: JSONValue) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    let json = (try? encoder.encode(schema)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    return "\(userText)\n\nJSON schema: \(json)"
}

/// A cautious count of the tokens of a text for Apple's model: one per three characters (scalars), the low end of
/// Apple's "three or four characters" a token in English and Spanish. iOS 26's SDK gives no count, and the app never
/// calls FoundationModels.
public func estimatedOnDeviceTokens(_ text: String) -> Int {
    (text.unicodeScalars.count + 2) / 3
}
