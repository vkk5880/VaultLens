package com.vaultlens.core.ai

import com.vaultlens.core.contracts.ContractBudgets

data class RemoteRoutingConfig(
    val emergencyLocalOnly: Boolean = false,
    val cloudEnabled: Boolean = true,
    val searchGroundingEnabled: Boolean = false,
    val urlContextEnabled: Boolean = false,
    val cloudModelId: String = DEFAULT_CLOUD_MODEL,
    val confidenceThreshold: Int = 70,
    val maxPromptChars: Int = ContractBudgets.CHAT_PROMPT_LIMIT,
) {
    companion object {
        const val DEFAULT_CLOUD_MODEL = "gemini-3-flash-preview"

        fun fromRawSnapshot(
            emergencyLocalOnly: Boolean = false,
            cloudEnabled: Boolean = true,
            searchGroundingEnabled: Boolean = false,
            urlContextEnabled: Boolean = false,
            rawModelId: String? = null,
            rawConfidenceThreshold: Int? = null,
            rawMaxPromptChars: Int? = null,
        ): RemoteRoutingConfig {
            val safeModel = if (rawModelId != null && rawModelId in HybridInferenceAdapter.ALLOWED_CLOUD_MODELS) {
                rawModelId
            } else {
                DEFAULT_CLOUD_MODEL
            }
            val safeConfidence = (rawConfidenceThreshold ?: 70).coerceIn(0, 100)
            val safeMaxPrompt = (rawMaxPromptChars ?: ContractBudgets.CHAT_PROMPT_LIMIT)
                .coerceIn(1, ContractBudgets.CHAT_PROMPT_LIMIT)
            return RemoteRoutingConfig(
                emergencyLocalOnly = emergencyLocalOnly,
                cloudEnabled = cloudEnabled,
                searchGroundingEnabled = searchGroundingEnabled,
                urlContextEnabled = urlContextEnabled,
                cloudModelId = safeModel,
                confidenceThreshold = safeConfidence,
                maxPromptChars = safeMaxPrompt,
            )
        }
    }
}
