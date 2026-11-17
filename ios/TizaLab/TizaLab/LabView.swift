import ImageIO
import PhotosUI
import SwiftUI
import UIKit

/// Pantalla única del laboratorio: un botón por experimento, la lista de resultados y la exportación.
struct LabView: View {
    @EnvironmentObject private var store: ResultStore

    @State private var running: String?
    @State private var boxCount = 5
    @State private var slipPhoto: PhotosPickerItem?
    @State private var boxPhoto: PhotosPickerItem?
    @State private var boxesView: CGImage?
    @State private var boxes: [CGImage] = []
    /// Carpeta de la corrida de E6 que muestra la pantalla, por ejemplo `e6/20261116T150000`.
    @State private var boxesRun: String?
    @State private var exported: URL?
    @State private var message: String?

    private let debugToken = ModelExperiments.debugToken()

    var body: some View {
        NavigationStack {
            List {
                if !ModelExperiments.isConfigured {
                    Section {
                        Label("Falta GoogleService-Info.plist en el bundle: los experimentos de modelos no corren. Ver README.", systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.orange)
                    }
                }
                appCheckSection
                modelSection
                slipSection
                resultsSection
            }
            .navigationTitle("TizaLab")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    if let exported {
                        ShareLink(item: exported) { Label("Compartir JSON", systemImage: "square.and.arrow.up") }
                    } else {
                        Button("Exportar JSON") { export() }.disabled(store.results.isEmpty)
                    }
                }
            }
            .overlay(alignment: .bottom) {
                if let running {
                    Label("Corriendo \(running)…", systemImage: "hourglass")
                        .padding(10)
                        .background(.thinMaterial, in: Capsule())
                        .padding(.bottom, 8)
                }
            }
            .task { await Automation.runIfRequested(store: store) }
            .onChange(of: slipPhoto) { _, item in
                guard let item else { return }
                Task { await runSlip(item) }
            }
            .onChange(of: boxPhoto) { _, item in
                guard let item else { return }
                Task { await runBox(item) }
            }
        }
    }

    // MARK: - Secciones

    private var appCheckSection: some View {
        Section("App Check (proveedor de depuración)") {
            if let debugToken {
                Text(debugToken).font(.footnote.monospaced()).textSelection(.enabled)
                Button("Copiar el debug token") { UIPasteboard.general.string = debugToken }
            }
            experimentButton("Probar el canje del debug token", id: "E5-appcheck") {
                [await ModelExperiments.appCheckToken()]
            }
        }
    }

    private var modelSection: some View {
        Section("Modelos, por Firebase AI Logic") {
            experimentButton("E1 · Sesión híbrida (sistema, luego \(ModelExperiments.cloudModel))", id: "E1") {
                [await ModelExperiments.hybridText(prompt: ModelExperiments.shortPrompt)]
            }
            experimentButton("E2 · Sesión solo con el modelo del sistema", id: "E2") {
                [await ModelExperiments.localOnlySession(prompt: ModelExperiments.shortPrompt)]
            }
            experimentButton("E3 · Nota para la familia, 10 corridas", id: "E3") {
                await ModelExperiments.noteLatency(runs: 10)
            }
            experimentButton("E4 · E1 y E2 en modo avión", id: "E4") { await ModelRuns.airplane() }
            experimentButton("E5a · Texto a \(ModelExperiments.cloudModel)", id: "E5a") {
                [await ModelExperiments.cloudText()]
            }
            experimentButton("E5b · Imagen a \(ModelExperiments.cloudModel)", id: "E5b") {
                // El primer recorte de la última corrida de E6 si hay; si no, una imagen de prueba con un número.
                if let box = boxes.first, let jpeg = SlipRuns.jpeg(box) {
                    return [await ModelExperiments.cloudImage(jpeg, input: "source=E6 crop 1 of Documents/\(boxesRun ?? "?")")]
                }
                return [await ModelExperiments.cloudImage(SlipRuns.sampleBoxJPEG(), input: "source=sample image with the number 48")]
            }
        }
    }

    private var slipSection: some View {
        Section("Tira impresa (Vision)") {
            Stepper("Casilleros: \(boxCount)", value: $boxCount, in: 1...5)
            PhotosPicker(selection: $slipPhoto, matching: .images) {
                Label("E6 · Elegir la foto de una tira", systemImage: "qrcode.viewfinder")
            }
            if let boxesView {
                Image(decorative: boxesView, scale: 1).resizable().scaledToFit()
            }
            if !boxes.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(boxes.indices, id: \.self) { index in
                            Button {
                                Task { await read(boxes[index], label: "B\(index + 1)") }
                            } label: {
                                Image(decorative: boxes[index], scale: 1).resizable().scaledToFit().frame(height: 70).border(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                Text("Tocá un recorte para leerlo con Vision (E7).").font(.footnote).foregroundStyle(.secondary)
            }
            PhotosPicker(selection: $boxPhoto, matching: .images) {
                Label("E7 · Leer una foto como recorte", systemImage: "text.viewfinder")
            }
        }
    }

    private var resultsSection: some View {
        Section("Resultados (\(store.results.count))") {
            if let message { Text(message).font(.footnote).foregroundStyle(.secondary) }
            ForEach(Array(store.results.enumerated().reversed()), id: \.offset) { _, r in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Image(systemName: r.ok ? "checkmark.circle.fill" : "xmark.octagon.fill").foregroundStyle(r.ok ? .green : .red)
                        Text(r.id).bold()
                        Spacer()
                        if let ms = r.ms { Text("\(Int(ms)) ms").monospacedDigit().foregroundStyle(.secondary) }
                    }
                    Text(r.detail).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                    if let output = r.output { Text(output).font(.callout).textSelection(.enabled) }
                }
            }
            if !store.results.isEmpty {
                Button("Borrar los resultados", role: .destructive) {
                    store.clear()
                    exported = nil
                }
            }
        }
    }

    // MARK: - Acciones

    private func experimentButton(_ title: String, id: String, _ work: @escaping () async -> [ExperimentResult]) -> some View {
        Button(title) {
            Task {
                running = id
                for r in await work() { store.add(r) }
                exported = nil
                running = nil
            }
        }
        .disabled(running != nil)
    }

    private func runSlip(_ item: PhotosPickerItem) async {
        running = "E6"
        defer {
            running = nil
            slipPhoto = nil
        }
        guard let data = try? await item.loadTransferable(type: Data.self), let photo = SlipRuns.cgImage(from: data) else {
            message = "No pude abrir la foto."
            return
        }
        let run = await SlipRuns.rectify(photo: photo, boxCount: boxCount, label: nil)
        store.add(run.result)
        boxesView = run.boxesView
        boxes = run.boxes
        boxesRun = run.saved
        exported = nil
        message = run.saved.map { "Recortes guardados en Documents/\($0)." }
    }

    private func runBox(_ item: PhotosPickerItem) async {
        defer { boxPhoto = nil }
        guard let data = try? await item.loadTransferable(type: Data.self), let image = SlipRuns.cgImage(from: data) else {
            message = "No pude abrir la foto."
            return
        }
        // La foto viene sin rotar: Vision recibe su orientación EXIF para leer el texto derecho.
        await read(image, label: "foto", orientation: SlipRuns.orientation(from: data))
    }

    private func read(_ box: CGImage, label: String, orientation: CGImagePropertyOrientation = .up) async {
        running = "E7"
        store.add(await SlipRuns.read(box, label: label, orientation: orientation))
        exported = nil
        running = nil
    }

    private func export() {
        do {
            exported = try store.exportJSON()
            message = "Exportado a Documents/\(exported?.lastPathComponent ?? "")."
        } catch {
            message = "No pude exportar: \(error.localizedDescription)"
        }
    }
}
