// Port of shared/src/reading/consensus.ts. The vectors of shared/vectors/consensus.json are the contract.

/// Total order: `at`, `readerId`, `raw` and, last, the mark (a reading without it goes first). Strings by UTF-16
/// code units, as the reference's `<`.
private func ordersBefore(_ a: Reading, _ b: Reading) -> Bool {
    if a.at != b.at { return a.at < b.at }
    if a.readerId != b.readerId { return codeUnitLess(a.readerId.rawValue, b.readerId.rawValue) }
    if !codeUnitEqual(a.raw, b.raw) { return codeUnitLess(a.raw, b.raw) }
    return !a.illegible && b.illegible
}

/// The readings in total order. The sort is stable, like JavaScript's, for readings that tie on every key.
private func inTotalOrder(_ readings: [Reading]) -> [Reading] {
    readings.sorted(by: ordersBefore)
}

/// A value or a blank already agreed on (`sameReading` rules out invalid readings).
private func settled(_ status: BoxStatus, _ resolvedBy: ResolvedBy, _ n: Normalized) -> BoxState {
    if case .value(let canonical) = n { return BoxState(status: status, value: canonical, resolvedBy: resolvedBy) }
    return BoxState(status: status, blank: true, resolvedBy: resolvedBy)
}

private func review(_ reason: BoxReason, _ candidates: [String]) -> BoxState {
    BoxState(status: .needsReview, candidates: candidates, reason: reason)
}

/// The mark wins over the text; an invalid text is kept as written.
private func reviewed(_ type: AnswerType, _ teacher: Reading) -> BoxState {
    if teacher.illegible { return BoxState(status: .reviewed, illegible: true, resolvedBy: .teacher) }
    switch normalizeAnswer(type, teacher.raw) {
    case .blank: return BoxState(status: .reviewed, blank: true, resolvedBy: .teacher)
    case .value(let canonical): return BoxState(status: .reviewed, value: canonical, resolvedBy: .teacher)
    case .invalid: return BoxState(status: .reviewed, value: teacher.raw, resolvedBy: .teacher)
    }
}

private func isPrimary(_ r: Reading) -> Bool {
    r.kind == .perBox || r.kind == .boxesView
}

private func onDevice(_ r: Reading) -> Bool {
    codeUnitEqual(r.model, onDeviceModel)
}

/// Two readings can accept a value if they come from different models, or if both are Nano's.
private func allowed(_ a: Reading, _ b: Reading) -> Bool {
    !codeUnitEqual(a.model, b.model) || onDevice(a)
}

private struct Pair {
    /// In total order.
    let first: Reading
    let second: Reading
    let sameModel: Bool
}

/// The primary pair: one reading from each of the first two distinct roles. Among the allowed pairs, the one that
/// completes first in the total order wins (its later reading comes first) and, on a tie, the one whose other
/// reading is earlier. With no allowed pair, the first reading of each role, marked as same model. nil with fewer
/// than two roles. `ordered` is already in total order.
private func primaryPair(_ ordered: [Reading]) -> Pair? {
    var roles: [ReaderRole] = []
    for r in ordered where isPrimary(r) && !roles.contains(r.readerId) { roles.append(r.readerId) }
    guard roles.count >= 2 else { return nil }
    let two = ordered.filter { isPrimary($0) && ($0.readerId == roles[0] || $0.readerId == roles[1]) }
    for later in two.indices.dropFirst() {
        for earlier in 0..<later {
            let (a, b) = (two[earlier], two[later])
            if a.readerId != b.readerId && allowed(a, b) { return Pair(first: a, second: b, sameModel: false) }
        }
    }
    func firstOf(_ role: ReaderRole) -> Reading { two.first { $0.readerId == role }! }
    return Pair(first: firstOf(roles[0]), second: firstOf(roles[1]), sameModel: true)
}

/// The two primary readings that `resolveBox` compares, in total order. With one role, its first reading; with none,
/// nothing.
public func primaryReadings(_ readings: [Reading]) -> [Reading] {
    let ordered = inTotalOrder(readings)
    if let pair = primaryPair(ordered) { return [pair.first, pair.second] }
    return Array(ordered.filter(isPrimary).prefix(1))
}

/// Distinct valid canonical values, in the given order.
private func candidates(_ readings: [Normalized]) -> [String] {
    var out: [String] = []
    for n in readings {
        if case .value(let canonical) = n, !codeUnitContains(out, canonical) { out.append(canonical) }
    }
    return out
}

/// A fraction canonical N/D without a whole part, with a numerator of two or more digits and N ≥ D, like 81/2 (the
/// canonical has no leading zeros). Both cloud models read a mixed number written with the fraction glued to the
/// whole that way, and agreed ("8 1/2" → "81/2"; set B, Nov 24). A one-digit N leaves no whole and numerator that
/// could have been glued together.
private func improperFraction(_ type: AnswerType, _ n: Normalized) -> Bool {
    guard type == .fraction, case .value(let canonical) = n else { return false }
    let parts = canonical.split(separator: "/", omittingEmptySubsequences: false)
    func digits(_ part: Substring) -> Bool {
        !part.isEmpty && part.unicodeScalars.allSatisfy { ("0"..."9").contains($0) }
    }
    guard parts.count == 2, digits(parts[0]), digits(parts[1]), parts[0].unicodeScalars.count >= 2,
        let numerator = Int(parts[0]), let denominator = Int(parts[1])
    else { return false }
    return numerator >= denominator
}

/// The state of a box, derived from its readings in any order (rules of Nov 20 and Nov 24, spec §6.4):
/// - the teacher wins, even over later machine readings, with any value;
/// - with fewer than two primary roles it stays pending, or goes to review if the retries ran out;
/// - two primaries that agree are accepted, except, in this order, a same-model pair (pending, or review without
///   retries), a `word` with a Nano reading, a crop with a printed border or an improper fraction without a whole
///   part, like 81/2 (the three, review);
/// - if they disagree, dispute; an arbiter breaks the tie only with `arbiterAutoAccept`, if it agrees with a primary
///   of another model, and outside a `word` with Nano, a crop with a printed border and a verdict that is an improper
///   fraction without a whole part; otherwise review (`crop_flagged` with a printed border; else `improper_fraction`
///   when only that stopped the tie-break; else `arbiter_unconfirmed`).
public func resolveBox(
    _ type: AnswerType, _ readings: [Reading], _ policy: ConsensusPolicy, _ ctx: BoxContext = .none
) -> BoxState {
    let ordered = inTotalOrder(readings)
    if let teacher = ordered.last(where: { $0.kind == .teacher }) { return reviewed(type, teacher) }

    guard let pair = primaryPair(ordered) else {
        if !ctx.retriesExhausted { return BoxState(status: .pending) }
        return review(.retriesExhausted, candidates(ordered.filter(isPrimary).map { normalizeAnswer(type, $0.raw) }))
    }

    let (a, b) = (pair.first, pair.second)
    let (first, second) = (normalizeAnswer(type, a.raw), normalizeAnswer(type, b.raw))
    let nanoWord = type == .word && (onDevice(a) || onDevice(b))
    if sameReading(first, second) {
        let agreed = candidates([first])
        if pair.sameModel {
            return ctx.retriesExhausted ? review(.sameModel, agreed) : BoxState(status: .pending, reason: .sameModel)
        }
        if nanoWord, case .value = first { return review(.wordLocal, agreed) }
        if ctx.cropFlagged { return review(.cropFlagged, agreed) }
        if improperFraction(type, first) { return review(.improperFraction, agreed) }
        return settled(first == .blank ? .blank : .accepted, .consensus, first)
    }

    // In a `word` with Nano, Nano's reading goes first among the teacher's options.
    let primaries = nanoWord && !onDevice(a) ? [second, first] : [first, second]
    guard let arbiter = ordered.last(where: { $0.kind == .arbiter }) else {
        return BoxState(status: .disputed, candidates: candidates(primaries), reason: .disagree)
    }
    let verdict = normalizeAnswer(type, arbiter.raw)
    // Agreeing with a primary of its own model is not a second independent reading: it does not break the tie.
    func backs(_ n: Normalized, _ r: Reading) -> Bool {
        sameReading(verdict, n) && !codeUnitEqual(r.model, arbiter.model)
    }
    let confirms = backs(first, a) || backs(second, b)
    let tiebreak = policy.arbiterAutoAccept && confirms && !nanoWord
    let improper = tiebreak && improperFraction(type, verdict)
    if tiebreak && !ctx.cropFlagged && !improper { return settled(.arbitrated, .arbiter, verdict) }
    let reason: BoxReason = ctx.cropFlagged ? .cropFlagged : improper ? .improperFraction : .arbiterUnconfirmed
    return review(reason, candidates([verdict] + primaries))
}
