import FirebaseCore
import FirebaseFirestore
import Foundation
import VaultLensContracts
import VaultLensCrypto

/// Immutable server-side operation receipt stored at `/users/{uid}/operations/{operationId}`.
public struct SyncOperationReceipt: Codable, Sendable, Equatable, Hashable {
    public let operationId: String
    public let digestHex: String
    public let result: String

    public init(operationId: String, digestHex: String, result: String = "applied") {
        self.operationId = operationId
        self.digestHex = digestHex
        self.result = result
    }
}

/// Outcome of pushing a single `SyncOperationWire` inside an atomic Firestore transaction.
public enum SyncPushOutcome: Codable, Sendable, Equatable, Hashable {
    case applied
    case alreadyConfirmedByReceipt
    case conflict(remoteRevision: String, remoteTombstone: Bool, remoteWire: SyncRemoteRecordWire?)
    case rejected(reason: String)
}

/// Transport store abstraction over remote Cloud Sync documents so unit tests can inject deterministic stores
/// while production executes online `FirestoreSyncStore` transactions.
public protocol SyncTransportStore: Sendable {
    func fetchRemoteKeyDescriptor(uid: String, keyId: String?) async throws -> RemoteSyncKeyDescriptor?
    func enrollNormalSyncDevice(
        uid: String,
        deviceId: String,
        namespace: String,
        keyId: String,
        envelope: KeyEnvelope?
    ) async throws -> Int64
    func lookupOperationReceipt(uid: String, operationId: String) async throws -> SyncOperationReceipt?
    func pushOperation(_ op: SyncOperationWire, digestHex: String) async throws -> SyncPushOutcome
    func pullRemoteRecords(uid: String) async throws -> [SyncRemoteRecordWire]
    func deleteRemoteNormalRecord(uid: String, recordId: String) async throws
    func revokeRemoteSyncGrant(uid: String) async throws -> Int64?
}

/// Live `FirebaseFirestore` (`13.2.0`) sync store matching Web and Android `/firestore.rules` paths 100%:
/// - `/users/{uid}/settings/sync`
/// - `/users/{uid}/keys/{keyId}`
/// - `/users/{uid}/devices/{deviceId}`
/// - `/users/{uid}/operations/{operationId}`
/// - `/users/{uid}/records/{recordId}`
/// - `/users/{uid}/records/{recordId}/conflicts/{operationId}`
/// - `/users/{uid}/cleanup/{recordId}`
///
/// Strictly configures every `Firestore` instance with non-persistent `MemoryCacheSettings()` once
/// before first read/write so Firestore NEVER persists offline mutations on disk or replays background
/// writes when `Device Only` is toggled ON.
public final class FirestoreSyncStore: SyncTransportStore, @unchecked Sendable {
    public static let remoteFetchPageSize = 100

    private static let configLock = NSLock()
    private static var configuredInstanceIds: Set<ObjectIdentifier> = []

    private let firestoreProvider: @Sendable () throws -> Firestore

    public init(firestoreProvider: (@Sendable () throws -> Firestore)? = nil) {
        if let firestoreProvider {
            self.firestoreProvider = firestoreProvider
        } else {
            self.firestoreProvider = {
                guard let app = FirebaseApp.app() else {
                    throw SafeError.of(.capabilityUnavailable, message: "FirebaseApp is not configured")
                }
                return Self.configuredFirestore(for: app)
            }
        }
    }

    /// Builds a `FirestoreSettings` instance configured with non-persistent `MemoryCacheSettings()`.
    public static func buildNonPersistentSettings() -> FirestoreSettings {
        let settings = FirestoreSettings()
        settings.cacheSettings = MemoryCacheSettings()
        return settings
    }

    /// Configures `db` once with `MemoryCacheSettings()` before any reads or writes occur.
    public static func configureMemoryCacheOnce(for db: Firestore) throws {
        let identifier = ObjectIdentifier(db)
        configLock.lock()
        defer { configLock.unlock() }

        if configuredInstanceIds.contains(identifier) {
            return
        }
        let settings = db.settings
        if !(settings.cacheSettings is MemoryCacheSettings) {
            settings.cacheSettings = MemoryCacheSettings()
            db.settings = settings
        }
        guard db.settings.cacheSettings is MemoryCacheSettings else {
            throw SafeError.of(.policyDenied, message: "Firestore MemoryCacheSettings enforcement failed")
        }
        configuredInstanceIds.insert(identifier)
    }

    public static func configuredFirestore(for app: FirebaseApp) -> Firestore {
        let db = Firestore.firestore(app: app)
        try? configureMemoryCacheOnce(for: db)
        return db
    }

    // MARK: - SyncTransportStore Implementation

    public func fetchRemoteKeyDescriptor(
        uid: String,
        keyId: String? = nil
    ) async throws -> RemoteSyncKeyDescriptor? {
        let cleanUid = try Self.validatedUid(uid)
        let db = try firestoreProvider()
        let userDoc = db.collection("users").document(cleanUid)

        let resolvedKeyId: String?
        if let keyId, !keyId.isEmpty {
            resolvedKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
        } else {
            let settingsRef = userDoc.collection("settings").document("sync")
            let settingsSnap = try await Self.fetchServerDocument(settingsRef)
            guard settingsSnap.exists,
                  let data = settingsSnap.data(),
                  let normalKeyId = data["normalKeyId"] as? String,
                  !normalKeyId.isEmpty else {
                return nil
            }
            resolvedKeyId = try? requireCanonicalUuid(normalKeyId, fieldName: "normalKeyId")
        }

        guard let targetKeyId = resolvedKeyId else {
            return nil
        }

        let keyRef = userDoc.collection("keys").document(targetKeyId)
        let keySnap = try await Self.fetchServerDocument(keyRef)
        guard keySnap.exists, let keyData = keySnap.data() else {
            return nil
        }

        let version = (keyData["version"] as? NSNumber)?.intValue ?? 1
        guard let namespace = keyData["namespace"] as? String else {
            return nil
        }
        let tierRaw = (keyData["tier"] as? String) ?? StorageTier.normal.rawValue
        let tier = StorageTier(rawValue: tierRaw) ?? .normal
        let writerDeviceId = keyData["writerDeviceId"] as? String

        var parsedEnvelope: KeyEnvelope? = nil
        if let envDict = keyData["envelope"] as? [String: Any],
           JSONSerialization.isValidJSONObject(envDict),
           let envData = try? JSONSerialization.data(withJSONObject: envDict, options: []) {
            parsedEnvelope = try? JSONDecoder().decode(KeyEnvelope.self, from: envData)
        } else if let envJson = keyData["envelopeJson"] as? String,
                  let envData = envJson.data(using: .utf8) {
            parsedEnvelope = try? JSONDecoder().decode(KeyEnvelope.self, from: envData)
        }

        return try RemoteSyncKeyDescriptor(
            version: version,
            namespace: namespace,
            keyId: targetKeyId,
            tier: tier,
            writerDeviceId: writerDeviceId,
            envelope: parsedEnvelope
        )
    }

    public func enrollNormalSyncDevice(
        uid: String,
        deviceId: String,
        namespace: String,
        keyId: String,
        envelope _: KeyEnvelope? = nil
    ) async throws -> Int64 {
        let cleanUid = try Self.validatedUid(uid)
        let canonicalDeviceId = try requireCanonicalUuid(deviceId, fieldName: "deviceId")
        let canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
        let canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")

        let db = try firestoreProvider()
        let userDoc = db.collection("users").document(cleanUid)
        let settingsRef = userDoc.collection("settings").document("sync")
        let keyRef = userDoc.collection("keys").document(canonicalKeyId)
        let deviceRef = userDoc.collection("devices").document(canonicalDeviceId)

        for _ in 0..<3 {
            let txResult: Any?
            do {
                txResult = try await db.runTransaction({ (transaction, errorPointer) -> sending Any? in
                    let settingsSnap: DocumentSnapshot
                    let keySnap: DocumentSnapshot
                    let deviceSnap: DocumentSnapshot
                    do {
                        settingsSnap = try transaction.getDocument(settingsRef)
                        keySnap = try transaction.getDocument(keyRef)
                        deviceSnap = try transaction.getDocument(deviceRef)
                    } catch let fetchError as NSError {
                        errorPointer?.pointee = fetchError
                        return nil
                    }

                    if !settingsSnap.exists {
                        transaction.setData(
                            Self.settingsDocumentMap(
                                generation: 1,
                                normal: false,
                                vault: false,
                                normalKeyId: nil,
                                vaultKeyId: nil
                            ),
                            forDocument: settingsRef
                        )
                        return "BOOTSTRAP"
                    }

                    let sData = settingsSnap.data() ?? [:]
                    guard let gen = (sData["generation"] as? NSNumber)?.int64Value else {
                        errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                        return nil
                    }
                    let normal = (sData["normal"] as? Bool) ?? false
                    let vault = (sData["vault"] as? Bool) ?? false
                    let normalKeyId = sData["normalKeyId"] as? String
                    let vaultKeyId = sData["vaultKeyId"] as? String

                    if let normalKeyId, normalKeyId != canonicalKeyId {
                        errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                        return nil
                    }

                    if !normal || normalKeyId == nil {
                        if keySnap.exists {
                            let kData = keySnap.data() ?? [:]
                            if !Self.keyMatches(
                                kData,
                                namespace: canonicalNamespace,
                                tier: .normal,
                                deviceId: canonicalDeviceId
                            ) {
                                errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                                return nil
                            }
                        } else {
                            if normalKeyId != nil {
                                errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                                return nil
                            }
                            transaction.setData(
                                [
                                    "version": Int64(1),
                                    "namespace": canonicalNamespace,
                                    "tier": StorageTier.normal.rawValue,
                                    "writerDeviceId": canonicalDeviceId,
                                ],
                                forDocument: keyRef
                            )
                        }

                        let nextGen = gen + 1
                        transaction.setData(
                            Self.settingsDocumentMap(
                                generation: nextGen,
                                normal: true,
                                vault: vault,
                                normalKeyId: canonicalKeyId,
                                vaultKeyId: vaultKeyId
                            ),
                            forDocument: settingsRef
                        )
                        return "GRANTED"
                    }

                    guard keySnap.exists,
                          Self.keyMatches(
                              keySnap.data() ?? [:],
                              namespace: canonicalNamespace,
                              tier: .normal,
                              deviceId: canonicalDeviceId
                          ) else {
                        errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                        return nil
                    }

                    if deviceSnap.exists {
                        let dData = deviceSnap.data() ?? [:]
                        guard (dData["namespace"] as? String) == canonicalNamespace,
                              (dData["tier"] as? String) == StorageTier.normal.rawValue,
                              (dData["keyId"] as? String) == canonicalKeyId else {
                            errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                            return nil
                        }
                        let prevDeviceGen = (dData["generation"] as? NSNumber)?.int64Value ?? 0
                        if gen < prevDeviceGen {
                            errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                            return nil
                        }
                        if prevDeviceGen != gen || (dData["active"] as? Bool) != true {
                            transaction.setData(
                                Self.deviceDocumentMap(
                                    generation: gen,
                                    namespace: canonicalNamespace,
                                    tier: .normal,
                                    keyId: canonicalKeyId
                                ),
                                forDocument: deviceRef
                            )
                        }
                    } else {
                        transaction.setData(
                            Self.deviceDocumentMap(
                                generation: gen,
                                namespace: canonicalNamespace,
                                tier: .normal,
                                keyId: canonicalKeyId
                            ),
                            forDocument: deviceRef
                        )
                    }

                    return "ENROLLED:\(gen)"
                })
            } catch let nsError as NSError {
                throw Self.mapFirestoreError(nsError)
            }

            if let status = txResult as? String, status.hasPrefix("ENROLLED:"),
               let gen = Int64(status.dropFirst("ENROLLED:".count)) {
                return gen
            }
        }

        throw SafeError.of(.conflict, message: "Normal sync enrollment failed to converge")
    }

    public func lookupOperationReceipt(
        uid: String,
        operationId: String
    ) async throws -> SyncOperationReceipt? {
        let cleanUid = try Self.validatedUid(uid)
        let canonicalOpId = try requireCanonicalUuid(operationId, fieldName: "operationId")
        let db = try firestoreProvider()
        let opRef = db.collection("users")
            .document(cleanUid)
            .collection("operations")
            .document(canonicalOpId)

        let snap = try await Self.fetchServerDocument(opRef)
        guard snap.exists,
              let data = snap.data(),
              let digest = data["digest"] as? String,
              !digest.isEmpty else {
            return nil
        }
        let result = (data["result"] as? String)
            ?? (data["status"] as? String)
            ?? "applied"
        return SyncOperationReceipt(
            operationId: canonicalOpId,
            digestHex: digest,
            result: result
        )
    }

    public func pushOperation(
        _ op: SyncOperationWire,
        digestHex: String
    ) async throws -> SyncPushOutcome {
        if op.tier == .vault {
            throw SafeError.of(.policyDenied, message: SyncCrypto.vaultSyncDeniedMessage)
        }
        guard op.sealed != nil else {
            throw SafeError.of(.invalidInput, message: "SyncOperationWire requires sealed ciphertext box")
        }
        let cleanUid = try Self.validatedUid(op.uid)
        let db = try firestoreProvider()
        let userDoc = db.collection("users").document(cleanUid)
        let opRef = userDoc.collection("operations").document(op.operationId)
        let recRef = userDoc.collection("records").document(op.recordId)
        let conflictRef = recRef.collection("conflicts").document(op.operationId)

        let encodedOutcomeData: Any?
        do {
            encodedOutcomeData = try await db.runTransaction({ (transaction, errorPointer) -> sending Any? in
                let existingOpSnap: DocumentSnapshot
                let existingRecSnap: DocumentSnapshot
                do {
                    existingOpSnap = try transaction.getDocument(opRef)
                    existingRecSnap = try transaction.getDocument(recRef)
                } catch let fetchError as NSError {
                    errorPointer?.pointee = fetchError
                    return nil
                }

                let existingRecData = existingRecSnap.data() ?? [:]
                let remoteRev: String? = existingRecSnap.exists
                    ? ((existingRecData["revision"] as? String) ?? (existingRecData["targetRevision"] as? String))
                    : nil
                let remoteTombstone: Bool = existingRecSnap.exists
                    ? ((existingRecData["tombstone"] as? Bool) ?? false)
                    : false
                let remoteWire: SyncRemoteRecordWire? = existingRecSnap.exists
                    ? Self.dictionaryToRemoteRecord(uid: cleanUid, docId: existingRecSnap.documentID, data: existingRecData)
                    : nil

                if existingOpSnap.exists {
                    let opData = existingOpSnap.data() ?? [:]
                    let remoteResult = (opData["result"] as? String)
                        ?? (opData["status"] as? String)
                        ?? "applied"
                    if Self.matchesExistingReceipt(opData, op: op, digestHex: digestHex) {
                        if remoteResult == "conflict" {
                            return Self.encodePushOutcome(
                                .conflict(
                                    remoteRevision: remoteRev ?? "",
                                    remoteTombstone: remoteTombstone,
                                    remoteWire: remoteWire
                                )
                            )
                        }
                        return Self.encodePushOutcome(.alreadyConfirmedByReceipt)
                    }
                    return Self.encodePushOutcome(.rejected(reason: "CONFLICT"))
                }

                // Never resurrect a remote tombstone silently.
                if remoteTombstone && !op.tombstone {
                    transaction.setData(Self.recordDocumentMap(op, digestHex: digestHex), forDocument: conflictRef)
                    transaction.setData(
                        Self.receiptDocumentMap(op, digestHex: digestHex, result: "conflict"),
                        forDocument: opRef
                    )
                    return Self.encodePushOutcome(
                        .conflict(
                            remoteRevision: remoteRev ?? "",
                            remoteTombstone: true,
                            remoteWire: remoteWire
                        )
                    )
                }

                if remoteRev != op.baseRevision {
                    transaction.setData(Self.recordDocumentMap(op, digestHex: digestHex), forDocument: conflictRef)
                    transaction.setData(
                        Self.receiptDocumentMap(op, digestHex: digestHex, result: "conflict"),
                        forDocument: opRef
                    )
                    return Self.encodePushOutcome(
                        .conflict(
                            remoteRevision: remoteRev ?? "",
                            remoteTombstone: remoteTombstone,
                            remoteWire: remoteWire
                        )
                    )
                }

                transaction.setData(Self.recordDocumentMap(op, digestHex: digestHex), forDocument: recRef)
                transaction.setData(
                    Self.receiptDocumentMap(op, digestHex: digestHex, result: "applied"),
                    forDocument: opRef
                )
                return Self.encodePushOutcome(.applied)
            })
        } catch let nsError as NSError {
            throw Self.mapFirestoreError(nsError)
        }

        guard let jsonString = encodedOutcomeData as? String,
              let jsonData = jsonString.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(SyncPushOutcome.self, from: jsonData) else {
            throw SafeError.of(.internalError, message: "Failed to decode Firestore transaction outcome")
        }
        return decoded
    }

    public func pullRemoteRecords(uid: String) async throws -> [SyncRemoteRecordWire] {
        let cleanUid = try Self.validatedUid(uid)
        let db = try firestoreProvider()
        let recordsCollection = db.collection("users").document(cleanUid).collection("records")

        var collected: [SyncRemoteRecordWire] = []
        var cursor: QueryDocumentSnapshot? = nil

        while true {
            var query: Query = recordsCollection
                .whereField("tier", isEqualTo: StorageTier.normal.rawValue)
                .limit(to: Self.remoteFetchPageSize)
            if let cursor {
                query = query.start(afterDocument: cursor)
            }

            let snapshot: QuerySnapshot
            do {
                snapshot = try await query.getDocuments(source: .server)
            } catch let nsError as NSError {
                throw Self.mapFirestoreError(nsError)
            }

            let docs = snapshot.documents
            for doc in docs {
                if let parsed = Self.dictionaryToRemoteRecord(
                    uid: cleanUid,
                    docId: doc.documentID,
                    data: doc.data()
                ) {
                    collected.append(parsed)
                }
            }

            if docs.count < Self.remoteFetchPageSize {
                break
            }
            cursor = docs.last
        }

        return collected
    }

    public func deleteRemoteNormalRecord(uid: String, recordId: String) async throws {
        let cleanUid = try Self.validatedUid(uid)
        let canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")
        let db = try firestoreProvider()
        let userDoc = db.collection("users").document(cleanUid)
        let settingsRef = userDoc.collection("settings").document("sync")
        let recRef = userDoc.collection("records").document(canonicalRecordId)
        let cleanupRef = userDoc.collection("cleanup").document(canonicalRecordId)

        let stageOneResult: Any?
        do {
            stageOneResult = try await db.runTransaction({ (transaction, errorPointer) -> sending Any? in
                let settingsSnap: DocumentSnapshot
                let recSnap: DocumentSnapshot
                let cleanupSnap: DocumentSnapshot
                do {
                    settingsSnap = try transaction.getDocument(settingsRef)
                    recSnap = try transaction.getDocument(recRef)
                    cleanupSnap = try transaction.getDocument(cleanupRef)
                } catch let fetchError as NSError {
                    errorPointer?.pointee = fetchError
                    return nil
                }

                if cleanupSnap.exists {
                    let cData = cleanupSnap.data() ?? [:]
                    let state = cData["state"] as? String
                    if state == "complete" {
                        return false
                    }
                    if state == "active" {
                        let sData = settingsSnap.data() ?? [:]
                        let cleanupGen = (cData["generation"] as? NSNumber)?.int64Value
                        let settingsGen = (sData["generation"] as? NSNumber)?.int64Value
                        let normal = (sData["normal"] as? Bool) ?? false
                        let cleanupTier = cData["tier"] as? String
                        guard settingsSnap.exists,
                              let cleanupGen,
                              cleanupGen == settingsGen,
                              !normal,
                              cleanupTier == StorageTier.normal.rawValue else {
                            errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                            return nil
                        }
                        return true
                    }
                    errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                    return nil
                }

                if !recSnap.exists || !settingsSnap.exists {
                    return false
                }

                let sData = settingsSnap.data() ?? [:]
                let rData = recSnap.data() ?? [:]
                guard let gen = (sData["generation"] as? NSNumber)?.int64Value,
                      let recNamespace = rData["namespace"] as? String,
                      let recTier = rData["tier"] as? String else {
                    errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                    return nil
                }
                guard recTier == StorageTier.normal.rawValue else {
                    errorPointer?.pointee = Self.txError(code: 2, reason: "POLICY_DENIED")
                    return nil
                }

                let vault = (sData["vault"] as? Bool) ?? false
                let normalKeyId = sData["normalKeyId"] as? String
                let vaultKeyId = sData["vaultKeyId"] as? String
                let nextGen = gen + 1

                transaction.setData(
                    Self.settingsDocumentMap(
                        generation: nextGen,
                        normal: false,
                        vault: vault,
                        normalKeyId: normalKeyId,
                        vaultKeyId: vaultKeyId
                    ),
                    forDocument: settingsRef
                )
                transaction.setData(
                    [
                        "recordId": canonicalRecordId,
                        "namespace": recNamespace,
                        "tier": recTier,
                        "generation": nextGen,
                        "intentId": UUID().uuidString.lowercased(),
                        "state": "active",
                    ],
                    forDocument: cleanupRef
                )
                return true
            })
        } catch let nsError as NSError {
            throw Self.mapFirestoreError(nsError)
        }

        guard (stageOneResult as? Bool) == true else {
            return
        }

        do {
            _ = try await db.runTransaction({ (transaction, errorPointer) -> sending Any? in
                let cleanupSnap: DocumentSnapshot
                let recSnap: DocumentSnapshot
                do {
                    cleanupSnap = try transaction.getDocument(cleanupRef)
                    recSnap = try transaction.getDocument(recRef)
                } catch let fetchError as NSError {
                    errorPointer?.pointee = fetchError
                    return nil
                }

                if cleanupSnap.exists, (cleanupSnap.data()?["state"] as? String) == "active" {
                    if recSnap.exists {
                        transaction.deleteDocument(recRef)
                    }
                    transaction.updateData(["state": "complete"], forDocument: cleanupRef)
                }
                return true
            })
        } catch let nsError as NSError {
            throw Self.mapFirestoreError(nsError)
        }
    }

    public func revokeRemoteSyncGrant(uid: String) async throws -> Int64? {
        let cleanUid = try Self.validatedUid(uid)
        let db = try firestoreProvider()
        let settingsRef = db.collection("users")
            .document(cleanUid)
            .collection("settings")
            .document("sync")

        let result: Any?
        do {
            result = try await db.runTransaction({ (transaction, errorPointer) -> sending Any? in
                let settingsSnap: DocumentSnapshot
                do {
                    settingsSnap = try transaction.getDocument(settingsRef)
                } catch let fetchError as NSError {
                    errorPointer?.pointee = fetchError
                    return nil
                }

                guard settingsSnap.exists else {
                    return "NONE"
                }
                let sData = settingsSnap.data() ?? [:]
                guard let gen = (sData["generation"] as? NSNumber)?.int64Value else {
                    errorPointer?.pointee = Self.txError(code: 1, reason: "CONFLICT")
                    return nil
                }
                let normal = (sData["normal"] as? Bool) ?? false
                let vault = (sData["vault"] as? Bool) ?? false
                let normalKeyId = sData["normalKeyId"] as? String
                let vaultKeyId = sData["vaultKeyId"] as? String

                if !normal {
                    return "GEN:\(gen)"
                }

                let nextGen = gen + 1
                transaction.setData(
                    Self.settingsDocumentMap(
                        generation: nextGen,
                        normal: false,
                        vault: vault,
                        normalKeyId: normalKeyId,
                        vaultKeyId: vaultKeyId
                    ),
                    forDocument: settingsRef
                )
                return "GEN:\(nextGen)"
            })
        } catch let nsError as NSError {
            throw Self.mapFirestoreError(nsError)
        }

        if let str = result as? String, str.hasPrefix("GEN:") {
            return Int64(str.dropFirst("GEN:".count))
        }
        return nil
    }

    // MARK: - Private Document Builders & Parsers

    private static func validatedUid(_ uid: String) throws -> String {
        let clean = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountScope.isValidUid(clean) else {
            throw SafeError.of(.invalidInput, message: "Invalid Firebase UID")
        }
        return clean
    }

    private static func fetchServerDocument(_ ref: DocumentReference) async throws -> DocumentSnapshot {
        do {
            return try await ref.getDocument(source: .server)
        } catch let nsError as NSError {
            throw mapFirestoreError(nsError)
        }
    }

    private static func settingsDocumentMap(
        generation: Int64,
        normal: Bool,
        vault: Bool,
        normalKeyId: String?,
        vaultKeyId: String?
    ) -> [String: Any] {
        [
            "generation": generation,
            "normal": normal,
            "vault": vault,
            "normalKeyId": normalKeyId ?? NSNull(),
            "vaultKeyId": vaultKeyId ?? NSNull(),
        ]
    }

    private static func deviceDocumentMap(
        generation: Int64,
        namespace: String,
        tier: StorageTier,
        keyId: String
    ) -> [String: Any] {
        [
            "generation": generation,
            "active": true,
            "namespace": namespace,
            "tier": tier.rawValue,
            "keyId": keyId,
        ]
    }

    private static func recordDocumentMap(_ op: SyncOperationWire, digestHex: String) -> [String: Any] {
        let sealed = op.sealed
        return [
            "version": op.version,
            "namespace": op.namespace,
            "tier": op.tier.rawValue,
            "revision": op.targetRevision,
            "recordId": op.recordId,
            "operationId": op.operationId,
            "deviceId": op.deviceId,
            "generation": op.generation,
            "keyId": sealed?.identity.keyId ?? "",
            "localRevision": op.localRevision,
            "baseRevision": op.baseRevision ?? NSNull(),
            "tombstone": op.tombstone,
            "iv": sealed?.iv ?? "",
            "ciphertext": sealed?.ciphertext ?? "",
            "digest": digestHex,
        ]
    }

    private static func receiptDocumentMap(
        _ op: SyncOperationWire,
        digestHex: String,
        result: String
    ) -> [String: Any] {
        [
            "operationId": op.operationId,
            "recordId": op.recordId,
            "targetRevision": op.targetRevision,
            "generation": op.generation,
            "digest": digestHex,
            "deviceId": op.deviceId,
            "namespace": op.namespace,
            "tier": op.tier.rawValue,
            "result": result,
        ]
    }

    private static func keyMatches(
        _ data: [String: Any],
        namespace: String,
        tier: StorageTier,
        deviceId: String
    ) -> Bool {
        let version = (data["version"] as? NSNumber)?.int64Value
        let remoteNs = data["namespace"] as? String
        let remoteTier = data["tier"] as? String
        let remoteWriter = data["writerDeviceId"] as? String
        return version == 1 &&
            remoteNs == namespace &&
            remoteTier == tier.rawValue &&
            remoteWriter == deviceId
    }

    private static func matchesExistingReceipt(
        _ data: [String: Any],
        op: SyncOperationWire,
        digestHex: String
    ) -> Bool {
        guard let remoteDigest = data["digest"] as? String, remoteDigest == digestHex else {
            return false
        }
        if let recId = data["recordId"] as? String, recId != op.recordId {
            return false
        }
        if let targetRev = data["targetRevision"] as? String, targetRev != op.targetRevision {
            return false
        }
        if let gen = (data["generation"] as? NSNumber)?.int64Value, gen != op.generation {
            return false
        }
        if let devId = data["deviceId"] as? String, devId != op.deviceId {
            return false
        }
        if let ns = data["namespace"] as? String, ns != op.namespace {
            return false
        }
        if let tier = data["tier"] as? String, tier != op.tier.rawValue {
            return false
        }
        return true
    }

    private static func dictionaryToRemoteRecord(
        uid: String,
        docId: String,
        data: [String: Any]
    ) -> SyncRemoteRecordWire? {
        let recordId = (data["recordId"] as? String) ?? docId
        let revision = (data["revision"] as? String) ?? (data["targetRevision"] as? String) ?? ""
        let tombstone = (data["tombstone"] as? Bool) ?? false
        let tierRaw = (data["tier"] as? String) ?? StorageTier.normal.rawValue
        let tier: StorageTier = (tierRaw == StorageTier.vault.rawValue) ? .vault : .normal
        let digestHex = data["digest"] as? String

        if let rawWire = data["wire"] as? String,
           !rawWire.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           let parsed = try? SyncWireCodec.parseOperation(rawWire),
           let sealed = parsed.sealed {
            if let digestHex, SyncWireCodec.computeOperationDigest(parsed) != digestHex {
                return nil
            }
            return SyncRemoteRecordWire(
                recordId: parsed.recordId,
                namespace: parsed.namespace,
                tier: parsed.tier,
                revision: parsed.targetRevision,
                localRevision: parsed.localRevision,
                baseRevision: parsed.baseRevision,
                operationId: parsed.operationId,
                deviceId: parsed.deviceId,
                generation: parsed.generation,
                keyId: sealed.identity.keyId,
                tombstone: parsed.tombstone,
                iv: sealed.iv,
                ciphertext: sealed.ciphertext,
                digestHex: digestHex,
                wireJson: rawWire
            )
        }

        guard let namespace = data["namespace"] as? String,
              let operationId = data["operationId"] as? String,
              let deviceId = data["deviceId"] as? String,
              let generation = (data["generation"] as? NSNumber)?.int64Value,
              let keyId = data["keyId"] as? String,
              let localRevision = (data["localRevision"] as? NSNumber)?.int64Value,
              let iv = data["iv"] as? String,
              let ciphertext = data["ciphertext"] as? String,
              !revision.isEmpty else {
            return nil
        }

        let baseRevision = data["baseRevision"] as? String
        let reconstructedWire: String?
        if let op = try? SyncWireCodec.reconstructFromRemoteFields(
            uid: uid,
            recordId: recordId,
            namespace: namespace,
            tier: tier,
            revision: revision,
            operationId: operationId,
            deviceId: deviceId,
            generation: generation,
            keyId: keyId,
            localRevision: localRevision,
            baseRevision: baseRevision,
            tombstone: tombstone,
            iv: iv,
            ciphertext: ciphertext,
            expectedDigestHex: digestHex
        ) {
            reconstructedWire = SyncWireCodec.canonicalOperationJson(op, zeroPolicyEpochForDigest: false)
        } else {
            reconstructedWire = nil
        }

        return SyncRemoteRecordWire(
            recordId: recordId,
            namespace: namespace,
            tier: tier,
            revision: revision,
            localRevision: localRevision,
            baseRevision: baseRevision,
            operationId: operationId,
            deviceId: deviceId,
            generation: generation,
            keyId: keyId,
            tombstone: tombstone,
            iv: iv,
            ciphertext: ciphertext,
            digestHex: digestHex,
            wireJson: reconstructedWire
        )
    }

    private static func encodePushOutcome(_ outcome: SyncPushOutcome) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        guard let data = try? encoder.encode(outcome),
              let str = String(data: data, encoding: .utf8) else {
            return "{\"rejected\":{\"reason\":\"INTERNAL\"}}"
        }
        return str
    }

    private static func txError(code: Int, reason: String) -> NSError {
        NSError(
            domain: "com.vaultlens.sync.tx",
            code: code,
            userInfo: [NSLocalizedDescriptionKey: reason]
        )
    }

    private static func mapFirestoreError(_ nsError: NSError) -> SafeError {
        if nsError.domain == "com.vaultlens.sync.tx" {
            if nsError.code == 2 {
                return SafeError.of(.policyDenied, message: nsError.localizedDescription)
            }
            return SafeError.of(.conflict, message: nsError.localizedDescription)
        }
        if nsError.domain == FirestoreErrorDomain {
            // Standard gRPC / FIRFirestoreErrorCode integer values:
            // 1 = cancelled, 4 = deadlineExceeded, 7 = permissionDenied,
            // 8 = resourceExhausted, 10 = aborted, 14 = unavailable, 16 = unauthenticated
            switch nsError.code {
            case 1:
                return SafeError.of(.cancelled, message: "Firestore operation cancelled")
            case 4, 14:
                return SafeError.of(.timeout, message: "Firestore server unreachable or timed out")
            case 7, 16:
                return SafeError.of(.policyDenied, message: "Firestore security rules denied sync operation")
            case 8:
                return SafeError.of(.quota, message: "Firestore quota exceeded")
            case 10:
                return SafeError.of(.conflict, message: "Firestore transaction aborted due to contention")
            default:
                break
            }
        }
        return SafeError.of(.storageUnavailable, message: "Firestore sync request failed")
    }
}
