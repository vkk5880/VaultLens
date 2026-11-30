import CryptoKit
import Foundation
import VaultLensContracts
import VaultLensCrypto

/// Content-addressed SHA-256 attachment file store confined strictly inside the app-private
/// `VaultLens/blobs/` directory (excluded from iCloud backup).
/// Supports atomic plaintext Normal blob storage and AAD-bound AES-256-GCM chunked Vault blobs.
public final class AttachmentBlobStore: @unchecked Sendable {
    public static let defaultMaxBlobBytes: Int = 15 * 1024 * 1024
    public static let chunkBytes: Int = 256 * 1024
    public static let maxChunks: Int = 64

    public let rootDirectory: URL
    public let maxBlobBytes: Int

    private let lock = NSLock()
    private let normalDirectory: URL
    private let vaultDirectory: URL
    private let stagingDirectory: URL

    public static func defaultRootDirectory() -> URL {
        let fm = FileManager.default
        let baseDir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fm.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        return baseDir
            .appendingPathComponent("VaultLens", isDirectory: true)
            .appendingPathComponent("blobs", isDirectory: true)
    }

    public init(
        rootDirectory: URL = AttachmentBlobStore.defaultRootDirectory(),
        maxBlobBytes: Int = AttachmentBlobStore.defaultMaxBlobBytes
    ) throws {
        guard maxBlobBytes > 0 else {
            throw VaultStorageError.invalidInput("maxBlobBytes must be > 0")
        }
        let standardizedRoot = rootDirectory.standardizedFileURL
        self.rootDirectory = standardizedRoot
        self.maxBlobBytes = maxBlobBytes
        self.normalDirectory = standardizedRoot.appendingPathComponent("normal", isDirectory: true)
        self.vaultDirectory = standardizedRoot.appendingPathComponent("vault", isDirectory: true)
        self.stagingDirectory = standardizedRoot.appendingPathComponent(".staging", isDirectory: true)

        try ensureDirectoriesLocked()
    }

    public convenience init(
        rootPath: String,
        maxBlobBytes: Int = AttachmentBlobStore.defaultMaxBlobBytes
    ) throws {
        try self.init(
            rootDirectory: URL(fileURLWithPath: rootPath, isDirectory: true),
            maxBlobBytes: maxBlobBytes
        )
    }

    // MARK: - Normal Content-Addressed Blobs

    @discardableResult
    public func putBlob(_ data: Data) throws -> String {
        guard data.count <= maxBlobBytes else {
            throw VaultStorageError.quotaExceeded("Attachment exceeds maximum size of \(maxBlobBytes) bytes")
        }

        let hash = VaultCipher.sha256Hex(data)

        lock.lock()
        defer { lock.unlock() }

        try ensureDirectoriesLocked()
        let fileURL = try confinedNormalFileURL(hash: hash)

        if FileManager.default.fileExists(atPath: fileURL.path),
           let existing = try? Data(contentsOf: fileURL),
           existing.count == data.count,
           VaultCipher.sha256Hex(existing) == hash {
            return hash
        }

        try writeAtomicallyLocked(data: data, destination: fileURL)
        return hash
    }

    public func hasBlob(hash: String) -> Bool {
        guard isLowerHexSha256(hash) else { return false }
        lock.lock()
        defer { lock.unlock() }

        guard let fileURL = try? confinedNormalFileURL(hash: hash) else {
            return false
        }
        var isDir: ObjCBool = false
        let exists = FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDir)
        return exists && !isDir.boolValue
    }

    public func readBlob(hash: String) throws -> Data {
        guard isLowerHexSha256(hash) else {
            throw VaultStorageError.invalidInput("Invalid SHA-256 blob hash")
        }

        lock.lock()
        defer { lock.unlock() }

        let fileURL = try confinedNormalFileURL(hash: hash)
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDir),
              !isDir.boolValue else {
            throw VaultStorageError.notFound("Attachment blob not found: \(hash)")
        }

        let data: Data
        do {
            data = try Data(contentsOf: fileURL)
        } catch {
            throw VaultStorageError.storageUnavailable("Unable to read attachment blob")
        }

        guard VaultCipher.sha256Hex(data) == hash else {
            throw VaultStorageError.corruptData("Attachment blob integrity verification failed")
        }
        return data
    }

    @discardableResult
    public func deleteBlob(hash: String) -> Bool {
        guard isLowerHexSha256(hash) else { return false }

        lock.lock()
        defer { lock.unlock() }

        guard let fileURL = try? confinedNormalFileURL(hash: hash) else {
            return false
        }
        return scrubAndDeleteFileLocked(fileURL)
    }

    @discardableResult
    public func deleteBlob(_ hash: String) -> Bool {
        deleteBlob(hash: hash)
    }

    public func clearAllBlobs() {
        lock.lock()
        defer { lock.unlock() }

        let fm = FileManager.default
        for directory in [normalDirectory, vaultDirectory, stagingDirectory] {
            scrubDirectoryContentsLocked(directory)
            try? fm.removeItem(at: directory)
        }
        try? ensureDirectoriesLocked()
    }

    // MARK: - Sealed Vault Chunked Blobs

    public func sealVaultBlob(
        _ data: Data,
        recordId: String,
        revision: Int64,
        namespace: String,
        vaultSession: VaultSession
    ) throws -> (hash: String, chunkCount: Int) {
        guard data.count <= maxBlobBytes else {
            throw VaultStorageError.quotaExceeded("Vault attachment exceeds maximum size of \(maxBlobBytes) bytes")
        }
        guard let keyId = vaultSession.activeKeyId else {
            throw VaultCryptoError.vaultLocked
        }

        let hash = VaultCipher.sha256Hex(data)
        let manifestId = Self.deterministicUuid(from: "manifest:\(hash)")
        let chunkCount = max(1, (data.count + Self.chunkBytes - 1) / Self.chunkBytes)
        guard chunkCount <= Self.maxChunks else {
            throw VaultStorageError.quotaExceeded("Vault attachment exceeds \(Self.maxChunks) chunks")
        }

        var encodedChunks: [Data] = []
        encodedChunks.reserveCapacity(chunkCount)

        for chunkIndex in 0..<chunkCount {
            let start = chunkIndex * Self.chunkBytes
            let end = min(data.count, start + Self.chunkBytes)
            var slice = Data(data[start..<end])
            defer {
                if !slice.isEmpty {
                    slice.resetBytes(in: 0..<slice.count)
                }
            }

            let identity = try EnvelopeIdentity(
                version: 1,
                purpose: .blobChunk,
                namespace: namespace,
                tier: .vault,
                id: recordId,
                revision: revision,
                schemaVersion: 1,
                keyId: keyId,
                manifestId: manifestId,
                chunkIndex: chunkIndex,
                chunkCount: chunkCount
            )
            let sealed = try vaultSession.sealEnvelope(identity: identity, plaintext: slice)
            encodedChunks.append(Data(sealed.toCanonicalJsonString().utf8))
        }

        lock.lock()
        defer { lock.unlock() }

        try ensureDirectoriesLocked()
        let dirURL = try confinedVaultDirectoryURL(hash: hash)
        try FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)

        let prefix = Self.vaultChunkPrefix(recordId: recordId, revision: revision)
        if let existingFiles = try? FileManager.default.contentsOfDirectory(at: dirURL, includingPropertiesForKeys: nil) {
            for existing in existingFiles where existing.lastPathComponent.hasPrefix(prefix) {
                _ = scrubAndDeleteFileLocked(existing)
            }
        }

        for chunkIndex in 0..<chunkCount {
            let chunkURL = dirURL.appendingPathComponent(
                Self.vaultChunkFilename(recordId: recordId, revision: revision, index: chunkIndex),
                isDirectory: false
            )
            try writeAtomicallyLocked(data: encodedChunks[chunkIndex], destination: chunkURL)
        }

        return (hash: hash, chunkCount: chunkCount)
    }

    public func openVaultBlob(
        hash: String,
        recordId: String,
        revision: Int64,
        chunkCount: Int,
        namespace: String,
        vaultSession: VaultSession
    ) throws -> Data {
        guard isLowerHexSha256(hash), (1...Self.maxChunks).contains(chunkCount) else {
            throw VaultStorageError.invalidInput("Invalid Vault blob hash or chunkCount")
        }
        guard let keyId = vaultSession.activeKeyId else {
            throw VaultCryptoError.vaultLocked
        }

        let chunkPayloads: [Data] = try {
            lock.lock()
            defer { lock.unlock() }

            let dirURL = try confinedVaultDirectoryURL(hash: hash)
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: dirURL.path, isDirectory: &isDir),
                  isDir.boolValue else {
                throw VaultStorageError.notFound("Vault blob directory not found")
            }

            return try (0..<chunkCount).map { chunkIndex in
                let fileURL = dirURL.appendingPathComponent(
                    Self.vaultChunkFilename(recordId: recordId, revision: revision, index: chunkIndex),
                    isDirectory: false
                )
                guard FileManager.default.fileExists(atPath: fileURL.path) else {
                    throw VaultStorageError.notFound("Missing Vault blob chunk \(chunkIndex)")
                }
                return try Data(contentsOf: fileURL)
            }
        }()

        let manifestId = Self.deterministicUuid(from: "manifest:\(hash)")
        let decoder = JSONDecoder()
        var combined = Data()

        for chunkIndex in 0..<chunkCount {
            let envelope = try decoder.decode(CiphertextEnvelope.self, from: chunkPayloads[chunkIndex])
            let expectedIdentity = try EnvelopeIdentity(
                version: 1,
                purpose: .blobChunk,
                namespace: namespace,
                tier: .vault,
                id: recordId,
                revision: revision,
                schemaVersion: 1,
                keyId: keyId,
                manifestId: manifestId,
                chunkIndex: chunkIndex,
                chunkCount: chunkCount
            )
            var plainSlice = try vaultSession.openEnvelope(expectedIdentity: expectedIdentity, envelope: envelope)
            defer {
                if !plainSlice.isEmpty {
                    plainSlice.resetBytes(in: 0..<plainSlice.count)
                }
            }
            combined.append(plainSlice)
        }

        guard VaultCipher.sha256Hex(combined) == hash else {
            combined.resetBytes(in: 0..<combined.count)
            throw VaultStorageError.corruptData("Decrypted Vault blob failed SHA-256 verification")
        }
        return combined
    }

    @discardableResult
    public func deleteVaultBlob(
        hash: String,
        recordId: String? = nil,
        revision: Int64? = nil
    ) -> Bool {
        guard isLowerHexSha256(hash) else { return false }

        lock.lock()
        defer { lock.unlock() }

        guard let dirURL = try? confinedVaultDirectoryURL(hash: hash) else {
            return false
        }
        let fm = FileManager.default
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: dirURL.path, isDirectory: &isDir), isDir.boolValue else {
            return false
        }

        let files = (try? fm.contentsOfDirectory(at: dirURL, includingPropertiesForKeys: nil)) ?? []
        var deletedAny = false

        let targetPrefix: String?
        if let recordId, let revision {
            targetPrefix = Self.vaultChunkPrefix(recordId: recordId, revision: revision)
        } else if let recordId {
            targetPrefix = "chunk_\(Self.recordTagPrefix(recordId))_"
        } else {
            targetPrefix = nil
        }

        for fileURL in files {
            if let targetPrefix {
                if fileURL.lastPathComponent.hasPrefix(targetPrefix), scrubAndDeleteFileLocked(fileURL) {
                    deletedAny = true
                }
            } else if scrubAndDeleteFileLocked(fileURL) {
                deletedAny = true
            }
        }

        let remaining = (try? fm.contentsOfDirectory(at: dirURL, includingPropertiesForKeys: nil)) ?? []
        if remaining.isEmpty {
            if (try? fm.removeItem(at: dirURL)) != nil {
                deletedAny = true
            }
        }
        return deletedAny
    }

    // MARK: - Internal File Confinement & Scrub Helpers

    private func ensureDirectoriesLocked() throws {
        let fm = FileManager.default
        for var dir in [rootDirectory, normalDirectory, vaultDirectory, stagingDirectory] {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? dir.setResourceValues(values)
        }
    }

    private func confinedNormalFileURL(hash: String) throws -> URL {
        let candidate = normalDirectory.appendingPathComponent(hash, isDirectory: false).standardizedFileURL
        let basePrefix = normalDirectory.standardizedFileURL.path.hasSuffix("/")
            ? normalDirectory.standardizedFileURL.path
            : normalDirectory.standardizedFileURL.path + "/"
        guard candidate.path.hasPrefix(basePrefix) else {
            throw VaultStorageError.policyDenied("Blob path escaped normal blob root")
        }
        return candidate
    }

    private func confinedVaultDirectoryURL(hash: String) throws -> URL {
        let candidate = vaultDirectory.appendingPathComponent(hash, isDirectory: true).standardizedFileURL
        let basePrefix = vaultDirectory.standardizedFileURL.path.hasSuffix("/")
            ? vaultDirectory.standardizedFileURL.path
            : vaultDirectory.standardizedFileURL.path + "/"
        guard candidate.path.hasPrefix(basePrefix) else {
            throw VaultStorageError.policyDenied("Blob path escaped vault blob root")
        }
        return candidate
    }

    private func writeAtomicallyLocked(data: Data, destination: URL) throws {
        let fm = FileManager.default
        let tempURL = stagingDirectory.appendingPathComponent("tmp_\(UUID().uuidString.lowercased())", isDirectory: false)
        defer {
            if fm.fileExists(atPath: tempURL.path) {
                try? fm.removeItem(at: tempURL)
            }
        }

        do {
            try data.write(to: tempURL, options: [.withoutOverwriting])
            #if os(iOS)
            try? fm.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                ofItemAtPath: tempURL.path
            )
            #endif
            if fm.fileExists(atPath: destination.path) {
                _ = try fm.replaceItemAt(destination, withItemAt: tempURL)
            } else {
                try fm.moveItem(at: tempURL, to: destination)
            }
        } catch {
            throw VaultStorageError.storageUnavailable("Failed to write attachment blob atomically")
        }
    }

    private func scrubAndDeleteFileLocked(_ fileURL: URL) -> Bool {
        let fm = FileManager.default
        guard fm.fileExists(atPath: fileURL.path) else {
            return false
        }

        if let attrs = try? fm.attributesOfItem(atPath: fileURL.path),
           let sizeNumber = attrs[.size] as? NSNumber {
            let byteCount = min(sizeNumber.intValue, maxBlobBytes)
            if byteCount > 0, let handle = try? FileHandle(forWritingTo: fileURL) {
                let zeroBlock = Data(count: min(8 * 1024, byteCount))
                var remaining = byteCount
                try? handle.seek(toOffset: 0)
                while remaining > 0 {
                    let step = min(remaining, zeroBlock.count)
                    if step == zeroBlock.count {
                        try? handle.write(contentsOf: zeroBlock)
                    } else {
                        try? handle.write(contentsOf: zeroBlock.prefix(step))
                    }
                    remaining -= step
                }
                try? handle.synchronize()
                try? handle.close()
            }
        }

        do {
            try fm.removeItem(at: fileURL)
            return true
        } catch {
            return false
        }
    }

    private func scrubDirectoryContentsLocked(_ directory: URL) {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isDirectoryKey]) else {
            return
        }
        for item in items {
            let isDir = (try? item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            if isDir {
                scrubDirectoryContentsLocked(item)
                try? fm.removeItem(at: item)
            } else {
                _ = scrubAndDeleteFileLocked(item)
            }
        }
    }

    private static func recordTagPrefix(_ recordId: String) -> String {
        String(VaultCipher.sha256Hex("record:\(recordId.lowercased())").prefix(16))
    }

    private static func scopePrefix(recordId: String, revision: Int64) -> String {
        String(VaultCipher.sha256Hex("\(recordId.lowercased()):\(revision)").prefix(24))
    }

    private static func vaultChunkPrefix(recordId: String, revision: Int64) -> String {
        "chunk_\(recordTagPrefix(recordId))_\(scopePrefix(recordId: recordId, revision: revision))_"
    }

    private static func vaultChunkFilename(recordId: String, revision: Int64, index: Int) -> String {
        "\(vaultChunkPrefix(recordId: recordId, revision: revision))\(index).json"
    }

    internal static func deterministicUuid(from seed: String) -> String {
        var bytes = Array(SHA256.hash(data: Data(seed.utf8)).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x40
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return String(
            format: "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5],
            bytes[6], bytes[7],
            bytes[8], bytes[9],
            bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        )
    }
}
