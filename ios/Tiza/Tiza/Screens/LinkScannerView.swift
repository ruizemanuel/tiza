import SwiftUI
import UIKit
import VisionKit
import os

private let log = Logger(subsystem: "app.tiza", category: "link")

/// The link-code scanner: VisionKit's `DataScannerViewController`, QR codes only, over the whole screen with a hint
/// and a Cancel button. Each QR text goes to `onPayload` once per opening, so a code that stays in view, or leaves and
/// comes back, is not checked again; once `onPayload` returns true (the code was accepted or rejected), nothing else
/// is read. The QR text is never logged: a link code carries the class key.
struct LinkScannerView: View {
    /// Decides on a QR text: false to keep scanning (not a link code), true when decided.
    let onPayload: (String) -> Bool
    /// The camera stopped or could not start.
    let onUnavailable: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            DataScanner(onPayload: onPayload, onUnavailable: onUnavailable)
                .ignoresSafeArea()
                .overlay(alignment: .bottom) {
                    Text(tr("link.scan.hint.ios"))
                        .font(.subheadline)
                        .foregroundStyle(Theme.ink)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.card.opacity(0.92), in: RoundedRectangle(cornerRadius: Theme.radius))
                        .padding(16)
                }
                .navigationTitle(tr("link.scan"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr("common.cancel")) { dismiss() }
                    }
                }
        }
    }
}

/// `DataScannerViewController` in SwiftUI. It starts scanning once its view is on screen and stops when it leaves.
private struct DataScanner: UIViewControllerRepresentable {
    let onPayload: (String) -> Bool
    let onUnavailable: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onPayload: onPayload, onUnavailable: onUnavailable)
    }

    func makeUIViewController(context: Context) -> ScannerHost {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
            recognizesMultipleItems: true, isHighFrameRateTrackingEnabled: false, isPinchToZoomEnabled: true,
            isGuidanceEnabled: true, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return ScannerHost(scanner: scanner, onUnavailable: context.coordinator.unavailable)
    }

    func updateUIViewController(_ host: ScannerHost, context: Context) {
        context.coordinator.onPayload = onPayload
        context.coordinator.onUnavailable = onUnavailable
    }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var onPayload: (String) -> Bool
        var onUnavailable: () -> Void
        /// The QR texts already checked while this scanner is open.
        private var seen: Set<String> = []
        private var decided = false

        init(onPayload: @escaping (String) -> Bool, onUnavailable: @escaping () -> Void) {
            self.onPayload = onPayload
            self.onUnavailable = onUnavailable
        }

        func dataScanner(
            _ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]
        ) {
            consider(addedItems, in: dataScanner)
        }

        /// A code whose text was not read when it appeared may get it in an update.
        func dataScanner(
            _ dataScanner: DataScannerViewController, didUpdate updatedItems: [RecognizedItem],
            allItems: [RecognizedItem]
        ) {
            consider(updatedItems, in: dataScanner)
        }

        func dataScanner(
            _ dataScanner: DataScannerViewController,
            becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable
        ) {
            log.error("scanner unavailable: \(String(describing: error), privacy: .public)")
            unavailable()
        }

        func unavailable() {
            guard !decided else { return }
            decided = true
            onUnavailable()
        }

        private func consider(_ items: [RecognizedItem], in scanner: DataScannerViewController) {
            for item in items {
                guard !decided else { return }
                guard case .barcode(let barcode) = item, let text = barcode.payloadStringValue,
                    seen.insert(text).inserted
                else { continue }
                if onPayload(text) {
                    decided = true
                    scanner.stopScanning()
                }
            }
        }
    }
}

/// Holds the scanner as a child and starts it once it is on screen, as Apple's sample starts it after presenting.
final class ScannerHost: UIViewController {
    private let scanner: DataScannerViewController
    private let onUnavailable: () -> Void

    init(scanner: DataScannerViewController, onUnavailable: @escaping () -> Void) {
        self.scanner = scanner
        self.onUnavailable = onUnavailable
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(scanner)
        scanner.view.frame = view.bounds
        scanner.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(scanner.view)
        scanner.didMove(toParent: self)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !scanner.isScanning else { return }
        do {
            try scanner.startScanning()
        } catch {
            log.error("scanner did not start: \(String(describing: error), privacy: .public)")
            onUnavailable()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        scanner.stopScanning()
        super.viewWillDisappear(animated)
    }
}
