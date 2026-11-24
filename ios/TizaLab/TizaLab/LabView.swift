import ImageIO
import PhotosUI
import SwiftUI
import UIKit

/// The lab's single screen: one button per experiment, the results list and the export.
struct LabView: View {
    @EnvironmentObject private var store: ResultStore

    @State private var running: String?
    @State private var boxCount = 5
    @State private var slipPhoto: PhotosPickerItem?
    @State private var boxPhoto: PhotosPickerItem?
    @State private var boxesView: CGImage?
    @State private var boxes: [CGImage] = []
    /// Folder of the E6 run the screen shows, for example `e6/20261116T150000`.
    @State private var boxesRun: String?
    @State private var exported: URL?
    @State private var message: String?

    private let debugToken = ModelExperiments.debugToken()

    var body: some View {
        NavigationStack {
            List {
                if !ModelExperiments.isConfigured {
                    Section {
                        Label("GoogleService-Info.plist is missing from the bundle: the model experiments do not run. See README.", systemImage: "exclamationmark.triangle")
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
                        ShareLink(item: exported) { Label("Share JSON", systemImage: "square.and.arrow.up") }
                    } else {
                        Button("Export JSON") { export() }.disabled(store.results.isEmpty)
                    }
                }
            }
            .overlay(alignment: .bottom) {
                if let running {
                    Label("Running \(running)…", systemImage: "hourglass")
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

    // MARK: - Sections

    private var appCheckSection: some View {
        Section("App Check (debug provider)") {
            if let debugToken {
                Text(debugToken).font(.footnote.monospaced()).textSelection(.enabled)
                Button("Copy the debug token") { UIPasteboard.general.string = debugToken }
            }
            experimentButton("Test the debug token exchange", id: "E5-appcheck") {
                [await ModelExperiments.appCheckToken()]
            }
        }
    }

    private var modelSection: some View {
        Section("Models, through Firebase AI Logic") {
            experimentButton("E1 · Hybrid session (system, then\(ModelExperiments.cloudModel))", id: "E1") {
                [await ModelExperiments.hybridText(prompt: ModelExperiments.shortPrompt)]
            }
            experimentButton("E2 · Session with only the system model", id: "E2") {
                [await ModelExperiments.localOnlySession(prompt: ModelExperiments.shortPrompt)]
            }
            experimentButton("E3 · Note for the family, 10 runs", id: "E3") {
                await ModelExperiments.noteLatency(runs: 10)
            }
            experimentButton("E4 · E1 and E2 in airplane mode", id: "E4") { await ModelRuns.airplane() }
            experimentButton("E5a · Text to\(ModelExperiments.cloudModel)", id: "E5a") {
                [await ModelExperiments.cloudText()]
            }
            experimentButton("E5b · Image to\(ModelExperiments.cloudModel)", id: "E5b") {
                // The first crop of the latest E6 run if there is one; otherwise a test image with a number.
                if let box = boxes.first, let jpeg = SlipRuns.jpeg(box) {
                    return [await ModelExperiments.cloudImage(jpeg, input: "source=E6 crop 1 of Documents/\(boxesRun ?? "?")")]
                }
                return [await ModelExperiments.cloudImage(SlipRuns.sampleBoxJPEG(), input: "source=sample image with the number 48")]
            }
        }
    }

    private var slipSection: some View {
        Section("Printed slip (Vision)") {
            Stepper("Boxes: \(boxCount)", value: $boxCount, in: 1...5)
            PhotosPicker(selection: $slipPhoto, matching: .images) {
                Label("E6 · Choose a slip photo", systemImage: "qrcode.viewfinder")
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
                Text("Tap a crop to read it with Vision (E7).").font(.footnote).foregroundStyle(.secondary)
            }
            PhotosPicker(selection: $boxPhoto, matching: .images) {
                Label("E7 · Read a photo as a crop", systemImage: "text.viewfinder")
            }
        }
    }

    private var resultsSection: some View {
        Section("Results (\(store.results.count))") {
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
                Button("Delete the results", role: .destructive) {
                    store.clear()
                    exported = nil
                }
            }
        }
    }

    // MARK: - Actions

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
            message = "Could not open the photo."
            return
        }
        let run = await SlipRuns.rectify(photo: photo, boxCount: boxCount, label: nil)
        store.add(run.result)
        boxesView = run.boxesView
        boxes = run.boxes
        boxesRun = run.saved
        exported = nil
        message = run.saved.map { "Crops saved in Documents/\($0)." }
    }

    private func runBox(_ item: PhotosPickerItem) async {
        defer { boxPhoto = nil }
        guard let data = try? await item.loadTransferable(type: Data.self), let image = SlipRuns.cgImage(from: data) else {
            message = "Could not open the photo."
            return
        }
        // The photo comes unrotated: Vision receives its EXIF orientation to read the text upright.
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
            message = "Exported to Documents/\(exported?.lastPathComponent ?? "")."
        } catch {
            message = "Could not export:\(error.localizedDescription)"
        }
    }
}
