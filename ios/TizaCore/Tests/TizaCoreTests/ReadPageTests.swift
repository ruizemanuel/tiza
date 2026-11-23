import Foundation
import Testing
@testable import TizaCore

// The pure parts of the iPhone's reading (task 13): the routing the engine host hands the engine (plan D5, ruling
// R9c), what the read page shows (its status line, "Read now in the cloud", each box's status), the claim
// transaction's decision and the slip updates the repository writes, the schema the cloud client converts for
// Firebase AI Logic 12.19.3, how the client surfaces a transport failure for `isNetworkFailure` (ruling R9a), and the
// role `readView` tells the client for its call log.

private let M31 = "gemini-3.1-flash-lite"
private let M35 = "gemini-3.5-flash-lite"
private let VALUES = ["48", "7", "B", "3/4", "12"]
private let now = T0
private let hour = 3_600_000.0
private let policy = ConsensusPolicy(arbiterAutoAccept: false)
private let lists = TizaConfig.defaults.models

private func computer(activeAgo ms: Double, canReadLocal: Bool = true) -> DeviceDoc {
    DeviceDoc(kind: .webDesktop, canReadLocal: canReadLocal, lastActiveAt: now - ms)
}

private func routing(
    _ preference: ImagePreference?, config: TizaConfig = .defaults, devices: [String: DeviceDoc] = [:],
    online: Bool = true, forceCloud: Bool = false
) -> RoutingInput {
    iosRouting(
        preference: preference, config: config, devices: devices, deviceId: "iphone", online: online,
        forceCloud: forceCloud, now: now)
}

private func queue(_ slip: SlipDoc, _ readings: [BoxReading] = []) -> QueueSlip {
    QueueSlip(
        id: slipId(ticketId: testTicketId, seat: slip.seat), slip: slip, types: testTypes, language: .es,
        readings: readings)
}

private func cloudReading(_ box: Int, _ role: ReaderRole, _ model: String, _ raw: String) -> BoxReading {
    BoxReading(
        reading: Reading(readerId: role, kind: .boxesView, source: .inCloud, model: model, raw: raw, ms: 900, at: now - 5_000),
        box: box)
}

/// Both views read every box alike, each with its own model: every box accepted.
private func settled(_ seat: Int) -> QueueSlip {
    let readings = VALUES.enumerated().flatMap { i, v in
        [cloudReading(i + 1, .cloudBoxesView, M31, v), cloudReading(i + 1, .cloudBoxesViewReversed, M35, v)]
    }
    return queue(slipDoc(seat), readings)
}

/// Both cloud views ran out of attempts and read nothing: every box to review, which another request can reread.
private func exhausted(_ seat: Int) -> QueueSlip {
    let spent = RoleAttempts(
        count: 4, failures: 4, nextAt: now - 1_000, exhausted: true, lastFailure: "model_error",
        models: [M31, M35, M31, M35])
    let log: AttemptLog = ["cloud:boxes_view": spent, "cloud:boxes_view_reversed": spent]
    return queue(
        slipDoc(seat, attempts: SlipAttempts(captureId: "cap-\(seat)", log: log, exhaustedBoxes: [1, 2, 3, 4, 5])))
}

@Suite struct HostRoutingTests {
    @Test func theIPhoneNeverReadsLocally() {
        let r = routing(.auto, devices: ["pc": computer(activeAgo: hour)])
        #expect(r.deviceCanReadLocal == false)
        #expect(r.preference == .auto)
        #expect(r.cloudImagesEnabled == true)
        #expect(r.localReading2 == .nano)
        #expect(r.localReaderActiveWithin24h == true)
        #expect(r.online == true)
        #expect(r.forceCloud == false)
    }

    /// D5: whatever the inputs, chooseRecipe gives cloud, wait or none, never the local recipe.
    @Test func everyInputGivesCloudWaitOrNone() {
        let preferences: [ImagePreference?] = [nil, .devicesOnly, .auto, .cloud]
        let deviceSets: [[String: DeviceDoc]] = [
            [:], ["pc": computer(activeAgo: hour)], ["pc": computer(activeAgo: 25 * hour)], ["iphone": computer(activeAgo: 0)],
        ]
        var seen = 0
        for preference in preferences {
            for enabled in [true, false] {
                for devices in deviceSets {
                    for online in [true, false] {
                        for force in [true, false] {
                            var config = TizaConfig.defaults
                            config.cloudImagesEnabled = enabled
                            config.localReading2 = enabled ? .cloud : .nano
                            let r = routing(preference, config: config, devices: devices, online: online, forceCloud: force)
                            #expect(r.deviceCanReadLocal == false)
                            if case .local = chooseRecipe(r) {
                                Issue.record("local recipe for \(String(describing: preference)) \(enabled) \(online) \(force)")
                            }
                            seen += 1
                        }
                    }
                }
            }
        }
        #expect(seen == 128)
    }

    /// Ruling R9c and the web's routingOf: this device's own card counts with what it can do now, not with what it
    /// says, so an old card that says it reads locally does not leave the iPhone waiting for itself.
    @Test func aStaleCardOfThisDeviceIsNotAComputer() {
        let mine = DeviceDoc(kind: .ios, canReadLocal: true, lastActiveAt: now)
        #expect(routing(.auto, devices: ["iphone": mine]).localReaderActiveWithin24h == false)
        #expect(routing(.auto, devices: ["iphone": mine, "pc": computer(activeAgo: hour)]).localReaderActiveWithin24h)
    }

    @Test func aComputerCountsForTwentyFourHoursTheEdgeIncluded() {
        #expect(routing(.auto, devices: ["pc": computer(activeAgo: 24 * hour)]).localReaderActiveWithin24h)
        #expect(!routing(.auto, devices: ["pc": computer(activeAgo: 24 * hour + 1)]).localReaderActiveWithin24h)
        #expect(!routing(.auto, devices: ["pc": computer(activeAgo: hour, canReadLocal: false)]).localReaderActiveWithin24h)
    }

    /// The web's routingOf: until the saved settings arrive, no image goes to the cloud on an assumed preference.
    @Test func untilTheSettingsArriveTheImagesStayOnTheDevices() {
        let r = routing(nil)
        #expect(r.preference == .devicesOnly)
        #expect(chooseRecipe(r) == RecipeDecision.none)
    }

    @Test func theProjectSwitchesPassThrough() {
        var config = TizaConfig.defaults
        config.cloudImagesEnabled = false
        config.localReading2 = .cloud
        let r = routing(.cloud, config: config, online: false, forceCloud: true)
        #expect(r.cloudImagesEnabled == false)
        #expect(r.localReading2 == .cloud)
        #expect(r.online == false)
        #expect(r.forceCloud == true)
    }
}

/// When the saved settings count as loaded, as the web's `settingsLoaded` (web/src/app/session.tsx, 570cd7d and
/// 253dd91, and web/test/appShell.test.tsx's "sesión: settingsLoaded" cases): a snapshot from the server, or a
/// document with the image preference; never a cache's "no settings", which may only mean that the cache does not have
/// what the teacher saved on another device.
@Suite struct SettingsLoadedTests {
    private let devicesOnly = SettingsDoc(imagePreference: .devicesOnly)

    @Test func nothingArrivedNothingLoaded() {
        #expect(!SettingsListenState.initial.loaded)
        #expect(SettingsListenState.initial.preference == .auto)
    }

    @Test func aCachedNoSettingsIsNotLoaded() {
        let state = SettingsListenState.initial.arrived(nil, fromCache: true)
        #expect(!state.loaded)
        #expect(state.preference == .auto)
    }

    @Test func theServersNoSettingsIsLoaded() {
        let state = SettingsListenState.initial.arrived(nil, fromCache: true).arrived(nil, fromCache: false)
        #expect(state.loaded)
        #expect(state.preference == .auto)
    }

    @Test func savedSettingsFromTheCacheAreLoaded() {
        let state = SettingsListenState.initial.arrived(devicesOnly, fromCache: true)
        #expect(state.loaded)
        #expect(state.preference == .devicesOnly)
    }

    /// The listener hears metadata changes too: when the connection goes, the cache repeats the server's "no
    /// settings", and what the server said still holds.
    @Test func theServersWordHoldsWhenTheCacheRepeatsIt() {
        let state = SettingsListenState.initial.arrived(nil, fromCache: false).arrived(nil, fromCache: true)
        #expect(state.loaded)
    }

    /// Offline, a write of this device without the image preference (the web's language change) is what the cache
    /// shows: it is not the saved preference until the server answers.
    @Test func aCachedDocumentWithoutThePreferenceIsNotLoaded() {
        let partial = SettingsListenState.initial.arrived(nil, fromCache: true)
            .arrived(SettingsDoc(imagePreference: nil), fromCache: true)
        #expect(!partial.loaded)
        let answered = partial.arrived(devicesOnly, fromCache: false)
        #expect(answered.loaded)
        #expect(answered.preference == .devicesOnly)
    }

    /// A failed listener is not called again: the settings are not loaded, and the last document stays.
    @Test func aFailedListenerIsNotLoaded() {
        let failed = SettingsListenState.initial.arrived(devicesOnly, fromCache: false).failing()
        #expect(!failed.loaded)
        #expect(failed.preference == .devicesOnly)
        #expect(!SettingsListenState.initial.failing().loaded)
    }
}

private func hostInputs(
    uid: String? = "u1", awake: Bool = true, settingsLoaded: Bool = true, preference: ImagePreference = .auto,
    config: TizaConfig = .defaults, configLoaded: Bool = true, online: Bool = true, devices: [String: DeviceDoc] = [:]
) -> EngineHostInputs {
    EngineHostInputs(
        uid: uid, awake: awake, settingsLoaded: settingsLoaded, preference: preference, config: config,
        configLoaded: configLoaded, online: online, devices: devices)
}

private func step(
    _ next: EngineHostInputs, from previous: EngineHostInputs? = nil, wasActive: Bool = false, at time: Double = now
) -> EngineHostStep {
    engineHostStep(from: previous, computerWasActive: wasActive, to: next, deviceId: "iphone", now: time)
}

/// Fix round 1: the engine host's decision. It runs the engine while the app is awake (not in the background), and
/// pokes it when what decides its recipe changes, including the computer's 24 h window lapsing by time alone, for
/// which it gives the time to step again.
@Suite struct EngineHostStepTests {
    @Test func itRunsWithAUserTheirSettingsTheConfigAndTheAppAwake() {
        #expect(step(hostInputs()).runFor == "u1")
        #expect(step(hostInputs(uid: nil)).runFor == nil)
        #expect(step(hostInputs(awake: false)).runFor == nil)
        #expect(step(hostInputs(settingsLoaded: false)).runFor == nil)
        #expect(step(hostInputs(configLoaded: false)).runFor == nil)
        #expect(step(hostInputs(uid: "u2")).runFor == "u2")
    }

    /// An engine that starts reads the queue anyway: nothing to poke.
    @Test func theFirstStepDoesNotPoke() {
        #expect(!step(hostInputs(devices: ["pc": computer(activeAgo: hour)])).poke)
    }

    @Test func whatDecidesTheRecipePokes() {
        let base = hostInputs()
        var config = TizaConfig.defaults
        config.cloudImagesEnabled = false
        for next in [
            hostInputs(preference: .cloud), hostInputs(settingsLoaded: false), hostInputs(config: config),
            hostInputs(online: false),
        ] {
            #expect(step(next, from: base).poke)
        }
        #expect(!step(base, from: base).poke)
    }

    /// The iPhone's own heartbeat every 5 minutes, or the computer's while it stays active, changes nothing.
    @Test func aHeartbeatThatKeepsTheComputerAsItWasDoesNotPoke() {
        let before = hostInputs(devices: ["pc": computer(activeAgo: hour), "iphone": DeviceDoc(kind: .ios, canReadLocal: false, lastActiveAt: now - 300_000)])
        let after = hostInputs(devices: ["pc": computer(activeAgo: 0), "iphone": DeviceDoc(kind: .ios, canReadLocal: false, lastActiveAt: now)])
        let s = step(after, from: before, wasActive: true)
        #expect(s.computerActive)
        #expect(!s.poke)
    }

    /// The review's finding: with slips captured near the end of the computer's 24 h, "Automatic" waits for it; when
    /// the window ends the engine must look again and read them in the cloud.
    @Test func theWindowLapsingByTimeAlonePokesAtItsEnd() throws {
        let pc = computer(activeAgo: 23 * hour)
        let inputs = hostInputs(devices: ["pc": pc])
        let first = step(inputs)
        #expect(first.computerActive)
        let end = try #require(first.wakeAt)
        #expect(end == pc.lastActiveAt + 24 * hour + 1)
        // Just before the end nothing changes; at the end the same inputs give no computer, and a poke.
        let before = step(inputs, from: inputs, wasActive: true, at: end - 1)
        #expect(before.computerActive && !before.poke)
        let at = step(inputs, from: inputs, wasActive: true, at: end)
        #expect(!at.computerActive)
        #expect(at.poke)
        #expect(at.wakeAt == nil)
        // The routing at that moment reads in the cloud.
        #expect(!iosRouting(preference: .auto, config: .defaults, devices: ["pc": pc], deviceId: "iphone", online: true, forceCloud: false, now: end).localReaderActiveWithin24h)
    }

    /// The same lapse seen first by a heartbeat that came after it: the flag the host kept says it changed.
    @Test func aLapseSeenByALaterHeartbeatPokes() {
        let pc = computer(activeAgo: 25 * hour)
        let before = hostInputs(devices: ["pc": pc, "iphone": DeviceDoc(kind: .ios, canReadLocal: false, lastActiveAt: now - 300_000)])
        let after = hostInputs(devices: ["pc": pc, "iphone": DeviceDoc(kind: .ios, canReadLocal: false, lastActiveAt: now)])
        #expect(step(after, from: before, wasActive: true).poke)
    }

    @Test func aComputerComingBackPokes() {
        let base = hostInputs()
        let s = step(hostInputs(devices: ["pc": computer(activeAgo: 0)]), from: base, wasActive: false)
        #expect(s.computerActive && s.poke)
    }

    /// The flag turns false when the last active reader's window ends: an earlier reader's end changes nothing.
    @Test func theWindowEndIsTheLastActiveReaders() {
        let late = computer(activeAgo: hour)
        let devices = ["pc": computer(activeAgo: 23 * hour), "laptop": late]
        #expect(computerWindowEnd(devices: devices, deviceId: "iphone", now: now) == late.lastActiveAt + 24 * hour + 1)
        // Readers that do not count: one past its 24 h, one that does not read locally, this device's own card.
        let none = [
            "old": computer(activeAgo: 24 * hour + 1), "phone": computer(activeAgo: 0, canReadLocal: false),
            "iphone": DeviceDoc(kind: .ios, canReadLocal: true, lastActiveAt: now),
        ]
        #expect(computerWindowEnd(devices: none, deviceId: "iphone", now: now) == nil)
        #expect(step(hostInputs(devices: none)).wakeAt == nil)
    }
}

@Suite struct ReadStatusLineTests {
    private let reading = EngineProgress(slipId: "TCKT0001-3", done: 3, total: 12, recipe: .cloud)

    /// The line with the settings loaded and the connection the decision implies.
    private func line(
        _ decision: RecipeDecision, imagesToCloud: Bool, waiting: Bool = true, progress: EngineProgress? = nil
    ) -> ReadStatusLine? {
        readStatusLine(
            decision: decision, imagesToCloud: imagesToCloud, settingsLoaded: true, online: decision != .wait(.offline),
            waiting: waiting, progress: progress)
    }

    @Test func waitingSlipsSayWhyTheyWait() {
        #expect(line(.wait(.offline), imagesToCloud: true) == .offline)
        #expect(line(.wait(.waitingForComputer), imagesToCloud: true) == .waitingForComputer)
        #expect(line(.wait(.waitingForComputer), imagesToCloud: false) == .waitingForComputerDevicesOnly)
        #expect(line(.none, imagesToCloud: false) == .noReader)
    }

    /// The wait is about this ticket: it comes before the engine's progress on other slips.
    @Test func theWaitComesBeforeTheProgress() {
        #expect(line(.wait(.offline), imagesToCloud: true, progress: reading) == .offline)
        #expect(line(.none, imagesToCloud: false, progress: reading) == .noReader)
    }

    /// As the web's notice: with nothing waiting there is nothing to wait for.
    @Test func nothingWaitingNoWaitNotice() {
        #expect(line(.wait(.offline), imagesToCloud: true, waiting: false) == nil)
        #expect(line(.none, imagesToCloud: false, waiting: false) == nil)
    }

    /// Web 25098c6 and 807e8f3: without the saved settings the router assumes "Only my devices" and the real preference
    /// is not known, so "No device can read" or "Only my devices: the slips wait" may not be true. Online the slips
    /// wait for the settings; offline, for the connection.
    @Test func withoutTheSettingsTheSlipsWaitForThemOrForTheConnection() {
        for decision in [RecipeDecision.none, .wait(.waitingForComputer)] {
            #expect(
                readStatusLine(
                    decision: decision, imagesToCloud: false, settingsLoaded: false, online: true, waiting: true,
                    progress: nil) == .waitingForSettings)
            #expect(
                readStatusLine(
                    decision: decision, imagesToCloud: false, settingsLoaded: false, online: false, waiting: true,
                    progress: reading) == .offline)
            #expect(
                readStatusLine(
                    decision: decision, imagesToCloud: false, settingsLoaded: false, online: true, waiting: false,
                    progress: nil) == nil)
        }
    }

    @Test func theCloudRecipeShowsTheProgressOrWhatComesNext() {
        #expect(line(.cloud, imagesToCloud: true, progress: reading) == .reading(done: 3, total: 12))
        #expect(line(.cloud, imagesToCloud: true) == .nextInCloud)
        #expect(line(.cloud, imagesToCloud: true, waiting: false) == .nextInCloud)
        // The engine has nothing to do (slipId nil): no "Reading".
        let idle = EngineProgress(slipId: nil, done: 12, total: 12, recipe: nil)
        #expect(line(.cloud, imagesToCloud: true, waiting: false, progress: idle) == .nextInCloud)
    }

    /// The engine read a slip of another ticket the teacher sent to the cloud: its progress shows here too, as in the
    /// web's panel.
    @Test func theProgressShowsWithAnyRecipeOfThisTicket() {
        #expect(
            line(.wait(.waitingForComputer), imagesToCloud: true, waiting: false, progress: reading)
                == .reading(done: 3, total: 12))
    }

    @Test func theLocalRecipeShowsNothing() {
        #expect(line(.local(reading2: .nano, arbiter: false), imagesToCloud: true) == nil)
    }
}

@Suite struct CloudOfferTests {
    @Test func withoutCloudImagesThereIsNoButton() {
        let offer = cloudOffer([queue(slipDoc(1))], forced: false, pending: [:], imagesToCloud: false, online: true, lists: lists, policy: policy)
        #expect(offer == .hidden)
    }

    @Test func pendingSlipsOfferTheButtonAndThenSayTheCloudReadsThem() {
        let slips = [queue(slipDoc(1)), settled(2)]
        #expect(
            cloudOffer(slips, forced: false, pending: [:], imagesToCloud: true, online: true, lists: lists, policy: policy)
                == .button(nothingLeft: false))
        #expect(cloudOffer(slips, forced: true, pending: [:], imagesToCloud: true, online: true, lists: lists, policy: policy) == .reading)
    }

    @Test func settledSlipsOfferNothing() {
        let slips = [settled(1), settled(2)]
        #expect(cloudOffer(slips, forced: false, pending: [:], imagesToCloud: true, online: true, lists: lists, policy: policy) == .hidden)
        #expect(cloudOffer(slips, forced: true, pending: [:], imagesToCloud: true, online: true, lists: lists, policy: policy) == .hidden)
    }

    /// The button appears where pressing it gives the cloud something to read: the exhausted cloud keys it re-arms
    /// (cloudRearmFor) count, so a ticket whose readings all ran out still offers it.
    @Test func exhaustedSlipsOfferTheButtonThatReArmsThem() throws {
        let slip = exhausted(1)
        #expect(!cloudWorkLeft(slip, pending: nil, lists: lists, policy: policy))
        #expect(
            cloudOffer([slip], forced: false, pending: [:], imagesToCloud: true, online: true, lists: lists, policy: policy)
                == .button(nothingLeft: false))
        let mark = try #require(cloudRearmFor(slip.slip))
        #expect(
            cloudOffer([slip], forced: true, pending: [slip.id: mark], imagesToCloud: true, online: true, lists: lists, policy: policy)
                == .reading)
        // Sent before, and the request has nothing left: the page says so and offers a new one.
        #expect(
            cloudOffer([slip], forced: true, pending: [:], imagesToCloud: true, online: true, lists: lists, policy: policy)
                == .button(nothingLeft: true))
    }

    /// Web a6e2792: offline, the cloud recipe waits, so a ticket sent to the cloud says neither that its slips are read
    /// in the cloud now nor that no cloud reading is left to try; the offline notice stays. With work left there is
    /// neither text nor button, as the web; with nothing left the button stays, without "nothing left".
    @Test func offlineASentTicketClaimsNothing() throws {
        let pending = [queue(slipDoc(1)), settled(2)]
        #expect(
            cloudOffer(pending, forced: true, pending: [:], imagesToCloud: true, online: false, lists: lists, policy: policy)
                == .hidden)
        let slip = exhausted(1)
        let mark = try #require(cloudRearmFor(slip.slip))
        #expect(
            cloudOffer([slip], forced: true, pending: [slip.id: mark], imagesToCloud: true, online: false, lists: lists, policy: policy)
                == .hidden)
        #expect(
            cloudOffer([slip], forced: true, pending: [:], imagesToCloud: true, online: false, lists: lists, policy: policy)
                == .button(nothingLeft: false))
        // Not sent: offline the button is offered as online.
        #expect(
            cloudOffer(pending, forced: false, pending: [:], imagesToCloud: true, online: false, lists: lists, policy: policy)
                == .button(nothingLeft: false))
    }

    @Test func theMarksAreThoseOfTheOpenSlipsWithExhaustedCloudKeys() {
        let marks = cloudRearmMarks([exhausted(1), settled(2), queue(slipDoc(3))])
        #expect(marks.keys.sorted() == ["TCKT0001-1"])
        #expect(marks["TCKT0001-1"] == cloudRearmFor(exhausted(1).slip))
    }
}

@Suite struct ReadPageStateTests {
    @Test func automaticWithTheComputerActiveWaitsAndOffersTheCloud() {
        let r = routing(.auto, devices: ["pc": computer(activeAgo: hour)])
        let page = readPageState(
            [queue(slipDoc(1)), settled(2)], routing: r, settingsLoaded: true, forced: false, pending: [:], progress: nil, config: .defaults)
        #expect(page.statuses[0] == Array(repeating: .pending, count: 5))
        #expect(page.statuses[1] == Array(repeating: .accepted, count: 5))
        #expect(page.line == .waitingForComputer)
        #expect(page.offer == .button(nothingLeft: false))
    }

    /// "Read now in the cloud" is rule 2 of chooseRecipe: the ticket goes to the cloud at once.
    @Test func sentToTheCloudItReadsThere() {
        let r = routing(.auto, devices: ["pc": computer(activeAgo: hour)])
        let page = readPageState([queue(slipDoc(1))], routing: r, settingsLoaded: true, forced: true, pending: [:], progress: nil, config: .defaults)
        #expect(page.line == .nextInCloud)
        #expect(page.offer == .reading)
    }

    @Test func onlyMyDevicesWithoutAComputerHasNoReader() {
        let page = readPageState(
            [queue(slipDoc(1))], routing: routing(.devicesOnly), settingsLoaded: true, forced: false, pending: [:], progress: nil,
            config: .defaults)
        #expect(page.line == .noReader)
        #expect(page.offer == .hidden)
    }

    @Test func onlyMyDevicesWithAComputerWaitsForIt() {
        let r = routing(.devicesOnly, devices: ["pc": computer(activeAgo: hour)])
        let page = readPageState([queue(slipDoc(1))], routing: r, settingsLoaded: true, forced: false, pending: [:], progress: nil, config: .defaults)
        #expect(page.line == .waitingForComputerDevicesOnly)
    }

    @Test func cloudOfflineWaits() {
        let page = readPageState(
            [queue(slipDoc(1))], routing: routing(.cloud, online: false), settingsLoaded: true, forced: false, pending: [:], progress: nil,
            config: .defaults)
        #expect(page.line == .offline)
    }

    /// Sent to the cloud, then offline (airplane mode after "Read now in the cloud"): the page says only that the
    /// slips wait for the connection.
    @Test func sentToTheCloudThenOfflineOnlyWaits() {
        let page = readPageState(
            [queue(slipDoc(1))], routing: routing(.auto, online: false), settingsLoaded: true, forced: true, pending: [:],
            progress: nil, config: .defaults)
        #expect(page.line == .offline)
        #expect(page.offer == .hidden)
    }

    /// Without the saved settings the routing is "Only my devices" (iosRouting with nil): the page waits for the
    /// settings online and for the connection offline, and offers no cloud.
    @Test func withoutTheSettingsThePageWaitsForThem() {
        for (online, line) in [(true, ReadStatusLine.waitingForSettings), (false, .offline)] {
            for devices in [[:], ["pc": computer(activeAgo: hour)]] {
                let page = readPageState(
                    [queue(slipDoc(1))], routing: routing(nil, devices: devices, online: online), settingsLoaded: false,
                    forced: false, pending: [:], progress: nil, config: .defaults)
                #expect(page.line == line, "online \(online), \(devices.count) devices")
                #expect(page.offer == .hidden)
            }
        }
    }

    @Test func aFailedAttemptShowsPendingRetrying() {
        let failed = RoleAttempts(
            count: 1, failures: 1, nextAt: now + 60_000, exhausted: false, lastFailure: "model_error", models: [M31])
        let slip = queue(slipDoc(1, attempts: SlipAttempts(captureId: "cap-1", log: ["cloud:boxes_view": failed], exhaustedBoxes: [])))
        let page = readPageState([slip], routing: routing(.cloud), settingsLoaded: true, forced: false, pending: [:], progress: nil, config: .defaults)
        #expect(page.statuses[0] == Array(repeating: .pendingRetrying, count: 5))
    }
}

@Suite struct LeaseTests {
    @Test func whatTheCacheShowsAndTheServerDoesNotIsOffline() {
        let other = slipDoc(1, captureId: "older")
        #expect(leaseDecision(cachedCaptureId: "cap-1", cachedPendingWrites: true, server: nil, captureId: "cap-1", deviceId: "me", now: now).result == .offline)
        #expect(leaseDecision(cachedCaptureId: "cap-1", cachedPendingWrites: true, server: other, captureId: "cap-1", deviceId: "me", now: now).result == .offline)
        // A cache without the slip, or with another capture, says nothing: the server decides.
        for cached in [nil, "older"] {
            for pending in [false, true] {
                let d = leaseDecision(
                    cachedCaptureId: cached, cachedPendingWrites: pending, server: slipDoc(1), captureId: "cap-1",
                    deviceId: "me", now: now)
                #expect(d.result == .claimed)
            }
        }
    }

    @Test func aMissingOrOlderSlipIsStale() {
        #expect(leaseDecision(cachedCaptureId: nil, cachedPendingWrites: false, server: nil, captureId: "cap-1", deviceId: "me", now: now).result == .stale)
        let newer = slipDoc(1, captureId: "newer")
        let d = leaseDecision(cachedCaptureId: "older", cachedPendingWrites: false, server: newer, captureId: "cap-1", deviceId: "me", now: now)
        #expect(d.result == .stale)
        #expect(d.claim == nil)
    }

    @Test func anotherDevicesLiveClaimIsTaken() {
        let held = slipDoc(1, claim: SlipClaim(deviceId: "pc", until: now + 1))
        let d = leaseDecision(cachedCaptureId: "cap-1", cachedPendingWrites: true, server: held, captureId: "cap-1", deviceId: "me", now: now)
        #expect(d.result == .taken)
        #expect(d.claim == nil)
    }

    @Test func noClaimAnExpiredOneOrOursIsClaimedForTheLease() {
        let claims: [SlipClaim?] = [nil, SlipClaim(deviceId: "pc", until: now), SlipClaim(deviceId: "me", until: now + 5)]
        for claim in claims {
            let d = leaseDecision(cachedCaptureId: "cap-1", cachedPendingWrites: true, server: slipDoc(1, claim: claim), captureId: "cap-1", deviceId: "me", now: now)
            #expect(d.result == .claimed)
            #expect(d.claim == SlipClaim(deviceId: "me", until: now + leaseMs))
        }
    }

    /// Ruling R7a: every time the app writes is integer epoch ms.
    @Test func theLeaseEndIsAnIntegerTime() {
        let d = leaseDecision(cachedCaptureId: nil, cachedPendingWrites: false, server: slipDoc(1), captureId: "cap-1", deviceId: "me", now: now + 0.6)
        #expect(d.claim?.until == now + 1 + leaseMs)
    }

    /// Fix round 2 (the live claim race): a transaction reads the server, ahead of this device's own write queue. Right
    /// after a capture on this iPhone the server still has the slip's old capture (or none) while the cache shows the
    /// new one, with the capture still pending. That case, and only that one, is the transaction's `offline`; the
    /// repository then waits for the slip's own writes and tries again.
    @Test func theCacheIsAheadOnlyWithThisDevicesPendingCapture() {
        let old = slipDoc(1, captureId: "older")
        #expect(cacheAheadOfServer(cachedCaptureId: "cap-1", cachedPendingWrites: true, server: old, captureId: "cap-1"))
        #expect(cacheAheadOfServer(cachedCaptureId: "cap-1", cachedPendingWrites: true, server: nil, captureId: "cap-1"))
        #expect(!cacheAheadOfServer(cachedCaptureId: "cap-1", cachedPendingWrites: true, server: slipDoc(1), captureId: "cap-1"))
        #expect(!cacheAheadOfServer(cachedCaptureId: nil, cachedPendingWrites: false, server: old, captureId: "cap-1"))
        #expect(!cacheAheadOfServer(cachedCaptureId: "older", cachedPendingWrites: true, server: old, captureId: "cap-1"))
        // The transaction's decision is `offline` exactly then, and never writes a claim on another capture.
        let caches: [String?] = [nil, "cap-1", "older"]
        let servers: [SlipDoc?] = [nil, old, slipDoc(1), slipDoc(1, claim: SlipClaim(deviceId: "pc", until: now + 1))]
        for cached in caches {
            for pending in [false, true] {
                for server in servers {
                    let d = leaseDecision(cachedCaptureId: cached, cachedPendingWrites: pending, server: server, captureId: "cap-1", deviceId: "me", now: now)
                    let ahead = cacheAheadOfServer(cachedCaptureId: cached, cachedPendingWrites: pending, server: server, captureId: "cap-1")
                    #expect((d.result == .offline) == ahead, "\(String(describing: cached)) \(pending) \(String(describing: server?.captureId))")
                    if d.claim != nil { #expect(server?.captureId == "cap-1") }
                }
            }
        }
    }

    /// Fix round 3: the cache behind, not ahead. Another device replaced the capture on the server and this device's
    /// cache has not heard yet; nothing of this device is pending, so waiting would change nothing: `stale`, and the
    /// engine skips the outdated capture until its slip changes.
    @Test func aCacheBehindTheServerIsStale() {
        let newer = slipDoc(1, captureId: "newer")
        for server in [newer, nil] {
            #expect(!cacheAheadOfServer(cachedCaptureId: "cap-1", cachedPendingWrites: false, server: server, captureId: "cap-1"))
            let d = leaseDecision(cachedCaptureId: "cap-1", cachedPendingWrites: false, server: server, captureId: "cap-1", deviceId: "me", now: now)
            #expect(d.result == .stale)
            #expect(d.claim == nil)
        }
    }

    /// Fix round 3: the wait for this device's own capture is the claim deadline left, minus room for the second
    /// transaction; none when that is spent.
    @Test func theOwnCaptureWaitIsWhatTheClaimDeadlineLeaves() {
        #expect(ownCaptureWaitMs(claimRequestedAt: now, now: now) == claimTimeoutMs - leaseRetryReserveMs)
        #expect(ownCaptureWaitMs(claimRequestedAt: now, now: now + 10_000) == claimTimeoutMs - leaseRetryReserveMs - 10_000)
        #expect(ownCaptureWaitMs(claimRequestedAt: now, now: now + claimTimeoutMs - leaseRetryReserveMs) == 0)
        #expect(ownCaptureWaitMs(claimRequestedAt: now, now: now + claimTimeoutMs + 1) == 0)
        #expect(leaseRetryReserveMs == 3_000)
    }

    /// Fix round 1, (c): a release drops only the very claim its store wrote. A stopped engine's release that lands
    /// after a newer engine of this same device claimed the slip again finds a later `until` and leaves it.
    @Test func onlyTheClaimThisStoreWroteIsReleased() {
        let mine = SlipClaim(deviceId: "me", until: now + leaseMs)
        #expect(releasesClaim(slipDoc(1, claim: mine), mine: mine))
        let newer = SlipClaim(deviceId: "me", until: now + 5_000 + leaseMs)
        #expect(!releasesClaim(slipDoc(1, claim: newer), mine: mine))
        #expect(!releasesClaim(slipDoc(1, claim: SlipClaim(deviceId: "pc", until: mine.until)), mine: mine))
        #expect(!releasesClaim(slipDoc(1), mine: mine))
        #expect(!releasesClaim(nil, mine: mine))
    }

    /// The token is what leaseDecision writes: a renewal's claim replaces it, and that one is released.
    @Test func aRenewedClaimIsTheOneReleased() throws {
        let first = try #require(
            leaseDecision(cachedCaptureId: nil, cachedPendingWrites: false, server: slipDoc(1), captureId: "cap-1", deviceId: "me", now: now).claim)
        let held = slipDoc(1, claim: first)
        let renewed = try #require(
            leaseDecision(cachedCaptureId: nil, cachedPendingWrites: false, server: held, captureId: "cap-1", deviceId: "me", now: now + renewMs).claim)
        #expect(releasesClaim(slipDoc(1, claim: renewed), mine: renewed))
        #expect(!releasesClaim(slipDoc(1, claim: renewed), mine: first))
    }

    @Test func theSlipUpdatesReadBack() throws {
        let claim = SlipClaim(deviceId: "me", until: now + leaseMs)
        let spent = RoleAttempts(count: 2, failures: 1, nextAt: now + 240_000, exhausted: false, lastFailure: "bad_json", models: [M31, M35])
        let attempts = SlipAttempts(captureId: "cap-1", log: ["cloud:boxes_view": spent], exhaustedBoxes: [3])
        let rearm = CloudRearm(captureId: "cap-1", keys: ["cloud:boxes_view": RearmKey(count: 4, nextAt: now)])
        var data = slipDoc(1).data()
        for update in [SlipDoc.claimUpdate(claim), SlipDoc.attemptsUpdate(attempts), SlipDoc.cloudRearmUpdate(rearm)] {
            #expect(update.count == 1)
            data.merge(update) { _, new in new }
        }
        let back = try #require(SlipDoc(data: data))
        #expect(back.claim == claim)
        #expect(back.attempts == attempts)
        #expect(back.cloudRearm == rearm)
        #expect((data["claim"] as? [String: Any])?["until"] as? Int64 == Int64(now + leaseMs))
        #expect(SlipDoc.claimUpdate(nil)["claim"] is NSNull)
    }
}

/// How saveAttempts writes the log, as the web's saveAttempts since 4bb919e (web/test/repoFirestore.test.ts, "saveAttempts:
/// por clave…"): with the same capture's attempts in the cache, or none, per key (`attempts.captureId`, the whole
/// `attempts.exhaustedBoxes`, and `attempts.log.<key>` only for the keys this reading noted), so a key another reader
/// noted meanwhile stays; with another capture's attempts, or without the slip in the cache, the whole field.
@Suite struct AttemptsSaveTests {
    private func entry(_ model: String) -> RoleAttempts {
        RoleAttempts(count: 1, failures: 0, nextAt: now + 60_000, exhausted: false, lastFailure: nil, models: [model])
    }

    /// This reading's log: the view key came with the queue (another reader noted it); the reversed one, this reading.
    private var attempts: SlipAttempts {
        SlipAttempts(
            captureId: "cap-1", log: ["cloud:boxes_view": entry(M31), "cloud:boxes_view_reversed": entry(M35)],
            exhaustedBoxes: [2])
    }

    private func cached(_ stored: SlipAttempts?) -> [String: Any] {
        var data = slipDoc(1).data()
        data["attempts"] = stored.map { $0.data() }
        return data
    }

    @Test func withTheSameCapturesAttemptsOnlyTheTouchedKeysAreWritten() throws {
        let stored = SlipAttempts(captureId: "cap-1", log: ["cloud:boxes_view": entry(M31)], exhaustedBoxes: [])
        let updates = SlipDoc.attemptsSave(cached: cached(stored), attempts, touched: ["cloud:boxes_view_reversed"])
        #expect(updates.map(\.path) == [
            ["attempts", "captureId"], ["attempts", "exhaustedBoxes"], ["attempts", "log", "cloud:boxes_view_reversed"],
        ])
        #expect(updates[0].value as? String == "cap-1")
        #expect(updates[1].value as? [Int64] == [2])
        let back = try #require(SlipDoc(data: applying(updates, to: cached(stored))))
        #expect(back.attempts == attempts)
    }

    @Test func withoutAttemptsInTheCacheAlsoPerKey() {
        for data in [cached(nil), { var d = cached(nil); d["attempts"] = NSNull(); return d }()] {
            let updates = SlipDoc.attemptsSave(cached: data, attempts, touched: ["cloud:boxes_view_reversed"])
            #expect(updates.map(\.path).first == ["attempts", "captureId"])
            #expect(updates.count == 3)
        }
    }

    @Test func withAnotherCapturesAttemptsOrNoSlipInTheCacheTheWholeField() throws {
        let other = SlipAttempts(captureId: "cap-0", log: ["cloud:boxes_view": entry(M31)], exhaustedBoxes: [1])
        for data in [cached(other), nil] {
            let updates = SlipDoc.attemptsSave(cached: data, attempts, touched: ["cloud:boxes_view_reversed"])
            #expect(updates.map(\.path) == [["attempts"]])
            let back = try #require(SlipDoc(data: applying(updates, to: cached(other))))
            #expect(back.attempts == attempts)
        }
    }

    /// The keys carry `:` and `#`: each is one component of the path, never split on dots. A key noted twice goes
    /// once, and a touched key the log lacks is not written, as the web's `if (log[key])`.
    @Test func eachKeyIsOneComponent() {
        var log = attempts
        log.log["cloud:per_box#3"] = entry(M35)
        let updates = SlipDoc.attemptsSave(
            cached: cached(nil), log, touched: ["cloud:per_box#3", "cloud:per_box#3", "cloud:per_box#4"])
        #expect(updates.map(\.path) == [["attempts", "captureId"], ["attempts", "exhaustedBoxes"], ["attempts", "log", "cloud:per_box#3"]])
    }

    /// The point of it: a key another reader of the capture saved after this reading started stays.
    @Test func anotherReadersKeyStays() throws {
        let nano = entry("gemini-nano")
        let server = SlipAttempts(
            captureId: "cap-1", log: ["cloud:boxes_view": entry(M31), "nano:boxes_view": nano], exhaustedBoxes: [])
        let updates = SlipDoc.attemptsSave(cached: cached(server), attempts, touched: ["cloud:boxes_view_reversed"])
        let back = try #require(SlipDoc(data: applying(updates, to: cached(server))))
        #expect(back.attempts.log["nano:boxes_view"] == nano)
        #expect(back.attempts.log["cloud:boxes_view_reversed"] == entry(M35))
        #expect(back.attempts.exhaustedBoxes == [2])
    }
}

@Suite struct CloudSchemaTests {
    @Test func theReadingSchemaKeepsItsShapeAndTheNumberingBecomesAPlainInteger() throws {
        let input = ReadBoxesViewInput(boxes: [(n: 1, type: .integer), (n: 2, type: .choice), (n: 3, type: .word)], language: .es)
        let schema = try #require(cloudSchema(ReadBoxesViewTask.schema(input)))
        let answer = CloudSchema.object([CloudProperty("box", .integer), CloudProperty("text", .string)], optional: [])
        #expect(schema == .object([CloudProperty("answers", .array(answer))], optional: []))
    }

    @Test func theTextSchema() {
        #expect(cloudSchema(textSchema) == .object([CloudProperty("text", .string)], optional: []))
    }

    @Test func stringEnumsOptionalPropertiesAndTheOtherTypes() {
        let json: JSONValue = .object([
            "type": .string("object"),
            "properties": .object([
                "pick": .object(["type": .string("string"), "enum": .array([.string("A"), .string(""), .string("B")])]),
                "ok": .object(["type": .string("boolean")]),
                "share": .object(["type": .string("number")]),
            ]),
            "required": .array([.string("pick")]),
        ])
        let expected = CloudSchema.object(
            [CloudProperty("ok", .boolean), CloudProperty("pick", .enumeration(["A", "", "B"])), CloudProperty("share", .number)],
            optional: ["ok", "share"])
        #expect(cloudSchema(json) == expected)
    }

    /// What the converted subset does not have fails, so the call fails instead of losing a rule.
    @Test func anythingElseIsNotConverted() {
        let bad: [JSONValue] = [
            .object(["anyOf": .array([.object(["type": .string("string")]), .object(["type": .string("null")])])]),
            .object(["type": .array([.string("string"), .string("null")])]),
            .object(["type": .string("string"), "minLength": .number(1)]),
            .object(["type": .string("integer"), "enum": .array([.number(1.5)])]),
            .object(["type": .string("string"), "enum": .array([.number(1)])]),
            .object(["type": .string("array")]),
            .object(["type": .string("object"), "properties": .object([:]), "required": .array([.string("x")])]),
            .object(["type": .string("null")]),
            .string("string"),
        ]
        for json in bad { #expect(cloudSchema(json) == nil, "\(json)") }
    }
}

/// The shape of FirebaseAILogic 12.19.3's GenerateContentError: a Swift enum that is not a CustomNSError, so the NSError
/// it bridges to has no NSUnderlyingErrorKey, and what `.internalError` wraps is out of `isNetworkFailure`'s reach.
private enum SDKShapedError: Error {
    case internalError(underlying: any Error)
    case promptBlocked
}

@Suite struct ClientErrorTests {
    @Test func theSDKWrapperHidesTheCut() {
        #expect(!isNetworkFailure(SDKShapedError.internalError(underlying: URLError(.notConnectedToInternet))))
    }

    /// Ruling R9a: the client throws the transport error itself, so the engine probes instead of spending a retry.
    @Test func aWrappedURLErrorIsThrownItself() throws {
        for code in [URLError.Code.notConnectedToInternet, .timedOut, .networkConnectionLost, .cannotFindHost] {
            let cut = URLError(code)
            let thrown = surfacedNetworkError(SDKShapedError.internalError(underlying: cut), wrapped: cut)
            #expect(isNetworkFailure(thrown))
            #expect((try #require(thrown as? URLError)).code == code)
        }
    }

    /// Auth refreshing its token offline: FIRAuthErrorDomain 17020 with the URLError under NSUnderlyingErrorKey.
    @Test func aWrappedChainKeepsItsUnderlyingError() {
        let auth = NSError(
            domain: "FIRAuthErrorDomain", code: 17020, userInfo: [NSUnderlyingErrorKey: URLError(.notConnectedToInternet)])
        let thrown = surfacedNetworkError(SDKShapedError.internalError(underlying: auth), wrapped: auth)
        #expect(isNetworkFailure(thrown))
        #expect((thrown as NSError).domain == "FIRAuthErrorDomain")
    }

    /// A server's answer (BackendError, a CustomNSError with the HTTP code) and the SDK's own errors stay as they are.
    @Test func anythingElseIsTheSDKsError() {
        let backend = NSError(domain: "com.google.firebase.firebaseai.BackendError", code: 429)
        let wrapped = SDKShapedError.internalError(underlying: backend)
        #expect(surfacedNetworkError(wrapped, wrapped: backend) is SDKShapedError)
        #expect(surfacedNetworkError(SDKShapedError.promptBlocked, wrapped: nil) is SDKShapedError)
    }

    @Test func theCallLogOutcome() {
        #expect(callOutcome(nil) == "ok")
        #expect(callOutcome(URLError(.timedOut)) == "timeout")
        let deep = NSError(domain: "FIRAuthErrorDomain", code: 17020, userInfo: [NSUnderlyingErrorKey: URLError(.timedOut)])
        #expect(callOutcome(deep) == "timeout")
        #expect(callOutcome(URLError(.notConnectedToInternet)) == "network")
        #expect(callOutcome(NSError(domain: "FIRFirestoreErrorDomain", code: 14)) == "network")
        #expect(
            callOutcome(NSError(domain: "com.google.firebase.firebaseai.BackendError", code: 429))
                == "error com.google.firebase.firebaseai.BackendError 429")
        #expect(callOutcome(URLError(.badServerResponse)) == "error \(NSURLErrorDomain) \(URLError.Code.badServerResponse.rawValue)")
    }
}

@Suite struct ReadingCallContextTests {
    /// Keeps the role each call ran with.
    private final class RoleClient: ModelClient, @unchecked Sendable {
        private let lock = NSLock()
        private var seen: [ReaderRole?] = []
        var roles: [ReaderRole?] { lock.withLock { seen } }
        func generate(_ call: ModelCall) async throws -> ModelResponse {
            let role = ReadingCallContext.role
            lock.withLock { seen.append(role) }
            return ModelResponse(text: "{\"answers\":[]}", source: .inCloud)
        }
    }

    private let slip = SlipToRead(
        boxes: [(n: 1, type: .integer, jpeg: Data("box 1".utf8)), (n: 2, type: .choice, jpeg: Data("box 2".utf8))],
        boxesView: Data("view".utf8), boxesViewReversed: Data("reversed".utf8), language: .es)

    @Test func readViewTellsTheClientItsRole() async {
        let client = RoleClient()
        _ = await readView(client, role: .cloudBoxesView, slip: slip, model: M31) { 0 }
        _ = await readView(client, role: .cloudBoxesViewReversed, slip: slip, model: M35) { 0 }
        #expect(client.roles == [.cloudBoxesView, .cloudBoxesViewReversed])
        #expect(ReadingCallContext.role == nil)
    }
}
