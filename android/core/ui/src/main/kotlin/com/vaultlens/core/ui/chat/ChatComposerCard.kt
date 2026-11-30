package com.vaultlens.core.ui.chat

import android.graphics.BitmapFactory
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.LocalVaultMotion
import com.vaultlens.core.ui.theme.VaultIcons

@Immutable
data class PendingAttachmentChipUi(
    val attachmentId: String,
    val displayName: String,
    val sizeLabel: String,
    val tierLabel: String,
    val isImage: Boolean = false,
    val thumbnailBytes: ByteArray? = null,
    val detailHint: String? = null,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is PendingAttachmentChipUi) return false
        return attachmentId == other.attachmentId &&
            displayName == other.displayName &&
            sizeLabel == other.sizeLabel &&
            tierLabel == other.tierLabel &&
            isImage == other.isImage &&
            (thumbnailBytes contentEquals other.thumbnailBytes) &&
            detailHint == other.detailHint
    }

    override fun hashCode(): Int {
        var result = attachmentId.hashCode()
        result = 31 * result + displayName.hashCode()
        result = 31 * result + sizeLabel.hashCode()
        result = 31 * result + tierLabel.hashCode()
        result = 31 * result + isImage.hashCode()
        result = 31 * result + (thumbnailBytes?.contentHashCode() ?: 0)
        result = 31 * result + (detailHint?.hashCode() ?: 0)
        return result
    }
}

@Immutable
data class ScopedContextChipUi(
    val scopeId: String,
    val label: String,
)

/**
 * Two-row IME-choreographed chat composer card with conditional attachment/scoped-context chips,
 * near-cap character budget counter, and an accessible 5-Mode Route ModalBottomSheet.
 */
@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
fun ChatComposerCard(
    draftText: String,
    isDeviceOnly: Boolean,
    isVaultUnlocked: Boolean,
    isGenerating: Boolean,
    selectedModeId: String,
    composerModes: List<ComposerModeOptionUi>,
    onDraftChange: (String) -> Unit,
    onSelectMode: (String) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onPickPhoto: () -> Unit,
    onPickDocument: () -> Unit,
    modifier: Modifier = Modifier,
    pendingAttachments: List<PendingAttachmentChipUi> = emptyList(),
    scopedContext: ScopedContextChipUi? = null,
    speechGateEnabled: Boolean = false,
    speechDisabledReason: String = "Voice dictation unavailable on this device",
    onRemoveAttachment: (String) -> Unit = {},
    onRemoveScopedContext: () -> Unit = {},
    onStartDictation: () -> Unit = {},
    isDictating: Boolean = false,
    onStopDictation: () -> Unit = {},
    dictationStatusLabel: String = "Listening on-device — tap mic to stop",
    sendDisabledReason: String? = null,
    selectedCloudModelId: String? = null,
    cloudModelChoices: List<CloudModelChoiceUi> = emptyList(),
    onSelectCloudModel: (String?) -> Unit = {},
    nanoReady: Boolean = true,
    scanBeforeCloudSend: Boolean = false,
    onToggleAttachmentScanMode: (Boolean) -> Unit = {},
    onTakeCameraPhoto: (() -> Unit)? = null,
    isLiveVoiceEnabled: Boolean = false,
    isLiveVoiceActive: Boolean = false,
    onToggleLiveVoiceSession: () -> Unit = {},
    localAiProtectedAccessEnabled: Boolean = false,
    localAiProtectedExpiresLabel: String? = null,
    onToggleProtectedLocalAi: () -> Unit = {},
    thinkingMode: String = "AUTO",
    onSelectThinkingMode: (String) -> Unit = {},
) {
    val trust = LocalTrustColors.current
    val motion = LocalVaultMotion.current
    val haptics = LocalHapticFeedback.current
    var isFocused by remember { mutableStateOf(false) }
    var showModeSheet by remember { mutableStateOf(false) }
    var showSpeechNotice by remember { mutableStateOf(false) }

    val selectedMode = composerModes.firstOrNull { it.id == selectedModeId }
        ?: composerModes.firstOrNull()
        ?: ComposerModeOptionUi("AUTO", "Auto", isCloudCapable = false, isLocked = false, lockReason = null)

    val canSend = draftText.isNotBlank() || pendingAttachments.isNotEmpty() || scopedContext != null
    val effectiveCanSend = canSend && sendDisabledReason == null
    val micActive = speechGateEnabled && isDictating

    val borderColor by animateColorAsState(
        targetValue = if (isFocused) trust.outlineStrong else trust.outlineSubtle,
        animationSpec = motion.statusSpec(),
        label = "composerBorder",
    )

    val isDirectCloudAuto = selectedMode.id == "AUTO" && !nanoReady && !isDeviceOnly && !isVaultUnlocked
    val ctaContainer by animateColorAsState(
        targetValue = when {
            isGenerating -> trust.blockedCrimson
            !effectiveCanSend -> trust.surfaceContainerHighest
            (selectedMode.isCloudCapable || isDirectCloudAuto) && !isDeviceOnly && !isVaultUnlocked -> trust.approvedCloudSky
            else -> trust.onDeviceTeal
        },
        animationSpec = motion.statusSpec(),
        label = "composerCtaColor",
    )

    if (showModeSheet) {
        RouteModeBottomSheet(
            modes = composerModes,
            selectedModeId = selectedModeId,
            isDeviceOnly = isDeviceOnly,
            isVaultUnlocked = isVaultUnlocked,
            onSelectMode = { modeId ->
                if (modeId in setOf("ONLY_DEVICE", "ON_DEVICE", "PREFER_DEVICE") && !nanoReady) {
                    return@RouteModeBottomSheet
                }
                val option = composerModes.firstOrNull { it.id == modeId }
                val lockedByState = (isDeviceOnly || isVaultUnlocked) &&
                    (option?.isCloudCapable == true || modeId in setOf("PREFER_CLOUD", "CLOUD_ONLY", "SANITIZE_CLOUD"))
                val isLocked = option?.isLocked == true || lockedByState
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onSelectMode(modeId)
                val expandsCloudModels = (
                    modeId in setOf("PREFER_CLOUD", "CLOUD_ONLY") ||
                        (modeId == "AUTO" && !nanoReady)
                    ) &&
                    !isDeviceOnly &&
                    !isVaultUnlocked
                if (!isLocked && !expandsCloudModels) {
                    showModeSheet = false
                }
            },
            onDismiss = { showModeSheet = false },
            selectedCloudModelId = selectedCloudModelId,
            cloudModelChoices = cloudModelChoices,
            onSelectCloudModel = { modelId ->
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onSelectCloudModel(modelId)
            },
            nanoReady = nanoReady,
        )
    }

    Surface(
        shape = MaterialTheme.shapes.large,
        color = trust.surfaceContainerHigh,
        border = BorderStroke(1.dp, borderColor),
        modifier = modifier
            .fillMaxWidth()
            .testTag("chat_composer_card"),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (pendingAttachments.isNotEmpty() || scopedContext != null) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    pendingAttachments.forEach { att ->
                        val thumbBitmap = remember(att.thumbnailBytes) {
                            att.thumbnailBytes?.takeIf { it.isNotEmpty() }?.let { bytes ->
                                runCatching {
                                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
                                }.getOrNull()
                            }
                        }
                        val detailSuffix = att.detailHint?.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
                        InputChip(
                            selected = false,
                            onClick = { onRemoveAttachment(att.attachmentId) },
                            label = {
                                Text(
                                    text = "${att.displayName} · ${att.sizeLabel}$detailSuffix · ${att.tierLabel}",
                                    style = MaterialTheme.typography.labelMedium,
                                )
                            },
                            leadingIcon = {
                                if (thumbBitmap != null) {
                                    Image(
                                        bitmap = thumbBitmap,
                                        contentDescription = att.displayName,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier
                                            .size(36.dp)
                                            .clip(RoundedCornerShape(8.dp))
                                            .testTag("attachment_thumb_${att.attachmentId}"),
                                    )
                                } else {
                                    Icon(
                                        imageVector = if (att.isImage) ComposerIcons.Photo else VaultIcons.Document,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            },
                            trailingIcon = {
                                IconButton(
                                    onClick = { onRemoveAttachment(att.attachmentId) },
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("remove_attachment_${att.attachmentId}"),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.Close,
                                        contentDescription = "Remove ${att.displayName}",
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            },
                            modifier = Modifier.sizeIn(minHeight = 48.dp),
                        )
                    }

                    scopedContext?.let { scoped ->
                        val chipText = if (scoped.label.startsWith("Scoped:")) {
                            scoped.label
                        } else {
                            "Scoped: ${scoped.label}"
                        }
                        InputChip(
                            selected = true,
                            onClick = onRemoveScopedContext,
                            label = {
                                Text(
                                    text = chipText,
                                    style = MaterialTheme.typography.labelMedium,
                                )
                            },
                            leadingIcon = {
                                Icon(
                                    imageVector = VaultIcons.Dataset,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                            },
                            trailingIcon = {
                                IconButton(
                                    onClick = onRemoveScopedContext,
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("remove_scoped_context"),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.Close,
                                        contentDescription = "Clear scoped context",
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            },
                            modifier = Modifier.sizeIn(minHeight = 48.dp),
                        )
                    }

                    if (!isDeviceOnly && !isVaultUnlocked) {
                        Surface(
                            onClick = {
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                onToggleAttachmentScanMode(!scanBeforeCloudSend)
                            },
                            shape = CircleShape,
                            color = if (scanBeforeCloudSend) trust.onDeviceContainer else trust.approvedCloudContainer,
                            border = BorderStroke(
                                1.dp,
                                if (scanBeforeCloudSend) trust.onDeviceBorder else trust.approvedCloudBorder,
                            ),
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("composer_doc_scan_mode_chip"),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(
                                    imageVector = if (scanBeforeCloudSend) VaultIcons.Shield else VaultIcons.Cloud,
                                    contentDescription = null,
                                    tint = if (scanBeforeCloudSend) trust.onDeviceTeal else trust.approvedCloudSky,
                                    modifier = Modifier.size(16.dp),
                                )
                                Text(
                                    text = if (scanBeforeCloudSend) "Scan & Redact PII" else "Direct Send (No Scan)",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (scanBeforeCloudSend) trust.onDeviceTeal else trust.approvedCloudSky,
                                )
                            }
                        }
                    }
                }
            }

            // Protected Docs (Local AI) toggle & Cloud Thinking Mode chip row
            val isCloudModeActive = !isDeviceOnly && !isVaultUnlocked && (selectedMode.isCloudCapable || isDirectCloudAuto)
            val normalizedThinking = thinkingMode.trim().uppercase()
            val thinkingDisplayLabel = when (normalizedThinking) {
                "FAST" -> "Fast"
                "DEEP" -> "Deep"
                else -> "Auto"
            }
            val nextThinkingMode = when (normalizedThinking) {
                "AUTO" -> "FAST"
                "FAST" -> "DEEP"
                else -> "AUTO"
            }
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val protectedLabel = if (localAiProtectedAccessEnabled) {
                    val expiresSuffix = localAiProtectedExpiresLabel
                        ?.takeIf { it.isNotBlank() }
                        ?.let { " · $it" }
                        .orEmpty()
                    "Local AI: Full Protected Access$expiresSuffix"
                } else {
                    "Allow Protected Docs (Local AI)"
                }
                Surface(
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        onToggleProtectedLocalAi()
                    },
                    shape = CircleShape,
                    color = if (localAiProtectedAccessEnabled) trust.onDeviceContainer else trust.surfaceContainer,
                    border = BorderStroke(
                        1.dp,
                        if (localAiProtectedAccessEnabled) trust.onDeviceBorder else trust.outlineSubtle,
                    ),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 36.dp)
                        .testTag("toggle_protected_local_ai_chip"),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            imageVector = if (localAiProtectedAccessEnabled) VaultIcons.Shield else VaultIcons.VaultLocked,
                            contentDescription = null,
                            tint = if (localAiProtectedAccessEnabled) trust.onDeviceTeal else trust.mutedMetadata,
                            modifier = Modifier.size(15.dp),
                        )
                        Text(
                            text = protectedLabel,
                            style = MaterialTheme.typography.labelMedium,
                            color = if (localAiProtectedAccessEnabled) trust.onDeviceTeal else trust.primaryInk,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                if (isCloudModeActive) {
                    Surface(
                        onClick = {
                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            onSelectThinkingMode(nextThinkingMode)
                        },
                        shape = CircleShape,
                        color = trust.approvedCloudContainer,
                        border = BorderStroke(1.dp, trust.approvedCloudBorder),
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 36.dp)
                            .testTag("composer_thinking_mode_chip"),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Icon(
                                imageVector = VaultIcons.Sparkle,
                                contentDescription = null,
                                tint = trust.approvedCloudSky,
                                modifier = Modifier.size(14.dp),
                            )
                            Text(
                                text = "Thinking: $thinkingDisplayLabel",
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.approvedCloudSky,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }

            // Row 1: Auto-growing prompt input + near-cap counter
            Column(modifier = Modifier.fillMaxWidth()) {
                TextField(
                    value = draftText,
                    onValueChange = onDraftChange,
                    placeholder = {
                        Text(
                            text = when {
                                scopedContext != null && pendingAttachments.isEmpty() -> "Ask about selection or press send..."
                                pendingAttachments.isNotEmpty() || scopedContext != null -> "Ask about attachment or press send..."
                                isDeviceOnly -> "Ask VaultLens privately..."
                                else -> "Ask VaultLens..."
                            },
                            color = trust.mutedMetadata,
                        )
                    },
                    minLines = 1,
                    maxLines = 6,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(
                        onSend = {
                            if (effectiveCanSend && !isGenerating) {
                                onSend()
                            }
                        }
                    ),
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Color.Transparent,
                        unfocusedContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent,
                        focusedTextColor = trust.primaryInk,
                        unfocusedTextColor = trust.primaryInk,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged { isFocused = it.isFocused }
                        .testTag("chat_composer_input"),
                )

                if (draftText.length >= 3500) {
                    Text(
                        text = "${draftText.length} / 4000",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (draftText.length >= 4000) trust.blockedCrimson else trust.deviceOnlyAmber,
                        modifier = Modifier
                            .align(Alignment.End)
                            .padding(end = 4.dp)
                            .testTag("composer_char_counter"),
                    )
                }
            }

            if (micActive) {
                Surface(
                    shape = CircleShape,
                    color = trust.onDeviceContainer,
                    border = BorderStroke(1.dp, trust.onDeviceBorder),
                    modifier = Modifier.testTag("composer_dictating_indicator"),
                ) {
                    Text(
                        text = dictationStatusLabel,
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.onDeviceTeal,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                }
            }

            if (sendDisabledReason != null && !isGenerating) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.deviceOnlyContainer,
                    border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics(mergeDescendants = true) {}
                        .testTag("composer_send_disabled_reason"),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = VaultIcons.Info,
                            contentDescription = null,
                            tint = trust.deviceOnlyAmber,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = sendDisabledReason,
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.primaryInk,
                        )
                    }
                }
            }

            // Row 2: Route Mode Pill + Tool Icons + Morphing Send/Stop CTA (FlowRow prevents 2.0x fontScale clipping)
            val isGreenPrivacyPill = !isDirectCloudAuto &&
                (isDeviceOnly || !selectedMode.isCloudCapable || selectedMode.id == "SANITIZE_CLOUD")
            val modePillIcon = when {
                isDirectCloudAuto -> VaultIcons.Cloud
                isDeviceOnly || !selectedMode.isCloudCapable -> VaultIcons.Shield
                selectedMode.id == "SANITIZE_CLOUD" -> VaultIcons.Sparkle
                else -> VaultIcons.Cloud
            }
            val modePillIconTint = if (isGreenPrivacyPill) trust.onDeviceTeal else trust.approvedCloudSky
            val showLiveVoiceButton = isLiveVoiceEnabled && !isDeviceOnly && !isVaultUnlocked

            val fontScale = LocalDensity.current.fontScale

            @Composable
            fun ModePillButton(useSingleLine: Boolean, pillModifier: Modifier = Modifier) {
                Surface(
                    onClick = { showModeSheet = true },
                    shape = CircleShape,
                    color = if (isGreenPrivacyPill) trust.onDeviceContainer else trust.approvedCloudContainer,
                    border = BorderStroke(1.dp, if (isGreenPrivacyPill) trust.onDeviceBorder else trust.approvedCloudBorder),
                    modifier = pillModifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("composer_mode_pill"),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Icon(
                            imageVector = modePillIcon,
                            contentDescription = null,
                            tint = modePillIconTint,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = selectedMode.label,
                            style = MaterialTheme.typography.labelLarge,
                            color = trust.primaryInk,
                            maxLines = if (useSingleLine) 1 else 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            @Composable
            fun ToolAndSendButtons() {
                if (onTakeCameraPhoto != null) {
                    IconButton(
                        onClick = onTakeCameraPhoto,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("composer_camera_btn"),
                    ) {
                        Icon(
                            imageVector = ComposerIcons.Camera,
                            contentDescription = "Take photo",
                            tint = trust.primaryInk,
                        )
                    }
                }

                IconButton(
                    onClick = onPickPhoto,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("composer_attach_photo_btn"),
                ) {
                    Icon(
                        imageVector = ComposerIcons.Photo,
                        contentDescription = "Attach photo",
                        tint = trust.primaryInk,
                    )
                }

                IconButton(
                    onClick = onPickDocument,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("composer_attach_doc_btn"),
                ) {
                    Icon(
                        imageVector = VaultIcons.Document,
                        contentDescription = "Attach document",
                        tint = trust.primaryInk,
                    )
                }

                Box(
                    modifier = if (!speechGateEnabled) {
                        Modifier.clickable(
                            role = Role.Button,
                            onClickLabel = "Show voice dictation availability reason",
                        ) {
                            showSpeechNotice = !showSpeechNotice
                        }
                    } else {
                        Modifier
                    },
                ) {
                    IconButton(
                        onClick = {
                            if (speechGateEnabled) {
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                if (isDictating) onStopDictation() else onStartDictation()
                            } else {
                                showSpeechNotice = !showSpeechNotice
                            }
                        },
                        enabled = speechGateEnabled,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .then(
                                if (micActive) {
                                    Modifier.background(trust.onDeviceContainer, CircleShape)
                                } else {
                                    Modifier
                                }
                            )
                            .semantics {
                                contentDescription = when {
                                    micActive -> "Stop voice dictation"
                                    speechGateEnabled -> "Start voice dictation"
                                    else -> "Voice dictation unavailable: $speechDisabledReason"
                                }
                            }
                            .testTag("composer_mic_btn"),
                    ) {
                        Icon(
                            imageVector = ComposerIcons.Mic,
                            contentDescription = null,
                            tint = when {
                                micActive -> trust.onDeviceTeal
                                speechGateEnabled -> trust.primaryInk
                                else -> trust.mutedMetadata.copy(alpha = 0.5f)
                            },
                        )
                    }
                }

                if (showLiveVoiceButton) {
                    IconButton(
                        onClick = {
                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            onToggleLiveVoiceSession()
                        },
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .then(
                                if (isLiveVoiceActive) {
                                    Modifier.background(trust.approvedCloudContainer, CircleShape)
                                } else {
                                    Modifier
                                }
                            )
                            .testTag("composer_live_voice_btn"),
                    ) {
                        Icon(
                            imageVector = ComposerIcons.LiveWaveform,
                            contentDescription = if (isLiveVoiceActive) "Stop Live Voice" else "Start Live Voice",
                            tint = if (isLiveVoiceActive) trust.approvedCloudSky else trust.primaryInk,
                        )
                    }
                }
            }

            @Composable
            fun SendOrStopButton() {
                Surface(
                    onClick = {
                        if (isGenerating) {
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            onStop()
                        } else if (effectiveCanSend) {
                            onSend()
                        }
                    },
                    enabled = isGenerating || effectiveCanSend,
                    shape = CircleShape,
                    color = ctaContainer,
                    modifier = Modifier
                        .size(48.dp)
                        .testTag(if (isGenerating) "stop_generation_btn" else "send_generation_btn"),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = if (isGenerating) ComposerIcons.Stop else ComposerIcons.Send,
                            contentDescription = if (isGenerating) "Stop generation" else "Send prompt",
                            tint = if (isGenerating || effectiveCanSend) trust.canvasBackground else trust.mutedMetadata,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }

            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val hasExtraTools = onTakeCameraPhoto != null || showLiveVoiceButton
                val useSingleRow = fontScale <= 1.35f && (!hasExtraTools || maxWidth >= 352.dp)
                if (useSingleRow) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(if (hasExtraTools) 0.dp else 2.dp),
                    ) {
                        ModePillButton(useSingleLine = true, pillModifier = Modifier.weight(1f, fill = false))
                        Spacer(modifier = Modifier.weight(0.01f))
                        ToolAndSendButtons()
                        SendOrStopButton()
                    }
                } else {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            ModePillButton(useSingleLine = false)
                            ToolAndSendButtons()
                        }
                        SendOrStopButton()
                    }
                }
            }

            if (showSpeechNotice && !speechGateEnabled) {
                Text(
                    text = speechDisabledReason,
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.mutedMetadata,
                    modifier = Modifier.testTag("composer_speech_disabled_notice"),
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RouteModeBottomSheet(
    modes: List<ComposerModeOptionUi>,
    selectedModeId: String,
    isDeviceOnly: Boolean,
    isVaultUnlocked: Boolean,
    onSelectMode: (String) -> Unit,
    onDismiss: () -> Unit,
    selectedCloudModelId: String? = null,
    cloudModelChoices: List<CloudModelChoiceUi> = emptyList(),
    onSelectCloudModel: (String?) -> Unit = {},
    nanoReady: Boolean = true,
) {
    val trust = LocalTrustColors.current
    val fallbackLockReason = when {
        isDeviceOnly -> "Locked while Device Only shield is active."
        isVaultUnlocked -> "Cloud modes are disabled while Vault is unlocked."
        else -> null
    }
    val localDeviceMode = if (selectedModeId == "PREFER_DEVICE") {
        ComposerModeOptionUi("PREFER_DEVICE", "Prefer Device", false, false, null)
    } else {
        ComposerModeOptionUi("ONLY_DEVICE", "On-Device Only", false, false, null)
    }
    val baseModes = if (modes.isNotEmpty()) {
        modes
    } else {
        listOf(
            ComposerModeOptionUi("AUTO", "Auto", false, false, null),
            localDeviceMode,
            ComposerModeOptionUi("PREFER_CLOUD", "Prefer Cloud", true, fallbackLockReason != null, fallbackLockReason),
            ComposerModeOptionUi("CLOUD_ONLY", "Cloud Only", true, fallbackLockReason != null, fallbackLockReason),
        )
    }
    val resolvedModes = if (isDeviceOnly) {
        baseModes.filterNot { it.isCloudCapable }
    } else {
        baseModes
    }
    val showCloudModelSelector = (
        selectedModeId in setOf("PREFER_CLOUD", "CLOUD_ONLY") ||
            (selectedModeId == "AUTO" && !nanoReady)
        ) &&
        !isDeviceOnly &&
        !isVaultUnlocked
    val effectiveCloudChoices = remember(cloudModelChoices) {
        cloudModelChoices.ifEmpty {
            listOf(
                CloudModelChoiceUi(
                    modelId = null,
                    label = "Auto Default (Remote Config)",
                    subtitle = "Managed default via Firebase Remote Config",
                    family = "Primary",
                ),
                CloudModelChoiceUi(
                    modelId = "gemini-3-flash-preview",
                    label = "Gemini 3 Flash",
                    subtitle = "Fast multimodal cloud reasoning",
                    family = "Primary",
                ),
                CloudModelChoiceUi(
                    modelId = "gemini-3.1-pro-preview",
                    label = "Gemini 3.1 Pro",
                    subtitle = "Deepest analytical & coding reasoning",
                    family = "Primary",
                ),
                CloudModelChoiceUi(
                    modelId = "gemini-3.1-flash-lite-preview",
                    label = "Gemini 3.1 Flash-Lite",
                    subtitle = "Ultra-low-latency lightweight tasks",
                    family = "Primary",
                ),
                CloudModelChoiceUi(
                    modelId = "gemini-4-hydrogen",
                    label = "Gemini 4 Hydrogen (Fast)",
                    subtitle = "Next-gen low-latency cloud reasoning",
                    family = "Gemini 4",
                ),
                CloudModelChoiceUi(
                    modelId = "gemini-4-neon",
                    label = "Gemini 4 Neon (Balanced)",
                    subtitle = "Next-gen balanced speed and multimodal depth",
                    family = "Gemini 4",
                ),
                CloudModelChoiceUi(
                    modelId = "gemini-4-carbon",
                    label = "Gemini 4 Carbon (Pro)",
                    subtitle = "Next-gen frontier analytical synthesis",
                    family = "Gemini 4",
                ),
            )
        }
    }

    @Composable
    fun CloudModelChoiceRow(choice: CloudModelChoiceUi) {
        val isModelSelected = choice.modelId == selectedCloudModelId
        val optionTag = "cloud_model_option_${choice.modelId ?: "default"}"
        Surface(
            shape = MaterialTheme.shapes.small,
            color = if (isModelSelected) trust.approvedCloudContainer else trust.surfaceContainer,
            border = BorderStroke(
                1.dp,
                if (isModelSelected) trust.approvedCloudBorder else trust.outlineSubtle,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .sizeIn(minHeight = 48.dp)
                .selectable(
                    selected = isModelSelected,
                    onClick = { onSelectCloudModel(choice.modelId) },
                    role = Role.RadioButton,
                )
                .testTag(optionTag),
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RadioButton(
                    selected = isModelSelected,
                    onClick = null,
                )
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    Text(
                        text = choice.label,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.primaryInk,
                    )
                    if (choice.subtitle.isNotBlank()) {
                        Text(
                            text = choice.subtitle,
                            style = MaterialTheme.typography.labelSmall,
                            color = trust.mutedMetadata,
                        )
                    }
                }
            }
        }
    }

    @Composable
    fun CloudModelsNestedSection() {
        val (primaryChoices, remainingChoices) = remember(effectiveCloudChoices) {
            val defaultChoice = effectiveCloudChoices.firstOrNull { it.modelId == null }
            val explicitPrimary = effectiveCloudChoices
                .filter { it.modelId != null && it.family.equals("Primary", ignoreCase = true) }
                .take(3)
            val topFour = buildList {
                if (defaultChoice != null) add(defaultChoice)
                addAll(explicitPrimary)
                if (size < 4) {
                    effectiveCloudChoices
                        .filter { candidate -> none { it.modelId == candidate.modelId && it.label == candidate.label } }
                        .take(4 - size)
                        .forEach { add(it) }
                }
            }
            val topKeys = topFour.map { it.modelId to it.label }.toSet()
            val extras = effectiveCloudChoices.filterNot { (it.modelId to it.label) in topKeys }
            topFour to extras
        }
        var showAllCloudModels by remember(remainingChoices) {
            mutableStateOf(remainingChoices.any { it.modelId == selectedCloudModelId })
        }

        Surface(
            shape = MaterialTheme.shapes.medium,
            color = trust.surfaceContainerHigh,
            border = BorderStroke(1.dp, trust.approvedCloudBorder),
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp)
                .testTag("route_mode_cloud_models_section"),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp)
                    .selectableGroup(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        imageVector = VaultIcons.Cloud,
                        contentDescription = null,
                        tint = trust.approvedCloudSky,
                        modifier = Modifier.size(16.dp),
                    )
                    Text(
                        text = "Cloud Model (Firebase AI Logic)",
                        style = MaterialTheme.typography.labelLarge,
                        color = trust.approvedCloudSky,
                    )
                }

                primaryChoices.forEach { choice ->
                    CloudModelChoiceRow(choice)
                }

                if (remainingChoices.isNotEmpty()) {
                    TextButton(
                        onClick = { showAllCloudModels = !showAllCloudModels },
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("route_sheet_expand_all_models_btn"),
                    ) {
                        Text(
                            text = if (showAllCloudModels) "Show fewer cloud models" else "Show all cloud models",
                            color = trust.approvedCloudSky,
                        )
                    }

                    if (showAllCloudModels) {
                        val groupedExtras = remember(remainingChoices) {
                            remainingChoices.groupBy { it.family.ifBlank { "Additional Cloud Models" } }
                        }
                        groupedExtras.forEach { (family, choicesInFamily) ->
                            Text(
                                text = family,
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.mutedMetadata,
                                modifier = Modifier.padding(top = 4.dp, start = 4.dp),
                            )
                            choicesInFamily.forEach { choice ->
                                CloudModelChoiceRow(choice)
                            }
                        }
                    }
                }
            }
        }
    }

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .selectableGroup()
                .padding(horizontal = 20.dp, vertical = 12.dp)
                .testTag("route_mode_sheet"),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Select Route Mode", style = MaterialTheme.typography.headlineSmall, color = trust.primaryInk)
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Close") }
            }

            if (isDeviceOnly) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.onDeviceContainer,
                    border = BorderStroke(1.dp, trust.onDeviceBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("route_mode_device_only_banner"),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = VaultIcons.Shield,
                            contentDescription = null,
                            tint = trust.onDeviceTeal,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = "Device Only active — cloud models hidden for privacy",
                            style = MaterialTheme.typography.labelLarge,
                            color = trust.onDeviceTeal,
                        )
                    }
                }
            }

            resolvedModes.forEach { mode ->
                val isSelected = mode.id == selectedModeId
                val isNanoDisabledDeviceOption = mode.id in setOf("ONLY_DEVICE", "ON_DEVICE", "PREFER_DEVICE") && !nanoReady
                val isOptionDisabled = isNanoDisabledDeviceOption
                val isDirectCloudAutoOption = mode.id == "AUTO" && !nanoReady && !isDeviceOnly
                val optionIcon = when {
                    isDirectCloudAutoOption -> VaultIcons.Cloud
                    !mode.isCloudCapable -> VaultIcons.Shield
                    mode.id == "SANITIZE_CLOUD" -> VaultIcons.Sparkle
                    else -> VaultIcons.Cloud
                }
                val optionIconTint = when {
                    isOptionDisabled -> trust.mutedMetadata
                    isDirectCloudAutoOption -> trust.approvedCloudSky
                    !mode.isCloudCapable || mode.id == "SANITIZE_CLOUD" -> trust.onDeviceTeal
                    else -> trust.approvedCloudSky
                }
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = if (isSelected) trust.onDeviceContainer else trust.surfaceContainer,
                    border = BorderStroke(1.dp, if (isSelected) trust.onDeviceBorder else trust.outlineSubtle),
                    modifier = Modifier
                        .fillMaxWidth()
                        .sizeIn(minHeight = 56.dp)
                        .alpha(if (isOptionDisabled) 0.48f else 1f)
                        .selectable(
                            selected = isSelected,
                            enabled = !isOptionDisabled,
                            onClick = { onSelectMode(mode.id) },
                            role = Role.RadioButton,
                        )
                        .testTag("mode_sheet_option_${mode.id}"),
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        RadioButton(
                            selected = isSelected,
                            onClick = null,
                            enabled = !isOptionDisabled,
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(
                                    imageVector = optionIcon,
                                    contentDescription = null,
                                    tint = optionIconTint,
                                    modifier = Modifier.size(16.dp),
                                )
                                Text(mode.label, style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                                if (mode.isLocked || isOptionDisabled) {
                                    Icon(
                                        imageVector = VaultIcons.VaultLocked,
                                        contentDescription = "Locked mode",
                                        tint = trust.deviceOnlyAmber,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            }
                            Text(
                                text = modePrivacyDescription(mode, nanoReady = nanoReady),
                                style = MaterialTheme.typography.bodyMedium,
                                color = trust.mutedMetadata,
                            )
                            val effectiveLockReason = when {
                                isNanoDisabledDeviceOption ->
                                    "Gemini Nano 4 not supported on this device — Auto sends directly to Cloud"
                                mode.isLocked -> mode.lockReason
                                else -> null
                            }
                            effectiveLockReason?.let { reason ->
                                Text(
                                    text = reason,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = trust.deviceOnlyAmber,
                                )
                            }
                        }
                    }
                }
                if (isSelected && showCloudModelSelector) {
                    CloudModelsNestedSection()
                }
            }
            if (showCloudModelSelector && resolvedModes.none { it.id == selectedModeId }) {
                CloudModelsNestedSection()
            }
            Spacer(modifier = Modifier.height(12.dp))
        }
    }
}

private fun modePrivacyDescription(
    mode: ComposerModeOptionUi,
    nanoReady: Boolean = true,
): String = when (mode.id) {
    "AUTO" -> if (nanoReady) {
        "Firebase AI Logic AUTO: prefers on-device Gemini Nano with cloud fallback; protected notes always ask before sanitized cloud sharing."
    } else {
        "Firebase AI Logic AUTO: Gemini Nano 4 unavailable on this device — routes directly to Gemini Cloud; protected notes always ask before sanitized cloud sharing."
    }
    "ONLY_DEVICE", "ON_DEVICE" -> "Firebase AI Logic ONLY_DEVICE: runs 100% locally on Gemini Nano with zero cloud egress."
    "PREFER_DEVICE" -> "Firebase AI Logic local-first: prefers on-device Gemini Nano; protected notes always ask before sanitized cloud sharing."
    "SANITIZE_CLOUD" -> "Strips sensitive identifiers on-device; protected notes always ask before sanitized cloud sharing."
    "PREFER_CLOUD" -> "Firebase AI Logic PREFER_CLOUD: uses Gemini Cloud with local fallback; protected notes always ask before sanitized cloud sharing."
    "CLOUD_ONLY" -> "Firebase AI Logic CLOUD_ONLY: routes directly to Gemini Cloud; protected notes always ask before sanitized cloud sharing."
    else -> if (mode.isCloudCapable) {
        "Firebase AI Logic cloud model; protected notes always ask before sanitized cloud sharing."
    } else {
        "Runs locally on-device within the active VaultLens privacy boundary."
    }
}

private object ComposerIcons {
    private val strokeInk = SolidColor(Color.Black)

    private inline fun vector(
        name: String,
        crossinline draw: androidx.compose.ui.graphics.vector.PathBuilder.() -> Unit,
    ): ImageVector = ImageVector.Builder(
        name = name,
        defaultWidth = 20.dp,
        defaultHeight = 20.dp,
        viewportWidth = 24f,
        viewportHeight = 24f,
    ).apply {
        path(
            fill = null,
            fillAlpha = 1f,
            stroke = strokeInk,
            strokeAlpha = 1f,
            strokeLineWidth = 1.9f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
            strokeLineMiter = 4f,
            pathFillType = PathFillType.NonZero,
            pathBuilder = draw,
        )
    }.build()

    val Camera: ImageVector by lazy {
        vector("ComposerCamera") {
            moveTo(3.5f, 8.5f)
            curveTo(3.5f, 7.7f, 4.2f, 7f, 5f, 7f)
            lineTo(8f, 7f)
            lineTo(9.6f, 4.8f)
            lineTo(14.4f, 4.8f)
            lineTo(16f, 7f)
            lineTo(19f, 7f)
            curveTo(19.8f, 7f, 20.5f, 7.7f, 20.5f, 8.5f)
            lineTo(20.5f, 18f)
            curveTo(20.5f, 18.8f, 19.8f, 19.5f, 19f, 19.5f)
            lineTo(5f, 19.5f)
            curveTo(4.2f, 19.5f, 3.5f, 18.8f, 3.5f, 18f)
            close()
            moveTo(12f, 10f)
            curveTo(13.8f, 10f, 15.2f, 11.4f, 15.2f, 13.2f)
            curveTo(15.2f, 15f, 13.8f, 16.4f, 12f, 16.4f)
            curveTo(10.2f, 16.4f, 8.8f, 15f, 8.8f, 13.2f)
            curveTo(8.8f, 11.4f, 10.2f, 10f, 12f, 10f)
            close()
        }
    }

    val Photo: ImageVector by lazy {
        vector("ComposerPhoto") {
            moveTo(4f, 5f)
            lineTo(20f, 5f)
            lineTo(20f, 19f)
            lineTo(4f, 19f)
            close()
            moveTo(7f, 16f)
            lineTo(11f, 11.5f)
            lineTo(14.5f, 15f)
            lineTo(17f, 12.5f)
            lineTo(20f, 16f)
            moveTo(8.5f, 9f)
            lineTo(9.5f, 9f)
        }
    }

    val Mic: ImageVector by lazy {
        vector("ComposerMic") {
            moveTo(12f, 4f)
            curveTo(13.7f, 4f, 15f, 5.3f, 15f, 7f)
            lineTo(15f, 11f)
            curveTo(15f, 12.7f, 13.7f, 14f, 12f, 14f)
            curveTo(10.3f, 14f, 9f, 12.7f, 9f, 11f)
            lineTo(9f, 7f)
            curveTo(9f, 5.3f, 10.3f, 4f, 12f, 4f)
            close()
            moveTo(6f, 11f)
            curveTo(6f, 14.3f, 8.7f, 17f, 12f, 17f)
            curveTo(15.3f, 17f, 18f, 14.3f, 18f, 11f)
            moveTo(12f, 17f)
            lineTo(12f, 20.5f)
        }
    }

    val LiveWaveform: ImageVector by lazy {
        vector("ComposerLiveWaveform") {
            moveTo(4.5f, 9.5f)
            lineTo(4.5f, 14.5f)
            moveTo(8.2f, 6.8f)
            lineTo(8.2f, 17.2f)
            moveTo(12f, 4.2f)
            lineTo(12f, 19.8f)
            moveTo(15.8f, 6.8f)
            lineTo(15.8f, 17.2f)
            moveTo(19.5f, 9.5f)
            lineTo(19.5f, 14.5f)
        }
    }

    val Send: ImageVector by lazy {
        vector("ComposerSend") {
            moveTo(12f, 19f)
            lineTo(12f, 5f)
            moveTo(6.5f, 10.5f)
            lineTo(12f, 5f)
            lineTo(17.5f, 10.5f)
        }
    }

    val Stop: ImageVector by lazy {
        vector("ComposerStop") {
            moveTo(7f, 7f)
            lineTo(17f, 7f)
            lineTo(17f, 17f)
            lineTo(7f, 17f)
            close()
        }
    }
}
