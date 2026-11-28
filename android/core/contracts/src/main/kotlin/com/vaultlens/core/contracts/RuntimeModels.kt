package com.vaultlens.core.contracts

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

object ContractBudgets {
    const val CHAT_PROMPT_LIMIT = 4000
    const val CHAT_DRAFT_LIMIT = 32768
    const val CHAT_RESPONSE_BYTES = 49152
    const val MAX_OPERATION_DURATION_MS = 120_000L
}

@Serializable
enum class OperationPurpose {
    @SerialName("capture") CAPTURE,
    @SerialName("retrieve") RETRIEVE,
    @SerialName("infer") INFER,
    @SerialName("mutate") MUTATE,
    @SerialName("sync") SYNC,
    @SerialName("probe") PROBE,
    @SerialName("export") EXPORT,
}

@Serializable
data class OperationContext(
    val operationId: String,
    val profileId: String,
    val policyEpoch: Long,
    val configVersion: Long,
    val capabilityVersion: Long,
    val purpose: OperationPurpose,
    val deadlineElapsedMs: Long? = null,
) {
    init {
        requireUuid(operationId, "operationId")
        requireUuid(profileId, "profileId")
        require(policyEpoch >= 0L) { "policyEpoch must be >= 0" }
        require(configVersion >= 1L) { "configVersion must be >= 1" }
        require(capabilityVersion >= 1L) { "capabilityVersion must be >= 1" }
    }

    fun isCurrent(
        activeEpoch: Long,
        activeProfileId: String,
        nowElapsedMs: Long,
        cancelled: Boolean,
    ): Boolean {
        if (cancelled) return false
        if (policyEpoch != activeEpoch || profileId != activeProfileId) return false
        val deadline = deadlineElapsedMs ?: return true
        return nowElapsedMs < deadline
    }
}

@Serializable
enum class RequestedSdkMode {
    @SerialName("ONLY_ON_DEVICE") ONLY_ON_DEVICE,
    @SerialName("ONLY_IN_CLOUD") ONLY_IN_CLOUD,
    @SerialName("PREFER_ON_DEVICE") PREFER_ON_DEVICE,
    @SerialName("PREFER_IN_CLOUD") PREFER_IN_CLOUD,
}

@Serializable
enum class ObservedInferenceSource {
    @SerialName("ON_DEVICE") ON_DEVICE,
    @SerialName("IN_CLOUD") IN_CLOUD,
    @SerialName("UNKNOWN") UNKNOWN,
}

@Serializable
enum class SafeErrorCode(val isRetryableByDefault: Boolean) {
    @SerialName("POLICY_DENIED") POLICY_DENIED(false),
    @SerialName("STALE_OPERATION") STALE_OPERATION(false),
    @SerialName("CONFLICT") CONFLICT(true),
    @SerialName("QUOTA") QUOTA(true),
    @SerialName("INVALID_INPUT") INVALID_INPUT(false),
    @SerialName("STORAGE_UNAVAILABLE") STORAGE_UNAVAILABLE(true),
    @SerialName("CAPABILITY_UNAVAILABLE") CAPABILITY_UNAVAILABLE(true),
    @SerialName("MODEL_UNAVAILABLE") MODEL_UNAVAILABLE(true),
    @SerialName("STORAGE_FULL") STORAGE_FULL(true),
    @SerialName("TIMEOUT") TIMEOUT(true),
    @SerialName("CANCELLED") CANCELLED(false),
    @SerialName("INTERNAL") INTERNAL(false),
}

@Serializable
data class SafeError(
    val code: SafeErrorCode,
    val retryable: Boolean = code.isRetryableByDefault,
) {
    init {
        require(retryable == code.isRetryableByDefault) {
            "SafeError retryable mismatch for $code"
        }
    }

    companion object {
        fun of(code: SafeErrorCode): SafeError = SafeError(code, code.isRetryableByDefault)
    }
}

@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("status")
sealed class ExecutionOutcome {
    abstract val requestedMode: RequestedSdkMode
    abstract val observedSource: ObservedInferenceSource
    abstract val configVersion: Long

    @Serializable
    @SerialName("success")
    data class Success(
        override val requestedMode: RequestedSdkMode,
        override val observedSource: ObservedInferenceSource,
        override val configVersion: Long,
    ) : ExecutionOutcome() {
        init {
            require(configVersion >= 1L) { "configVersion must be >= 1" }
        }
    }

    @Serializable
    @SerialName("failure")
    data class Failure(
        override val requestedMode: RequestedSdkMode,
        override val observedSource: ObservedInferenceSource,
        override val configVersion: Long,
        val error: SafeError,
    ) : ExecutionOutcome() {
        init {
            require(configVersion >= 1L) { "configVersion must be >= 1" }
        }
    }
}

fun appendChatPreview(previous: String, chunk: String): String {
    val next = previous + chunk
    val utf8Bytes = next.encodeToByteArray().size
    return if (next.length <= ContractBudgets.CHAT_RESPONSE_BYTES &&
        utf8Bytes <= ContractBudgets.CHAT_RESPONSE_BYTES
    ) {
        next
    } else {
        previous
    }
}
