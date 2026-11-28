package com.vaultlens.android

import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel
import com.vaultlens.android.ui.WorkspaceUiState
import com.vaultlens.core.ui.analytics.DeterministicChartCard
import com.vaultlens.core.ui.chat.HybridChatScreen
import com.vaultlens.core.ui.consent.NanoSetupCard
import com.vaultlens.core.ui.consent.SanitizeConsentSheet
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.inspector.ExecutionInspectorSheet
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserScreen
import com.vaultlens.core.ui.settings.SettingsScreen
import com.vaultlens.core.ui.shell.TopLevelDestination
import com.vaultlens.core.ui.shell.VaultLensAdaptiveShell
import com.vaultlens.core.ui.sync.SyncHubScreen
import com.vaultlens.core.ui.theme.VaultLensTheme
import com.vaultlens.core.ui.vault.VaultScreen
import com.vaultlens.core.ui.voice.VoiceInputBar

/**
 * Primary adaptive launcher activity hosting VaultLens across Chats, Knowledge, Vault, Sync, and Settings.
 */
class MainActivity : ComponentActivity() {

    private val viewModel: VaultLensWorkspaceViewModel by viewModels {
        val app = application as VaultLensApplication
        VaultLensWorkspaceViewModel.factory(app.container)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val app = application as VaultLensApplication
        lifecycle.addObserver(app.container.vaultLockCoordinator)

        setContent {
            val state by viewModel.state.collectAsStateWithLifecycle()
            VaultLensRootContent(state = state, viewModel = viewModel)
        }
    }
}

@Composable
private fun VaultLensRootContent(
    state: WorkspaceUiState,
    viewModel: VaultLensWorkspaceViewModel,
) {
    val context = LocalContext.current

    val pickPhotoLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia(),
    ) { uri ->
        if (uri != null) {
            readUriPayload(context, uri)?.let { (name, mime, bytes) ->
                val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                viewModel.onAttachImage(name, mime, bytes, opts.outWidth, opts.outHeight)
            }
        }
    }

    val pickDocumentLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri != null) {
            readUriPayload(context, uri)?.let { (name, mime, bytes) ->
                viewModel.onImportDocument(name, mime, bytes)
            }
        }
    }

    VaultLensTheme(darkTheme = true, reducedMotion = false) {
        VaultLensAdaptiveShell(
            currentDestination = state.currentDestination,
            onSelectDestination = viewModel::selectDestination,
            trustSummary = state.trustSummary,
            requireSecureWindow = state.requireSecureWindow,
        ) { _ ->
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
                            onSignInGoogle = {},
                            onSignOutGoogle = {},
                            onToggleSync = {},
                            onReconcilePending = {},
                            onOpenRecoveryTransfer = {},
                            onRevokeSync = viewModel::onRevokeSync,
                            onResolveConflict = viewModel::onResolveSyncConflict,
                            onUpdateRecoveryEnvelopeInput = {},
                            onUpdateRecoverySecretInput = {},
                            onImportRecoveryKey = {},
                            onDismissRecoverySheet = {},
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
                state.noteEditor != null -> {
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
                            )
                            VoiceInputBar(
                                speechGateEnabled = state.settings.speechGateEnabled,
                                offlineSupported = false,
                                isListening = false,
                                partialTranscript = "",
                                disabledReason = "Offline dictation disabled pending device verification",
                                onStartDictation = {},
                                onStopDictation = {},
                            )
                        }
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
                            onUnlockWithBiometric = {},
                            onLockNow = viewModel::onLockVaultNow,
                            onExportPackage = viewModel::onExportVaultPackage,
                            onImportPackage = {
                                pickDocumentLauncher.launch(arrayOf("application/json", "application/octet-stream"))
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    TopLevelDestination.SETTINGS -> {
                        Column(modifier = Modifier.fillMaxSize()) {
                            NanoSetupCard(
                                state = state.nanoSetup,
                                onDownload = viewModel::onDownloadNanoModel,
                                onRetry = viewModel::onRefreshNanoStatus,
                            )
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp),
                                horizontalArrangement = Arrangement.End,
                            ) {
                                OutlinedButton(onClick = { viewModel.onToggleShowSyncHub(true) }) {
                                    Text("Open Sync Hub (P1)")
                                }
                            }
                            SettingsScreen(
                                state = state.settings,
                                onToggleDeviceOnly = viewModel::onToggleDeviceOnly,
                                onSelectVaultTimeout = {},
                                onToggleSync = { viewModel.onToggleShowSyncHub(true) },
                                onOpenInspector = { viewModel.onToggleShowInspector(true) },
                                onExportBackup = { viewModel.onToggleShowSyncHub(true) },
                                onConfirmDeleteAll = viewModel::onDeleteAllLocalData,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun readUriPayload(context: android.content.Context, uri: Uri): Triple<String, String, ByteArray>? {
    val resolver = context.contentResolver
    val mime = resolver.getType(uri) ?: "application/octet-stream"
    var displayName = "imported_file"
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0) displayName = cursor.getString(idx) ?: displayName
        }
    }
    val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
    return Triple(displayName, mime, bytes)
}
