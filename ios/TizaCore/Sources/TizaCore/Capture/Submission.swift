// "Submitted 32 of 36" and "Missing: …" over the slips of a ticket: the web's `delivered` of
// web/src/app/pages/Capture.tsx.

/// How many of the seats 1...`seatCount` have a slip among `capturedSeats`, and which ones are missing, in ascending
/// order. A seat captured more than once counts once; one outside 1...`seatCount` does not count. A class without
/// students (`seatCount` below 1) has nothing submitted and nothing missing.
public func submission(seatCount: Int, capturedSeats: [Int]) -> (submitted: Int, missing: [Int]) {
    guard seatCount >= 1 else { return (0, []) }
    let captured = Set(capturedSeats)
    let missing = (1...seatCount).filter { !captured.contains($0) }
    return (seatCount - missing.count, missing)
}
