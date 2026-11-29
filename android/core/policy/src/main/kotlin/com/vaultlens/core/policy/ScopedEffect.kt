package com.vaultlens.core.policy

import com.vaultlens.core.contracts.requireUuid
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.util.concurrent.atomic.AtomicBoolean

enum class EffectKind(val defaultMaxBytes: Int) {
    CLOUD_AI(180_000),
    SYNC_INSPECT(32_768),
    SYNC_READ(65_536),
    SYNC_WRITE(180_000),
    SYNC_CONTROL(32_768),
    REMOTE_CLEANUP(32_768),
    ACCOUNT_SELECT(16_384),
    USER_TRANSFER(65_536),
}

@Serializable
sealed class ScopedEffect {
    abstract val kind: EffectKind
    abstract val maxBytes: Int

    @Serializable
    data class CloudAi(
        val modelId: String,
        val payloadJson: String,
        override val maxBytes: Int = EffectKind.CLOUD_AI.defaultMaxBytes,
    ) : ScopedEffect() {
        override val kind: EffectKind get() = EffectKind.CLOUD_AI
    }

    @Serializable
    data class SyncInspect(
        val uid: String,
        override val maxBytes: Int = EffectKind.SYNC_INSPECT.defaultMaxBytes,
    ) : ScopedEffect() {
        override val kind: EffectKind get() = EffectKind.SYNC_INSPECT
    }

    @Serializable
    data class SyncRead(
        val uid: String,
        val cursor: String? = null,
        override val maxBytes: Int = EffectKind.SYNC_READ.defaultMaxBytes,
    ) : ScopedEffect() {
        override val kind: EffectKind get() = EffectKind.SYNC_READ
    }

    @Serializable
    data class SyncWrite(
        val uid: String,
        val envelopeJson: String,
        override val maxBytes: Int = EffectKind.SYNC_WRITE.defaultMaxBytes,
    ) : ScopedEffect() {
        override val kind: EffectKind get() = EffectKind.SYNC_WRITE
    }

    @Serializable
    data class SyncControl(
        val uid: String,
        val action: String,
        override val maxBytes: Int = EffectKind.SYNC_CONTROL.defaultMaxBytes,
    ) : ScopedEffect() {
        override val kind: EffectKind get() = EffectKind.SYNC_CONTROL
    }

    @Serializable
    data class RemoteCleanup(
        val uid: String,
        val recordId: String,
        override val maxBytes: Int = EffectKind.REMOTE_CLEANUP.defaultMaxBytes,
    ) : ScopedEffect() {
        override val kind: EffectKind get() = EffectKind.REMOTE_CLEANUP
    }

    @Serializable
    data class AccountSelect(
        val action: String,
        override val maxBytes: Int = EffectKind.ACCOUNT_SELECT.defaultMaxBytes,
    ) : ScopedEffect() {
        override val kind: EffectKind get() = EffectKind.ACCOUNT_SELECT
    }

    @Serializable
    data class UserTransfer(
        val channel: String,
        val payloadBytes: Int,
        override val maxBytes: Int = EffectKind.USER_TRANSFER.defaultMaxBytes,
    ) : ScopedEffect() {
        init {
            require(payloadBytes >= 0) { "INVALID_INPUT" }
        }

        override val kind: EffectKind get() = EffectKind.USER_TRANSFER
    }

    fun canonicalJson(): String = canonicalCodec.encodeToString(this)

    fun encodedBytesSize(): Int {
        val canonicalJsonBytes = canonicalJson().toByteArray(Charsets.UTF_8).size
        return if (this is UserTransfer) {
            maxOf(canonicalJsonBytes, payloadBytes)
        } else {
            canonicalJsonBytes
        }
    }

    companion object {
        private val canonicalCodec = Json { encodeDefaults = true }
    }
}

class EffectRequest private constructor(
    val operationId: String,
    val profileId: String,
    val policyEpoch: Long,
    val accountGeneration: Long,
    val unlockGeneration: Long,
    val effectKind: EffectKind,
    val humanConfirmed: Boolean,
) {
    private val consumed = AtomicBoolean(false)

    internal fun consumeOnce(): Boolean = consumed.compareAndSet(false, true)

    fun isConsumed(): Boolean = consumed.get()

    companion object {
        fun mint(
            operationId: String,
            profileId: String,
            policyEpoch: Long,
            accountGeneration: Long,
            unlockGeneration: Long,
            effectKind: EffectKind,
            humanConfirmed: Boolean,
        ): EffectRequest {
            requireUuid(operationId, "operationId")
            requireUuid(profileId, "profileId")
            return EffectRequest(
                operationId = operationId,
                profileId = profileId,
                policyEpoch = policyEpoch,
                accountGeneration = accountGeneration,
                unlockGeneration = unlockGeneration,
                effectKind = effectKind,
                humanConfirmed = humanConfirmed,
            )
        }
    }
}
