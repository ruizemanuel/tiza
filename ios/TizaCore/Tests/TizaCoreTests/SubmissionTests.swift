import Testing
@testable import TizaCore

// "Submitted 32 of 36" and "Missing: …" over the slips of a ticket: the web's `delivered` of
// web/src/app/pages/Capture.tsx.

@Suite struct SubmissionTests {
    @Test func seatCapturedTwiceCountsOnce() {
        let result = submission(seatCount: 14, capturedSeats: [3, 5, 3])
        #expect(result.submitted == 2)
        #expect(result.missing == [1, 2, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14])
    }

    @Test func seatOutOfRangeDoesNotCount() {
        let result = submission(seatCount: 14, capturedSeats: [0, -1, 15, 99, 2])
        #expect(result.submitted == 1)
        #expect(result.missing == [1] + Array(3...14))
        // A class without students has nothing to submit, and nothing is missing.
        let empty = submission(seatCount: 0, capturedSeats: [1, 2])
        #expect(empty.submitted == 0)
        #expect(empty.missing == [])
    }

    @Test func missingIsAscending() {
        let result = submission(seatCount: 6, capturedSeats: [6, 1, 4])
        #expect(result.submitted == 3)
        #expect(result.missing == [2, 3, 5])
        #expect(submission(seatCount: 3, capturedSeats: []).missing == [1, 2, 3])
    }
}
