import Foundation
import Testing
@testable import TizaCore

// The sample class of plan D10, from shared/vectors/demo.json (the web's demo class and ticket): its documents are the
// ones the web's buildDemoSeed writes (web/src/demo/seedDemo.ts), under the class id `sample`.

@Suite struct SampleClassTests {}

private let NOW = 1_763_640_000_000.0

private func loadSample() throws -> SampleClass {
    try SampleClass.load(from: Data(contentsOf: vectorURL("demo")))
}

extension SampleClassTests {
    @Test func loadsDemoJson() throws {
        let sample = try loadSample()
        #expect(sample.classId == "sample")
        #expect(sample.ticketId == "DEM00001")
        #expect(sample.name == "Grade 5 · Room 12")
        #expect(sample.grade == "5th grade")
        #expect(sample.language == .en)
        #expect(sample.names.count == 14)
        #expect(sample.names.keys.sorted() == Array(1...14))
        #expect(sample.names[1] == "Ava M.")
        #expect(sample.names[14] == "Nora F.")

        let ticket = sample.ticket
        #expect(ticket.topic == "Adding and comparing fractions")
        #expect(ticket.grade == "5th grade")
        #expect(ticket.language == .en)
        #expect(ticket.questions.count == 5)
        #expect(ticket.questions.map(\.n) == [1, 2, 3, 4, 5])
        #expect(ticket.questions[0] == Question(
            n: 1, prompt: "1/2 + 1/3 =", type: .fraction, key: "5/6", acceptEquivalentFractions: false))
        #expect(ticket.questions[3] == Question(
            n: 4, prompt: "3/4 of 20 =", type: .integer, key: "15", acceptEquivalentFractions: false))
        #expect(ticket.questions.map(\.type) == [.fraction, .choice, .fraction, .integer, .fraction])
        #expect(ticket.misconceptions.map(\.id) == ["m1", "m2", "m3", "m4", "m5"])
        #expect(ticket.errorMap.count == 6)
        #expect(ticket.errorMap[0] == ErrorMapEntry(question: 1, answer: "2/5", misconceptionId: "m1"))
    }

    @Test func classDocSealsRosterThatOpens() throws {
        let sample = try loadSample()
        let key = generateClassKey()
        let doc = try sample.classDoc(key: key, now: NOW)
        #expect(doc.name == "Grade 5 · Room 12")
        #expect(doc.grade == "5th grade")
        #expect(doc.language == .en)
        #expect(doc.seatCount == 14)
        #expect(doc.createdAt == NOW)
        #expect(doc.demo)

        let roster = try #require(doc.roster)
        #expect(try openRoster(key: key, classId: "sample", envelope: roster) == Roster(names: sample.names))
        #expect(keyOpensRoster(key, classId: "sample", classDoc: doc))
        // Bound to the key and to the class.
        #expect(throws: (any Error).self) { try openRoster(key: generateClassKey(), classId: "sample", envelope: roster) }
        #expect(throws: (any Error).self) { try openRoster(key: key, classId: "demo", envelope: roster) }
        // A document the web's reader takes.
        #expect(ClassDoc(data: doc.data()) == doc)
    }

    @Test func ticketDocIsApprovedSample() throws {
        let sample = try loadSample()
        let doc = sample.ticketDoc(now: NOW)
        #expect(doc.content == sample.ticket)
        #expect(doc.classId == "sample")
        #expect(doc.status == .approved)
        #expect(doc.layoutId == "T1")
        #expect(doc.createdAt == NOW)
        #expect(doc.approvedAt == NOW)
        #expect(doc.generatedBy == nil)
        #expect(doc.groupOverrides.isEmpty)
        #expect(doc.demo)
        #expect(TicketDoc(data: doc.data()) == doc)
    }
}
