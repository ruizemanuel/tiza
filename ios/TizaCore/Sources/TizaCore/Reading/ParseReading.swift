import Foundation

// Port of shared/src/reading/parseReading.ts. The `parseReading` cases of shared/vectors/contracts.json are the contract.

/// What each role admits. A nil `model` means a cloud model: a plain id (`isCloudModel`).
private struct RoleRule {
    let kind: ReadingKind
    let sources: [InferenceSource]
    let model: String?
}

private func rule(_ role: ReaderRole) -> RoleRule {
    switch role {
    case .nanoPerBox: RoleRule(kind: .perBox, sources: [.onDevice, .recorded], model: onDeviceModel)
    case .nanoBoxesView: RoleRule(kind: .boxesView, sources: [.onDevice, .recorded], model: onDeviceModel)
    case .cloudBoxesView: RoleRule(kind: .boxesView, sources: [.inCloud, .recorded], model: nil)
    case .cloudBoxesViewReversed: RoleRule(kind: .boxesView, sources: [.inCloud, .recorded], model: nil)
    case .cloudArbiter: RoleRule(kind: .arbiter, sources: [.inCloud, .recorded], model: nil)
    case .teacher: RoleRule(kind: .teacher, sources: [.teacher], model: teacherModel)
    }
}

/// A finite number, as JavaScript's `typeof x === 'number' && Number.isFinite(x)`. Firestore hands numbers over as
/// `NSNumber` (Int64 or Double), and booleans too, so a CFBoolean is not a number.
private func finiteNumber(_ value: Any?) -> Double? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    return double.isFinite ? double : nil
}

/// `^[a-z0-9][a-z0-9._-]*$`, and neither of the other two models. No spaces nor capitals, so consensus does not
/// count `"gemini-3.5-flash-lite "` as another model.
private func isCloudModel(_ model: String) -> Bool {
    let scalars = Array(model.unicodeScalars)
    guard let first = scalars.first else { return false }
    func lowerOrDigit(_ s: Unicode.Scalar) -> Bool { ("a"..."z").contains(s) || ("0"..."9").contains(s) }
    guard lowerOrDigit(first), scalars.allSatisfy({ lowerOrDigit($0) || $0 == "." || $0 == "_" || $0 == "-" })
    else { return false }
    return !codeUnitEqual(model, onDeviceModel) && !codeUnitEqual(model, teacherModel)
}

/// A reading that comes from outside (Firestore, another client), or nil if it breaks the contract: a known role
/// with its `kind`, a source and a model that the role admits (in the cloud, a plain id), a string `raw`, a finite
/// `at`, a finite non-negative `ms`, and a mark that is absent or `"illegible"` (an `NSNull` mark is neither). So a
/// cloud reading labelled `gemini-nano` cannot form an allowed pair. Unknown keys are dropped.
public func parseReading(_ json: [String: Any]) -> Reading? {
    guard let roleName = json["readerId"] as? String,
        let role = ReaderRole.allCases.first(where: { codeUnitEqual($0.rawValue, roleName) })
    else { return nil }
    let rule = rule(role)
    guard let kind = json["kind"] as? String, codeUnitEqual(kind, rule.kind.rawValue),
        let sourceName = json["source"] as? String,
        let source = rule.sources.first(where: { codeUnitEqual($0.rawValue, sourceName) })
    else { return nil }
    guard let model = json["model"] as? String,
        rule.model.map({ codeUnitEqual(model, $0) }) ?? isCloudModel(model)
    else { return nil }
    guard let raw = json["raw"] as? String else { return nil }

    var illegible = false
    if let mark = json["mark"] {
        guard let mark = mark as? String, codeUnitEqual(mark, "illegible") else { return nil }
        illegible = true
    }
    var ms: Double?
    if let value = json["ms"] {
        guard let number = finiteNumber(value), number >= 0 else { return nil }
        ms = number
    }
    guard let at = finiteNumber(json["at"]) else { return nil }

    return Reading(
        readerId: role, kind: rule.kind, source: source, model: model, raw: raw, illegible: illegible, ms: ms, at: at)
}
