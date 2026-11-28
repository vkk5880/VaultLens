package com.vaultlens.core.sync

import com.google.firebase.FirebaseApp
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.MemoryCacheSettings
import com.google.firebase.firestore.SetOptions
import com.google.firebase.firestore.Source
import com.google.firebase.firestore.TransactionOptions
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class RemoteRecordSnapshot(
    val recordId: String,
    val revision: String,
    val tombstone: Boolean,
    val wire: String?,
)

data class RemoteReceiptSnapshot(
    val operationId: String,
    val digestHex: String,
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
}

/**
 * Configures FirebaseFirestore strictly with `MemoryCacheSettings` (non-persistent cache)
 * so the Firestore SDK never caches or auto-replays queued mutations offline.
 * All reconciliation reads pass `Source.SERVER` and transactions use `maxAttempts = 1`.
 */
class FirestoreSyncStore(
    private val firestoreProvider: (FirebaseApp) -> FirebaseFirestore = { app ->
        FirebaseFirestore.getInstance(app).apply {
            firestoreSettings = buildNonPersistentSettings()
        }
    },
) : RemoteSyncGateway {

    fun createConfiguredFirestore(app: FirebaseApp): FirebaseFirestore = firestoreProvider(app)

    override suspend fun lookupReceiptServerOnly(uid: String, operationId: String): RemoteReceiptSnapshot? {
        val db = firestoreProvider(FirebaseApp.getInstance())
        val docRef = db.collection("users").document(uid)
            .collection("operations").document(operationId)
        val snap = suspendCancellableCoroutine { cont ->
            docRef.get(Source.SERVER)
                .addOnSuccessListener { cont.resume(it) }
                .addOnFailureListener { cont.resumeWithException(it) }
        }
        if (!snap.exists()) return null
        val digest = snap.getString("digest") ?: return null
        return RemoteReceiptSnapshot(operationId = operationId, digestHex = digest)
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
                if (existingOp.exists()) {
                    val remoteDigest = existingOp.getString("digest")
                    return@runTransaction if (remoteDigest == digestHex) {
                        SyncDispatchOutcome.AlreadyConfirmedByReceipt
                    } else {
                        SyncDispatchOutcome.Rejected("CONFLICT")
                    }
                }
                val existingRec = tx.get(recDoc)
                val remoteRev = if (existingRec.exists()) existingRec.getString("targetRevision") else null
                val remoteTombstone = if (existingRec.exists()) (existingRec.getBoolean("tombstone") ?: false) else false

                // Never resurrect a remote tombstone
                if (remoteTombstone && !op.tombstone) {
                    val conflictDoc = recDoc.collection("conflicts").document(op.operationId)
                    tx.set(conflictDoc, mapOf("wire" to SyncWireCodec.canonicalOperation(op), "digest" to digestHex))
                    tx.set(opDoc, mapOf("operationId" to op.operationId, "digest" to digestHex, "status" to "conflict"))
                    return@runTransaction SyncDispatchOutcome.ConflictDetected(remoteRev ?: "", true)
                }
                if (remoteRev != op.baseRevision) {
                    val conflictDoc = recDoc.collection("conflicts").document(op.operationId)
                    tx.set(conflictDoc, mapOf("wire" to SyncWireCodec.canonicalOperation(op), "digest" to digestHex))
                    tx.set(opDoc, mapOf("operationId" to op.operationId, "digest" to digestHex, "status" to "conflict"))
                    return@runTransaction SyncDispatchOutcome.ConflictDetected(remoteRev ?: "", remoteTombstone)
                }

                tx.set(
                    recDoc,
                    mapOf(
                        "recordId" to op.recordId,
                        "tier" to op.tier.name,
                        "targetRevision" to op.targetRevision,
                        "tombstone" to op.tombstone,
                        "wire" to SyncWireCodec.canonicalOperation(op),
                    ),
                    SetOptions.merge(),
                )
                tx.set(
                    opDoc,
                    mapOf(
                        "operationId" to op.operationId,
                        "recordId" to op.recordId,
                        "digest" to digestHex,
                        "status" to "applied",
                    ),
                )
                SyncDispatchOutcome.Applied
            }
                .addOnSuccessListener { cont.resume(it) }
                .addOnFailureListener { cont.resumeWithException(it) }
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
                tx.delete(recDoc)
                tx.set(cleanupDoc, mapOf("recordId" to recordId, "cleaned" to true))
                null
            }
                .addOnSuccessListener { cont.resume(Unit) }
                .addOnFailureListener { cont.resumeWithException(it) }
        }
    }

    companion object {
        /** Mandatory non-persistent cache configuration preventing silent SDK offline replay. */
        fun buildNonPersistentSettings(): FirebaseFirestoreSettings =
            FirebaseFirestoreSettings.Builder()
                .setLocalCacheSettings(MemoryCacheSettings.newBuilder().build())
                .build()
    }
}
