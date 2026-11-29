package com.vaultlens.core.ui.consent

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons

private const val MAX_PUBLIC_QUESTION_UTF8_BYTES = 2048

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
    val targetModelLabel: String = "Gemini Cloud",
    val attachmentCount: Int = 0,
    val historyPostureLabel: String = "Single-turn public query · Tools disabled",
    val requiresFreshApprovalAfterEdit: Boolean = false,
)

/**
 * Adaptive exact-review consent surface (`<600.dp` stacked modal; `>=600.dp` side-by-side 2-column diff)
 * gating reviewed Sanitize & Cloud dispatches.
 */
@Composable
fun SanitizeConsentSheet(
    state: SanitizeConsentUiState,
    onPublicQuestionChange: (String) -> Unit,
    onApproveAndSend: () -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    windowWidthDpOverride: Int? = null,
) {
    if (!state.isOpen) return

    val trust = LocalTrustColors.current
    val effectiveWidthDp = windowWidthDpOverride ?: LocalConfiguration.current.screenWidthDp
    val isSideBySide = effectiveWidthDp >= 600
    var showOriginal by remember { mutableStateOf(false) }
    var editedSinceOpen by remember(state.isOpen) { mutableStateOf(false) }

    val utf8Bytes = state.sanitizedDraft.toByteArray(Charsets.UTF_8).size
    val withinByteCap = utf8Bytes <= MAX_PUBLIC_QUESTION_UTF8_BYTES
    val canApprove = state.isPublicQuestionValid &&
        state.canConfirmApprove &&
        state.validationError == null &&
        withinByteCap

    Card(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(12.dp)
            .testTag("sanitize_consent_sheet"),
        shape = MaterialTheme.shapes.large,
        border = BorderStroke(1.dp, trust.outlineStrong),
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainerHigh),
    ) {
        Column(
            modifier = Modifier.padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = VaultIcons.Shield,
                    contentDescription = null,
                    tint = trust.approvedCloudSky,
                    modifier = Modifier.size(22.dp),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Review Sanitized Cloud Prompt",
                        style = MaterialTheme.typography.headlineSmall,
                        color = trust.primaryInk,
                    )
                    Text(
                        text = "Only the edited public payload on the right leaves this device. Private context stays local.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                }
            }

            if (isSideBySide) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("sanitize_diff_side_by_side"),
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    LocalContextDiffPanel(
                        state = state,
                        showOriginal = showOriginal,
                        onToggleOriginal = { showOriginal = it },
                        modifier = Modifier.weight(1f),
                    )
                    OutboundPayloadPanel(
                        state = state,
                        utf8Bytes = utf8Bytes,
                        editedSinceOpen = editedSinceOpen || state.requiresFreshApprovalAfterEdit,
                        onPublicQuestionChange = { updated ->
                            editedSinceOpen = true
                            onPublicQuestionChange(updated)
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("sanitize_diff_stacked"),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    LocalContextDiffPanel(
                        state = state,
                        showOriginal = showOriginal,
                        onToggleOriginal = { showOriginal = it },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutboundPayloadPanel(
                        state = state,
                        utf8Bytes = utf8Bytes,
                        editedSinceOpen = editedSinceOpen || state.requiresFreshApprovalAfterEdit,
                        onPublicQuestionChange = { updated ->
                            editedSinceOpen = true
                            onPublicQuestionChange(updated)
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }

            Spacer(modifier = Modifier.height(2.dp))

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
                    enabled = canApprove,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = trust.approvedCloudSky,
                        contentColor = trust.canvasBackground,
                    ),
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

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LocalContextDiffPanel(
    state: SanitizeConsentUiState,
    showOriginal: Boolean,
    onToggleOriginal: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.medium,
        color = trust.surfaceContainer,
        border = BorderStroke(1.dp, trust.vaultBorder),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "Private Local Context (Never Sent)",
                style = MaterialTheme.typography.titleMedium,
                color = trust.vaultIndigo,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Reveal local original",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.primaryInk,
                    modifier = Modifier.weight(1f),
                )
                Switch(
                    checked = showOriginal,
                    onCheckedChange = onToggleOriginal,
                    modifier = Modifier.testTag("sanitize_compare_toggle"),
                )
            }

            if (showOriginal) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.deviceOnlyContainer,
                    border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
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
            } else {
                Text(
                    text = "Collapsed by default to prevent shoulder-surfing. Toggle to compare.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.mutedMetadata,
                )
            }

            if (state.redactions.isNotEmpty()) {
                Text(
                    text = "Stripped Redaction Placeholders",
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.mutedMetadata,
                )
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
        }
    }
}

@Composable
private fun OutboundPayloadPanel(
    state: SanitizeConsentUiState,
    utf8Bytes: Int,
    editedSinceOpen: Boolean,
    onPublicQuestionChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    val overByteLimit = utf8Bytes > MAX_PUBLIC_QUESTION_UTF8_BYTES
    val errorText = state.validationError
        ?: state.blockedReason
        ?: if (overByteLimit) "Payload exceeds $MAX_PUBLIC_QUESTION_UTF8_BYTES B UTF-8 cap." else null

    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.medium,
        color = trust.surfaceContainer,
        border = BorderStroke(1.dp, trust.approvedCloudBorder),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "Exact Outbound Cloud Payload",
                style = MaterialTheme.typography.titleMedium,
                color = trust.approvedCloudSky,
            )

            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.approvedCloudContainer,
                border = BorderStroke(1.dp, trust.approvedCloudBorder),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = "Model: ${state.targetModelLabel} · ${state.attachmentCount} raw attachments",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.approvedCloudSky,
                    )
                    Text(
                        text = state.historyPostureLabel,
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                    )
                }
            }

            OutlinedTextField(
                value = state.sanitizedDraft,
                onValueChange = onPublicQuestionChange,
                label = { Text("Exact Outbound Cloud Question") },
                shape = MaterialTheme.shapes.small,
                minLines = 3,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("public_question_input"),
                isError = !state.isPublicQuestionValid || errorText != null,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (editedSinceOpen) {
                    Text(
                        text = "Edited — fresh Approve & Send confirmation required",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.deviceOnlyAmber,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(modifier = Modifier.weight(1f))
                }
                Text(
                    text = "$utf8Bytes / $MAX_PUBLIC_QUESTION_UTF8_BYTES B",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (overByteLimit) trust.blockedCrimson else trust.mutedMetadata,
                    modifier = Modifier.testTag("sanitize_utf8_byte_counter"),
                )
            }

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
        }
    }
}
