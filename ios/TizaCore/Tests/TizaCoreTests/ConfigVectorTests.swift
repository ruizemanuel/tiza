import Foundation
import Testing
@testable import TizaCore

// web.json `config` is the contract with parseConfig and configValues of web/src/data/remoteConfig.ts, and `forbidden`
// with forbiddenMatcher of web/src/ai/runTask.ts. Every failure names its case.

private struct VectorError: Error, CustomStringConvertible {
    let description: String
}

private struct ConfigJSON: Decodable {
    struct Models: Decodable {
        let reader1: [String]
        let reader2: [String]
        let arbiter: [String]
    }
    let cloudImagesEnabled: Bool
    let arbiterAutoAccept: Bool
    let localReading2: String
    let models: Models
    let textModels: [String]
    let retentionDays: Int
    let demoDailyCallLimit: Int

    func value() throws -> TizaConfig {
        guard let localReading2 = LocalReading2(rawValue: localReading2) else {
            throw VectorError(description: "unknown localReading2 \(localReading2)")
        }
        return TizaConfig(
            cloudImagesEnabled: cloudImagesEnabled, arbiterAutoAccept: arbiterAutoAccept, localReading2: localReading2,
            models: ModelLists(reader1: models.reader1, reader2: models.reader2, arbiter: models.arbiter),
            textModels: textModels, retentionDays: retentionDays, demoDailyCallLimit: demoDailyCallLimit)
    }
}

private struct ParseConfigVector: Decodable {
    struct Expect: Decodable {
        let config: ConfigJSON
        let problemKeys: [String]
    }
    let name: String
    let values: [String: String]
    let expect: Expect
}

private struct ConfigValuesVector: Decodable {
    let name: String
    let config: ConfigJSON
    let expect: [String: String]
}

private struct ForbiddenVector: Decodable {
    let name: String
    let forbidden: [String]
    let text: String
    let expect: Bool
}

private struct WebVectors: Decodable {
    struct Config: Decodable {
        let parseConfig: [ParseConfigVector]
        let configValues: [ConfigValuesVector]
    }
    struct Forbidden: Decodable {
        let forbiddenMatcher: [ForbiddenVector]
    }
    let config: Config
    let forbidden: Forbidden
}

@Suite struct ConfigVectorTests {
    @Test func parseConfigMatchesWeb() throws {
        let cases = try decodeVectors("web", as: WebVectors.self).config.parseConfig
        #expect(cases.count >= 54)
        for v in cases {
            let (config, problems) = parseConfig(v.values)
            #expect(config == (try v.expect.config.value()), "\(v.name)")
            let keys = problems.map { String($0.prefix { $0 != ":" }) }
            #expect(keys == v.expect.problemKeys, "\(v.name): \(problems)")
            for (key, problem) in zip(keys, problems) {
                #expect(problem.hasPrefix("\(key): ") && problem.count > key.count + 2, "\(v.name): \(problem)")
            }
        }
    }

    @Test func configValuesRoundTrip() throws {
        let cases = try decodeVectors("web", as: WebVectors.self).config.configValues
        #expect(cases.count >= 2)
        for v in cases {
            let config = try v.config.value()
            #expect(configValues(config) == v.expect, "\(v.name)")
            let back = parseConfig(v.expect)
            #expect(back.config == config, "\(v.name): parsed back")
            #expect(back.problems.isEmpty, "\(v.name): \(back.problems)")
        }
        let defaults = parseConfig(configValues(.defaults))
        #expect(defaults.config == .defaults)
        #expect(defaults.problems.isEmpty)
    }

    @Test func forbiddenMatcherMatchesWeb() throws {
        let cases = try decodeVectors("web", as: WebVectors.self).forbidden.forbiddenMatcher
        #expect(cases.count >= 24)
        for v in cases {
            #expect(forbiddenMatcher(v.forbidden)(v.text) == v.expect, "\(v.name)")
        }
    }
}

/// Live walk-through W2: Remote Config's real-time listener reports `Unable to connect` (RemoteConfigUpdateError 8001)
/// once firebase-ios-sdk 12.19.3 has spent its retries, and then makes no attempt until the app enters the foreground
/// or a listener is added, and only after its back-off (RCNConfigRealtime.m). The app adds the listener again when the
/// connection comes back, and once more after a wait while online, never from the error itself (the SDK would answer
/// again at once while its back-off lasts) and never offline; it fetches at each resume.
@Suite struct RealtimeConfigStateTests {
    private let usual = ConfigResume(fetch: true, resubscribe: false, ignoreFetchInterval: false)

    @Test func aFailedListenerIsResubscribedAndFetchedWhenTheConnectionComesBack() {
        var state = RealtimeConfigState()
        let wait = state.listenerFailed(online: false)
        #expect(wait == nil, "offline: the connection's return does it")
        let back = state.resume(online: true, foreground: false)
        #expect(back == ConfigResume(fetch: true, resubscribe: true, ignoreFetchInterval: true))
        // Once: the next resume, with the listener given another chance, only fetches as usual.
        let next = state.resume(online: true, foreground: false)
        #expect(next == usual)
    }

    @Test func offlineNothingIsTriedAndTheFailureWaits() {
        var state = RealtimeConfigState()
        _ = state.listenerFailed(online: false)
        let offline = state.resume(online: false, foreground: false)
        let offlineForeground = state.resume(online: false, foreground: true)
        let retry = state.retryDue(online: false)
        #expect(offline == .nothing && offlineForeground == .nothing && !retry)
        let back = state.resume(online: true, foreground: false)
        #expect(back.resubscribe)
    }

    /// Back from the background the SDK opens a stream itself: the app only fetches, ignoring the interval if the
    /// listener had failed.
    @Test func backFromTheBackgroundOnlyFetches() {
        var state = RealtimeConfigState()
        _ = state.listenerFailed(online: true)
        let first = state.resume(online: true, foreground: true)
        #expect(first == ConfigResume(fetch: true, resubscribe: false, ignoreFetchInterval: true))
        let retry = state.retryDue(online: true)
        #expect(!retry, "the SDK's own attempt is the listener's new chance")
        let second = state.resume(online: true, foreground: true)
        #expect(second == usual)
    }

    /// Online, a failed listener is added again after the wait, once; failing again it waits again, with no loop.
    @Test func onlineAFailedListenerIsAddedAgainAfterTheWait() {
        var state = RealtimeConfigState()
        let wait = state.listenerFailed(online: true)
        #expect(wait == realtimeConfigRetryMs)
        #expect(realtimeConfigRetryMs >= 180_000, "past the SDK's first back-off")
        let due = state.retryDue(online: true)
        let again = state.retryDue(online: true)
        #expect(due && !again)
        let waitAgain = state.listenerFailed(online: true)
        let dueAgain = state.retryDue(online: true)
        #expect(waitAgain == realtimeConfigRetryMs && dueAgain)
    }

    @Test func aWorkingListenerIsLeftAlone() {
        var state = RealtimeConfigState()
        let retry = state.retryDue(online: true)
        let resume = state.resume(online: true, foreground: false)
        #expect(!retry && resume == usual)
    }
}
