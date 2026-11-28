package com.vaultlens.core.ai

import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RequestedSdkMode

enum class TraceStatus {
    COMPLETED,
    CANCELLED,
    BLOCKED,
    FAILED,
}

/**
 * Metadata-only execution trace strictly scrubbed of raw user prompts, private filenames,
 * replacement maps, or secret values.
 */
data class ExecutionTrace(
    val traceId: String,
    val attemptId: String,
    val policyEpoch: Long,
    val requestedComposerMode: ComposerMode,
    val effectiveSdkMode: RequestedSdkMode?,
    val observedSource: ObservedInferenceSource,
    val routeReason: String,
    val redactionApplied: Boolean,
    val toolCallCount: Int,
    val firstTokenDurationMs: Long?,
    val totalDurationMs: Long,
    val status: TraceStatus,
) {
    init {
        require(routeReason.length <= 64 && !routeReason.contains('\n')) { "INVALID_INPUT" }
        require(toolCallCount in 0..16) { "INVALID_INPUT" }
    }
}
