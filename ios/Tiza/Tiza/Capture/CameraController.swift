import AVFoundation
import CoreGraphics
import Foundation
import TizaCore
import VideoToolbox
import os

private let log = Logger(subsystem: "app.tiza", category: "camera")

/// The camera of the capture screen: the back wide-angle camera, a video output whose frames are analysed for the
/// auto-shutter (plan D11) and a photo output at the largest 12 MP size the camera offers.
///
/// - Frames: at most 6 per second are analysed, on a queue of their own: Vision looks for QR codes
///   (`detectQrCodes`), and `AutoShutter` decides with them and with whether focus or exposure are adjusting. A shot
///   it decides is taken unless a photo of this camera is still being taken or processed.
/// - Photos: the file bytes go to `onPhoto` as the sensor gives them; the app processes their pixels as stored,
///   orientation `.up` (plan D12), and saves none of them. A photo that fails reaches `onPhoto` as nil.
/// - After each photo the screen calls `finished`, with the slip it saved if it saved one: that slip then waits until
///   it has been out of the frame for 1 s before firing on its own again.
///
/// State is confined to two serial queues: the session's (configuration, start, stop, photos) and the analysis queue
/// (the auto-shutter and the photos in flight). Hence `@unchecked Sendable`.
final class CameraController: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    let session = AVCaptureSession()

    private let sessionQueue = DispatchQueue(label: "app.tiza.camera.session")
    private let analysisQueue = DispatchQueue(label: "app.tiza.camera.analysis", qos: .userInitiated)
    private let photoOutput = AVCapturePhotoOutput()
    private let videoOutput = AVCaptureVideoDataOutput()
    private let onPhoto: @MainActor @Sendable (Data?) -> Void

    // The session queue's.
    private var configured = false
    private var captures: [Int64: PhotoCapture] = [:]

    // The analysis queue's.
    private var device: AVCaptureDevice?
    private var shutter = AutoShutter()
    private var lastAnalysis = -Double.infinity
    /// Photos of this camera taken and not yet `finished`.
    private var inFlight = 0

    /// Analysed frames per second, at most.
    private static let analysisRate = 6.0
    /// The largest photo, in pixels: the 12 MP of 4032 × 3024, and not the 24 or 48 MP some cameras offer (and that
    /// the decoder refuses past 40 MP).
    private static let maxPhotoPixels = 12_200_000

    init(onPhoto: @escaping @MainActor @Sendable (Data?) -> Void) {
        self.onPhoto = onPhoto
        super.init()
    }

    /// Whether this device has the camera: false on the simulator.
    static var hasCamera: Bool {
        AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) != nil
    }

    /// Configures the session the first time and starts it; `ready` says on the main actor whether it runs.
    func start(ready: @escaping @MainActor @Sendable (Bool) -> Void) {
        sessionQueue.async { [self] in
            if !configured { configured = configure() }
            if configured && !session.isRunning { session.startRunning() }
            let running = configured
            Task { @MainActor in ready(running) }
        }
    }

    func stop() {
        sessionQueue.async { [self] in
            if session.isRunning { session.stopRunning() }
        }
    }

    /// The shutter button: a photo now, whatever the auto-shutter says.
    func takePhoto() {
        analysisQueue.async { [self] in
            inFlight += 1
            shoot()
        }
    }

    /// A photo of this camera was processed; `slip` is the one it saved, if any.
    func finished(saved slip: (ticketId: String, seat: Int)?) {
        let at = ProcessInfo.processInfo.systemUptime
        analysisQueue.async { [self] in
            inFlight = max(0, inFlight - 1)
            if let slip { shutter.captured(ticketId: slip.ticketId, seat: slip.seat, at: at) }
        }
    }

    // MARK: - Session

    private func configure() -> Bool {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            log.error("no back wide-angle camera")
            return false
        }
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        session.sessionPreset = .photo
        let input: AVCaptureDeviceInput
        do {
            input = try AVCaptureDeviceInput(device: device)
        } catch {
            log.error("camera input: \(String(describing: error), privacy: .public)")
            return false
        }
        guard session.canAddInput(input), session.canAddOutput(photoOutput), session.canAddOutput(videoOutput) else {
            log.error("the session does not take the camera and its outputs")
            return false
        }
        session.addInput(input)
        session.addOutput(photoOutput)
        // With the photo preset the frames come preview-sized, enough for the QR codes.
        videoOutput.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        videoOutput.alwaysDiscardsLateVideoFrames = true
        videoOutput.setSampleBufferDelegate(self, queue: analysisQueue)
        session.addOutput(videoOutput)

        let sizes = device.activeFormat.supportedMaxPhotoDimensions.filter { pixels($0) <= Self.maxPhotoPixels }
        if let largest = sizes.max(by: { pixels($0) < pixels($1) }) {
            photoOutput.maxPhotoDimensions = largest
        }
        log.info(
            "camera ready: photo \(self.photoOutput.maxPhotoDimensions.width, privacy: .public)x\(self.photoOutput.maxPhotoDimensions.height, privacy: .public)"
        )
        analysisQueue.sync { self.device = device }
        return true
    }

    /// Takes a photo. Called on the analysis queue, with `inFlight` already counting it.
    private func shoot() {
        sessionQueue.async { [self] in
            guard session.isRunning else {
                deliver(nil)
                return
            }
            let settings =
                photoOutput.availablePhotoCodecTypes.contains(.jpeg)
                ? AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg]) : AVCapturePhotoSettings()
            settings.maxPhotoDimensions = photoOutput.maxPhotoDimensions
            let id = settings.uniqueID
            let capture = PhotoCapture(
                done: { [weak self] data in self?.deliver(data) },
                ended: { [weak self] in
                    guard let self else { return }
                    sessionQueue.async { self.captures[id] = nil }
                })
            captures[id] = capture
            photoOutput.capturePhoto(with: settings, delegate: capture)
        }
    }

    private func deliver(_ data: Data?) {
        let onPhoto = onPhoto
        Task { @MainActor in onPhoto(data) }
    }

    // MARK: - Frames

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        let now = ProcessInfo.processInfo.systemUptime
        // A little under 1/6 s, so that at 30 frames per second every fifth frame counts.
        guard now - lastAnalysis >= 1 / Self.analysisRate - 0.01, let device,
            let pixels = CMSampleBufferGetImageBuffer(sampleBuffer)
        else { return }
        lastAnalysis = now
        var frame: CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(pixels, options: nil, imageOut: &frame) == noErr, let frame else { return }
        let detections: [QrDetection]
        do {
            detections = try detectQrCodes(in: frame)
        } catch {
            log.error("frame analysis: \(String(describing: error), privacy: .public)")
            return
        }
        let observation = FrameObservation(
            detections: detections, frameSize: CGSize(width: frame.width, height: frame.height),
            adjusting: device.isAdjustingFocus || device.isAdjustingExposure, at: now)
        if case .fire = shutter.observe(observation), inFlight == 0 {
            inFlight += 1
            shoot()
        }
    }
}

private func pixels(_ d: CMVideoDimensions) -> Int {
    Int(d.width) * Int(d.height)
}

/// The delegate of one photo. The SDK does not say whether the output keeps it, so the controller holds it until
/// `ended`. `done` is
/// called exactly once: with the photo's bytes, or with nil if the photo failed or never came. The output calls one
/// photo's delegate methods one after the other, the capture's end last.
private final class PhotoCapture: NSObject, AVCapturePhotoCaptureDelegate, @unchecked Sendable {
    private let done: @Sendable (Data?) -> Void
    private let ended: @Sendable () -> Void
    private var delivered = false

    init(done: @escaping @Sendable (Data?) -> Void, ended: @escaping @Sendable () -> Void) {
        self.done = done
        self.ended = ended
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: (any Error)?) {
        if let error { log.error("photo: \(String(describing: error), privacy: .public)") }
        deliver(error == nil ? photo.fileDataRepresentation() : nil)
    }

    func photoOutput(
        _ output: AVCapturePhotoOutput, didFinishCaptureFor resolvedSettings: AVCaptureResolvedPhotoSettings,
        error: (any Error)?
    ) {
        if let error { log.error("photo capture: \(String(describing: error), privacy: .public)") }
        deliver(nil)
        ended()
    }

    private func deliver(_ data: Data?) {
        guard !delivered else { return }
        delivered = true
        done(data)
    }
}
