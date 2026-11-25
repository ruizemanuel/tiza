// Port of the instructions, texts and schemas of shared/src/tasks/registry.ts for the four tasks iOS runs. They must
// match the reference letter by letter: the `prompts` cases of registry.json pin them.

private func languageName(_ language: ClassLanguage) -> String {
    switch language {
    case .es: "Spanish"
    case .en: "English"
    }
}

/// The reference's `inputLanguages`: the languages of a call's texts, for the on-device session.
func languages(of language: ClassLanguage) -> [String] {
    language == .es ? ["en", "es"] : ["en"]
}

/// Each text between quotes, as in JSON: it shows where it starts and where it ends.
private func quoted(_ text: String) -> String {
    jsonStringLiteral(text)
}

private let stringSchema: JSONValue = .object(["type": .string("string")])

// MARK: - Reading the boxes view

let readSystem =
    "You read handwriting in photos of school answer boxes. Transcribe exactly what is handwritten inside each box. "
    + "Keep the original notation. Do not solve, correct, complete or explain anything. "
    + "Ignore printed borders and printed labels. If a box is empty, answer with an empty string."

private func typeHint(_ type: AnswerType, _ language: ClassLanguage) -> String {
    switch type {
    case .integer:
        "The box contains a whole number written by hand. Transcribe the digits."
    case .decimal:
        "The box contains a decimal number written by hand, with a comma or a point. Transcribe it with the same separator."
    case .fraction:
        "The box contains a fraction written by hand, possibly stacked vertically or with a whole part. Transcribe it as numerator/denominator, for example 3/4 or 1 1/2."
    case .percent:
        "The box contains a percentage written by hand. Transcribe the number and the % sign if it is there."
    case .choice:
        "The box contains one capital letter: A, B, C or D."
    case .word:
        "The box contains one handwritten word in \(languageName(language)). Transcribe it letter by letter."
    }
}

func readBoxesViewText(_ input: ReadBoxesViewInput) -> String {
    let count = input.boxes.count
    return (
        ["This image shows \(count) answer boxes in a row. Box 1 is the leftmost. Number the boxes from 1 to \(count)."]
            + input.boxes.map { "Box \($0.n): \(typeHint($0.type, input.language))" }
            + ["Return one entry per box."]
    ).joined(separator: " ")
}

/// `box` admits only the positions 1..n of the image, from left to right (also in the reversed view).
func readBoxesViewSchema(_ input: ReadBoxesViewInput) -> JSONValue {
    let positions = (0..<input.boxes.count).map { JSONValue.number(Double($0 + 1)) }
    let answer: JSONValue = .object([
        "type": .string("object"),
        "properties": .object([
            "box": .object(["type": .string("integer"), "enum": .array(positions)]),
            "text": stringSchema,
        ]),
        "required": .array([.string("box"), .string("text")]),
    ])
    return .object([
        "type": .string("object"),
        "properties": .object(["answers": .object(["type": .string("array"), "items": answer])]),
        "required": .array([.string("answers")]),
    ])
}

// MARK: - Notes, templates and the class message (spec §6.7)

/// A misconception in one line: the name between quotes, the explanation and the hint.
private func misconceptionLine(_ m: MisconceptionText) -> String {
    "\(quoted(m.name)). \(m.explanation) Hint to reteach it: \(m.hint)"
}

/// The spelling rule of a generated text, in one line: in Spanish, with its accents and ñ.
private func spellingRule(_ language: ClassLanguage) -> String {
    switch language {
    case .es:
        "- Spell every word as Spanish is normally written, with all its accents and ñ (for example: fracción, rectángulo, multiplicación)."
    case .en:
        "- Spell every word as English is normally written."
    }
}

/// How a note or the class message names the ticket: a short exit ticket, never an exam. The instruction is in English,
/// like the other rules; only the quoted words are in the note's language. Quoting the Spanish name in an English note
/// leaked it into the text: an English note on the iPhone ended "Goodbye! El ticket de hoy." (video, Nov 25).
private func ticketNameRule(_ language: ClassLanguage) -> String {
    switch language {
    case .es:
        "- Call it \"el ticket de hoy\": it is a short exit ticket, never an exam, a test or a final, so never write \"examen\", \"prueba\" or \"evaluación\"."
    case .en:
        "- Call it \"today's exit ticket\": it is a short exit ticket, never an exam, a test or a final, so never write \"exam\", \"test\" or \"final\"."
    }
}

/// The teacher's voice: in Spanish, no words whose form depends on the teacher's gender. In English, nothing.
private func teacherVoiceRule(_ language: ClassLanguage) -> String? {
    switch language {
    case .es:
        "- When you write as the teacher, never use a word whose form depends on the teacher's gender, such as orgulloso or orgullosa, or contento or contenta: write \"me alegra\", \"es una alegría\" or \"felicitaciones\" instead."
    case .en:
        nil
    }
}

/// The rules of a note or the class message that go next to the spelling rule.
private func familyTextRules(_ language: ClassLanguage) -> [String] {
    let ticket = ticketNameRule(language)
    if let voice = teacherVoiceRule(language) { return [ticket, voice] }
    return [ticket]
}

/// A list of misconception names between quotes.
private func names(_ list: [String]) -> String {
    list.map(quoted).joined(separator: ", ")
}

/// The rules of a text for families that names mistakes: a mistake is never an achievement, and it is named only as
/// something `ways` says.
private func mistakeRules(_ ways: String) -> [String] {
    [
        "- A mistake is never a skill, a strategy or an achievement: never present one as such.",
        "- Name a mistake only as something \(ways), in plain words that cannot be read as doing it. If you cannot name it that way, do not name the mistakes.",
    ]
}

/// The gender rule of a note: the text does not know it and does not guess it. `who` is how the student is named
/// (`name`, or `{name}` in a template).
private func genderRule(_ language: ClassLanguage, _ who: String) -> String {
    switch language {
    case .es:
        "- The student's gender is not known, so never guess it: refer to the student by \(who) or with neutral wording, and never use a word whose form depends on the student's gender, such as él or ella, contento or contenta, or el alumno or la alumna."
    case .en:
        "- The student's gender is not known, so never guess it: refer to the student by \(who) or as \"they\", and never use he, she, him, her, his or hers for the student."
    }
}

/// The rules of a note, a student's or a group's template (`template`: its only blank is `{name}`).
private func noteRules(_ language: ClassLanguage, template: Bool) -> [String] {
    [
        "- Write two or three sentences for the student and their family: warm, specific and in plain words.",
        genderRule(language, template ? "{name}" : "name"),
        "- Use only the facts listed here: do not invent scores, grades or other students.",
        "- Write the note in \(languageName(language)), the language of the class.",
        spellingRule(language),
    ] + familyTextRules(language) + [
        "- Write it as plain sentences, not as a letter or a greeting card: no sign-off, no signature and no teacher's name. End the note with its last sentence.",
        template
            ? "- Write only the note itself, in plain sentences, with {name} as its only blank: no brackets or notes to the teacher."
            : "- Write only the note itself, in plain sentences: no brackets, notes to the teacher or blanks to fill in.",
    ]
}

let noteSystem =
    "You help math teachers of grades 4 to 8 write short, warm notes about an exit ticket for a student and their "
    + "family. Answer only with JSON that follows the schema."

/// A student's note, built only from their facts: each list of misconceptions, and the rule that asks to speak of it,
/// goes only if it is not empty.
func studentNoteText(_ input: StudentNoteInput) -> String {
    let facts = input.facts
    let shown = !facts.shown.isEmpty
    let repeated = !facts.repeated.isEmpty
    let overcome = !facts.overcome.isEmpty
    var lines = [
        "Write a note about an exit ticket for one student and their family.",
        "Student: \(input.studentName)",
        "Language: \(languageName(input.language))",
        "Result: \(facts.correct) of \(facts.total) questions correct.",
    ]
    if shown { lines.append("Misconceptions shown on this ticket: \(names(facts.shown))") }
    if repeated { lines.append("Misconceptions repeated from an earlier ticket: \(names(facts.repeated))") }
    if overcome { lines.append("Misconceptions from an earlier ticket not shown this time: \(names(facts.overcome))") }
    lines += ["", "Rules:", "- Call the student by the name given above, and say the result."]
    if shown {
        lines.append("- Name each misconception shown on this ticket, only as something the student will work on correcting.")
    }
    if repeated { lines.append("- Say that the student is still working to correct each repeated misconception.") }
    if overcome {
        lines.append("- Say, as progress, that the student no longer showed each misconception from an earlier ticket.")
    }
    if shown || repeated || overcome {
        lines += mistakeRules("the student will work on correcting\(overcome ? ", or no longer makes" : "")")
    }
    lines += noteRules(input.language, template: false)
    return lines.joined(separator: "\n")
}

let templateSystem =
    "You help math teachers of grades 4 to 8 write short, warm note templates about an exit ticket: one template for "
    + "every student of a group and their family. Answer only with JSON that follows the schema."

private func noteTemplateGroup(_ input: NoteTemplateInput) -> String {
    switch input.groupKind {
    case .ready:
        "every student in it answered all \(input.total) questions correctly."
    case .misconception:
        input.misconception.map { "its students showed the misconception \(misconceptionLine($0))" }
            ?? "its students showed a misconception of the ticket."
    case .closeLook:
        "half or more of the answers of its students were blank or illegible, or their errors matched no misconception of the ticket."
    }
}

func noteTemplateText(_ input: NoteTemplateInput) -> String {
    var lines = [
        "Write a note template about an exit ticket for the students of one group and their families.",
        "Language: \(languageName(input.language))",
        "Questions on the ticket: \(input.total)",
        "The group: \(noteTemplateGroup(input))",
        "",
        "Rules:",
        "- Write {name} wherever the student's name goes, at least once: it is filled in later, on the teacher's device. Use no other placeholder.",
    ]
    if input.groupKind == .misconception { lines += mistakeRules("the student will work on correcting") }
    lines += noteRules(input.language, template: true)
    return lines.joined(separator: "\n")
}

let messageSystem =
    "You help math teachers of grades 4 to 8 write short messages about an exit ticket for all the families of a "
    + "class. Answer only with JSON that follows the schema."

/// The message for the families, tied to the counts: the groups are the ones with a result, and the students who
/// submitted without a result yet are counted apart and are not a result.
func classMessageText(_ input: ClassMessageInput) -> String {
    let language = languageName(input.language)
    let withResult = input.groups.reduce(0) { $0 + $1.size }
    let pending = max(0, input.submitted - withResult)
    let mistakes = input.groups.contains { $0.mistake }
    var lines = [
        "Write a message about an exit ticket for all the families of a class.",
        "Topic: \(input.topic)",
        "Language: \(language)",
        "Students who submitted the ticket: \(input.submitted) of \(input.total)",
        "Students with a result so far: \(withResult)",
    ]
    if pending > 0 { lines.append("Students still being read or reviewed, with no result yet: \(pending)") }
    lines.append("The groups of the students with a result, with how many students are in each:")
    lines += input.groups.map {
        "- \(quoted($0.label)): \($0.size)\($0.mistake ? " (a mistake these students made, not a skill)" : "")"
    }
    lines += [
        "",
        "Rules:",
        "- Write three to five sentences about the class as a whole: never name or single out a student.",
        "- Keep to these counts and groups: do not say how well the class, or most of it, understood beyond what they show.",
    ]
    if pending > 0 {
        lines.append("- The students still being read or reviewed have no result yet: say nothing about how they did.")
    }
    lines.append("- Say what the class will work on next, based on the groups.")
    if mistakes { lines += mistakeRules("the class will work on correcting") }
    lines += [
        "- Use only the facts listed here: do not invent scores, grades or other numbers.",
        "- Write the message in \(language), the language of the class.",
        spellingRule(input.language),
    ]
    lines += familyTextRules(input.language)
    lines += [
        "- Write only the message itself, in plain sentences: no brackets or blanks to fill in.",
    ]
    return lines.joined(separator: "\n")
}

/// A text output: that of the notes, the templates and the class message.
let textSchema: JSONValue = .object([
    "type": .string("object"),
    "properties": .object(["text": stringSchema]),
    "required": .array([.string("text")]),
])
