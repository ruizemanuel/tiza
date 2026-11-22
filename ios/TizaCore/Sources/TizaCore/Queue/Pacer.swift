// Port of web/src/reading/pacer.ts: spaces the calls to one model (R4: 15 a minute per model).

/// `wait(for:)` returns when a call to `model` may start: at least `minIntervalMs` after the previous one to the same
/// model. The turn is taken when asked, before waiting, so two requests at once stay apart. Each model has its own
/// turn.
public actor Pacer {
    private let clock: any EngineClock
    private let minIntervalMs: Double
    /// From when the next call to each model may start, by the model's code units (a JavaScript Map's key).
    private var nextStart: [[UInt16]: Double] = [:]

    public init(clock: any EngineClock, minIntervalMs: Double = modelMinIntervalMs) {
        self.clock = clock
        self.minIntervalMs = minIntervalMs
    }

    public func wait(for model: String) async {
        let key = Array(model.utf16)
        let now = clock.now()
        let start = max(now, nextStart[key] ?? now)
        nextStart[key] = start + minIntervalMs
        if start > now { await clock.sleep(ms: start - now) }
    }
}
