package com.vaultlens.core.sync

import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.ScopedEffect

/**
 * Coordinates fail-closed online sync dispatch exclusively through NetworkAdmissionBroker.
 * - Baseline `syncReleaseEnabled` remains `false` until two-device sync verification passes.
 * - Persists `uncertain` in Room outbox BEFORE dispatch.
 * - Reconciles `uncertain` via read-only server receipt lookup (never blind replay).
 */
class SyncEngine(
    private val outbox: DurableSyncOutbox,
    private val broker: NetworkAdmissionBroker,
    private val gateway: RemoteSyncGateway,
    val syncReleaseEnabled: Boolean = false,
) {
    suspend fun dispatchNext(
        profileId: String,
        operationId: String,
        grant: EffectRequest,
        nowMs: Long = System.currentTimeMillis(),
    ): SyncDispatchOutcome {
        if (!syncReleaseEnabled) {
            return SyncDispatchOutcome.Rejected("SYNC_FLAG_DISABLED")
        }
        val row = outbox.list(profileId).firstOrNull { it.operationId == operationId }
            ?: return SyncDispatchOutcome.Rejected("INVALID_INPUT")
        val op = SyncWireCodec.parseOperation(row.wireJson)
        val digest = SyncWireCodec.operationDigest(row.wireJson)

        if (row.state == DurableSyncOutbox.STATE_UNCERTAIN) {
            return reconcileUncertain(profileId, op, digest, grant)
        }
        if (row.state != DurableSyncOutbox.STATE_PENDING) {
            return SyncDispatchOutcome.Rejected("POLICY_DENIED")
        }

        // Persist `uncertain` BEFORE network dispatch
        outbox.markUncertainBeforeDispatch(profileId, operationId, nowMs)

        val effect = ScopedEffect.SyncWrite(uid = op.uid, envelopeJson = row.wireJson)
        val outcome = broker.executeEffect(grant, effect) {
            gateway.applyOperationTransaction(op, digest)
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

    suspend fun reconcileUncertain(
        profileId: String,
        op: SyncOperation,
        expectedDigest: String,
        grant: EffectRequest,
    ): SyncDispatchOutcome {
        if (!syncReleaseEnabled) {
            return SyncDispatchOutcome.Rejected("SYNC_FLAG_DISABLED")
        }
        val effect = ScopedEffect.SyncInspect(uid = op.uid)
        val receipt = broker.executeEffect(grant, effect) {
            gateway.lookupReceiptServerOnly(op.uid, op.operationId)
        } ?: return SyncDispatchOutcome.Rejected("UNCERTAIN_NO_RECEIPT")

        return if (receipt.digestHex == expectedDigest) {
            outbox.transitionState(profileId, op.operationId, DurableSyncOutbox.STATE_CONFIRMED)
            SyncDispatchOutcome.AlreadyConfirmedByReceipt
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
