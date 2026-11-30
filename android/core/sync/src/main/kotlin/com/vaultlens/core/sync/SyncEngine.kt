package com.vaultlens.core.sync

import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.VaultDek
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.ScopedEffect
import kotlinx.coroutines.CancellationException

data class SyncBatchSummary(
    val totalAttempted: Int,
    val confirmedCount: Int,
    val conflictCount: Int,
    val quarantinedCount: Int,
    val failedCount: Int,
    val outcomes: List<Pair<String, SyncDispatchOutcome>> = emptyList(),
)

enum class RemotePullSkipReason {
    MISSING_WIRE,
    MALFORMED_WIRE,
    NAMESPACE_MISMATCH,
    KEY_ID_MISMATCH,
}

data class RemotePullMismatch(
    val recordId: String,
    val reason: RemotePullSkipReason,
    val actualNamespace: String? = null,
    val actualKeyId: String? = null,
)

data class RemotePullReport(
    val records: List<UnsealedSyncRecord>,
    val mismatches: List<RemotePullMismatch> = emptyList(),
) {
    val hasKeyOrNamespaceMismatch: Boolean
        get() = mismatches.any {
            it.reason == RemotePullSkipReason.NAMESPACE_MISMATCH ||
                it.reason == RemotePullSkipReason.KEY_ID_MISMATCH
        }
}

/**
 * Coordinates fail-closed online sync push & pull exclusively through NetworkAdmissionBroker.
 * - Baseline `syncReleaseEnabled` defaults to `false` for unit test isolation; host wiring passes `true`.
 * - Persists `uncertain` in Room outbox BEFORE dispatch.
 * - Reconciles `uncertain` via read-only server receipt lookup (never blind replay).
 * - Pulls remote encrypted records exclusively via `Source.SERVER` under `ScopedEffect.SyncRead`.
 */
class SyncEngine(
    private val outbox: DurableSyncOutbox,
    private val broker: NetworkAdmissionBroker,
    private val gateway: RemoteSyncGateway,
    val syncReleaseEnabled: Boolean = false,
    private val isRecordSyncAllowed: (suspend (profileId: String, recordId: String, isTombstone: Boolean) -> Boolean)? = null,
) {
    suspend fun dispatchNext(
        profileId: String,
        operationId: String,
        grant: EffectRequest,
        nowMs: Long = System.currentTimeMillis(),
        writeGrantBuilder: (() -> EffectRequest)? = null,
    ): SyncDispatchOutcome {
        if (!syncReleaseEnabled) {
            return SyncDispatchOutcome.Rejected("SYNC_FLAG_DISABLED")
        }
        val row = outbox.list(profileId).firstOrNull { it.operationId == operationId }
            ?: return SyncDispatchOutcome.Rejected("INVALID_INPUT")
        val op = SyncWireCodec.parseOperation(row.wireJson)
        val digest = SyncWireCodec.operationDigest(row.wireJson)

        if (row.state == DurableSyncOutbox.STATE_UNCERTAIN) {
            return reconcileUncertain(
                profileId = profileId,
                op = op,
                expectedDigest = digest,
                grant = grant,
                writeGrantBuilder = writeGrantBuilder,
                nowMs = nowMs,
            )
        }
        if (row.state != DurableSyncOutbox.STATE_PENDING) {
            return SyncDispatchOutcome.Rejected("POLICY_DENIED")
        }
        if (row.attempts >= DurableSyncOutbox.MAX_FOREGROUND_ATTEMPTS) {
            outbox.transitionState(profileId, operationId, DurableSyncOutbox.STATE_QUARANTINED)
            return SyncDispatchOutcome.Rejected("MAX_ATTEMPTS_EXCEEDED")
        }
        if (!op.tombstone && isRecordSyncAllowed != null && !isRecordSyncAllowed(profileId, op.recordId, op.tombstone)) {
            outbox.transitionState(profileId, operationId, DurableSyncOutbox.STATE_QUARANTINED)
            return SyncDispatchOutcome.Rejected("POLICY_DENIED")
        }

        // Persist `uncertain` BEFORE network dispatch
        outbox.markUncertainBeforeDispatch(profileId, operationId, nowMs)

        val effect = ScopedEffect.SyncWrite(uid = op.uid, envelopeJson = row.wireJson)
        var gatewayAttempted = false
        val outcome = try {
            broker.executeEffect(grant, effect) {
                gatewayAttempted = true
                gateway.applyOperationTransaction(op, digest)
            }
        } catch (e: PolicyDeniedException) {
            if (!gatewayAttempted) {
                outbox.restorePendingFromUncertain(profileId, operationId)
            }
            throw e
        }
        when (outcome) {
            SyncDispatchOutcome.Applied,
            SyncDispatchOutcome.AlreadyConfirmedByReceipt ->
                outbox.transitionState(profileId, operationId, DurableSyncOutbox.STATE_CONFIRMED)
            is SyncDispatchOutcome.ConflictDetected ->
                outbox.transitionState(profileId, operationId, DurableSyncOutbox.STATE_CONFLICT)
            is SyncDispatchOutcome.Rejected ->
                outbox.transitionState(profileId, operationId, DurableSyncOutbox.STATE_QUARANTINED)
        }
        return outcome
    }

    suspend fun dispatchAllPending(
        profileId: String,
        grantBuilder: () -> EffectRequest,
        nowMs: Long = System.currentTimeMillis(),
        respectBackoff: Boolean = false,
    ): SyncBatchSummary = dispatchAllPending(
        profileId = profileId,
        writeGrantBuilder = grantBuilder,
        inspectGrantBuilder = grantBuilder,
        nowMs = nowMs,
        respectBackoff = respectBackoff,
    )

    suspend fun dispatchAllPending(
        profileId: String,
        writeGrantBuilder: () -> EffectRequest,
        inspectGrantBuilder: () -> EffectRequest,
        nowMs: Long = System.currentTimeMillis(),
        respectBackoff: Boolean = false,
    ): SyncBatchSummary {
        if (!syncReleaseEnabled) {
            return SyncBatchSummary(
                totalAttempted = 0,
                confirmedCount = 0,
                conflictCount = 0,
                quarantinedCount = 0,
                failedCount = 0,
            )
        }
        val rows = outbox.listPendingAndUncertain(profileId)
            .filterNot {
                val retryAtMs = it.retryAtMs
                respectBackoff && retryAtMs != null && retryAtMs > nowMs
            }
            .withIndex()
            .sortedWith(
                compareBy<IndexedValue<com.vaultlens.core.storage.OutboxEntity>>(
                    {
                        runCatching { SyncWireCodec.parseOperation(it.value.wireJson).localRevision }
                            .getOrDefault(Long.MAX_VALUE)
                    },
                    { it.index },
                ),
            )
            .map { it.value }

        var confirmed = 0
        var conflicts = 0
        var quarantined = 0
        var failed = 0
        val outcomes = mutableListOf<Pair<String, SyncDispatchOutcome>>()

        for (row in rows) {
            val isUncertain = row.state == DurableSyncOutbox.STATE_UNCERTAIN
            val grant = if (isUncertain) {
                inspectGrantBuilder()
            } else {
                writeGrantBuilder()
            }
            val outcome = try {
                dispatchNext(
                    profileId = profileId,
                    operationId = row.operationId,
                    grant = grant,
                    nowMs = nowMs,
                    writeGrantBuilder = if (isUncertain) writeGrantBuilder else null,
                )
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                failed++
                outcomes.add(row.operationId to SyncDispatchOutcome.Rejected(t.message ?: "DISPATCH_FAILED"))
                continue
            }
            outcomes.add(row.operationId to outcome)
            when (outcome) {
                SyncDispatchOutcome.Applied,
                SyncDispatchOutcome.AlreadyConfirmedByReceipt -> confirmed++
                is SyncDispatchOutcome.ConflictDetected -> conflicts++
                is SyncDispatchOutcome.Rejected -> {
                    val currentState = outbox.list(profileId)
                        .firstOrNull { it.operationId == row.operationId }
                        ?.state
                    when (currentState) {
                        DurableSyncOutbox.STATE_CONFLICT -> conflicts++
                        DurableSyncOutbox.STATE_QUARANTINED -> quarantined++
                        else -> failed++
                    }
                }
            }
        }

        return SyncBatchSummary(
            totalAttempted = rows.size,
            confirmedCount = confirmed,
            conflictCount = conflicts,
            quarantinedCount = quarantined,
            failedCount = failed,
            outcomes = outcomes,
        )
    }

    suspend fun pullRemoteRecords(
        uid: String,
        grant: EffectRequest,
    ): List<RemoteRecordSnapshot> {
        if (!syncReleaseEnabled) {
            throw PolicyDeniedException("SYNC_FLAG_DISABLED")
        }
        require(uid.isNotBlank()) { "INVALID_INPUT" }
        return broker.executeEffect(grant, ScopedEffect.SyncRead(uid = uid)) {
            gateway.fetchRemoteRecordsServerOnly(uid)
        }
    }

    suspend fun pullAndUnsealRemoteRecords(
        uid: String,
        grant: EffectRequest,
        dek: VaultDek,
        expectedNamespace: String,
        expectedKeyId: String,
        isCancelled: () -> Boolean = { false },
        onMismatch: ((RemotePullMismatch) -> Unit)? = null,
    ): List<UnsealedSyncRecord> {
        val report = pullAndUnsealRemoteRecordsWithReport(
            uid = uid,
            grant = grant,
            dek = dek,
            expectedNamespace = expectedNamespace,
            expectedKeyId = expectedKeyId,
            isCancelled = isCancelled,
        )
        if (onMismatch != null) {
            report.mismatches.forEach(onMismatch)
        }
        return report.records
    }

    suspend fun pullAndUnsealRemoteRecordsWithReport(
        uid: String,
        grant: EffectRequest,
        dek: VaultDek,
        expectedNamespace: String,
        expectedKeyId: String,
        isCancelled: () -> Boolean = { false },
    ): RemotePullReport {
        val snapshots = pullRemoteRecords(uid, grant)
        val records = mutableListOf<UnsealedSyncRecord>()
        val mismatches = mutableListOf<RemotePullMismatch>()
        for (snap in snapshots) {
            val wire = snap.wire
            if (wire == null) {
                mismatches += RemotePullMismatch(
                    recordId = snap.recordId,
                    reason = RemotePullSkipReason.MISSING_WIRE,
                )
                continue
            }
            val parsed = runCatching { SyncWireCodec.parseOperation(wire) }.getOrNull()
            if (parsed == null) {
                mismatches += RemotePullMismatch(
                    recordId = snap.recordId,
                    reason = RemotePullSkipReason.MALFORMED_WIRE,
                )
                continue
            }
            if (parsed.namespace != expectedNamespace) {
                mismatches += RemotePullMismatch(
                    recordId = snap.recordId,
                    reason = RemotePullSkipReason.NAMESPACE_MISMATCH,
                    actualNamespace = parsed.namespace,
                    actualKeyId = parsed.sealed.identity.keyId,
                )
                continue
            }
            if (parsed.sealed.identity.keyId != expectedKeyId) {
                mismatches += RemotePullMismatch(
                    recordId = snap.recordId,
                    reason = RemotePullSkipReason.KEY_ID_MISMATCH,
                    actualNamespace = parsed.namespace,
                    actualKeyId = parsed.sealed.identity.keyId,
                )
                continue
            }
            val unsealed = try {
                SyncCrypto.unsealRemoteRecord(
                    dek = dek,
                    snapshot = snap,
                    expectedUid = uid,
                    expectedNamespace = expectedNamespace,
                    expectedKeyId = expectedKeyId,
                    isCancelled = isCancelled,
                )
            } catch (e: CryptoPolicyException) {
                if (e.message == "STALE_OPERATION" || isCancelled()) {
                    throw e
                }
                mismatches += RemotePullMismatch(
                    recordId = snap.recordId,
                    reason = RemotePullSkipReason.MALFORMED_WIRE,
                )
                continue
            }
            records += unsealed
        }
        return RemotePullReport(records = records, mismatches = mismatches)
    }

    suspend fun reconcileUncertain(
        profileId: String,
        op: SyncOperation,
        expectedDigest: String,
        grant: EffectRequest,
        writeGrantBuilder: (() -> EffectRequest)? = null,
        nowMs: Long = System.currentTimeMillis(),
    ): SyncDispatchOutcome {
        if (!syncReleaseEnabled) {
            return SyncDispatchOutcome.Rejected("SYNC_FLAG_DISABLED")
        }
        val effect = ScopedEffect.SyncInspect(uid = op.uid)
        val receipt = broker.executeEffect(grant, effect) {
            gateway.lookupReceiptServerOnly(op.uid, op.operationId)
        }
        if (receipt == null) {
            if (writeGrantBuilder != null) {
                val existingRow = outbox.list(profileId).firstOrNull { it.operationId == op.operationId }
                if (existingRow?.state == DurableSyncOutbox.STATE_UNCERTAIN) {
                    outbox.restorePendingFromUncertain(profileId, op.operationId)
                }
                return dispatchNext(
                    profileId = profileId,
                    operationId = op.operationId,
                    grant = writeGrantBuilder(),
                    nowMs = nowMs,
                )
            }
            return SyncDispatchOutcome.Rejected("UNCERTAIN_NO_RECEIPT")
        }

        return if (receipt.digestHex == expectedDigest) {
            if (receipt.result == "conflict") {
                outbox.transitionState(profileId, op.operationId, DurableSyncOutbox.STATE_CONFLICT)
                SyncDispatchOutcome.ConflictDetected("", false)
            } else {
                outbox.transitionState(profileId, op.operationId, DurableSyncOutbox.STATE_CONFIRMED)
                SyncDispatchOutcome.AlreadyConfirmedByReceipt
            }
        } else {
            outbox.transitionState(profileId, op.operationId, DurableSyncOutbox.STATE_CONFLICT)
            SyncDispatchOutcome.Rejected("CONFLICT")
        }
    }

    suspend fun revoke(profileId: String) {
        outbox.quarantineAllActive(profileId)
        broker.enterStrict(profileId)
    }

    suspend fun executeExplicitRemoteCleanup(
        uid: String,
        recordId: String,
        grant: EffectRequest,
    ) {
        if (!syncReleaseEnabled) {
            throw PolicyDeniedException("SYNC_FLAG_DISABLED")
        }
        broker.executeEffect(grant, ScopedEffect.RemoteCleanup(uid, recordId)) {
            gateway.deleteRemoteNormalRecord(uid, recordId)
        }
    }
}
