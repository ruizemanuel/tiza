import AVFoundation
import SwiftUI
import UIKit

/// What the camera sees, filling its frame (a 3:4 frame shows the whole 4:3 sensor upright). The app runs in portrait
/// only, so the preview is turned 90° once its connection exists; the frames and the photos are not turned (plan D12).
/// `running` changes when the session has its camera, which is when the connection appears: the change makes SwiftUI
/// update the view, and the update turns it.
struct CameraPreview: UIViewRepresentable {
    let camera: CameraController
    let running: Bool

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.previewLayer.session = camera.session
        view.previewLayer.videoGravity = .resizeAspectFill
        view.backgroundColor = .black
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {
        view.levelForPortrait()
    }
}

final class PreviewView: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }

    /// The view's layer, which is of `layerClass`.
    var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }

    override func layoutSubviews() {
        super.layoutSubviews()
        levelForPortrait()
    }

    /// The preview's connection appears once the session has its camera; until then there is nothing to turn.
    func levelForPortrait() {
        guard let connection = previewLayer.connection, connection.videoRotationAngle != 90,
            connection.isVideoRotationAngleSupported(90)
        else { return }
        connection.videoRotationAngle = 90
    }
}
