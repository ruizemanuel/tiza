import FirebaseAppCheck
import FirebaseCore
import SwiftUI

@main
struct TizaLabApp: App {
    @StateObject private var store = ResultStore()

    init() {
        // Sin GoogleService-Info.plist la app abre igual y los experimentos de modelos lo informan.
        guard Bundle.main.url(forResource: "GoogleService-Info", withExtension: "plist") != nil else { return }
        // App Check con el proveedor de depuración; se instala antes de configurar Firebase.
        AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
        FirebaseApp.configure()
        // El debug token se registra a mano en la consola de Firebase (ver README).
        print("TizaLab App Check debug token: \(ModelExperiments.debugToken() ?? "unavailable")")
    }

    var body: some Scene {
        WindowGroup {
            LabView()
                .environmentObject(store)
        }
    }
}
