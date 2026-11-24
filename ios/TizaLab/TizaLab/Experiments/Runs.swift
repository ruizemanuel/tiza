import CoreGraphics
import Foundation
import ImageIO
import UIKit

// What surrounds the experiments: run names, input and output images, and a way to
// run a series from the command line during measurements (see README).

enum ModelRuns {
    /// E4: E1 and E2 again, meant for airplane mode. The network state goes in `detail`.
    static func airplane() async -> [ExperimentResult] {
        let hybrid = await ModelExperiments.hybridText(prompt: ModelExperiments.shortPrompt)
        let local = await ModelExperiments.localOnlySession(prompt: ModelExperiments.shortPrompt)
        return [renamed(hybrid, "E4-E1"), renamed(local, "E4-E2")]
    }
}

func renamed(_ r: ExperimentResult, _ id: String) -> ExperimentResult {
    ExperimentResult(id: id, ok: r.ok, ms: r.ms, detail: r.detail, output: r.output)
}

enum SlipRuns {
    private static var documents: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0] }

    /// The image as it is in the file: without applying the EXIF orientation.
    static func cgImage(from data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    /// The file's EXIF orientation; `.up` if it has none. E6 does not use it (the QR codes give the orientation of the
    /// slip); E7 on a chosen photo does, so that the OCR does not read the text sideways.
    static func orientation(from data: Data) -> CGImagePropertyOrientation {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let raw = properties[kCGImagePropertyOrientation] as? UInt32,
            let orientation = CGImagePropertyOrientation(rawValue: raw)
        else { return .up }
        return orientation
    }

    static func jpeg(_ image: CGImage) -> Data? {
        UIImage(cgImage: image).jpegData(compressionQuality: 0.9)
    }

    /// Size in pixels and in bytes of a JPEG, to record in `detail` which image was sent.
    static func describe(jpeg: Data) -> String {
        let image = cgImage(from: jpeg)
        return "size=\(image.map { "\($0.width)x\($0.height)" } ?? "unknown"); bytes=\(jpeg.count)"
    }

    /// Test image for E5b when there is no crop yet: a number, nothing else.
    @MainActor static func sampleBoxJPEG() -> Data {
        let size = CGSize(width: 290, height: 190)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.9) { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let text = NSAttributedString(
                string: "48", attributes: [.font: UIFont(name: "Noteworthy-Bold", size: 110) ?? .systemFont(ofSize: 110), .foregroundColor: UIColor.black])
            let bounds = text.size()
            text.draw(at: CGPoint(x: (size.width - bounds.width) / 2, y: (size.height - bounds.height) / 2))
        }
    }

    /// Runs E6 and saves the view and the crops as PNG in `Documents/e6/<run>/`.
    static func rectify(photo: CGImage, boxCount: Int, label: String?) async -> (result: ExperimentResult, boxes: [CGImage], boxesView: CGImage?, saved: String?) {
        let run = await SlipExperiments.rectify(photo: photo, boxCount: boxCount)
        let name = label ?? Date.now.formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false).timeSeparator(.omitted).dateSeparator(.omitted))
        let result = renamed(run.result, "E6-\(name)")
        guard run.result.ok else { return (result, [], nil, nil) }
        let folder = documents.appendingPathComponent("e6/\(name)", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        if let view = run.boxesView { try? UIImage(cgImage: view).pngData()?.write(to: folder.appendingPathComponent("view.png")) }
        for (index, box) in run.boxes.enumerated() {
            try? UIImage(cgImage: box).pngData()?.write(to: folder.appendingPathComponent("box-\(index + 1).png"))
        }
        return (result, run.boxes, run.boxesView, "e6/\(name)")
    }

    static func read(_ box: CGImage, label: String, orientation: CGImagePropertyOrientation = .up) async -> ExperimentResult {
        renamed(await SlipExperiments.visionRead(box, orientation: orientation), "E7-\(label)")
    }
}

/// Runs without touching the screen, to measure from the Mac:
/// `-tizalab-run E1,E2,E3` runs those experiments on launch;
/// `-tizalab-e6 a.jpg,b.jpg` runs E6 and E7 on photos copied to `Documents/inbox/`.
/// `-tizalab-run export` measures nothing, `reset` discards all results and `reset-slip` only the E6 and E7 runs.
/// When done it exports the JSON and writes `Documents/automation-done.txt`.
enum Automation {
    @MainActor static func runIfRequested(store: ResultStore) async {
        let defaults = UserDefaults.standard
        let experiments = (defaults.string(forKey: "tizalab-run") ?? "").split(separator: ",").map(String.init)
        let photos = (defaults.string(forKey: "tizalab-e6") ?? "").split(separator: ",").map(String.init)
        guard !experiments.isEmpty || !photos.isEmpty else { return }
        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let done = documents.appendingPathComponent("automation-done.txt")
        try? FileManager.default.removeItem(at: done)

        for experiment in experiments {
            let results: [ExperimentResult]
            switch experiment {
            case "E1": results = [await ModelExperiments.hybridText(prompt: ModelExperiments.shortPrompt)]
            case "E2": results = [await ModelExperiments.localOnlySession(prompt: ModelExperiments.shortPrompt)]
            case "E3": results = await ModelExperiments.noteLatency(runs: 10)
            case "E4": results = await ModelRuns.airplane()
            case "E5a": results = [await ModelExperiments.cloudText()]
            case "E5b": results = [await ModelExperiments.cloudImage(SlipRuns.sampleBoxJPEG(), input: "source=sample image with the number 48")]
            case "appcheck": results = [await ModelExperiments.appCheckToken()]
            case "export": results = []  // only export what is already measured
            case "reset":  // start from zero, for example with a new build
                store.clear()
                results = []
            case "reset-slip":  // discard the E6 and E7 runs, for example those of test images
                store.remove(idPrefixes: ["E6-", "E7-"])
                results = []
            default: results = [ExperimentResult(id: experiment, ok: false, ms: nil, detail: "unknown experiment", output: nil)]
            }
            results.forEach(store.add)
        }

        let boxCount = max(defaults.integer(forKey: "tizalab-boxes"), 0) == 0 ? 5 : defaults.integer(forKey: "tizalab-boxes")
        for name in photos {
            let label = (name as NSString).deletingPathExtension
            guard let data = try? Data(contentsOf: documents.appendingPathComponent("inbox/\(name)")), let photo = SlipRuns.cgImage(from: data) else {
                store.add(ExperimentResult(id: "E6-\(label)", ok: false, ms: nil, detail: "cannot open Documents/inbox/\(name)", output: nil))
                continue
            }
            let run = await SlipRuns.rectify(photo: photo, boxCount: boxCount, label: label)
            store.add(run.result)
            for (index, box) in run.boxes.enumerated() {
                store.add(await SlipRuns.read(box, label: "\(label)-B\(index + 1)"))
            }
        }

        let exported = try? store.exportJSON()
        try? "done \(exported?.lastPathComponent ?? "")".write(to: done, atomically: true, encoding: .utf8)
        print("TizaLab automation done")
    }
}
