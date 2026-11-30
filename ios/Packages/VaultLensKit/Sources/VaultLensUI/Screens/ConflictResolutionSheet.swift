import Foundation
import SwiftUI
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensSync

/// Conflict resolution sheet allowing explicit `Keep Local`, `Accept Remote`, or `Keep Both Copies`
/// choices across detected `SyncConflictItem`s without silent data loss or tombstone resurrection.
public struct ConflictResolutionSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let conflicts: [SyncConflictItem]
    public let onResolve: (_ recordId: String, _ choice: SyncConflictResolutionChoice) -> Void
    public let onClose: (() -> Void)?

    public init(
        conflicts: [SyncConflictItem],
        onResolve: @escaping (_ recordId: String, _ choice: SyncConflictResolutionChoice) -> Void,
        onClose: (() -> Void)? = nil
    ) {
        self.conflicts = conflicts
        self.onResolve = onResolve
        self.onClose = onClose
    }

    public init(
        conflict: SyncConflictItem,
        onResolve: @escaping (_ recordId: String, _ choice: SyncConflictResolutionChoice) -> Void,
        onClose: (() -> Void)? = nil
    ) {
        self.init(
            conflicts: [conflict],
            onResolve: onResolve,
            onClose: onClose
        )
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            Group {
                if conflicts.isEmpty {
                    ContentUnavailableView(
                        "All Sync Conflicts Resolved",
                        systemImage: "checkmark.seal.fill",
                        description: Text("Local and remote ciphertext revisions are reconciled.")
                    )
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            ForEach(conflicts) { conflict in
                                conflictCard(conflict, trust: trust)
                            }
                        }
                        .padding(16)
                    }
                    .background(trust.canvasBackground.ignoresSafeArea())
                }
            }
            .navigationTitle("Resolve Sync Conflicts")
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

    @ViewBuilder
    private func conflictCard(_ conflict: SyncConflictItem, trust: TrustColors) -> some View {
        let resolvedTitle = conflict.localRecord?.title
            ?? conflict.remoteRecord?.title
            ?? "Record \(conflict.recordId.prefix(8))"

        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "exclamationmark.arrow.triangle.2.circlepath")
                    .foregroundStyle(trust.vaultAmber)
                Text(SafeContentPolicy.stripHtmlAndScripts(resolvedTitle))
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                    .lineLimit(1)
                Spacer()
                TrustBadgePill(label: "Conflict", tone: .vaultAmber)
            }

            // Local version box
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text("This iPhone · Local v\(conflict.localRevision)")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(trust.safetyGreen)
                    Spacer()
                    if let updated = conflict.localRecord?.updatedAt {
                        Text(SourceViewerSheet.shortTimestamp(updated))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(trust.secondaryInk)
                    }
                }

                let localPreview = conflict.localRecord.map {
                    SafeContentPolicy.stripHtmlAndScripts($0.markdownBody)
                } ?? "(Local record deleted or unavailable)"
                Text(localPreview.isEmpty ? "(Empty content)" : String(localPreview.prefix(260)))
                    .font(.caption)
                    .foregroundStyle(trust.primaryInk)
                    .lineLimit(4)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(trust.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(trust.safetyGreenBorder, lineWidth: 1)
            )

            // Remote version box
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(
                        conflict.remoteTombstone
                            ? "Remote Cloud · Tombstone (Deleted)"
                            : "Remote Cloud · v\(conflict.remoteLocalRevision ?? 1)"
                    )
                    .font(.caption.weight(.bold))
                    .foregroundStyle(conflict.remoteTombstone ? trust.dangerRed : trust.cloudBlue)
                    Spacer()
                    if !conflict.remoteRevision.isEmpty {
                        Text("rev \(conflict.remoteRevision.prefix(8))")
                            .font(.caption2.monospaced())
                            .foregroundStyle(trust.secondaryInk)
                    }
                }

                let remotePreview: String = {
                    if conflict.remoteTombstone {
                        return "Deleted on another synced device. Choosing Keep Local or Keep Both Copies preserves your content under a fresh non-colliding ID."
                    }
                    if let remoteRec = conflict.remoteRecord {
                        let cleaned = SafeContentPolicy.stripHtmlAndScripts(remoteRec.markdownBody)
                        return cleaned.isEmpty ? "(Empty content)" : String(cleaned.prefix(260))
                    }
                    return "(Encrypted remote snapshot)"
                }()

                Text(remotePreview)
                    .font(.caption)
                    .foregroundStyle(trust.primaryInk)
                    .lineLimit(4)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(trust.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(conflict.remoteTombstone ? trust.dangerBorder : trust.cloudBlueBorder, lineWidth: 1)
            )

            VStack(spacing: 8) {
                HStack(spacing: 10) {
                    Button {
                        onResolve(conflict.recordId, .keepLocal)
                    } label: {
                        Label("Keep Local", systemImage: "iphone")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.safetyGreen)

                    Button {
                        onResolve(conflict.recordId, .acceptRemote)
                    } label: {
                        Label("Accept Remote", systemImage: "icloud.and.arrow.down")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.cloudBlue)
                }

                Button {
                    onResolve(conflict.recordId, .keepBothSiblings)
                } label: {
                    Label("Keep Both Copies", systemImage: "doc.on.doc.fill")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .tint(trust.vaultAmber)
            }
        }
        .vaultSurfaceCard(accentTone: .vaultAmber)
    }
}
