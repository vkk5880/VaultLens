package com.vaultlens.core.ui.consent

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons

private const val MAX_PUBLIC_QUESTION_UTF8_BYTES = 2048
private val REDACTION_BRACKET_REGEX = Regex("""\[REDACTED[^\]]*]|\[PII/Secrets]""")

@Immutable
data class RedactionTokenUi(
    val placeholder: String,
    val category: String,
    val replacementPreview: String,
    val exactOriginalText: String = "",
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
    val targetModelLabel: String = "gemini-3-flash-preview",
    val attachmentCount: Int = 0,
    val historyPostureLabel: String = "Single-turn public query · Tools disabled",
    val requiresFreshApprovalAfterEdit: Boolean = false,
    val attachedImageLabel: String? = null,
    val allowStripAttachment: Boolean = false,
    val redactionOriginalValues: Map<String, String> = emptyMap(),
)

private fun buildHighlightedOriginalText(
    original: String,
    redactions: List<RedactionTokenUi>,
    redactionOriginalValues: Map<String, String>,
    highlightBg: Color,
    highlightFg: Color,
): AnnotatedString = buildAnnotatedString {
    append(original)
    val sensitiveLiterals = redactions
        .mapNotNull { token ->
            token.exactOriginalText.takeIf { it.isNotBlank() }
                ?: redactionOriginalValues[token.placeholder]?.takeIf { it.isNotBlank() }
                ?: token.replacementPreview.takeIf { it.isNotBlank() }
        }
        .plus(redactionOriginalValues.values.filter { it.isNotBlank() })
        .filter { it.isNotBlank() && original.contains(it) }
        .distinct()
    sensitiveLiterals.forEach { token ->
        var searchFrom = 0
        while (searchFrom < original.length) {
            val found = original.indexOf(token, startIndex = searchFrom)
            if (found < 0) break
            addStyle(
                style = SpanStyle(
                    background = highlightBg,
                    color = highlightFg,
                    fontWeight = FontWeight.SemiBold,
                    textDecoration = TextDecoration.LineThrough,
                ),
                start = found,
                end = found + token.length,
            )
            searchFrom = found + token.length
        }
    }
}

private fun rememberOutboundPlaceholderHighlight(
    redactions: List<RedactionTokenUi>,
    highlightBg: Color,
    highlightFg: Color,
): VisualTransformation = VisualTransformation { raw ->
    val content = raw.text
    val styled = buildAnnotatedString {
        append(content)
        val style = SpanStyle(
            background = highlightBg,
            color = highlightFg,
            fontWeight = FontWeight.SemiBold,
        )
        REDACTION_BRACKET_REGEX.findAll(content).forEach { match ->
            addStyle(style, match.range.first, match.range.last + 1)
        }
        redactions
            .map { it.placeholder }
            .filter { it.isNotBlank() && content.contains(it) }
            .distinct()
            .forEach { placeholder ->
                var from = 0
                while (from < content.length) {
                    val idx = content.indexOf(placeholder, startIndex = from)
                    if (idx < 0) break
                    addStyle(style, idx, idx + placeholder.length)
                    from = idx + placeholder.length
                }
            }
    }
    TransformedText(styled, OffsetMapping.Identity)
}

/**
 * Adaptive exact-review consent surface (`<600.dp` stacked modal; `>=600.dp` side-by-side 2-column diff)
 * gating reviewed Sanitize & Cloud dispatches with highlighted redaction placeholders vs stripped original tokens.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SanitizeConsentSheet(
    state: SanitizeConsentUiState,
    onPublicQuestionChange: (String) -> Unit,
    onApproveAndSend: () -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    windowWidthDpOverride: Int? = null,
    onStripAttachment: (() -> Unit)? = null,
) {
    if (!state.isOpen) return

    val trust = LocalTrustColors.current
    val effectiveWidthDp = windowWidthDpOverride ?: LocalConfiguration.current.screenWidthDp
    val isSideBySide = effectiveWidthDp >= 600
    var showOriginal by remember { mutableStateOf(false) }
    var editedSinceOpen by remember(state.isOpen) { mutableStateOf(false) }
    val scrollState = rememberScrollState()

    val utf8Bytes = state.sanitizedDraft.toByteArray(Charsets.UTF_8).size
    val withinByteCap = utf8Bytes <= MAX_PUBLIC_QUESTION_UTF8_BYTES
    val canApprove = state.isPublicQuestionValid &&
        state.canConfirmApprove &&
        state.validationError == null &&
        withinByteCap
    val hasValidationIssue = !state.isPublicQuestionValid ||
        state.validationError != null ||
        state.blockedReason != null ||
        !withinByteCap

    LaunchedEffect(hasValidationIssue) {
        if (hasValidationIssue) {
            scrollState.scrollTo(scrollState.maxValue)
        }
    }

    val directionHint = if (isSideBySide) "on the right" else "below"

    Column(
        modifier = modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .imePadding()
            .background(trust.surfaceContainerHigh)
            .testTag("sanitize_consent_sheet"),
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(scrollState)
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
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
                        text = "Only the reviewed public payload $directionHint is sent to Gemini. Private context stays on this device.",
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
                        onStripAttachment = onStripAttachment,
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
                        onStripAttachment = onStripAttachment,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }

        HorizontalDivider(color = trust.outlineStrong)

        Surface(
            color = trust.surfaceContainerHigh,
            modifier = Modifier.fillMaxWidth(),
        ) {
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = onCancel,
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("cancel_sanitize_btn"),
                ) {
                    Text(
                        text = "Cancel",
                        maxLines = 1,
                        softWrap = false,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Button(
                    onClick = onApproveAndSend,
                    enabled = canApprove,
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = trust.approvedCloudSky,
                        contentColor = trust.canvasBackground,
                    ),
                    modifier = Modifier
                        .weight(1f)
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("approve_sanitize_send_btn"),
                ) {
                    Icon(
                        imageVector = VaultIcons.Sparkle,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                    )
                    Text(
                        text = "Approve & Send to Gemini",
                        maxLines = 1,
                        softWrap = false,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(start = 6.dp),
                    )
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
                    modifier = Modifier
                        .semantics { contentDescription = "Reveal local original" }
                        .testTag("sanitize_compare_toggle"),
                )
            }

            if (showOriginal) {
                val highlightedOriginal = remember(
                    state.originalQuestion,
                    state.redactions,
                    state.redactionOriginalValues,
                    trust.blockedContainer,
                    trust.blockedCrimson,
                ) {
                    buildHighlightedOriginalText(
                        original = state.originalQuestion,
                        redactions = state.redactions,
                        redactionOriginalValues = state.redactionOriginalValues,
                        highlightBg = trust.blockedContainer,
                        highlightFg = trust.blockedCrimson,
                    )
                }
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
                            text = "Local Original (Stripped spans highlighted)",
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.deviceOnlyAmber,
                        )
                        Text(
                            text = highlightedOriginal,
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.primaryInk,
                            modifier = Modifier.testTag("sanitize_original_highlighted_text"),
                        )
                    }
                }
            } else {
                Text(
                    text = "Collapsed by default to prevent shoulder-surfing. Toggle to compare stripped tokens.",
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
                            label = { Text("${token.category} → ${token.placeholder}") },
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
    onStripAttachment: (() -> Unit)? = null,
) {
    val trust = LocalTrustColors.current
    val overByteLimit = utf8Bytes > MAX_PUBLIC_QUESTION_UTF8_BYTES
    val errorText = state.validationError
        ?: state.blockedReason
        ?: if (overByteLimit) "Payload exceeds $MAX_PUBLIC_QUESTION_UTF8_BYTES B UTF-8 cap." else null

    val placeholderTransformation = remember(
        state.redactions,
        trust.approvedCloudContainer,
        trust.approvedCloudSky,
    ) {
        rememberOutboundPlaceholderHighlight(
            redactions = state.redactions,
            highlightBg = trust.approvedCloudContainer,
            highlightFg = trust.approvedCloudSky,
        )
    }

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
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Exact Outbound Cloud Payload",
                    style = MaterialTheme.typography.titleMedium,
                    color = trust.approvedCloudSky,
                    modifier = Modifier.weight(1f),
                )
                if (state.redactions.isNotEmpty()) {
                    Surface(
                        shape = MaterialTheme.shapes.extraSmall,
                        color = trust.onDeviceContainer,
                        border = BorderStroke(1.dp, trust.onDeviceBorder),
                        modifier = Modifier.testTag("sanitize_redaction_summary_badge"),
                    ) {
                        val count = state.redactions.size
                        Text(
                            text = "$count redacted",
                            style = MaterialTheme.typography.labelSmall,
                            color = trust.onDeviceTeal,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }
            }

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
                    state.attachedImageLabel?.takeIf { it.isNotBlank() }?.let { photoLabel ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "Photo: $photoLabel",
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.deviceOnlyAmber,
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("sanitize_attached_image_label"),
                            )
                            if (onStripAttachment != null) {
                                AssistChip(
                                    onClick = onStripAttachment,
                                    label = { Text("Strip photo") },
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("sanitize_strip_attachment_btn"),
                                )
                            }
                        }
                    }
                }
            }

            OutlinedTextField(
                value = state.sanitizedDraft,
                onValueChange = onPublicQuestionChange,
                label = { Text("Exact Outbound Cloud Question") },
                visualTransformation = placeholderTransformation,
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
                        text = "Edited — tap Approve & Send to Gemini to confirm",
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
