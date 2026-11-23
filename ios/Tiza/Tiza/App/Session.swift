import FirebaseAuth
import FirebaseCore
import FirebaseFirestore
import Foundation
import Observation
import TizaCore

/// What the whole app shares, as `SessionProvider` of web/src/app/session.tsx: the user, their settings and devices,
/// the project config from Remote Config and the connection. It exists only when Firebase is configured.
///
/// - `settings` are the saved ones with the web's default filled in ("Automatic" when the teacher has saved no
///   preference). `settingsLoaded` says they are this user's: false until their listener first answers, and false
///   again if it fails. The image preference never carries over from one account to another.
/// - What was read belongs to the user who read it: a change of account drops it before listening again, the names
///   opened on this iPhone included.
/// - `engine` reads the slip queue in the cloud while there is a user, their settings and the config have arrived, and
///   the app is not in the background: every change of what it follows goes to it (`syncEngine`).
/// - The image retention (plan D16) is asked for when the app opens (a user arrives) and each time it comes to the
///   foreground; it runs once the config has arrived and the app is online (`syncRetention`), at most once an hour.
@MainActor @Observable final class Session {
    private(set) var user: User?
    /// Auth has reported the first user (or that there is none): until then the app shows nothing, so no screen sees a
    /// "no user" that changes right after.
    private(set) var authResolved = false
    private(set) var settings = SettingsDoc(imagePreference: .auto)
    private(set) var settingsLoaded = false
    private(set) var config = TizaConfig.defaults
    /// Remote Config has announced its first config (the last activated values or the defaults).
    private(set) var configLoaded = false
    private(set) var online = true
    /// The teacher's devices, by id.
    private(set) var devices: [String: DeviceDoc] = [:]
    /// The repository of the signed-in user; nil without one.
    private(set) var repo: FirestoreRepo?
    /// The rosters of the user's classes, opened on this iPhone. Home's class listener feeds it.
    let roster = RosterService()
    /// The student notes written on this iPhone, and what this app session learned of Apple's on-device model.
    let notes = NotesService()
    let deviceId: String
    /// The app is in the foreground. The Shell sets it from the scene phase; the heartbeat follows it.
    var scenePhaseActive = false {
        didSet {
            heartbeat.update(repo: repo, active: scenePhaseActive)
            if scenePhaseActive && !oldValue { retentionPending = true }
            syncRetention()
        }
    }
    /// The app is in the background. The Shell sets it from the scene phase; the reading engine runs while it is false,
    /// so it keeps reading while the app is only inactive (Control Center, the app switcher, a system alert).
    var scenePhaseBackground = true {
        didSet { syncEngine() }
    }

    let auth = AuthService()
    let connectivity: Connectivity
    /// This iPhone's reading engine.
    let engine: EngineHost

    /// The consensus policy of the project's config, as the web's review and results use it.
    var policy: ConsensusPolicy { ConsensusPolicy(arbiterAutoAccept: config.arbiterAutoAccept) }

    /// Whether a device that reads locally was active in the last 24 hours (spec §6.4, "Automatic").
    var localReaderActiveWithin24h: Bool {
        TizaCore.localReaderActiveWithin24h(Array(devices.values), now: epochMilliseconds())
    }

    @ObservationIgnored private let configService = ConfigService()
    @ObservationIgnored private let heartbeat: DeviceHeartbeat
    @ObservationIgnored private let retention = RetentionRunner()
    /// The app opened or came to the foreground, and no retention pass was asked for since.
    @ObservationIgnored private var retentionPending = false
    @ObservationIgnored private var authListener: (any NSObjectProtocol)?
    @ObservationIgnored private var listeners: [any ListenerRegistration] = []

    init() {
        deviceId = DeviceHeartbeat.deviceId()
        heartbeat = DeviceHeartbeat(deviceId: deviceId)
        connectivity = Connectivity(projectID: FirebaseApp.app()?.options.projectID)
        engine = EngineHost(deviceId: deviceId, connectivity: connectivity)
    }

    /// Starts listening to Auth, Remote Config and the connection. Once.
    func start() {
        guard authListener == nil else { return }
        authListener = Auth.auth().addStateDidChangeListener { [weak self] _, user in
            self?.userChanged(user)
        }
        configService.start { [weak self] config in
            guard let self else { return }
            configLoaded = true
            if self.config != config { self.config = config }
            syncEngine()
            syncRetention()
        }
        Task { [weak self, connectivity] in
            for await online in await connectivity.updates() {
                self?.online = online
                self?.syncEngine()
                self?.syncRetention()
            }
        }
    }

    private func userChanged(_ newUser: User?) {
        authResolved = true
        guard newUser?.uid != user?.uid else {
            user = newUser
            return
        }
        user = newUser
        for listener in listeners { listener.remove() }
        listeners = []
        settings = SettingsDoc(imagePreference: .auto)
        settingsLoaded = false
        devices = [:]
        roster.reset(uid: newUser?.uid)
        notes.reset(uid: newUser?.uid)
        repo = newUser.map { FirestoreRepo(uid: $0.uid) }
        heartbeat.update(repo: repo, active: scenePhaseActive)
        syncEngine()
        retentionPending = repo != nil
        syncRetention()
        guard let repo else { return }

        let uid = repo.uid
        listeners.append(
            repo.subscribeSettings(
                { [weak self] doc in Task { @MainActor in self?.settingsArrived(doc, uid: uid) } },
                onError: { [weak self] in Task { @MainActor in self?.settingsFailed(uid: uid) } }))
        listeners.append(
            repo.subscribeDevices { [weak self] entries in Task { @MainActor in self?.devicesArrived(entries, uid: uid) } })
    }

    private func settingsArrived(_ doc: SettingsDoc?, uid: String) {
        guard repo?.uid == uid else { return }
        let next = SettingsDoc(imagePreference: doc?.imagePreference ?? .auto)
        if settings != next { settings = next }
        settingsLoaded = true
        syncEngine()
    }

    private func settingsFailed(uid: String) {
        guard repo?.uid == uid else { return }
        settingsLoaded = false
        syncEngine()
    }

    private func devicesArrived(_ entries: FirestoreRepo.Entries<DeviceDoc>, uid: String) {
        guard repo?.uid == uid else { return }
        devices = Dictionary(entries.map { ($0.id, $0.doc) }, uniquingKeysWith: { first, _ in first })
        syncEngine()
    }

    /// Runs the retention pass asked for, once the app is in the foreground with a user, the config and a connection.
    private func syncRetention() {
        guard retentionPending, scenePhaseActive, configLoaded, online, let repo else { return }
        retentionPending = false
        retention.runIfDue(repo: repo, online: online, retentionDays: config.retentionDays, policy: policy)
    }

    /// Hands the engine what it follows; it ignores what did not change.
    private func syncEngine() {
        engine.update(
            EngineHostInputs(
                uid: repo?.uid, awake: !scenePhaseBackground, settingsLoaded: settingsLoaded,
                preference: settings.imagePreference ?? .auto, config: config, configLoaded: configLoaded, online: online,
                devices: devices))
    }
}
