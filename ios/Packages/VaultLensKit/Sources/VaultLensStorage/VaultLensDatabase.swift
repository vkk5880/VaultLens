import Foundation
import SQLite3
import VaultLensContracts
import VaultLensCrypto

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

public final class VaultLensDatabase: @unchecked Sendable {
    private static let queueSpecificKey = DispatchSpecificKey<UUID>()

    public let path: String

    private let queue = DispatchQueue(label: "com.vaultlens.storage.sqlite")
    private let queueToken = UUID()
    private var db: OpaquePointer?
    private var transactionDepth: Int = 0
    private let isMemoryDatabase: Bool

    public static func defaultDatabasePath() -> String {
        let fm = FileManager.default
        let baseDir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fm.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        var appDir = baseDir.appendingPathComponent("VaultLens", isDirectory: true)
        try? fm.createDirectory(at: appDir, withIntermediateDirectories: true)
        var resourceValues = URLResourceValues()
        resourceValues.isExcludedFromBackup = true
        try? appDir.setResourceValues(resourceValues)
        return appDir.appendingPathComponent("vaultlens.sqlite3").path
    }

    public init(path: String = ":memory:") throws {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedPath = trimmed.isEmpty ? ":memory:" : trimmed
        self.path = resolvedPath
        self.isMemoryDatabase = (resolvedPath == ":memory:" || resolvedPath.contains("mode=memory"))
        queue.setSpecific(key: Self.queueSpecificKey, value: queueToken)

        if !isMemoryDatabase {
            let fileURL = URL(fileURLWithPath: resolvedPath)
            var parentDir = fileURL.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: parentDir, withIntermediateDirectories: true)
            var resourceValues = URLResourceValues()
            resourceValues.isExcludedFromBackup = true
            try? parentDir.setResourceValues(resourceValues)
        }

        var openedHandle: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        let openRc = sqlite3_open_v2(resolvedPath, &openedHandle, flags, nil)
        guard openRc == SQLITE_OK, let handle = openedHandle else {
            let msg = openedHandle.flatMap { sqlite3_errmsg($0) }.map { String(cString: $0) } ?? "Unable to open SQLite database"
            if let openedHandle {
                sqlite3_close_v2(openedHandle)
            }
            throw VaultStorageError.storageUnavailable(msg)
        }

        self.db = handle

        do {
            try performSync { conn in
                try Self.execRaw(conn, sql: "PRAGMA foreign_keys = ON;")
                try Self.execRaw(conn, sql: "PRAGMA busy_timeout = 5000;")
                if !self.isMemoryDatabase {
                    try Self.execRaw(conn, sql: "PRAGMA journal_mode = WAL;")
                }
                try Self.execRaw(conn, sql: "PRAGMA synchronous = NORMAL;")
                try Self.createSchema(conn)
            }
        } catch {
            sqlite3_close_v2(handle)
            self.db = nil
            throw error
        }
    }

    deinit {
        close()
    }

    public func close() {
        if DispatchQueue.getSpecific(key: Self.queueSpecificKey) == queueToken {
            if let handle = db {
                sqlite3_close_v2(handle)
                db = nil
            }
        } else {
            queue.sync {
                if let handle = db {
                    sqlite3_close_v2(handle)
                    db = nil
                }
            }
        }
    }

    // MARK: - Transactions

    public func inTransaction<T>(_ block: () throws -> T) throws -> T {
        try performSync { conn in
            try inTransactionLocked(conn, block)
        }
    }

    private func inTransactionLocked<T>(_ conn: OpaquePointer, _ block: () throws -> T) throws -> T {
        let depth = transactionDepth
        if depth == 0 {
            try Self.execRaw(conn, sql: "BEGIN IMMEDIATE TRANSACTION;")
        } else {
            try Self.execRaw(conn, sql: "SAVEPOINT vl_sp_\(depth);")
        }
        transactionDepth = depth + 1

        do {
            let value = try block()
            transactionDepth = depth
            if depth == 0 {
                try Self.execRaw(conn, sql: "COMMIT;")
            } else {
                try Self.execRaw(conn, sql: "RELEASE SAVEPOINT vl_sp_\(depth);")
            }
            return value
        } catch {
            transactionDepth = depth
            if depth == 0 {
                try? Self.execRaw(conn, sql: "ROLLBACK;")
            } else {
                try? Self.execRaw(conn, sql: "ROLLBACK TO SAVEPOINT vl_sp_\(depth);")
                try? Self.execRaw(conn, sql: "RELEASE SAVEPOINT vl_sp_\(depth);")
            }
            throw error
        }
    }

    // MARK: - Normal Records & Automatic FTS5 Maintenance

    public func upsertNormalRecord(_ record: NormalRecordEntity) throws {
        guard record.storageTier == .normal else {
            throw VaultStorageError.policyDenied("NormalRecordEntity must have NORMAL storageTier")
        }
        guard record.kind != .secret else {
            throw VaultStorageError.policyDenied("Secret records cannot be persisted in normal_records")
        }
        guard record.revision >= 1 && record.policyVersion >= 1 else {
            throw VaultStorageError.invalidInput("revision and policyVersion must be >= 1")
        }
        if record.egressPolicy == .never && record.syncPolicy != .never {
            throw VaultStorageError.policyDenied("NEVER egress requires NEVER sync")
        }

        let tagsJson = try Self.encodeTagsJson(record.tags)

        try performSync { conn in
            try inTransactionLocked(conn) {
                let sql = """
                INSERT INTO normal_records (
                    id, profile_id, revision, kind, title, markdown_body, tags_json,
                    storage_tier, egress_policy, sync_policy, policy_version, state, origin,
                    content_hash, attachment_blob_hash, attachment_mime_type, attachment_file_name,
                    dataset_columns_json, dataset_row_count, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(profile_id, id) DO UPDATE SET
                    revision = excluded.revision,
                    kind = excluded.kind,
                    title = excluded.title,
                    markdown_body = excluded.markdown_body,
                    tags_json = excluded.tags_json,
                    storage_tier = excluded.storage_tier,
                    egress_policy = excluded.egress_policy,
                    sync_policy = excluded.sync_policy,
                    policy_version = excluded.policy_version,
                    state = excluded.state,
                    origin = excluded.origin,
                    content_hash = excluded.content_hash,
                    attachment_blob_hash = excluded.attachment_blob_hash,
                    attachment_mime_type = excluded.attachment_mime_type,
                    attachment_file_name = excluded.attachment_file_name,
                    dataset_columns_json = excluded.dataset_columns_json,
                    dataset_row_count = excluded.dataset_row_count,
                    created_at = excluded.created_at,
                    updated_at = excluded.updated_at;
                """
                let stmt = try Self.prepare(conn, sql: sql)
                defer { sqlite3_finalize(stmt) }

                Self.bindText(stmt, index: 1, value: record.id)
                Self.bindText(stmt, index: 2, value: record.profileId)
                sqlite3_bind_int64(stmt, 3, record.revision)
                Self.bindText(stmt, index: 4, value: record.kind.rawValue)
                Self.bindText(stmt, index: 5, value: record.title)
                Self.bindText(stmt, index: 6, value: record.markdownBody)
                Self.bindText(stmt, index: 7, value: tagsJson)
                Self.bindText(stmt, index: 8, value: record.storageTier.rawValue)
                Self.bindText(stmt, index: 9, value: record.egressPolicy.rawValue)
                Self.bindText(stmt, index: 10, value: record.syncPolicy.rawValue)
                sqlite3_bind_int64(stmt, 11, record.policyVersion)
                Self.bindText(stmt, index: 12, value: record.state.rawValue)
                Self.bindText(stmt, index: 13, value: record.origin.rawValue)
                Self.bindOptionalText(stmt, index: 14, value: record.contentHash)
                Self.bindOptionalText(stmt, index: 15, value: record.attachmentBlobHash)
                Self.bindOptionalText(stmt, index: 16, value: record.attachmentMimeType)
                Self.bindOptionalText(stmt, index: 17, value: record.attachmentFileName)
                Self.bindOptionalText(stmt, index: 18, value: record.datasetColumnsJson)
                Self.bindOptionalInt(stmt, index: 19, value: record.datasetRowCount)
                Self.bindText(stmt, index: 20, value: record.createdAt)
                Self.bindText(stmt, index: 21, value: record.updatedAt)

                try Self.stepDone(conn, stmt: stmt)
                try Self.syncFtsForRecordLocked(conn, record: record)
            }
        }
    }

    public func getNormalRecord(id: String, profileId: String) throws -> NormalRecordEntity? {
        try performSync { conn in
            let sql = """
            SELECT
                id, profile_id, revision, kind, title, markdown_body, tags_json,
                storage_tier, egress_policy, sync_policy, policy_version, state, origin,
                content_hash, attachment_blob_hash, attachment_mime_type, attachment_file_name,
                dataset_columns_json, dataset_row_count, created_at, updated_at
            FROM normal_records
            WHERE profile_id = ? AND id = ?
            LIMIT 1;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }

            Self.bindText(stmt, index: 1, value: profileId)
            Self.bindText(stmt, index: 2, value: id)

            if try Self.stepRow(conn, stmt: stmt) {
                return Self.readNormalRecord(stmt, startColumn: 0)
            }
            return nil
        }
    }

    public func getNormalRecord(profileId: String, id: String) throws -> NormalRecordEntity? {
        try getNormalRecord(id: id, profileId: profileId)
    }

    public func listNormalRecords(profileId: String, includeDeleted: Bool = false) throws -> [NormalRecordEntity] {
        try performSync { conn in
            let sql: String
            if includeDeleted {
                sql = """
                SELECT
                    id, profile_id, revision, kind, title, markdown_body, tags_json,
                    storage_tier, egress_policy, sync_policy, policy_version, state, origin,
                    content_hash, attachment_blob_hash, attachment_mime_type, attachment_file_name,
                    dataset_columns_json, dataset_row_count, created_at, updated_at
                FROM normal_records
                WHERE profile_id = ?
                ORDER BY updated_at DESC, created_at DESC, id ASC;
                """
            } else {
                sql = """
                SELECT
                    id, profile_id, revision, kind, title, markdown_body, tags_json,
                    storage_tier, egress_policy, sync_policy, policy_version, state, origin,
                    content_hash, attachment_blob_hash, attachment_mime_type, attachment_file_name,
                    dataset_columns_json, dataset_row_count, created_at, updated_at
                FROM normal_records
                WHERE profile_id = ? AND state = 'active'
                ORDER BY updated_at DESC, created_at DESC, id ASC;
                """
            }
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)

            var rows: [NormalRecordEntity] = []
            while try Self.stepRow(conn, stmt: stmt) {
                rows.append(Self.readNormalRecord(stmt, startColumn: 0))
            }
            return rows
        }
    }

    public func listCloudEligibleNormalRecords(profileId: String) throws -> [NormalRecordEntity] {
        try performSync { conn in
            let sql = """
            SELECT
                id, profile_id, revision, kind, title, markdown_body, tags_json,
                storage_tier, egress_policy, sync_policy, policy_version, state, origin,
                content_hash, attachment_blob_hash, attachment_mime_type, attachment_file_name,
                dataset_columns_json, dataset_row_count, created_at, updated_at
            FROM normal_records
            WHERE profile_id = ?
              AND state = 'active'
              AND storage_tier = 'NORMAL'
              AND egress_policy = 'APPROVED_CLOUD'
              AND kind != 'secret'
            ORDER BY updated_at DESC, created_at DESC, id ASC;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)

            var rows: [NormalRecordEntity] = []
            while try Self.stepRow(conn, stmt: stmt) {
                rows.append(Self.readNormalRecord(stmt, startColumn: 0))
            }
            return rows
        }
    }

    public func deleteNormalRecord(id: String, profileId: String) throws {
        try performSync { conn in
            try inTransactionLocked(conn) {
                try Self.deleteFromFtsLocked(conn, recordId: id, profileId: profileId)
                let stmt = try Self.prepare(conn, sql: "DELETE FROM normal_records WHERE profile_id = ? AND id = ?;")
                defer { sqlite3_finalize(stmt) }
                Self.bindText(stmt, index: 1, value: profileId)
                Self.bindText(stmt, index: 2, value: id)
                try Self.stepDone(conn, stmt: stmt)
            }
        }
    }

    public func deleteNormalRecord(profileId: String, id: String) throws {
        try deleteNormalRecord(id: id, profileId: profileId)
    }

    public func deleteAllNormalRecords(profileId: String) throws {
        try performSync { conn in
            try inTransactionLocked(conn) {
                let delLocalFts = try Self.prepare(conn, sql: "DELETE FROM normal_fts WHERE profile_id = ?;")
                defer { sqlite3_finalize(delLocalFts) }
                Self.bindText(delLocalFts, index: 1, value: profileId)
                try Self.stepDone(conn, stmt: delLocalFts)

                let delCloudFts = try Self.prepare(conn, sql: "DELETE FROM normal_cloud_fts WHERE profile_id = ?;")
                defer { sqlite3_finalize(delCloudFts) }
                Self.bindText(delCloudFts, index: 1, value: profileId)
                try Self.stepDone(conn, stmt: delCloudFts)

                let delRows = try Self.prepare(conn, sql: "DELETE FROM normal_records WHERE profile_id = ?;")
                defer { sqlite3_finalize(delRows) }
                Self.bindText(delRows, index: 1, value: profileId)
                try Self.stepDone(conn, stmt: delRows)
            }
        }
    }

    public func countNormalRecords(profileId: String, activeOnly: Bool = true) throws -> Int {
        try performSync { conn in
            let sql = activeOnly
                ? "SELECT COUNT(*) FROM normal_records WHERE profile_id = ? AND state = 'active';"
                : "SELECT COUNT(*) FROM normal_records WHERE profile_id = ?;"
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)
            if try Self.stepRow(conn, stmt: stmt) {
                return Int(sqlite3_column_int64(stmt, 0))
            }
            return 0
        }
    }

    public func countActiveNormalRecordsReferencingBlob(
        hash: String,
        excludingRecordId: String? = nil
    ) throws -> Int {
        try performSync { conn in
            if let excludingRecordId {
                let sql = """
                SELECT COUNT(*) FROM normal_records
                WHERE attachment_blob_hash = ? AND id != ? AND state = 'active';
                """
                let stmt = try Self.prepare(conn, sql: sql)
                defer { sqlite3_finalize(stmt) }
                Self.bindText(stmt, index: 1, value: hash)
                Self.bindText(stmt, index: 2, value: excludingRecordId)
                return (try Self.stepRow(conn, stmt: stmt)) ? Int(sqlite3_column_int64(stmt, 0)) : 0
            } else {
                let sql = """
                SELECT COUNT(*) FROM normal_records
                WHERE attachment_blob_hash = ? AND state = 'active';
                """
                let stmt = try Self.prepare(conn, sql: sql)
                defer { sqlite3_finalize(stmt) }
                Self.bindText(stmt, index: 1, value: hash)
                return (try Self.stepRow(conn, stmt: stmt)) ? Int(sqlite3_column_int64(stmt, 0)) : 0
            }
        }
    }

    public func removeFromNormalFts(recordId: String, profileId: String) throws {
        try performSync { conn in
            try inTransactionLocked(conn) {
                try Self.deleteFromFtsLocked(conn, recordId: recordId, profileId: profileId)
            }
        }
    }

    public func rebuildNormalFts(profileId: String? = nil) throws {
        try performSync { conn in
            try inTransactionLocked(conn) {
                if let profileId {
                    let delLocal = try Self.prepare(conn, sql: "DELETE FROM normal_fts WHERE profile_id = ?;")
                    defer { sqlite3_finalize(delLocal) }
                    Self.bindText(delLocal, index: 1, value: profileId)
                    try Self.stepDone(conn, stmt: delLocal)

                    let delCloud = try Self.prepare(conn, sql: "DELETE FROM normal_cloud_fts WHERE profile_id = ?;")
                    defer { sqlite3_finalize(delCloud) }
                    Self.bindText(delCloud, index: 1, value: profileId)
                    try Self.stepDone(conn, stmt: delCloud)
                } else {
                    try Self.execRaw(conn, sql: "DELETE FROM normal_fts;")
                    try Self.execRaw(conn, sql: "DELETE FROM normal_cloud_fts;")
                }

                let selectSql: String
                if profileId != nil {
                    selectSql = """
                    SELECT
                        id, profile_id, revision, kind, title, markdown_body, tags_json,
                        storage_tier, egress_policy, sync_policy, policy_version, state, origin,
                        content_hash, attachment_blob_hash, attachment_mime_type, attachment_file_name,
                        dataset_columns_json, dataset_row_count, created_at, updated_at
                    FROM normal_records
                    WHERE profile_id = ? AND state = 'active' AND storage_tier = 'NORMAL' AND kind != 'secret';
                    """
                } else {
                    selectSql = """
                    SELECT
                        id, profile_id, revision, kind, title, markdown_body, tags_json,
                        storage_tier, egress_policy, sync_policy, policy_version, state, origin,
                        content_hash, attachment_blob_hash, attachment_mime_type, attachment_file_name,
                        dataset_columns_json, dataset_row_count, created_at, updated_at
                    FROM normal_records
                    WHERE state = 'active' AND storage_tier = 'NORMAL' AND kind != 'secret';
                    """
                }
                let stmt = try Self.prepare(conn, sql: selectSql)
                defer { sqlite3_finalize(stmt) }
                if let profileId {
                    Self.bindText(stmt, index: 1, value: profileId)
                }

                var activeRecords: [NormalRecordEntity] = []
                while try Self.stepRow(conn, stmt: stmt) {
                    activeRecords.append(Self.readNormalRecord(stmt, startColumn: 0))
                }
                for rec in activeRecords {
                    try Self.syncFtsForRecordLocked(conn, record: rec)
                }
            }
        }
    }

    public func queryNormalFts(
        sanitizedMatchQuery: String,
        profileId: String,
        cloudEligibleOnly: Bool = false,
        limit: Int = 20
    ) throws -> [(record: NormalRecordEntity, snippet: String, score: Double)] {
        let trimmed = sanitizedMatchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let boundedLimit = max(1, min(limit, 200))
        let ftsTable = cloudEligibleOnly ? "normal_cloud_fts" : "normal_fts"
        let cloudFilter = cloudEligibleOnly ? "AND n.egress_policy = 'APPROVED_CLOUD'" : ""

        return try performSync { conn in
            let sql = """
            SELECT
                n.id, n.profile_id, n.revision, n.kind, n.title, n.markdown_body, n.tags_json,
                n.storage_tier, n.egress_policy, n.sync_policy, n.policy_version, n.state, n.origin,
                n.content_hash, n.attachment_blob_hash, n.attachment_mime_type, n.attachment_file_name,
                n.dataset_columns_json, n.dataset_row_count, n.created_at, n.updated_at,
                snippet(\(ftsTable), 3, '', '', ' … ', 32),
                -bm25(\(ftsTable))
            FROM \(ftsTable)
            INNER JOIN normal_records n
                ON n.id = \(ftsTable).record_id AND n.profile_id = \(ftsTable).profile_id
            WHERE \(ftsTable) MATCH ?
              AND \(ftsTable).profile_id = ?
              AND n.state = 'active'
              AND n.storage_tier = 'NORMAL'
              AND n.kind != 'secret'
              \(cloudFilter)
            ORDER BY bm25(\(ftsTable)) ASC, n.updated_at DESC, n.id ASC
            LIMIT ?;
            """

            let stmt: OpaquePointer
            do {
                stmt = try Self.prepare(conn, sql: sql)
            } catch {
                return []
            }
            defer { sqlite3_finalize(stmt) }

            Self.bindText(stmt, index: 1, value: trimmed)
            Self.bindText(stmt, index: 2, value: profileId)
            sqlite3_bind_int(stmt, 3, Int32(boundedLimit))

            var seen = Set<String>()
            var hits: [(record: NormalRecordEntity, snippet: String, score: Double)] = []
            while (try? Self.stepRow(conn, stmt: stmt)) == true {
                let record = Self.readNormalRecord(stmt, startColumn: 0)
                guard seen.insert(record.id).inserted else { continue }
                let rawSnippet = Self.columnString(stmt, 21).trimmingCharacters(in: .whitespacesAndNewlines)
                let resolvedSnippet = rawSnippet.isEmpty
                    ? Self.defaultSnippet(from: record.markdownBody, fallbackTitle: record.title)
                    : rawSnippet
                let rawBm25 = sqlite3_column_double(stmt, 22)
                let score = rawBm25.isFinite ? max(0.0001, rawBm25) : 0.0001
                hits.append((record: record, snippet: resolvedSnippet, score: score))
            }
            return hits
        }
    }

    public func queryNormalSubstringFallback(
        keywords: [String],
        profileId: String,
        cloudEligibleOnly: Bool = false,
        limit: Int = 20
    ) throws -> [(record: NormalRecordEntity, snippet: String, score: Double)] {
        let cleanKeywords = keywords
            .map { $0.precomposedStringWithCanonicalMapping.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .prefix(8)
        guard !cleanKeywords.isEmpty else { return [] }

        let boundedLimit = max(1, min(limit, 200))
        let fetchLimit = max(boundedLimit * 2, 50)
        let likeClauses = cleanKeywords.map { _ in
            "(title LIKE ? ESCAPE '\\' OR markdown_body LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')"
        }.joined(separator: " OR ")
        let cloudFilter = cloudEligibleOnly ? "AND egress_policy = 'APPROVED_CLOUD'" : ""

        return try performSync { conn in
            let sql = """
            SELECT
                id, profile_id, revision, kind, title, markdown_body, tags_json,
                storage_tier, egress_policy, sync_policy, policy_version, state, origin,
                content_hash, attachment_blob_hash, attachment_mime_type, attachment_file_name,
                dataset_columns_json, dataset_row_count, created_at, updated_at
            FROM normal_records
            WHERE profile_id = ?
              AND state = 'active'
              AND storage_tier = 'NORMAL'
              AND kind != 'secret'
              \(cloudFilter)
              AND (\(likeClauses))
            ORDER BY updated_at DESC, id ASC
            LIMIT ?;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }

            var bindIdx: Int32 = 1
            Self.bindText(stmt, index: bindIdx, value: profileId)
            bindIdx += 1
            for kw in cleanKeywords {
                let pattern = "%\(Self.escapeLikeLiteral(kw))%"
                Self.bindText(stmt, index: bindIdx, value: pattern)
                Self.bindText(stmt, index: bindIdx + 1, value: pattern)
                Self.bindText(stmt, index: bindIdx + 2, value: pattern)
                bindIdx += 3
            }
            sqlite3_bind_int(stmt, bindIdx, Int32(fetchLimit))

            let lowerKeywords = cleanKeywords.map { $0.lowercased() }
            var scored: [(record: NormalRecordEntity, snippet: String, score: Double, matched: Int)] = []
            while try Self.stepRow(conn, stmt: stmt) {
                let record = Self.readNormalRecord(stmt, startColumn: 0)
                let normTitle = record.title.precomposedStringWithCanonicalMapping.lowercased()
                let normHaystack = "\(record.title)\n\(record.markdownBody)\n\(record.tags.joined(separator: " "))"
                    .precomposedStringWithCanonicalMapping
                    .lowercased()
                let matched = lowerKeywords.filter { normHaystack.contains($0) }.count
                guard matched > 0 else { continue }
                let titleHits = lowerKeywords.filter { normTitle.contains($0) }.count
                let score = (Double(matched) / Double(lowerKeywords.count)) + (Double(titleHits) * 0.1)
                let snippet = Self.defaultSnippet(from: record.markdownBody, fallbackTitle: record.title)
                scored.append((record: record, snippet: snippet, score: score, matched: matched))
            }

            return scored
                .sorted { lhs, rhs in
                    if lhs.matched != rhs.matched { return lhs.matched > rhs.matched }
                    if lhs.score != rhs.score { return lhs.score > rhs.score }
                    return lhs.record.updatedAt > rhs.record.updatedAt
                }
                .prefix(boundedLimit)
                .map { (record: $0.record, snippet: $0.snippet, score: $0.score) }
        }
    }

    // MARK: - Vault Sealed Records (Zero Plaintext Columns)

    public func upsertVaultRecord(_ record: VaultSealedRecordEntity) throws {
        guard record.revision >= 1 && record.policyVersion >= 1 else {
            throw VaultStorageError.invalidInput("Vault record revision and policyVersion must be >= 1")
        }
        guard !record.keyId.isEmpty && !record.ivBase64Url.isEmpty && !record.ciphertextBase64Url.isEmpty else {
            throw VaultStorageError.invalidInput("Vault record requires non-empty keyId, ivBase64Url, and ciphertextBase64Url")
        }

        try performSync { conn in
            let sql = """
            INSERT INTO vault_records (
                id, profile_id, revision, kind, key_id, iv_base64_url, ciphertext_base64_url,
                policy_version, state, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(profile_id, id) DO UPDATE SET
                revision = excluded.revision,
                kind = excluded.kind,
                key_id = excluded.key_id,
                iv_base64_url = excluded.iv_base64_url,
                ciphertext_base64_url = excluded.ciphertext_base64_url,
                policy_version = excluded.policy_version,
                state = excluded.state,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }

            Self.bindText(stmt, index: 1, value: record.id)
            Self.bindText(stmt, index: 2, value: record.profileId)
            sqlite3_bind_int64(stmt, 3, record.revision)
            Self.bindText(stmt, index: 4, value: record.kind.rawValue)
            Self.bindText(stmt, index: 5, value: record.keyId)
            Self.bindText(stmt, index: 6, value: record.ivBase64Url)
            Self.bindText(stmt, index: 7, value: record.ciphertextBase64Url)
            sqlite3_bind_int64(stmt, 8, record.policyVersion)
            Self.bindText(stmt, index: 9, value: record.state.rawValue)
            Self.bindText(stmt, index: 10, value: record.createdAt)
            Self.bindText(stmt, index: 11, value: record.updatedAt)

            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func getVaultRecord(id: String, profileId: String) throws -> VaultSealedRecordEntity? {
        try performSync { conn in
            let sql = """
            SELECT
                id, profile_id, revision, kind, key_id, iv_base64_url, ciphertext_base64_url,
                policy_version, state, created_at, updated_at
            FROM vault_records
            WHERE profile_id = ? AND id = ?
            LIMIT 1;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }

            Self.bindText(stmt, index: 1, value: profileId)
            Self.bindText(stmt, index: 2, value: id)

            if try Self.stepRow(conn, stmt: stmt) {
                return Self.readVaultRecord(stmt)
            }
            return nil
        }
    }

    public func getVaultRecord(profileId: String, id: String) throws -> VaultSealedRecordEntity? {
        try getVaultRecord(id: id, profileId: profileId)
    }

    public func listVaultRecords(profileId: String, includeDeleted: Bool = false) throws -> [VaultSealedRecordEntity] {
        try performSync { conn in
            let sql: String
            if includeDeleted {
                sql = """
                SELECT
                    id, profile_id, revision, kind, key_id, iv_base64_url, ciphertext_base64_url,
                    policy_version, state, created_at, updated_at
                FROM vault_records
                WHERE profile_id = ?
                ORDER BY updated_at DESC, created_at DESC, id ASC;
                """
            } else {
                sql = """
                SELECT
                    id, profile_id, revision, kind, key_id, iv_base64_url, ciphertext_base64_url,
                    policy_version, state, created_at, updated_at
                FROM vault_records
                WHERE profile_id = ? AND state = 'active'
                ORDER BY updated_at DESC, created_at DESC, id ASC;
                """
            }
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)

            var rows: [VaultSealedRecordEntity] = []
            while try Self.stepRow(conn, stmt: stmt) {
                rows.append(Self.readVaultRecord(stmt))
            }
            return rows
        }
    }

    public func deleteVaultRecord(id: String, profileId: String) throws {
        try performSync { conn in
            let stmt = try Self.prepare(conn, sql: "DELETE FROM vault_records WHERE profile_id = ? AND id = ?;")
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)
            Self.bindText(stmt, index: 2, value: id)
            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func deleteVaultRecord(profileId: String, id: String) throws {
        try deleteVaultRecord(id: id, profileId: profileId)
    }

    public func deleteAllVaultRecords(profileId: String) throws {
        try performSync { conn in
            let stmt = try Self.prepare(conn, sql: "DELETE FROM vault_records WHERE profile_id = ?;")
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)
            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func totalVaultCiphertextBytes(profileId: String, excludingRecordId: String? = nil) throws -> Int64 {
        try performSync { conn in
            if let excludingRecordId {
                let sql = """
                SELECT COALESCE(SUM(LENGTH(ciphertext_base64_url)), 0)
                FROM vault_records
                WHERE profile_id = ? AND id != ? AND state = 'active';
                """
                let stmt = try Self.prepare(conn, sql: sql)
                defer { sqlite3_finalize(stmt) }
                Self.bindText(stmt, index: 1, value: profileId)
                Self.bindText(stmt, index: 2, value: excludingRecordId)
                return (try Self.stepRow(conn, stmt: stmt)) ? sqlite3_column_int64(stmt, 0) : 0
            } else {
                let sql = """
                SELECT COALESCE(SUM(LENGTH(ciphertext_base64_url)), 0)
                FROM vault_records
                WHERE profile_id = ? AND state = 'active';
                """
                let stmt = try Self.prepare(conn, sql: sql)
                defer { sqlite3_finalize(stmt) }
                Self.bindText(stmt, index: 1, value: profileId)
                return (try Self.stepRow(conn, stmt: stmt)) ? sqlite3_column_int64(stmt, 0) : 0
            }
        }
    }

    // MARK: - Chat Threads & Turns

    public func upsertThread(_ thread: ChatThreadEntity) throws {
        try performSync { conn in
            let sql = """
            INSERT INTO chat_threads (
                profile_id, chat_id, title, selected_mode_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(profile_id, chat_id) DO UPDATE SET
                title = excluded.title,
                selected_mode_id = excluded.selected_mode_id,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }

            Self.bindText(stmt, index: 1, value: thread.profileId)
            Self.bindText(stmt, index: 2, value: thread.chatId)
            Self.bindText(stmt, index: 3, value: thread.title)
            Self.bindText(stmt, index: 4, value: thread.selectedModeId)
            Self.bindText(stmt, index: 5, value: thread.createdAt)
            Self.bindText(stmt, index: 6, value: thread.updatedAt)

            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func getThread(chatId: String, profileId: String) throws -> ChatThreadEntity? {
        try performSync { conn in
            let sql = """
            SELECT profile_id, chat_id, title, selected_mode_id, created_at, updated_at
            FROM chat_threads
            WHERE profile_id = ? AND chat_id = ?
            LIMIT 1;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)
            Self.bindText(stmt, index: 2, value: chatId)

            if try Self.stepRow(conn, stmt: stmt) {
                return Self.readChatThread(stmt)
            }
            return nil
        }
    }

    public func getThread(profileId: String, chatId: String) throws -> ChatThreadEntity? {
        try getThread(chatId: chatId, profileId: profileId)
    }

    public func listThreads(profileId: String) throws -> [ChatThreadEntity] {
        try performSync { conn in
            let sql = """
            SELECT profile_id, chat_id, title, selected_mode_id, created_at, updated_at
            FROM chat_threads
            WHERE profile_id = ?
            ORDER BY updated_at DESC, created_at DESC, chat_id ASC;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)

            var threads: [ChatThreadEntity] = []
            while try Self.stepRow(conn, stmt: stmt) {
                threads.append(Self.readChatThread(stmt))
            }
            return threads
        }
    }

    public func deleteThread(chatId: String, profileId: String) throws {
        try performSync { conn in
            try inTransactionLocked(conn) {
                let delTurns = try Self.prepare(conn, sql: "DELETE FROM chat_turns WHERE profile_id = ? AND chat_id = ?;")
                defer { sqlite3_finalize(delTurns) }
                Self.bindText(delTurns, index: 1, value: profileId)
                Self.bindText(delTurns, index: 2, value: chatId)
                try Self.stepDone(conn, stmt: delTurns)

                let delThread = try Self.prepare(conn, sql: "DELETE FROM chat_threads WHERE profile_id = ? AND chat_id = ?;")
                defer { sqlite3_finalize(delThread) }
                Self.bindText(delThread, index: 1, value: profileId)
                Self.bindText(delThread, index: 2, value: chatId)
                try Self.stepDone(conn, stmt: delThread)
            }
        }
    }

    public func deleteThread(profileId: String, chatId: String) throws {
        try deleteThread(chatId: chatId, profileId: profileId)
    }

    public func upsertTurn(_ turn: ChatTurnEntity) throws {
        try performSync { conn in
            try Self.upsertTurnLocked(conn, turn: turn)
        }
    }

    public func upsertTurns(_ turns: [ChatTurnEntity]) throws {
        guard !turns.isEmpty else { return }
        try performSync { conn in
            try inTransactionLocked(conn) {
                for turn in turns {
                    try Self.upsertTurnLocked(conn, turn: turn)
                }
            }
        }
    }

    public func listTurns(chatId: String, profileId: String) throws -> [ChatTurnEntity] {
        try performSync { conn in
            let sql = """
            SELECT
                profile_id, turn_id, chat_id, sequence_index, is_user, markdown_body,
                observed_source, duration_label, requested_mode_label, route_fallback_reason,
                attached_image_label, citations_json, created_at
            FROM chat_turns
            WHERE profile_id = ? AND chat_id = ?
            ORDER BY sequence_index ASC, turn_id ASC;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)
            Self.bindText(stmt, index: 2, value: chatId)

            var turns: [ChatTurnEntity] = []
            while try Self.stepRow(conn, stmt: stmt) {
                turns.append(Self.readChatTurn(stmt))
            }
            return turns
        }
    }

    public func listTurns(profileId: String, chatId: String) throws -> [ChatTurnEntity] {
        try listTurns(chatId: chatId, profileId: profileId)
    }

    public func deleteTurn(turnId: String, profileId: String) throws {
        try performSync { conn in
            let stmt = try Self.prepare(conn, sql: "DELETE FROM chat_turns WHERE profile_id = ? AND turn_id = ?;")
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)
            Self.bindText(stmt, index: 2, value: turnId)
            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func clearProfileChats(profileId: String) throws {
        try performSync { conn in
            try inTransactionLocked(conn) {
                let delTurns = try Self.prepare(conn, sql: "DELETE FROM chat_turns WHERE profile_id = ?;")
                defer { sqlite3_finalize(delTurns) }
                Self.bindText(delTurns, index: 1, value: profileId)
                try Self.stepDone(conn, stmt: delTurns)

                let delThreads = try Self.prepare(conn, sql: "DELETE FROM chat_threads WHERE profile_id = ?;")
                defer { sqlite3_finalize(delThreads) }
                Self.bindText(delThreads, index: 1, value: profileId)
                try Self.stepDone(conn, stmt: delThreads)
            }
        }
    }

    // MARK: - App Settings

    public func getSetting(key: String) throws -> String? {
        try performSync { conn in
            let stmt = try Self.prepare(conn, sql: "SELECT value FROM app_settings WHERE key = ? LIMIT 1;")
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: key)
            if try Self.stepRow(conn, stmt: stmt) {
                return Self.columnString(stmt, 0)
            }
            return nil
        }
    }

    public func getSetting(_ key: String) throws -> String? {
        try getSetting(key: key)
    }

    public func setSetting(key: String, value: String) throws {
        try performSync { conn in
            let sql = """
            INSERT INTO app_settings (key, value)
            VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: key)
            Self.bindText(stmt, index: 2, value: value)
            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func setSetting(_ key: String, value: String) throws {
        try setSetting(key: key, value: value)
    }

    public func deleteSetting(key: String) throws {
        try performSync { conn in
            let stmt = try Self.prepare(conn, sql: "DELETE FROM app_settings WHERE key = ?;")
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: key)
            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func deleteSetting(_ key: String) throws {
        try deleteSetting(key: key)
    }

    // MARK: - Sync Outbox

    public func enqueueOutbox(_ entry: SyncOutboxEntity) throws {
        try performSync { conn in
            let sql = """
            INSERT INTO sync_outbox (
                operation_id, profile_id, uid, record_id, tier, target_revision,
                base_revision, tombstone, canonical_json, digest_hex, created_at, attempt_count
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(operation_id) DO UPDATE SET
                profile_id = excluded.profile_id,
                uid = excluded.uid,
                record_id = excluded.record_id,
                tier = excluded.tier,
                target_revision = excluded.target_revision,
                base_revision = excluded.base_revision,
                tombstone = excluded.tombstone,
                canonical_json = excluded.canonical_json,
                digest_hex = excluded.digest_hex,
                created_at = excluded.created_at,
                attempt_count = excluded.attempt_count;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }

            Self.bindText(stmt, index: 1, value: entry.operationId)
            Self.bindText(stmt, index: 2, value: entry.profileId)
            Self.bindText(stmt, index: 3, value: entry.uid)
            Self.bindText(stmt, index: 4, value: entry.recordId)
            Self.bindText(stmt, index: 5, value: entry.tier.rawValue)
            sqlite3_bind_int64(stmt, 6, entry.targetRevision)
            Self.bindOptionalInt64(stmt, index: 7, value: entry.baseRevision)
            sqlite3_bind_int(stmt, 8, entry.tombstone ? 1 : 0)
            Self.bindText(stmt, index: 9, value: entry.canonicalJson)
            Self.bindText(stmt, index: 10, value: entry.digestHex)
            Self.bindText(stmt, index: 11, value: entry.createdAt)
            sqlite3_bind_int(stmt, 12, Int32(max(0, entry.attemptCount)))

            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func listPendingOutbox(
        profileId: String? = nil,
        uid: String? = nil,
        limit: Int = 100
    ) throws -> [SyncOutboxEntity] {
        let boundedLimit = max(1, min(limit, 1_000))
        return try performSync { conn in
            var clauses: [String] = []
            if profileId != nil { clauses.append("profile_id = ?") }
            if uid != nil { clauses.append("uid = ?") }
            let whereSql = clauses.isEmpty ? "" : "WHERE " + clauses.joined(separator: " AND ")

            let sql = """
            SELECT
                operation_id, profile_id, uid, record_id, tier, target_revision,
                base_revision, tombstone, canonical_json, digest_hex, created_at, attempt_count
            FROM sync_outbox
            \(whereSql)
            ORDER BY created_at ASC, operation_id ASC
            LIMIT ?;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }

            var bindIdx: Int32 = 1
            if let profileId {
                Self.bindText(stmt, index: bindIdx, value: profileId)
                bindIdx += 1
            }
            if let uid {
                Self.bindText(stmt, index: bindIdx, value: uid)
                bindIdx += 1
            }
            sqlite3_bind_int(stmt, bindIdx, Int32(boundedLimit))

            var rows: [SyncOutboxEntity] = []
            while try Self.stepRow(conn, stmt: stmt) {
                rows.append(Self.readOutbox(stmt))
            }
            return rows
        }
    }

    public func removeOutbox(operationId: String) throws {
        try performSync { conn in
            let stmt = try Self.prepare(conn, sql: "DELETE FROM sync_outbox WHERE operation_id = ?;")
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: operationId)
            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func removeOutbox(_ operationId: String) throws {
        try removeOutbox(operationId: operationId)
    }

    public func removeOutboxForRecord(
        recordId: String,
        profileId: String,
        tier: StorageTier? = nil
    ) throws {
        try performSync { conn in
            if let tier {
                let sql = "DELETE FROM sync_outbox WHERE profile_id = ? AND record_id = ? AND tier = ?;"
                let stmt = try Self.prepare(conn, sql: sql)
                defer { sqlite3_finalize(stmt) }
                Self.bindText(stmt, index: 1, value: profileId)
                Self.bindText(stmt, index: 2, value: recordId)
                Self.bindText(stmt, index: 3, value: tier.rawValue)
                try Self.stepDone(conn, stmt: stmt)
            } else {
                let sql = "DELETE FROM sync_outbox WHERE profile_id = ? AND record_id = ?;"
                let stmt = try Self.prepare(conn, sql: sql)
                defer { sqlite3_finalize(stmt) }
                Self.bindText(stmt, index: 1, value: profileId)
                Self.bindText(stmt, index: 2, value: recordId)
                try Self.stepDone(conn, stmt: stmt)
            }
        }
    }

    public func incrementOutboxAttempt(operationId: String) throws {
        try performSync { conn in
            let sql = "UPDATE sync_outbox SET attempt_count = attempt_count + 1 WHERE operation_id = ?;"
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: operationId)
            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func incrementOutboxAttempt(_ operationId: String) throws {
        try incrementOutboxAttempt(operationId: operationId)
    }

    // MARK: - Transition Journal

    public func upsertTransitionJournal(
        operationId: String,
        profileId: String,
        recordId: String,
        direction: String,
        stage: String,
        revision: Int64,
        updatedAt: String = formatUtcInstant()
    ) throws {
        try performSync { conn in
            let sql = """
            INSERT INTO transition_journal (
                operation_id, profile_id, record_id, direction, stage, revision, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(operation_id) DO UPDATE SET
                stage = excluded.stage,
                revision = excluded.revision,
                updated_at = excluded.updated_at;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: operationId)
            Self.bindText(stmt, index: 2, value: profileId)
            Self.bindText(stmt, index: 3, value: recordId)
            Self.bindText(stmt, index: 4, value: direction)
            Self.bindText(stmt, index: 5, value: stage)
            sqlite3_bind_int64(stmt, 6, revision)
            Self.bindText(stmt, index: 7, value: updatedAt)
            try Self.stepDone(conn, stmt: stmt)
        }
    }

    public func listIncompleteTransitions(
        profileId: String
    ) throws -> [(operationId: String, recordId: String, direction: String, stage: String, revision: Int64, updatedAt: String)] {
        try performSync { conn in
            let sql = """
            SELECT operation_id, record_id, direction, stage, revision, updated_at
            FROM transition_journal
            WHERE profile_id = ? AND stage != 'CLEANED'
            ORDER BY updated_at ASC, operation_id ASC;
            """
            let stmt = try Self.prepare(conn, sql: sql)
            defer { sqlite3_finalize(stmt) }
            Self.bindText(stmt, index: 1, value: profileId)

            var items: [(operationId: String, recordId: String, direction: String, stage: String, revision: Int64, updatedAt: String)] = []
            while try Self.stepRow(conn, stmt: stmt) {
                items.append((
                    operationId: Self.columnString(stmt, 0),
                    recordId: Self.columnString(stmt, 1),
                    direction: Self.columnString(stmt, 2),
                    stage: Self.columnString(stmt, 3),
                    revision: sqlite3_column_int64(stmt, 4),
                    updatedAt: Self.columnString(stmt, 5)
                ))
            }
            return items
        }
    }

    // MARK: - Complete Local Data Wipe

    public func wipeAllLocalData() throws {
        try performSync { conn in
            try inTransactionLocked(conn) {
                try Self.execRaw(conn, sql: "DELETE FROM normal_fts;")
                try Self.execRaw(conn, sql: "DELETE FROM normal_cloud_fts;")
                try Self.execRaw(conn, sql: "DELETE FROM normal_records;")
                try Self.execRaw(conn, sql: "DELETE FROM vault_records;")
                try Self.execRaw(conn, sql: "DELETE FROM chat_turns;")
                try Self.execRaw(conn, sql: "DELETE FROM chat_threads;")
                try Self.execRaw(conn, sql: "DELETE FROM sync_outbox;")
                try Self.execRaw(conn, sql: "DELETE FROM transition_journal;")
                try Self.execRaw(conn, sql: "DELETE FROM app_settings;")
            }
            if transactionDepth == 0 {
                if !isMemoryDatabase {
                    try? Self.execRaw(conn, sql: "PRAGMA wal_checkpoint(TRUNCATE);")
                }
                try? Self.execRaw(conn, sql: "VACUUM;")
            }
        }
    }

    // MARK: - Internal Synchronization & SQLite Helpers

    private func performSync<T>(_ work: (OpaquePointer) throws -> T) throws -> T {
        if DispatchQueue.getSpecific(key: Self.queueSpecificKey) == queueToken {
            guard let conn = db else {
                throw VaultStorageError.storageUnavailable("Database connection is closed")
            }
            return try work(conn)
        }
        return try queue.sync {
            guard let conn = db else {
                throw VaultStorageError.storageUnavailable("Database connection is closed")
            }
            return try work(conn)
        }
    }

    private static func createSchema(_ conn: OpaquePointer) throws {
        try execRaw(
            conn,
            sql: """
            CREATE TABLE IF NOT EXISTS normal_records (
                id TEXT NOT NULL,
                profile_id TEXT NOT NULL,
                revision INTEGER NOT NULL,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                markdown_body TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                storage_tier TEXT NOT NULL,
                egress_policy TEXT NOT NULL,
                sync_policy TEXT NOT NULL,
                policy_version INTEGER NOT NULL,
                state TEXT NOT NULL,
                origin TEXT NOT NULL,
                content_hash TEXT,
                attachment_blob_hash TEXT,
                attachment_mime_type TEXT,
                attachment_file_name TEXT,
                dataset_columns_json TEXT,
                dataset_row_count INTEGER,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (profile_id, id)
            );
            """
        )

        try execRaw(
            conn,
            sql: "CREATE INDEX IF NOT EXISTS idx_normal_records_profile_state_updated ON normal_records (profile_id, state, updated_at DESC);"
        )

        try execRaw(
            conn,
            sql: "CREATE VIRTUAL TABLE IF NOT EXISTS normal_fts USING fts5(record_id UNINDEXED, profile_id UNINDEXED, title, body, tags);"
        )

        try execRaw(
            conn,
            sql: "CREATE VIRTUAL TABLE IF NOT EXISTS normal_cloud_fts USING fts5(record_id UNINDEXED, profile_id UNINDEXED, title, body, tags);"
        )

        try execRaw(
            conn,
            sql: """
            CREATE TABLE IF NOT EXISTS vault_records (
                id TEXT NOT NULL,
                profile_id TEXT NOT NULL,
                revision INTEGER NOT NULL,
                kind TEXT NOT NULL,
                key_id TEXT NOT NULL,
                iv_base64_url TEXT NOT NULL,
                ciphertext_base64_url TEXT NOT NULL,
                policy_version INTEGER NOT NULL,
                state TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (profile_id, id)
            );
            """
        )

        try execRaw(
            conn,
            sql: "CREATE INDEX IF NOT EXISTS idx_vault_records_profile_state_updated ON vault_records (profile_id, state, updated_at DESC);"
        )

        try execRaw(
            conn,
            sql: """
            CREATE TABLE IF NOT EXISTS chat_threads (
                profile_id TEXT NOT NULL,
                chat_id TEXT NOT NULL,
                title TEXT NOT NULL,
                selected_mode_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (profile_id, chat_id)
            );
            """
        )

        try execRaw(
            conn,
            sql: "CREATE INDEX IF NOT EXISTS idx_chat_threads_profile_updated ON chat_threads (profile_id, updated_at DESC);"
        )

        try execRaw(
            conn,
            sql: """
            CREATE TABLE IF NOT EXISTS chat_turns (
                profile_id TEXT NOT NULL,
                turn_id TEXT NOT NULL,
                chat_id TEXT NOT NULL,
                sequence_index INTEGER NOT NULL,
                is_user INTEGER NOT NULL,
                markdown_body TEXT NOT NULL,
                observed_source TEXT NOT NULL,
                duration_label TEXT,
                requested_mode_label TEXT,
                route_fallback_reason TEXT,
                attached_image_label TEXT,
                citations_json TEXT,
                created_at TEXT NOT NULL,
                PRIMARY KEY (profile_id, turn_id)
            );
            """
        )

        try execRaw(
            conn,
            sql: "CREATE INDEX IF NOT EXISTS idx_chat_turns_profile_chat_seq ON chat_turns (profile_id, chat_id, sequence_index ASC);"
        )

        try execRaw(
            conn,
            sql: """
            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )

        try execRaw(
            conn,
            sql: """
            CREATE TABLE IF NOT EXISTS sync_outbox (
                operation_id TEXT PRIMARY KEY,
                profile_id TEXT NOT NULL,
                uid TEXT NOT NULL,
                record_id TEXT NOT NULL,
                tier TEXT NOT NULL,
                target_revision INTEGER NOT NULL,
                base_revision INTEGER,
                tombstone INTEGER NOT NULL,
                canonical_json TEXT NOT NULL,
                digest_hex TEXT NOT NULL,
                created_at TEXT NOT NULL,
                attempt_count INTEGER NOT NULL DEFAULT 0
            );
            """
        )

        try execRaw(
            conn,
            sql: "CREATE INDEX IF NOT EXISTS idx_sync_outbox_profile_uid_created ON sync_outbox (profile_id, uid, created_at ASC);"
        )

        try execRaw(
            conn,
            sql: """
            CREATE TABLE IF NOT EXISTS transition_journal (
                operation_id TEXT PRIMARY KEY,
                profile_id TEXT NOT NULL,
                record_id TEXT NOT NULL,
                direction TEXT NOT NULL,
                stage TEXT NOT NULL,
                revision INTEGER NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )
    }

    private static func syncFtsForRecordLocked(_ conn: OpaquePointer, record: NormalRecordEntity) throws {
        try deleteFromFtsLocked(conn, recordId: record.id, profileId: record.profileId)

        guard record.state == .active,
              record.storageTier == .normal,
              record.kind != .secret else {
            return
        }

        let normTitle = record.title.precomposedStringWithCanonicalMapping
        let normBody = record.markdownBody.precomposedStringWithCanonicalMapping
        let normTags = record.tags.joined(separator: " ").precomposedStringWithCanonicalMapping

        let insertLocal = try prepare(
            conn,
            sql: "INSERT INTO normal_fts (record_id, profile_id, title, body, tags) VALUES (?, ?, ?, ?, ?);"
        )
        defer { sqlite3_finalize(insertLocal) }
        bindText(insertLocal, index: 1, value: record.id)
        bindText(insertLocal, index: 2, value: record.profileId)
        bindText(insertLocal, index: 3, value: normTitle)
        bindText(insertLocal, index: 4, value: normBody)
        bindText(insertLocal, index: 5, value: normTags)
        try stepDone(conn, stmt: insertLocal)

        if record.egressPolicy == .approvedCloud {
            let insertCloud = try prepare(
                conn,
                sql: "INSERT INTO normal_cloud_fts (record_id, profile_id, title, body, tags) VALUES (?, ?, ?, ?, ?);"
            )
            defer { sqlite3_finalize(insertCloud) }
            bindText(insertCloud, index: 1, value: record.id)
            bindText(insertCloud, index: 2, value: record.profileId)
            bindText(insertCloud, index: 3, value: normTitle)
            bindText(insertCloud, index: 4, value: normBody)
            bindText(insertCloud, index: 5, value: normTags)
            try stepDone(conn, stmt: insertCloud)
        }
    }

    private static func deleteFromFtsLocked(_ conn: OpaquePointer, recordId: String, profileId: String) throws {
        let delLocal = try prepare(conn, sql: "DELETE FROM normal_fts WHERE record_id = ? AND profile_id = ?;")
        defer { sqlite3_finalize(delLocal) }
        bindText(delLocal, index: 1, value: recordId)
        bindText(delLocal, index: 2, value: profileId)
        try stepDone(conn, stmt: delLocal)

        let delCloud = try prepare(conn, sql: "DELETE FROM normal_cloud_fts WHERE record_id = ? AND profile_id = ?;")
        defer { sqlite3_finalize(delCloud) }
        bindText(delCloud, index: 1, value: recordId)
        bindText(delCloud, index: 2, value: profileId)
        try stepDone(conn, stmt: delCloud)
    }

    private static func upsertTurnLocked(_ conn: OpaquePointer, turn: ChatTurnEntity) throws {
        let sql = """
        INSERT INTO chat_turns (
            profile_id, turn_id, chat_id, sequence_index, is_user, markdown_body,
            observed_source, duration_label, requested_mode_label, route_fallback_reason,
            attached_image_label, citations_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_id, turn_id) DO UPDATE SET
            chat_id = excluded.chat_id,
            sequence_index = excluded.sequence_index,
            is_user = excluded.is_user,
            markdown_body = excluded.markdown_body,
            observed_source = excluded.observed_source,
            duration_label = excluded.duration_label,
            requested_mode_label = excluded.requested_mode_label,
            route_fallback_reason = excluded.route_fallback_reason,
            attached_image_label = excluded.attached_image_label,
            citations_json = excluded.citations_json,
            created_at = excluded.created_at;
        """
        let stmt = try prepare(conn, sql: sql)
        defer { sqlite3_finalize(stmt) }

        bindText(stmt, index: 1, value: turn.profileId)
        bindText(stmt, index: 2, value: turn.turnId)
        bindText(stmt, index: 3, value: turn.chatId)
        sqlite3_bind_int(stmt, 4, Int32(turn.sequenceIndex))
        sqlite3_bind_int(stmt, 5, turn.isUser ? 1 : 0)
        bindText(stmt, index: 6, value: turn.markdownBody)
        bindText(stmt, index: 7, value: turn.observedSource.rawValue)
        bindOptionalText(stmt, index: 8, value: turn.durationLabel)
        bindOptionalText(stmt, index: 9, value: turn.requestedModeLabel)
        bindOptionalText(stmt, index: 10, value: turn.routeFallbackReason)
        bindOptionalText(stmt, index: 11, value: turn.attachedImageLabel)
        bindOptionalText(stmt, index: 12, value: turn.citationsJson)
        bindText(stmt, index: 13, value: turn.createdAt)

        try stepDone(conn, stmt: stmt)
    }

    private static func execRaw(_ conn: OpaquePointer, sql: String) throws {
        var errMsg: UnsafeMutablePointer<CChar>?
        let rc = sqlite3_exec(conn, sql, nil, nil, &errMsg)
        if rc != SQLITE_OK {
            let msg = errMsg.map { String(cString: $0) } ?? currentErrorMessage(conn)
            if let errMsg { sqlite3_free(errMsg) }
            throw mapSqliteError(code: rc, message: msg)
        }
    }

    private static func prepare(_ conn: OpaquePointer, sql: String) throws -> OpaquePointer {
        var stmt: OpaquePointer?
        let rc = sqlite3_prepare_v2(conn, sql, -1, &stmt, nil)
        guard rc == SQLITE_OK, let prepared = stmt else {
            if let stmt { sqlite3_finalize(stmt) }
            throw mapSqliteError(code: rc, message: currentErrorMessage(conn))
        }
        return prepared
    }

    private static func stepDone(_ conn: OpaquePointer, stmt: OpaquePointer) throws {
        let rc = sqlite3_step(stmt)
        guard rc == SQLITE_DONE else {
            throw mapSqliteError(code: rc, message: currentErrorMessage(conn))
        }
    }

    private static func stepRow(_ conn: OpaquePointer, stmt: OpaquePointer) throws -> Bool {
        let rc = sqlite3_step(stmt)
        if rc == SQLITE_ROW {
            return true
        }
        if rc == SQLITE_DONE {
            return false
        }
        throw mapSqliteError(code: rc, message: currentErrorMessage(conn))
    }

    private static func mapSqliteError(code: Int32, message: String) -> VaultStorageError {
        switch code {
        case SQLITE_FULL:
            return .storageFull(message)
        case SQLITE_CONSTRAINT:
            return .conflict(message)
        case SQLITE_BUSY, SQLITE_LOCKED:
            return .storageUnavailable(message)
        case SQLITE_CORRUPT, SQLITE_NOTADB:
            return .corruptData(message)
        default:
            return .sqliteError(code: code, message: message)
        }
    }

    private static func currentErrorMessage(_ conn: OpaquePointer) -> String {
        guard let cStr = sqlite3_errmsg(conn) else {
            return "SQLite operation failed"
        }
        return String(cString: cStr)
    }

    private static func bindText(_ stmt: OpaquePointer, index: Int32, value: String) {
        value.withCString { cStr in
            _ = sqlite3_bind_text(stmt, index, cStr, -1, SQLITE_TRANSIENT)
        }
    }

    private static func bindOptionalText(_ stmt: OpaquePointer, index: Int32, value: String?) {
        if let value {
            bindText(stmt, index: index, value: value)
        } else {
            sqlite3_bind_null(stmt, index)
        }
    }

    private static func bindOptionalInt64(_ stmt: OpaquePointer, index: Int32, value: Int64?) {
        if let value {
            sqlite3_bind_int64(stmt, index, value)
        } else {
            sqlite3_bind_null(stmt, index)
        }
    }

    private static func bindOptionalInt(_ stmt: OpaquePointer, index: Int32, value: Int?) {
        if let value {
            sqlite3_bind_int64(stmt, index, Int64(value))
        } else {
            sqlite3_bind_null(stmt, index)
        }
    }

    private static func columnString(_ stmt: OpaquePointer, _ index: Int32) -> String {
        guard sqlite3_column_type(stmt, index) != SQLITE_NULL,
              let cStr = sqlite3_column_text(stmt, index) else {
            return ""
        }
        return String(cString: cStr)
    }

    private static func columnOptionalString(_ stmt: OpaquePointer, _ index: Int32) -> String? {
        guard sqlite3_column_type(stmt, index) != SQLITE_NULL,
              let cStr = sqlite3_column_text(stmt, index) else {
            return nil
        }
        return String(cString: cStr)
    }

    private static func columnOptionalInt64(_ stmt: OpaquePointer, _ index: Int32) -> Int64? {
        guard sqlite3_column_type(stmt, index) != SQLITE_NULL else {
            return nil
        }
        return sqlite3_column_int64(stmt, index)
    }

    private static func columnOptionalInt(_ stmt: OpaquePointer, _ index: Int32) -> Int? {
        guard let v = columnOptionalInt64(stmt, index) else { return nil }
        return Int(v)
    }

    private static func encodeTagsJson(_ tags: [String]) throws -> String {
        if tags.isEmpty { return "[]" }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let data = try encoder.encode(tags)
        guard let str = String(data: data, encoding: .utf8) else {
            return "[]"
        }
        return str
    }

    private static func decodeTagsJson(_ raw: String) -> [String] {
        guard !raw.isEmpty, raw != "[]", let data = raw.data(using: .utf8) else {
            return []
        }
        return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }

    private static func defaultSnippet(from body: String, fallbackTitle: String) -> String {
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        let source = trimmed.isEmpty ? fallbackTitle : trimmed
        if source.count <= 240 {
            return source
        }
        return String(source.prefix(240)) + "…"
    }

    private static func escapeLikeLiteral(_ term: String) -> String {
        var result = ""
        result.reserveCapacity(term.count + 4)
        for ch in term {
            if ch == "\\" || ch == "%" || ch == "_" {
                result.append("\\")
            }
            result.append(ch)
        }
        return result
    }

    private static func readNormalRecord(_ stmt: OpaquePointer, startColumn c: Int32) -> NormalRecordEntity {
        let id = columnString(stmt, c + 0)
        let profileId = columnString(stmt, c + 1)
        let revision = sqlite3_column_int64(stmt, c + 2)
        let kind = RecordKind(rawValue: columnString(stmt, c + 3)) ?? .note
        let title = columnString(stmt, c + 4)
        let markdownBody = columnString(stmt, c + 5)
        let tags = decodeTagsJson(columnString(stmt, c + 6))
        let storageTier = StorageTier(rawValue: columnString(stmt, c + 7)) ?? .normal
        let egressPolicy = EgressPolicy(rawValue: columnString(stmt, c + 8)) ?? .never
        let syncPolicy = SyncPolicy(rawValue: columnString(stmt, c + 9)) ?? .never
        let policyVersion = sqlite3_column_int64(stmt, c + 10)
        let state = RecordState(rawValue: columnString(stmt, c + 11)) ?? .active
        let origin = RecordOrigin(rawValue: columnString(stmt, c + 12)) ?? .captured
        let contentHash = columnOptionalString(stmt, c + 13)
        let attachmentBlobHash = columnOptionalString(stmt, c + 14)
        let attachmentMimeType = columnOptionalString(stmt, c + 15)
        let attachmentFileName = columnOptionalString(stmt, c + 16)
        let datasetColumnsJson = columnOptionalString(stmt, c + 17)
        let datasetRowCount = columnOptionalInt(stmt, c + 18)
        let createdAt = columnString(stmt, c + 19)
        let updatedAt = columnString(stmt, c + 20)

        return NormalRecordEntity(
            id: id,
            profileId: profileId,
            revision: revision,
            kind: kind,
            title: title,
            markdownBody: markdownBody,
            tags: tags,
            storageTier: storageTier,
            egressPolicy: egressPolicy,
            syncPolicy: syncPolicy,
            policyVersion: policyVersion,
            state: state,
            origin: origin,
            contentHash: contentHash,
            attachmentBlobHash: attachmentBlobHash,
            attachmentMimeType: attachmentMimeType,
            attachmentFileName: attachmentFileName,
            datasetColumnsJson: datasetColumnsJson,
            datasetRowCount: datasetRowCount,
            createdAt: createdAt,
            updatedAt: updatedAt
        )
    }

    private static func readVaultRecord(_ stmt: OpaquePointer) -> VaultSealedRecordEntity {
        VaultSealedRecordEntity(
            id: columnString(stmt, 0),
            profileId: columnString(stmt, 1),
            revision: sqlite3_column_int64(stmt, 2),
            kind: RecordKind(rawValue: columnString(stmt, 3)) ?? .note,
            keyId: columnString(stmt, 4),
            ivBase64Url: columnString(stmt, 5),
            ciphertextBase64Url: columnString(stmt, 6),
            policyVersion: sqlite3_column_int64(stmt, 7),
            state: RecordState(rawValue: columnString(stmt, 8)) ?? .active,
            createdAt: columnString(stmt, 9),
            updatedAt: columnString(stmt, 10)
        )
    }

    private static func readChatThread(_ stmt: OpaquePointer) -> ChatThreadEntity {
        ChatThreadEntity(
            profileId: columnString(stmt, 0),
            chatId: columnString(stmt, 1),
            title: columnString(stmt, 2),
            selectedModeId: columnString(stmt, 3),
            createdAt: columnString(stmt, 4),
            updatedAt: columnString(stmt, 5)
        )
    }

    private static func readChatTurn(_ stmt: OpaquePointer) -> ChatTurnEntity {
        ChatTurnEntity(
            profileId: columnString(stmt, 0),
            turnId: columnString(stmt, 1),
            chatId: columnString(stmt, 2),
            sequenceIndex: Int(sqlite3_column_int(stmt, 3)),
            isUser: sqlite3_column_int(stmt, 4) != 0,
            markdownBody: columnString(stmt, 5),
            observedSource: ObservedInferenceSource(rawValue: columnString(stmt, 6)) ?? .unknown,
            durationLabel: columnOptionalString(stmt, 7),
            requestedModeLabel: columnOptionalString(stmt, 8),
            routeFallbackReason: columnOptionalString(stmt, 9),
            attachedImageLabel: columnOptionalString(stmt, 10),
            citationsJson: columnOptionalString(stmt, 11),
            createdAt: columnString(stmt, 12)
        )
    }

    private static func readOutbox(_ stmt: OpaquePointer) -> SyncOutboxEntity {
        SyncOutboxEntity(
            operationId: columnString(stmt, 0),
            profileId: columnString(stmt, 1),
            uid: columnString(stmt, 2),
            recordId: columnString(stmt, 3),
            tier: StorageTier(rawValue: columnString(stmt, 4)) ?? .normal,
            targetRevision: sqlite3_column_int64(stmt, 5),
            baseRevision: columnOptionalInt64(stmt, 6),
            tombstone: sqlite3_column_int(stmt, 7) != 0,
            canonicalJson: columnString(stmt, 8),
            digestHex: columnString(stmt, 9),
            createdAt: columnString(stmt, 10),
            attemptCount: Int(sqlite3_column_int(stmt, 11))
        )
    }
}

extension VaultLensDatabase: KeyUsageBudgetStore {
    private static func budgetSettingKey(namespace: String, keyId: String) -> String {
        "key_budget:\(namespace.lowercased()):\(keyId.lowercased())"
    }

    public func loadState(namespace: String, keyId: String) throws -> KeyBudgetState? {
        let key = Self.budgetSettingKey(namespace: namespace, keyId: keyId)
        guard let rawJson = try getSetting(key: key),
              let data = rawJson.data(using: .utf8) else {
            return nil
        }
        return try JSONDecoder().decode(KeyBudgetState.self, from: data)
    }

    public func saveState(_ state: KeyBudgetState) throws {
        let key = Self.budgetSettingKey(namespace: state.namespace, keyId: state.keyId)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let data = try encoder.encode(state)
        guard let json = String(data: data, encoding: .utf8) else {
            throw VaultStorageError.invalidInput("Unable to serialize KeyBudgetState")
        }
        try setSetting(key: key, value: json)
    }
}
