import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import SwiftUI
import UIKit
import VaultLensContracts
import VaultLensCrypto
import VaultLensSync

public enum RecoveryTransferSheetTab: String, CaseIterable, Sendable, Identifiable {
    case exportQr = "EXPORT"
    case importBundle = "IMPORT"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .exportQr:
            return "Export QR & JSON"
        case .importBundle:
            return "Import Recovery"
        }
    }
}

/// Portable cross-device Normal-tier sync key recovery transfer sheet featuring:
/// - Native `CoreImage` (`CIFilter.qrCodeGenerator()`) QR code rendering of `RecoveryTransferBundle`
///   (`vaultlens-recovery://v1/...`)
/// -Tamper-evident SHA-256 checksum & canonical JSON copy / `ShareLink`
/// - Paste & verify import flow (`RecoveryTransferCodec.decode` + passphrase canary verification).
public struct RecoveryTransferSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let initialBundle: RecoveryTransferBundle?
    public let onGenerateBundle: ((_ recoveryPassphrase: String) throws -> RecoveryTransferBundle)?
    public let onImportPayload: (_ rawPayload: String, _ passphrase: String) throws -> Void
    public let onClose: (() -> Void)?

    @State private var activeTab: RecoveryTransferSheetTab = .exportQr
    @State private var activeBundle: RecoveryTransferBundle?
    @State private var exportPassphrase: String = ""
    @State private var importPayloadText: String = ""
    @State private var importPassphrase: String = ""
    @State private var statusBanner: String?
    @State private var errorBanner: String?

    public init(
        initialBundle: RecoveryTransferBundle? = nil,
        onGenerateBundle: ((_ recoveryPassphrase: String) throws -> RecoveryTransferBundle)? = nil,
        onImportPayload: @escaping (_ rawPayload: String, _ passphrase: String) throws -> Void,
        onClose: (() -> Void)? = nil
    ) {
        self.initialBundle = initialBundle
        self.onGenerateBundle = onGenerateBundle
        self.onImportPayload = onImportPayload
        self.onClose = onClose
        self._activeBundle = State(initialValue: initialBundle)
    }

    /// Generates a crisp, non-blurred `UIImage` QR code using `CIFilter.qrCodeGenerator()`.
    public static func renderQrCodeImage(from payload: String, scale: CGFloat = 9) -> UIImage? {
        guard !payload.isEmpty else { return nil }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(payload.utf8)
        filter.correctionLevel = "M"
        guard let outputImage = filter.outputImage else { return nil }
        let scaled = outputImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let context = CIContext(options: nil)
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Picker("Recovery Mode", selection: $activeTab) {
                        ForEach(RecoveryTransferSheetTab.allCases) { tab in
                            Text(tab.title).tag(tab)
                        }
                    }
                    .pickerStyle(.segmented)

                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "qrcode.viewfinder")
                            .font(.title3)
                            .foregroundStyle(trust.vaultAmber)
                        Text("Recovery bundles contain only a PBKDF2-wrapped KeyEnvelope v1 + SHA-256 checksum — raw unwrapped DEK bytes and passphrases never leave your device.")
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }
                    .vaultSurfaceCard(accentTone: .vaultAmber)

                    if let errorBanner {
                        Text(errorBanner)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(trust.dangerRed)
                            .vaultSurfaceCard(accentTone: .danger)
                    } else if let statusBanner {
                        Text(statusBanner)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(trust.safetyGreen)
                            .vaultSurfaceCard(accentTone: .safetyGreen)
                    }

                    if activeTab == .exportQr {
                        exportSection(trust: trust)
                    } else {
                        importSection(trust: trust)
                    }
                }
                .padding(16)
            }
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle("Sync Recovery Transfer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        if let onClose {
                            onClose()
                        } else {
                            dismiss()
                        }
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }

    // MARK: - Export Section

    @ViewBuilder
    private func exportSection(trust: TrustColors) -> some View {
        if let onGenerateBundle {
            VStack(alignment: .leading, spacing: 10) {
                Text("Wrap Active Sync Key with Recovery Passphrase")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)

                SecureField("Enter recovery passphrase for new device", text: $exportPassphrase)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(10)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(trust.surfaceElevated)
                    )

                Button {
                    let pass = exportPassphrase
                    exportPassphrase = ""
                    do {
                        activeBundle = try onGenerateBundle(pass)
                        statusBanner = "Generated signed RecoveryTransferBundle & QR code."
                        errorBanner = nil
                    } catch {
                        errorBanner = (error as? LocalizedError)?.errorDescription
                            ?? "Unable to create recovery transfer bundle."
                    }
                } label: {
                    Label("Generate QR & Recovery Bundle", systemImage: "qrcode")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(trust.safetyGreen)
                .disabled(exportPassphrase.isEmpty)
            }
            .vaultSurfaceCard()
        }

        if let bundle = activeBundle {
            let qrPayload = RecoveryTransferCodec.encodeQrPayload(bundle)
            let jsonPayload = RecoveryTransferCodec.encodeJson(bundle)

            VStack(alignment: .center, spacing: 12) {
                if let qrUiImage = Self.renderQrCodeImage(from: qrPayload) {
                    Image(uiImage: qrUiImage)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 210, height: 210)
                        .padding(14)
                        .background(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .fill(Color.white)
                        )
                        .accessibilityLabel("Sync key recovery QR code")
                }

                VStack(alignment: .leading, spacing: 4) {
                    Text("Key ID: \(bundle.keyId)")
                        .font(.caption2.monospaced())
                        .foregroundStyle(trust.primaryInk)
                    Text("Namespace: \(bundle.namespace)")
                        .font(.caption2.monospaced())
                        .foregroundStyle(trust.secondaryInk)
                    Text("SHA-256: \(bundle.sha256Hex.prefix(24))…")
                        .font(.caption2.monospaced())
                        .foregroundStyle(trust.secondaryInk)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Text(jsonPayload)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(trust.primaryInk)
                    .lineLimit(4)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(trust.surfaceElevated)
                    )

                HStack(spacing: 8) {
                    Button {
                        UIPasteboard.general.string = jsonPayload
                        statusBanner = "Copied Recovery JSON to clipboard. Clear clipboard after transfer."
                        errorBanner = nil
                    } label: {
                        Label("Copy JSON", systemImage: "doc.on.doc")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)

                    Button {
                        UIPasteboard.general.string = qrPayload
                        statusBanner = "Copied QR URI to clipboard. Clear clipboard after transfer."
                        errorBanner = nil
                    } label: {
                        Label("Copy QR URI", systemImage: "link")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)

                    ShareLink(
                        item: jsonPayload,
                        subject: Text("VaultLens Sync Recovery Bundle")
                    ) {
                        Label("Share", systemImage: "square.and.arrow.up")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                }
            }
            .vaultSurfaceCard()
        }
    }

    // MARK: - Import Section

    @ViewBuilder
    private func importSection(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Import Recovery JSON or QR URI")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(trust.primaryInk)

            TextEditor(text: $importPayloadText)
                .font(.system(.caption, design: .monospaced))
                .frame(minHeight: 110)
                .padding(8)
                .scrollContentBackground(.hidden)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                )

            SecureField("Recovery passphrase", text: $importPassphrase)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.surfaceElevated)
                )

            Button {
                let raw = importPayloadText
                let pass = importPassphrase
                importPassphrase = ""
                do {
                    try onImportPayload(raw, pass)
                    importPayloadText = ""
                    statusBanner = "Recovery key verified and imported (Read-Only until promoted to Writer)."
                    errorBanner = nil
                } catch {
                    errorBanner = (error as? LocalizedError)?.errorDescription
                        ?? "Invalid recovery bundle or incorrect passphrase."
                }
            } label: {
                Label("Verify & Import Sync Key", systemImage: "checkmark.shield.fill")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(trust.cloudBlue)
            .disabled(
                importPayloadText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                importPassphrase.isEmpty
            )
        }
        .vaultSurfaceCard()
    }
}
