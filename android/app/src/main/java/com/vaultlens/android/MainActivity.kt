package com.vaultlens.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.vaultlens.android.ui.AttachmentIngressStage
import com.vaultlens.android.ui.AttachmentIngressStatus
import com.vaultlens.android.ui.BoundedAttachmentReader
import com.vaultlens.android.ui.BoundedReadOutcome
import com.vaultlens.android.ui.ContentResolverAttachmentStreamOpener
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel
import com.vaultlens.android.ui.WorkspaceUiState
import com.vaultlens.core.ui.analytics.DeterministicChartCard
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.chat.HybridChatScreen
import com.vaultlens.core.ui.consent.NanoSetupCard
import com.vaultlens.core.ui.consent.SanitizeConsentSheet
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.inspector.ExecutionInspectorSheet
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserScreen
import com.vaultlens.core.ui.settings.SettingsScreen
import com.vaultlens.core.ui.shell.ArtifactWorkspaceAdaptiveLayout
import com.vaultlens.core.ui.shell.TopLevelDestination
import com.vaultlens.core.ui.shell.VaultLensAdaptiveShell
import com.vaultlens.core.ui.sync.SyncHubScreen
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultLensTheme
import com.vaultlens.core.ui.vault.VaultScreen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Primary adaptive launcher activity hosting VaultLens across Chats, Knowledge, Vault, Sync, and Settings.
 */
class MainActivity : ComponentActivity() {

    private val viewModel: VaultLensWorkspaceViewModel by viewModels {
        val app = application as VaultLensApplication
        VaultLensWorkspaceViewModel.factory(app.container)
    }

    private var screenOffReceiver: BroadcastReceiver? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val app = application as VaultLensApplication
        lifecycle.addObserver(app.container.vaultLockCoordinator)

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action == Intent.ACTION_SCREEN_OFF) {
                    lifecycleScope.launch {
                        app.container.vaultLockCoordinator.onScreenOff()
                    }
                }
            }
        }
        ContextCompat.registerReceiver(
            this,
            receiver,
            IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        screenOffReceiver = receiver

        setContent {
            val state by viewModel.state.collectAsStateWithLifecycle()
            VaultLensRootContent(state = state, viewModel = viewModel)
        }
    }

    override fun onDestroy() {
        screenOffReceiver?.let { receiver ->
            runCatching { unregisterReceiver(receiver) }
            screenOffReceiver = null
        }
        super.onDestroy()
    }
}

@Composable
private fun VaultLensRootContent(
    state: WorkspaceUiState,
    viewModel: VaultLensWorkspaceViewModel,
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()
    val attachmentReader = remember(context) {
        BoundedAttachmentReader(
            streamOpener = ContentResolverAttachmentStreamOpener(context.contentResolver),
        )
    }
    val ingressStatus by attachmentReader.ingressStatus.collectAsStateWithLifecycle()
    var activeImportJob by remember { mutableStateOf<Job?>(null) }
    var pendingCsvExportPayload by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(state.vault.isUnlocked, state.chat.isDeviceOnly) {
        if (!state.vault.isUnlocked) {
            pendingCsvExportPayload = null
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            activeImportJob?.cancel()
            pendingCsvExportPayload = null
        }
    }

    val createCsvLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("text/csv"),
    ) { uri ->
        val payload = pendingCsvExportPayload
        pendingCsvExportPayload = null
        if (uri != null && payload != null) {
            coroutineScope.launch(Dispatchers.IO) {
                runCatching {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(payload.toByteArray(Charsets.UTF_8))
                    }
                }
            }
        }
    }

    val pickPhotoLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia(),
    ) { uri ->
        if (uri != null) {
            activeImportJob?.cancel()
            activeImportJob = coroutineScope.launch {
                when (val outcome = attachmentReader.read(uri, decodeImageBounds = true)) {
                    is BoundedReadOutcome.Success -> {
                        viewModel.onAttachImage(
                            filename = outcome.displayName,
                            mime = outcome.mimeType,
                            bytes = outcome.bytes,
                            width = outcome.imageWidth ?: 0,
                            height = outcome.imageHeight ?: 0,
                        )
                    }
                    is BoundedReadOutcome.QuotaExceeded,
                    is BoundedReadOutcome.InvalidInput,
                    is BoundedReadOutcome.Cancelled,
                    is BoundedReadOutcome.IoFailure -> Unit
                }
            }
        }
    }

    val pickDocumentLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri != null) {
            activeImportJob?.cancel()
            activeImportJob = coroutineScope.launch {
                when (val outcome = attachmentReader.read(uri, markIndexingOnSuccess = true)) {
                    is BoundedReadOutcome.Success -> {
                        viewModel.onImportDocument(
                            filename = outcome.displayName,
                            mime = outcome.mimeType,
                            bytes = outcome.bytes,
                        )
                        attachmentReader.markReady()
                    }
                    is BoundedReadOutcome.QuotaExceeded,
                    is BoundedReadOutcome.InvalidInput,
                    is BoundedReadOutcome.Cancelled,
                    is BoundedReadOutcome.IoFailure -> Unit
                }
            }
        }
    }

    VaultLensTheme(
        reducedMotion = state.settings.reducedMotion,
        appearanceMode = state.settings.appearanceMode,
    ) {
        VaultLensAdaptiveShell(
            currentDestination = state.currentDestination,
            onSelectDestination = viewModel::selectDestination,
            trustSummary = state.trustSummary,
            requireSecureWindow = state.requireSecureWindow,
        ) { _ ->
            Column(modifier = Modifier.fillMaxSize()) {
                if (ingressStatus.stage != AttachmentIngressStage.IDLE) {
                    AttachmentIngressBanner(
                        status = ingressStatus,
                        onCancel = { activeImportJob?.cancel() },
                        onDismiss = attachmentReader::clearStatus,
                    )
                }
                when {
                state.pendingConsent.isOpen -> {
                    SanitizeConsentSheet(
                        state = state.pendingConsent,
                        onPublicQuestionChange = viewModel::onUpdateSanitizeDraft,
                        onApproveAndSend = viewModel::onApproveAndSendCloud,
                        onCancel = viewModel::onCancelSanitizeConsent,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                state.showInspector -> {
                    ExecutionInspectorSheet(
                        traces = state.traces,
                        onDismiss = { viewModel.onToggleShowInspector(false) },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                state.showSyncHub -> {
                    Column(modifier = Modifier.fillMaxSize()) {
                        OutlinedButton(
                            onClick = { viewModel.onToggleShowSyncHub(false) },
                            modifier = Modifier.padding(12.dp),
                        ) { Text("Back to Settings") }
                        SyncHubScreen(
                            state = state.syncHub,
                            onSignInGoogle = viewModel::onSyncSignInGoogle,
                            onSignOutGoogle = viewModel::onSyncSignOutGoogle,
                            onToggleSync = viewModel::onToggleSyncHubOptIn,
                            onReconcilePending = viewModel::onReconcileSyncPending,
                            onOpenRecoveryTransfer = viewModel::onOpenRecoveryTransfer,
                            onRevokeSync = viewModel::onRevokeSync,
                            onResolveConflict = viewModel::onResolveSyncConflict,
                            onUpdateRecoveryEnvelopeInput = viewModel::onUpdateRecoveryEnvelopeInput,
                            onUpdateRecoverySecretInput = viewModel::onUpdateRecoverySecretInput,
                            onImportRecoveryKey = viewModel::onImportRecoveryKey,
                            onDismissRecoverySheet = viewModel::onDismissRecoverySheet,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
                state.noteEditor != null &&
                    !(state.currentDestination == TopLevelDestination.CHATS &&
                        state.artifactWorkspace.isOpen &&
                        state.artifactWorkspace.activeTab == ArtifactWorkspaceTabKind.NOTE) -> {
                    MarkdownNoteEditorScreen(
                        state = state.noteEditor,
                        onTitleChange = viewModel::onEditorTitleChange,
                        onBodyChange = viewModel::onEditorBodyChange,
                        onTogglePreview = viewModel::onEditorTogglePreview,
                        onInsertSnippet = viewModel::onEditorInsertSnippet,
                        onSave = viewModel::onSaveNoteFromEditor,
                        onBack = viewModel::onCloseNoteEditor,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                else -> when (state.currentDestination) {
                    TopLevelDestination.CHATS -> {
                        val activeRecordId = state.artifactWorkspace.activeBlock?.provenance?.sourceRecordId
                        val associatedSource = activeRecordId?.let { id ->
                            state.knowledge.sources.firstOrNull { it.sourceId == id }
                        }
                        ArtifactWorkspaceAdaptiveLayout(
                            workspaceState = state.artifactWorkspace,
                            showInspector = state.showInspector,
                            isVaultUnlocked = state.vault.isUnlocked,
                            onSelectArtifact = viewModel::onSelectArtifactInWorkspace,
                            onSelectTab = viewModel::onSelectArtifactWorkspaceTab,
                            onToggleFullscreen = viewModel::onToggleArtifactWorkspaceFullscreen,
                            onCloseWorkspace = viewModel::onCloseArtifactWorkspace,
                            associatedSource = associatedSource,
                            noteEditorState = state.noteEditor,
                            onNoteTitleChange = viewModel::onEditorTitleChange,
                            onNoteBodyChange = viewModel::onEditorBodyChange,
                            onNoteTogglePreview = viewModel::onEditorTogglePreview,
                            onNoteInsertSnippet = viewModel::onEditorInsertSnippet,
                            onNoteSave = viewModel::onSaveNoteFromEditor,
                            onNoteBack = viewModel::onCloseNoteEditor,
                            onInspectSource = viewModel::onCitationClick,
                            onOpenNote = viewModel::onOpenNoteInEditor,
                            onMoveSourceToVault = viewModel::onMoveToVault,
                            onDeleteSource = viewModel::onDeleteNormalSource,
                            onAskAboutView = { block, tab ->
                                viewModel.onAskAboutArtifactView(block, tab)
                            },
                            onSaveAsNote = { block ->
                                viewModel.onSaveArtifactAsNote(block)
                            },
                            onCopyArtifact = { block ->
                                viewModel.onCopyArtifact(block) { outcome ->
                                    if (outcome.allowed && outcome.payload != null) {
                                        val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
                                        clipboard?.setPrimaryClip(android.content.ClipData.newPlainText("VaultLens", outcome.payload))
                                    }
                                }
                            },
                            onExportCsv = { block ->
                                viewModel.onExportArtifactCsv(block) { outcome ->
                                    if (outcome.allowed && outcome.payload != null) {
                                        pendingCsvExportPayload = outcome.payload
                                        val safeName = block.title
                                            .replace(Regex("[^A-Za-z0-9._-]+"), "_")
                                            .trim('_')
                                            .take(48)
                                            .ifBlank { "vaultlens_export" }
                                        createCsvLauncher.launch("${safeName}.csv")
                                    } else {
                                        pendingCsvExportPayload = null
                                    }
                                }
                            },
                            inspectorContent = {
                                ExecutionInspectorSheet(
                                    traces = state.traces,
                                    onDismiss = { viewModel.onToggleShowInspector(false) },
                                    modifier = Modifier.fillMaxSize(),
                                )
                            },
                            chatContent = {
                                Column(modifier = Modifier.fillMaxSize()) {
                                    if (state.showNanoCard) {
                                        NanoSetupCard(
                                            state = state.nanoSetup,
                                            onDownload = viewModel::onDownloadNanoModel,
                                            onRetry = viewModel::onRefreshNanoStatus,
                                        )
                                    }
                                    HybridChatScreen(
                                        state = state.chat,
                                        onSelectThread = viewModel::onSelectChatThread,
                                        onDraftChange = viewModel::onChatDraftChanged,
                                        onSelectMode = viewModel::onSelectComposerMode,
                                        onToggleDeviceOnly = viewModel::onToggleDeviceOnly,
                                        onSend = viewModel::onSendChat,
                                        onStop = viewModel::onStopGeneration,
                                        onRegenerate = { viewModel.onRegenerateTurn() },
                                        onEditAndResend = viewModel::onEditAndResendTurn,
                                        onSaveAsNote = viewModel::onSaveTurnAsNote,
                                        onCitationClick = viewModel::onCitationClick,
                                        onPickPhoto = {
                                            pickPhotoLauncher.launch(
                                                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                            )
                                        },
                                        onPickDocument = {
                                            pickDocumentLauncher.launch(
                                                arrayOf("application/pdf", "text/plain", "text/markdown", "text/csv", "application/json")
                                            )
                                        },
                                        onDismissModeExplanation = viewModel::dismissModeExplanation,
                                        modifier = Modifier.weight(1f),
                                        onQuickActionAskLocal = viewModel::onQuickActionAskLocal,
                                        onQuickActionImportCsv = {
                                            pickDocumentLauncher.launch(arrayOf("text/csv", "text/comma-separated-values"))
                                        },
                                        onQuickActionNewNote = viewModel::onOpenNewNoteEditor,
                                        onExternalLinkConfirmed = { url ->
                                            if (viewModel.onExternalLinkConfirmed(url)) {
                                                runCatching {
                                                    val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))
                                                    context.startActivity(intent)
                                                }
                                            }
                                        },
                                        onCopyTurnOrCode = { text ->
                                            if (viewModel.onCopyChatContent(text)) {
                                                val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
                                                clipboard?.setPrimaryClip(android.content.ClipData.newPlainText("VaultLens", text))
                                            }
                                        },
                                        evaluateUrlPolicy = { rawUrl, confirmed -> viewModel.evaluateSafeUrl(rawUrl, confirmed) },
                                        evaluateClipboardPolicy = { viewModel.evaluateSafeClipboardCopy() },
                                        onNewChat = viewModel::onNewChatThread,
                                        onRemoveAttachment = viewModel::onRemovePendingAttachment,
                                        onRemoveScopedContext = viewModel::onClearScopedContext,
                                        onOpenArtifactWorkspace = { key ->
                                            viewModel.onOpenArtifactWorkspace(
                                                turnId = key.turnId,
                                                blockId = key.blockId,
                                                initialTab = key.activeTab,
                                            )
                                        },
                                        onOpenNote = viewModel::onOpenNoteInEditor,
                                        isArtifactWorkspaceOpen = state.artifactWorkspace.isOpen,
                                        activeArtifactBlockId = state.artifactWorkspace.activeBlock?.blockId,
                                    )
                                }
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    TopLevelDestination.KNOWLEDGE -> {
                        Column(
                            modifier = Modifier.fillMaxSize(),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 4.dp),
                                horizontalArrangement = Arrangement.End,
                            ) {
                                OutlinedButton(onClick = viewModel::onOpenNewNoteEditor) {
                                    Text("New Note")
                                }
                            }
                            state.activeChart?.let { chart ->
                                DeterministicChartCard(state = chart)
                            }
                            KnowledgeBrowserScreen(
                                state = state.knowledge,
                                onQueryChange = viewModel::onKnowledgeQueryChange,
                                onFilterChange = viewModel::onKnowledgeFilterChange,
                                onImportFile = {
                                    pickDocumentLauncher.launch(
                                        arrayOf("application/pdf", "text/plain", "text/markdown", "application/json")
                                    )
                                },
                                onImportCsv = {
                                    pickDocumentLauncher.launch(arrayOf("text/csv", "text/comma-separated-values"))
                                },
                                onSelectSource = viewModel::onSelectKnowledgeSource,
                                onDismissViewer = viewModel::onDismissSourceViewer,
                                onMoveToVault = viewModel::onMoveToVault,
                                onDeleteSource = viewModel::onDeleteNormalSource,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                    TopLevelDestination.VAULT -> {
                        VaultScreen(
                            state = state.vault,
                            onUnlockWithPassphrase = viewModel::onUnlockVaultWithPassphrase,
                            onUnlockWithBiometric = viewModel::onUnlockWithBiometric,
                            onLockNow = viewModel::onLockVaultNow,
                            onExportPackage = viewModel::onExportVaultPackage,
                            onImportPackage = {
                                pickDocumentLauncher.launch(arrayOf("application/json", "application/octet-stream"))
                            },
                            modifier = Modifier.fillMaxSize(),
                            onRevealSecret = viewModel::onRevealVaultSecret,
                            onHideSecret = viewModel::onHideVaultSecret,
                        )
                    }
                    TopLevelDestination.SETTINGS -> {
                        Column(modifier = Modifier.fillMaxSize()) {
                            NanoSetupCard(
                                state = state.nanoSetup,
                                onDownload = viewModel::onDownloadNanoModel,
                                onRetry = viewModel::onRefreshNanoStatus,
                            )
                            SettingsScreen(
                                state = state.settings,
                                onToggleDeviceOnly = viewModel::onToggleDeviceOnly,
                                onSelectVaultTimeout = viewModel::onSelectVaultTimeout,
                                onToggleSync = viewModel::onToggleSyncSetting,
                                onOpenInspector = { viewModel.onToggleShowInspector(true) },
                                onExportBackup = viewModel::onExportLocalBackup,
                                onConfirmDeleteAll = viewModel::onDeleteAllLocalData,
                                modifier = Modifier.weight(1f),
                                onSelectAppearanceMode = viewModel::onSelectAppearanceMode,
                                onToggleReducedMotion = viewModel::onToggleReducedMotion,
                                onOpenSyncHub = { viewModel.onToggleShowSyncHub(true) },
                            )
                        }
                    }
                }
            }
            }
        }
    }
}

@Composable
private fun AttachmentIngressBanner(
    status: AttachmentIngressStatus,
    onCancel: () -> Unit,
    onDismiss: () -> Unit,
) {
    val trust = LocalTrustColors.current
    val isInProgress = status.stage == AttachmentIngressStage.READING ||
        status.stage == AttachmentIngressStage.VALIDATING ||
        status.stage == AttachmentIngressStage.INDEXING
    val isFailure = status.stage == AttachmentIngressStage.FAILED
    val containerColor = when {
        isFailure -> trust.blockedContainer
        status.stage == AttachmentIngressStage.READY -> trust.onDeviceContainer
        else -> trust.surfaceContainer
    }
    val borderColor = when {
        isFailure -> trust.blockedCrimson
        status.stage == AttachmentIngressStage.READY -> trust.onDeviceTeal
        else -> trust.deviceOnlyAmber
    }
    val contentColor = when {
        isFailure -> trust.blockedCrimson
        status.stage == AttachmentIngressStage.READY -> trust.onDeviceTeal
        else -> trust.primaryInk
    }
    val bannerModifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 6.dp)
        .testTag("attachment_ingress_banner")
        .let { base ->
            if (!isInProgress) {
                base.semantics { liveRegion = LiveRegionMode.Polite }
            } else {
                base
            }
        }

    Surface(
        modifier = bannerModifier,
        shape = MaterialTheme.shapes.small,
        color = containerColor,
        border = BorderStroke(1.dp, borderColor),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (isInProgress) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        strokeWidth = 2.dp,
                        color = borderColor,
                    )
                }
                Text(
                    text = status.message,
                    style = MaterialTheme.typography.bodyMedium,
                    color = contentColor,
                )
            }
            TextButton(
                onClick = if (isInProgress) onCancel else onDismiss,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
            ) {
                Text(if (isInProgress) "Cancel" else "Dismiss")
            }
        }
    }
}
