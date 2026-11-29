package com.vaultlens.core.policy

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.CopyOnWriteArrayList

class PolicyDeniedException(message: String) : RuntimeException(message)

interface OnlineAdapterHandle {
    suspend fun closeAndDrain()
}

/**
 * Sole application gateway permitting any network-capable SDK invocation.
 * Acquires admissionMutex ONLY to validate state/epoch/single-use grant and register
 * an active Job, then releases the lock BEFORE executing suspending network I/O.
 */
class NetworkAdmissionBroker(
    private val deviceOnlyStore: DeviceOnlyStore,
    private val epochStore: PolicyEpochStore,
    private val accountGenerationProvider: () -> Long = { 0L },
    private val unlockGenerationProvider: () -> Long = { 0L },
) {
    private val admissionMutex = Mutex()
    private val activeSupervisor = SupervisorJob()
    private val activeScope = CoroutineScope(activeSupervisor)
    private val adapters = CopyOnWriteArrayList<OnlineAdapterHandle>()

    fun registerAdapter(handle: OnlineAdapterHandle) {
        adapters.addIfAbsent(handle)
    }

    fun unregisterAdapter(handle: OnlineAdapterHandle) {
        adapters.remove(handle)
    }

    suspend fun <T> executeEffect(
        grant: EffectRequest,
        effect: ScopedEffect,
        adapterBlock: suspend () -> T,
    ): T {
        if (effect.encodedBytesSize() > effect.maxBytes) {
            throw PolicyDeniedException("QUOTA")
        }

        val childDeferred = admissionMutex.withLock {
            if (deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED) {
                throw PolicyDeniedException("POLICY_DENIED")
            }
            if (!grant.humanConfirmed || grant.effectKind != effect.kind) {
                throw PolicyDeniedException("POLICY_DENIED")
            }
            if (grant.policyEpoch != epochStore.epoch.value ||
                grant.accountGeneration != accountGenerationProvider() ||
                grant.unlockGeneration != unlockGenerationProvider()
            ) {
                throw PolicyDeniedException("STALE_OPERATION")
            }
            if (!grant.consumeOnce()) {
                throw PolicyDeniedException("STALE_OPERATION")
            }

            activeScope.async {
                adapterBlock()
            }
        }

        val result = try {
            childDeferred.await()
        } catch (ce: CancellationException) {
            childDeferred.cancel(ce)
            throw ce
        }

        // Discard late completions if DeviceOnly turned on or (for non-AccountSelect) epoch/gen changed mid-flight
        if (deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED) {
            throw PolicyDeniedException("STALE_OPERATION")
        }
        if (effect.kind != EffectKind.ACCOUNT_SELECT && (
                grant.policyEpoch != epochStore.epoch.value ||
                    grant.accountGeneration != accountGenerationProvider() ||
                    grant.unlockGeneration != unlockGenerationProvider()
                )
        ) {
            throw PolicyDeniedException("STALE_OPERATION")
        }

        return result
    }

    /**
     * Enters strict DeviceOnly posture deterministically:
     * marks STRICT_PENDING -> cancels all in-flight network jobs -> closes registered
     * adapters (bounded timeout) -> persists DeviceOnly=true & bumps PolicyEpoch -> STRICT_READY.
     */
    suspend fun enterStrict(profileId: String, drainTimeoutMs: Long = 2_000L): StrictState {
        admissionMutex.withLock {
            deviceOnlyStore.markStrictPending()
            activeSupervisor.cancelChildren(CancellationException("Entered strict DeviceOnly"))
        }
        withTimeoutOrNull(drainTimeoutMs) {
            for (adapter in adapters) {
                try {
                    adapter.closeAndDrain()
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Throwable) {
                    // Best-effort adapter drain; continue closing remaining adapters
                }
            }
        }
        return deviceOnlyStore.setDeviceOnlyEnabled(true, epochStore, profileId)
    }

    fun activeChildCount(): Int = activeSupervisor.children.count { it.isActive }
}
