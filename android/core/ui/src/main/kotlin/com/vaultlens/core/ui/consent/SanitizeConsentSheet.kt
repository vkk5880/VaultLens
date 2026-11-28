package com.vaultlens.core.ui.consent

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

@Immutable
data class RedactionTokenUi(
    val placeholder: String,
    val category: String,
    val replacementPreview: String,
)

@Immutable
data class SanitizeConsentUiState(
    val isOpen: Boolean,
    val originalQuestion: String,
    val sanitizedDraft: String,
    val isPublicQuestionValid: Boolean,
    val validationError: String?,
    val redactions: List<RedactionTokenUi> = emptyList(),
    val canConfirmApprove: Boolean = true,
    val blockedReason: String? = null,
)

/**
 * Explicit side-by-side consent sheet gating reviewed Sanitize & Cloud dispatches.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SanitizeConsentSheet(
    state: SanitizeConsentUiState,
    onPublicQuestionChange: (String) -> Unit,
    onApproveAndSend: () -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (!state.isOpen) return

    val trust = LocalTrustColors.current
    var showOriginal by remember { mutableStateOf(false) }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(12.dp)
            .testTag("sanitize_consent_sheet"),
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = "Review Sanitized Cloud Prompt",
                style = MaterialTheme.typography.titleMedium,
                color = trust.primaryInk,
            )
            Text(
                text = "Only the edited public prompt below leaves this device. Sensitive items remain stripped.",
                style = MaterialTheme.typography.bodyMedium,
                color = trust.mutedMetadata,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Compare original local prompt", style = MaterialTheme.typography.labelMedium)
                Switch(
                    checked = showOriginal,
                    onCheckedChange = { showOriginal = it },
                    modifier = Modifier.testTag("sanitize_compare_toggle"),
                )
            }

            if (showOriginal) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(trust.deviceOnlyContainer, MaterialTheme.shapes.small)
                        .padding(10.dp),
                ) {
                    Text(
                        text = "Local Original (Never Sent)",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.deviceOnlyAmber,
                    )
                    Text(
                        text = state.originalQuestion,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.primaryInk,
                    )
                }
            }

            if (state.redactions.isNotEmpty()) {
                Text("Redacted Tokens", style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    state.redactions.forEach { token ->
                        AssistChip(
                            onClick = {},
                            enabled = false,
                            label = { Text("${token.category}: ${token.placeholder}") },
                        )
                    }
                }
            }

            OutlinedTextField(
                value = state.sanitizedDraft,
                onValueChange = onPublicQuestionChange,
                label = { Text("Sanitized Public Question") },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("public_question_input"),
                isError = !state.isPublicQuestionValid || state.validationError != null,
            )

            val errorText = state.validationError ?: state.blockedReason
            if (!state.isPublicQuestionValid || errorText != null) {
                Text(
                    text = errorText ?: "Sanitized prompt cannot contain omitted sensitive values.",
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.blockedCrimson,
                    modifier = Modifier
                        .testTag("public_question_validation_error")
                        .semantics { liveRegion = LiveRegionMode.Polite },
                )
            }

            Spacer(modifier = Modifier.height(4.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedButton(
                    onClick = onCancel,
                    modifier = Modifier
                        .weight(1f)
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("cancel_sanitize_btn"),
                ) {
                    Text("Cancel")
                }
                Button(
                    onClick = onApproveAndSend,
                    enabled = state.isPublicQuestionValid && state.canConfirmApprove && state.validationError == null,
                    modifier = Modifier
                        .weight(1f)
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("approve_sanitize_send_btn"),
                ) {
                    Text("Approve & Send")
                }
            }
        }
    }
}
