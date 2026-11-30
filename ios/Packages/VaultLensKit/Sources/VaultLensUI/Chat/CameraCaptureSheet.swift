import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Native hardware camera capture sheet wrapping `UIImagePickerController` (`sourceType = .camera`)
/// when a hardware camera is available, and rendering a friendly privacy-aware fallback sheet in
/// camera-less environments (such as iOS Simulator or camera-less iPad/Mac configurations).
public struct CameraCaptureSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let onCaptureImage: (UIImage) -> Void
    public let onCancel: () -> Void

    public static var isCameraAvailable: Bool {
        UIImagePickerController.isSourceTypeAvailable(.camera)
    }

    public init(
        onCaptureImage: @escaping (UIImage) -> Void,
        onCancel: @escaping () -> Void = {}
    ) {
        self.onCaptureImage = onCaptureImage
        self.onCancel = onCancel
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            HardwareCameraPickerRepresentable(
                onCaptureImage: { capturedImage in
                    onCaptureImage(capturedImage)
                    dismiss()
                },
                onCancel: {
                    onCancel()
                    dismiss()
                }
            )
            .ignoresSafeArea()
        } else {
            cameraUnavailableSheet(trust: trust)
        }
    }

    // MARK: - Fallback Sheet (Simulator / Camera-less Device)

    @ViewBuilder
    private func cameraUnavailableSheet(trust: TrustColors) -> some View {
        NavigationStack {
            VStack(spacing: 20) {
                Spacer(minLength: 12)

                VStack(spacing: 16) {
                    ZStack {
                        Circle()
                            .fill(trust.vaultAmberContainer)
                            .frame(width: 76, height: 76)
                        Circle()
                            .strokeBorder(trust.vaultAmberBorder, lineWidth: 1.5)
                            .frame(width: 76, height: 76)
                        Image(systemName: "camera.fill")
                            .font(.system(size: 30, weight: .semibold))
                            .foregroundStyle(trust.vaultAmber)
                    }

                    TrustBadgePill(
                        label: "Camera Unavailable",
                        systemImage: "exclamationmark.triangle.fill",
                        tone: .vaultAmber
                    )

                    Text("Hardware Camera Capture Is Unavailable")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(trust.primaryInk)
                        .multilineTextAlignment(.center)

                    Text("This device or simulator environment does not expose a hardware camera. You can still attach an existing photo, receipt, or scanned page directly from your Photo Library or Files in the chat composer.")
                        .font(.subheadline)
                        .foregroundStyle(trust.secondaryInk)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)

                    HStack(spacing: 8) {
                        Image(systemName: "photo.on.rectangle.angled")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(trust.safetyGreen)
                        Text("Tip: Tap the Photo Library icon in the chat bar to attach images with local OCR & privacy controls.")
                            .font(.caption)
                            .foregroundStyle(trust.primaryInk)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(trust.safetyGreenContainer)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(trust.safetyGreenBorder, lineWidth: 1)
                    )
                }
                .vaultSurfaceCard(cornerRadius: 20, padding: 20, accentTone: .vaultAmber)

                Spacer(minLength: 12)

                Button {
                    cancelAndDismiss()
                } label: {
                    Text("Close")
                        .font(.headline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.borderedProminent)
                .tint(trust.safetyGreen)
                .accessibilityLabel("Close")
                .accessibilityIdentifier("cameraCaptureFallbackCloseButton")
            }
            .padding(20)
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle("Camera Capture")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") {
                        cancelAndDismiss()
                    }
                }
            }
        }
    }

    private func cancelAndDismiss() {
        onCancel()
        dismiss()
    }
}

// MARK: - UIKit Camera Picker Bridge

private struct HardwareCameraPickerRepresentable: UIViewControllerRepresentable {
    let onCaptureImage: @MainActor (UIImage) -> Void
    let onCancel: @MainActor () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            onCaptureImage: onCaptureImage,
            onCancel: onCancel
        )
    }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.allowsEditing = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        private let onCaptureImage: @MainActor (UIImage) -> Void
        private let onCancel: @MainActor () -> Void
        private var didFinish: Bool = false

        init(
            onCaptureImage: @escaping @MainActor (UIImage) -> Void,
            onCancel: @escaping @MainActor () -> Void
        ) {
            self.onCaptureImage = onCaptureImage
            self.onCancel = onCancel
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            let picked = (info[.editedImage] as? UIImage) ?? (info[.originalImage] as? UIImage)
            let normalized = picked?.normalizedUpOrientation()
            deliverOnMain { [weak self] in
                guard let self, !self.didFinish else { return }
                self.didFinish = true
                if let normalized {
                    self.onCaptureImage(normalized)
                } else {
                    self.onCancel()
                }
            }
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            deliverOnMain { [weak self] in
                guard let self, !self.didFinish else { return }
                self.didFinish = true
                self.onCancel()
            }
        }

        private func deliverOnMain(_ work: @escaping @MainActor () -> Void) {
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    work()
                }
            } else {
                Task { @MainActor in
                    work()
                }
            }
        }
    }
}

private extension UIImage {
    /// Ensures captured camera photos have `.up` pixel orientation prior to downstream OCR or JPEG attachment.
    func normalizedUpOrientation() -> UIImage {
        guard imageOrientation != .up, size.width > 0, size.height > 0 else {
            return self
        }
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = scale
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        return renderer.image { _ in
            draw(in: CGRect(origin: .zero, size: size))
        }
    }
}
