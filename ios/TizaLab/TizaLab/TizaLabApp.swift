import FirebaseAppCheck
import FirebaseCore
import SwiftUI

@main
struct TizaLabApp: App {
    @StateObject private var store = ResultStore()

    init() {
        // Without GoogleService-Info.plist the app still opens and the model experiments report it.
        guard Bundle.main.url(forResource: "GoogleService-Info", withExtension: "plist") != nil else { return }
        // App Check with the debug provider; it is installed before configuring Firebase.
        AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
        FirebaseApp.configure()
        // The debug token is registered by hand in the Firebase console (see README).
        print("TizaLab App Check debug token: \(ModelExperiments.debugToken() ?? "unavailable")")
    }

    var body: some Scene {
        WindowGroup {
            LabView()
                .environmentObject(store)
        }
    }
}
