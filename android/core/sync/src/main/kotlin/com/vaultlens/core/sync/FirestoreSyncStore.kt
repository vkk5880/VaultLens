package com.vaultlens.core.sync

import com.google.firebase.FirebaseApp
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.MemoryCacheSettings
import com.google.firebase.firestore.Source
import com.google.firebase.firestore.TransactionOptions
import com.vaultlens.core.contracts.StorageTier
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class RemoteRecordSnapshot(
    val recordId: String,
    val revision: String,
    val tombstone: Boolean,
    val wire: String?,
    val tier: StorageTier = StorageTier.NORMAL,
    val operationId: String? = null,
    val digestHex: String? = null,
)

data class RemoteReceiptSnapshot(
    val operationId: String,
    val digestHex: String,
    val result: String = "applied",
)

sealed class SyncDispatchOutcome {
    data object Applied : SyncDispatchOutcome()
    data object AlreadyConfirmedByReceipt : SyncDispatchOutcome()
    data class ConflictDetected(val remoteRevision: String, val remoteTombstone: Boolean) : SyncDispatchOutcome()
    data class Rejected(val reasonCode: String) : SyncDispatchOutcome()
}

interface RemoteSyncGateway {
    suspend fun lookupReceiptServerOnly(uid: String, operationId: String): RemoteReceiptSnapshot?
    suspend fun applyOperationTransaction(op: SyncOperation, digestHex: String): SyncDispatchOutcome
    suspend fun deleteRemoteNormalRecord(uid: String, recordId: String)
    suspend fun fetchRemoteRecordsServerOnly(uid: String): List<RemoteRecordSnapshot> = emptyList()
}

/**
 * Configures FirebaseFirestore strictly with `MemoryCacheSettings` (non-persistent cache)
 * so the Firestore SDK never caches or auto-replays queued mutations offline.
 * `firestoreSettings` is applied ONCE per FirebaseApp/FirebaseFirestore instance before first use.
 * All reconciliation and pull reads pass `Source.SERVER` and transactions use `maxAttempts = 1`.
 */
class FirestoreSyncStore(
    private val firestoreProvider: (FirebaseApp) -> FirebaseFirestore = { app ->
        defaultConfiguredFirestore(app)
    },
) : RemoteSyncGateway {

    fun createConfiguredFirestore(app: FirebaseApp): FirebaseFirestore = firestoreProvider(app)

    override suspend fun lookupReceiptServerOnly(uid: String, operationId: String): RemoteReceiptSnapshot? {
        val db = firestoreProvider(FirebaseApp.getInstance())
        val docRef = db.collection("users").document(uid)
            .collection("operations").document(operationId)
        val snap = suspendCancellableCoroutine { cont ->
            docRef.get(Source.SERVER)
                .addOnSuccessListener {
                    if (cont.isActive) cont.resume(it)
                }
                .addOnFailureListener {
                    if (cont.isActive) cont.resumeWithException(it)
                }
                .addOnCanceledListener {
                    cont.cancel()
                }
        }
        if (!snap.exists()) return null
        val digest = snap.getString("digest") ?: return null
        val result = snap.getString("result") ?: snap.getString("status") ?: "applied"
        return RemoteReceiptSnapshot(operationId = operationId, digestHex = digest, result = result)
    }

    override suspend fun fetchRemoteRecordsServerOnly(uid: String): List<RemoteRecordSnapshot> {
        require(uid.isNotBlank()) { "INVALID_INPUT" }
        val db = firestoreProvider(FirebaseApp.getInstance())
        val recordsCol = db.collection("users").document(uid).collection("records")
        val collected = mutableListOf<RemoteRecordSnapshot>()
        var cursor: DocumentSnapshot? = null

        while (true) {
            var query = recordsCol.limit(REMOTE_FETCH_PAGE_SIZE)
            if (cursor != null) {
                query = query.startAfter(cursor)
            }
            val snap = suspendCancellableCoroutine { cont ->
                query.get(Source.SERVER)
                    .addOnSuccessListener {
                        if (cont.isActive) cont.resume(it)
                    }
                    .addOnFailureListener {
                        if (cont.isActive) cont.resumeWithException(it)
                    }
                    .addOnCanceledListener {
                        cont.cancel()
                    }
            }
            val docs = snap.documents
            for (doc in docs) {
                collected.add(snapshotToRemoteRecord(uid, doc))
            }
            if (docs.size < REMOTE_FETCH_PAGE_SIZE.toInt()) {
                break
            }
            cursor = docs.last()
        }
        return collected
    }

    override suspend fun applyOperationTransaction(
        op: SyncOperation,
        digestHex: String,
    ): SyncDispatchOutcome {
        val db = firestoreProvider(FirebaseApp.getInstance())
        val userDoc = db.collection("users").document(op.uid)
        val opDoc = userDoc.collection("operations").document(op.operationId)
        val recDoc = userDoc.collection("records").document(op.recordId)
        val txOpts = TransactionOptions.Builder().setMaxAttempts(1).build()

        return suspendCancellableCoroutine { cont ->
            db.runTransaction(txOpts) { tx ->
                val existingOp = tx.get(opDoc)
                val existingRec = tx.get(recDoc)
                val remoteRev = if (existingRec.exists()) {
                    existingRec.getString("revision") ?: existingRec.getString("targetRevision")
                } else {
                    null
                }
                val remoteTombstone = if (existingRec.exists()) {
                    existingRec.getBoolean("tombstone") ?: false
                } else {
                    false
                }

                if (existingOp.exists()) {
                    val remoteResult = (existingOp.get("result") as? String)
                        ?: (existingOp.get("status") as? String)
                        ?: "applied"
                    return@runTransaction if (matchesExistingReceipt(existingOp, op, digestHex)) {
                        if (remoteResult == "conflict") {
                            SyncDispatchOutcome.ConflictDetected(remoteRev ?: "", remoteTombstone)
                        } else {
                            SyncDispatchOutcome.AlreadyConfirmedByReceipt
                        }
                    } else {
                        SyncDispatchOutcome.Rejected("CONFLICT")
                    }
                }

                // Never resurrect a remote tombstone
                if (remoteTombstone && !op.tombstone) {
                    val conflictDoc = recDoc.collection("conflicts").document(op.operationId)
                    tx.set(conflictDoc, recordDocumentMap(op, digestHex))
                    tx.set(opDoc, receiptDocumentMap(op, digestHex, "conflict"))
                    return@runTransaction SyncDispatchOutcome.ConflictDetected(remoteRev ?: "", true)
                }
                if (remoteRev != op.baseRevision) {
                    val conflictDoc = recDoc.collection("conflicts").document(op.operationId)
                    tx.set(conflictDoc, recordDocumentMap(op, digestHex))
                    tx.set(opDoc, receiptDocumentMap(op, digestHex, "conflict"))
                    return@runTransaction SyncDispatchOutcome.ConflictDetected(remoteRev ?: "", remoteTombstone)
                }

                tx.set(recDoc, recordDocumentMap(op, digestHex))
                tx.set(opDoc, receiptDocumentMap(op, digestHex, "applied"))
                SyncDispatchOutcome.Applied
            }
                .addOnSuccessListener {
                    if (cont.isActive) cont.resume(it)
                }
                .addOnFailureListener {
                    if (cont.isActive) cont.resumeWithException(it)
                }
                .addOnCanceledListener {
                    cont.cancel()
                }
        }
    }

    override suspend fun deleteRemoteNormalRecord(uid: String, recordId: String) {
        val db = firestoreProvider(FirebaseApp.getInstance())
        val userDoc = db.collection("users").document(uid)
        val recDoc = userDoc.collection("records").document(recordId)
        val cleanupDoc = userDoc.collection("cleanup").document(recordId)
        val txOpts = TransactionOptions.Builder().setMaxAttempts(1).build()
        suspendCancellableCoroutine<Unit> { cont ->
            db.runTransaction(txOpts) { tx ->
                val cleanupSnap = tx.get(cleanupDoc)
                tx.delete(recDoc)
                if (cleanupSnap.exists() && cleanupSnap.getString("state") == "active") {
                    tx.update(cleanupDoc, "state", "complete")
                } else {
                    tx.set(cleanupDoc, mapOf("recordId" to recordId, "cleaned" to true))
                }
                null
            }
                .addOnSuccessListener {
                    if (cont.isActive) cont.resume(Unit)
                }
                .addOnFailureListener {
                    if (cont.isActive) cont.resumeWithException(it)
                }
                .addOnCanceledListener {
                    cont.cancel()
                }
        }
    }

    private fun snapshotToRemoteRecord(uid: String, doc: DocumentSnapshot): RemoteRecordSnapshot {
        val recordId = doc.getString("recordId") ?: doc.id
        val revision = doc.getString("revision") ?: doc.getString("targetRevision") ?: ""
        val tombstone = doc.getBoolean("tombstone") ?: false
        val tier = when (doc.getString("tier")) {
            "VAULT" -> StorageTier.VAULT
            else -> StorageTier.NORMAL
        }
        val operationId = doc.getString("operationId")
        val digestHex = doc.getString("digest")
        val rawWire = doc.getString("wire")
        val resolvedWire = if (!rawWire.isNullOrBlank()) {
            runCatching {
                SyncWireCodec.parseOperation(rawWire)
                if (digestHex != null && SyncWireCodec.operationDigest(rawWire) != digestHex) {
                    null
                } else {
                    rawWire
                }
            }.getOrNull()
        } else {
            reconstructWireFromDoc(uid, recordId, revision, tombstone, tier, operationId, digestHex, doc)
        }
        return RemoteRecordSnapshot(
            recordId = recordId,
            revision = revision,
            tombstone = tombstone,
            wire = resolvedWire,
            tier = tier,
            operationId = operationId,
            digestHex = digestHex,
        )
    }

    private fun reconstructWireFromDoc(
        uid: String,
        recordId: String,
        revision: String,
        tombstone: Boolean,
        tier: StorageTier,
        operationId: String?,
        digestHex: String?,
        doc: DocumentSnapshot,
    ): String? {
        val namespace = doc.getString("namespace") ?: return null
        val opId = operationId ?: return null
        val deviceId = doc.getString("deviceId") ?: return null
        val generation = doc.getLong("generation") ?: return null
        val keyId = doc.getString("keyId") ?: return null
        val localRevision = doc.getLong("localRevision") ?: return null
        val baseRevision = doc.getString("baseRevision")
        val iv = doc.getString("iv") ?: return null
        val ciphertext = doc.getString("ciphertext") ?: return null

        return runCatching {
            SyncWireCodec.reconstructFromRemoteFields(
                uid = uid,
                recordId = recordId,
                namespace = namespace,
                tier = tier,
                revision = revision,
                operationId = opId,
                deviceId = deviceId,
                generation = generation,
                keyId = keyId,
                localRevision = localRevision,
                baseRevision = baseRevision,
                tombstone = tombstone,
                iv = iv,
                ciphertext = ciphertext,
                expectedDigestHex = digestHex,
            )
        }.getOrNull()
    }

    private fun recordDocumentMap(op: SyncOperation, digestHex: String): Map<String, Any?> = mapOf(
        "version" to op.version,
        "namespace" to op.namespace,
        "tier" to op.tier.name,
        "revision" to op.targetRevision,
        "recordId" to op.recordId,
        "operationId" to op.operationId,
        "deviceId" to op.deviceId,
        "generation" to op.generation,
        "keyId" to op.sealed.identity.keyId,
        "localRevision" to op.localRevision,
        "baseRevision" to op.baseRevision,
        "tombstone" to op.tombstone,
        "iv" to op.sealed.iv,
        "ciphertext" to op.sealed.ciphertext,
        "digest" to digestHex,
    )

    private fun receiptDocumentMap(
        op: SyncOperation,
        digestHex: String,
        result: String,
    ): Map<String, Any> = mapOf(
        "operationId" to op.operationId,
        "recordId" to op.recordId,
        "targetRevision" to op.targetRevision,
        "generation" to op.generation,
        "digest" to digestHex,
        "deviceId" to op.deviceId,
        "namespace" to op.namespace,
        "tier" to op.tier.name,
        "result" to result,
    )

    private fun matchesExistingReceipt(
        existingOp: DocumentSnapshot,
        op: SyncOperation,
        digestHex: String,
    ): Boolean {
        val rawDigest = existingOp.get("digest") as? String ?: return false
        val rawRecordId = existingOp.get("recordId")
        if (rawRecordId != null && rawRecordId !is String) return false
        val rawTargetRevision = existingOp.get("targetRevision")
        if (rawTargetRevision != null && rawTargetRevision !is String) return false
        val rawGeneration = existingOp.get("generation")
        if (rawGeneration != null && rawGeneration !is Number) return false
        val rawDeviceId = existingOp.get("deviceId")
        if (rawDeviceId != null && rawDeviceId !is String) return false
        val rawNamespace = existingOp.get("namespace")
        if (rawNamespace != null && rawNamespace !is String) return false
        val rawTier = existingOp.get("tier")
        if (rawTier != null && rawTier !is String) return false
        return receiptMatchesOperation(
            op = op,
            digestHex = digestHex,
            remoteDigest = rawDigest,
            remoteRecordId = rawRecordId as? String,
            remoteTargetRevision = rawTargetRevision as? String,
            remoteGeneration = (rawGeneration as? Number)?.toLong(),
            remoteDeviceId = rawDeviceId as? String,
            remoteNamespace = rawNamespace as? String,
            remoteTier = rawTier as? String,
        )
    }

    companion object {
        private const val REMOTE_FETCH_PAGE_SIZE = 100L
        private val configuredInstances = ConcurrentHashMap<String, Boolean>()

        internal fun receiptMatchesOperation(
            op: SyncOperation,
            digestHex: String,
            remoteDigest: String?,
            remoteRecordId: String? = null,
            remoteTargetRevision: String? = null,
            remoteGeneration: Long? = null,
            remoteDeviceId: String? = null,
            remoteNamespace: String? = null,
            remoteTier: String? = null,
        ): Boolean {
            if (remoteDigest != digestHex) return false
            if (remoteRecordId != null && remoteRecordId != op.recordId) return false
            if (remoteTargetRevision != null && remoteTargetRevision != op.targetRevision) return false
            if (remoteGeneration != null && remoteGeneration != op.generation) return false
            if (remoteDeviceId != null && remoteDeviceId != op.deviceId) return false
            if (remoteNamespace != null && remoteNamespace != op.namespace) return false
            if (remoteTier != null && remoteTier != op.tier.name) return false
            return true
        }

        internal fun configureInstanceSettings(
            instanceKey: String,
            readSettings: () -> FirebaseFirestoreSettings,
            writeSettings: (FirebaseFirestoreSettings) -> Unit,
        ) {
            if (configuredInstances[instanceKey] == true) {
                return
            }
            synchronized(configuredInstances) {
                if (configuredInstances[instanceKey] != true) {
                    try {
                        if (readSettings().cacheSettings !is MemoryCacheSettings) {
                            writeSettings(buildNonPersistentSettings())
                        }
                    } catch (e: IllegalStateException) {
                        if (readSettings().cacheSettings !is MemoryCacheSettings) {
                            throw SecurityException("POLICY_DENIED", e)
                        }
                    }
                    if (readSettings().cacheSettings !is MemoryCacheSettings) {
                        throw SecurityException("POLICY_DENIED")
                    }
                    configuredInstances[instanceKey] = true
                }
            }
        }

        /**
         * Returns the FirebaseFirestore instance for [app] configured ONCE with
         * [buildNonPersistentSettings] before first network use.
         */
        fun defaultConfiguredFirestore(app: FirebaseApp): FirebaseFirestore {
            val db = FirebaseFirestore.getInstance(app)
            val instanceKey = "${app.name}:${System.identityHashCode(db)}"
            configureInstanceSettings(
                instanceKey = instanceKey,
                readSettings = { db.firestoreSettings },
                writeSettings = { db.firestoreSettings = it },
            )
            return db
        }

        /** Mandatory non-persistent cache configuration preventing silent SDK offline replay. */
        fun buildNonPersistentSettings(): FirebaseFirestoreSettings =
            FirebaseFirestoreSettings.Builder()
                .setLocalCacheSettings(MemoryCacheSettings.newBuilder().build())
                .build()
    }
}
