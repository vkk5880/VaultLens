package com.vaultlens.android

import android.Manifest
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.vaultlens.android.ui.AttachmentIngressStage
import com.vaultlens.android.ui.AttachmentIngressStatus
import com.vaultlens.android.ui.BoundedAttachmentReader
import com.vaultlens.android.ui.BoundedReadOutcome
import com.vaultlens.android.ui.ContentResolverAttachmentStreamOpener
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel
import com.vaultlens.android.ui.WorkspaceUiState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.chat.HybridChatScreen
import com.vaultlens.core.ui.consent.NanoSetupCard
import com.vaultlens.core.ui.consent.SanitizeConsentSheet
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.inspector.ExecutionInspectorSheet
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserScreen
import com.vaultlens.core.ui.onboarding.FirstTimeSetupDialog
import com.vaultlens.core.ui.onboarding.VaultLensLandingScreen
import com.vaultlens.core.ui.settings.SettingsScreen
import com.vaultlens.core.ui.shell.ArtifactWorkspaceAdaptiveLayout
import com.vaultlens.core.ui.shell.TopLevelDestination
import com.vaultlens.core.ui.shell.VaultLensAdaptiveShell
import com.vaultlens.core.ui.sync.SyncHubScreen
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import com.vaultlens.core.ui.theme.VaultLensTheme
import com.vaultlens.core.ui.vault.VaultScreen
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File
import javax.crypto.Cipher

/**
 * Primary adaptive launcher activity hosting VaultLens across Chats, Knowledge, Vault, Sync, and Settings.
 */
class MainActivity : FragmentActivity() {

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
                    lifecycleScope.launch(start = CoroutineStart.UNDISPATCHED) {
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

        if (savedInstanceState == null) {
            handleIncomingIntent(intent)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    private fun handleIncomingIntent(incoming: Intent?) {
        if (incoming == null) return
        when (incoming.action) {
            Intent.ACTION_VIEW -> {
                val data = incoming.data ?: return
                if (data.scheme == "vaultlens" && data.host == "shortcut") {
                    viewModel.onOpenShortcut(data.lastPathSegment.orEmpty())
                }
            }
            Intent.ACTION_PROCESS_TEXT -> {
                val selectedText = incoming.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString().orEmpty()
                if (selectedText.isNotBlank()) {
                    viewModel.onIncomingProcessText(selectedText)
                }
            }
            Intent.ACTION_SEND -> {
                val sharedText = incoming.getStringExtra(Intent.EXTRA_TEXT)
                    ?: incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
                if (!sharedText.isNullOrBlank()) {
                    viewModel.onIncomingSharedText(sharedText, openChats = true)
                }
                val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    incoming.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    incoming.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                if (streamUri != null) {
                    ingestSharedUris(listOf(streamUri))
                }
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val uris = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    incoming.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    incoming.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
                }
                if (!uris.isNullOrEmpty()) {
                    ingestSharedUris(uris)
                }
            }
        }
    }

    private fun ingestSharedUris(uris: List<Uri>) {
        val reader = BoundedAttachmentReader(ContentResolverAttachmentStreamOpener(contentResolver))
        lifecycleScope.launch {
            uris.forEachIndexed { index, uri ->
                val claimedMime = runCatching { contentResolver.getType(uri) }.getOrNull().orEmpty()
                if (claimedMime.startsWith("image/", ignoreCase = true)) {
                    when (val outcome = reader.read(uri, decodeImageBounds = true)) {
                        is BoundedReadOutcome.Success -> {
                            viewModel.onAttachImage(
                                filename = outcome.displayName,
                                mime = outcome.mimeType,
                                bytes = outcome.bytes,
                                width = outcome.imageWidth ?: 0,
                                height = outcome.imageHeight ?: 0,
                                thumbnailBytes = outcome.thumbnailBytes,
                                append = index > 0,
                            )
                        }
                        else -> Unit
                    }
                } else {
                    when (val outcome = reader.read(uri, markIndexingOnSuccess = true)) {
                        is BoundedReadOutcome.Success -> {
                            viewModel.onImportDocument(
                                filename = outcome.displayName,
                                mime = outcome.mimeType,
                                bytes = outcome.bytes,
                                attachToChatScope = true,
                            )
                        }
                        else -> Unit
                    }
                }
            }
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
    val focusManager = LocalFocusManager.current
    val activity = context as? FragmentActivity
    val coroutineScope = rememberCoroutineScope()
    val attachmentReader = remember(context) {
        BoundedAttachmentReader(
            streamOpener = ContentResolverAttachmentStreamOpener(context.contentResolver),
        )
    }
    val ingressStatus by attachmentReader.ingressStatus.collectAsStateWithLifecycle()

    LaunchedEffect(ingressStatus) {
        if (ingressStatus.stage == AttachmentIngressStage.READY) {
            delay(3500)
            attachmentReader.clearStatus()
        }
    }

    LaunchedEffect(state.currentDestination, state.showSyncHub, state.showInspector, state.noteEditor != null) {
        focusManager.clearFocus()
    }

    var activeImportJob by remember { mutableStateOf<Job?>(null) }
    var pendingCsvExportPayload by remember { mutableStateOf<String?>(null) }
    var pendingCsvRequiresUnlockedVault by remember { mutableStateOf(false) }
    var pendingVaultBackupPayload by remember { mutableStateOf<String?>(null) }
    var pendingVaultArchiveBytes by remember { mutableStateOf<ByteArray?>(null) }
    var archivePassphraseInput by remember { mutableStateOf("") }
    var deviceVaultPassphraseInput by remember { mutableStateOf("") }
    var showArchivePassphrase by remember { mutableStateOf(false) }
    var showDiscardNoteDialog by remember { mutableStateOf(false) }
    val landingPrefs = remember(context) {
        context.getSharedPreferences("vaultlens_landing_prefs", Context.MODE_PRIVATE)
    }
    var showFirstLaunchLanding by remember {
        mutableStateOf(!landingPrefs.getBoolean("has_entered_main_app", false))
    }
    val lifecycleOwner = LocalLifecycleOwner.current

    fun refreshBiometricStatus() {
        val bioStatus = runCatching {
            BiometricManager.from(context).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        }.getOrDefault(BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE)
        val hardwareReady = bioStatus == BiometricManager.BIOMETRIC_SUCCESS
        val reason = when (bioStatus) {
            BiometricManager.BIOMETRIC_SUCCESS -> "Ready for biometric unlock"
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ->
                "Enroll a fingerprint or face credential in Android Settings to enable Biometric Unlock."
            else -> "Biometric unlock unavailable on this device."
        }
        viewModel.updateBiometricAvailability(hardwareAvailable = hardwareReady, gateReason = reason)
    }

    LaunchedEffect(context) {
        refreshBiometricStatus()
    }

    LaunchedEffect(Unit) {
        if (!Build.FINGERPRINT.contains("robolectric", ignoreCase = true)) {
            viewModel.checkAutoOpenFirstTimeSetup()
        }
    }

    DisposableEffect(lifecycleOwner, context) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                refreshBiometricStatus()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    LaunchedEffect(state.vault.isUnlocked, state.chat.isDeviceOnly) {
        if (!state.vault.isUnlocked && pendingCsvRequiresUnlockedVault) {
            pendingCsvExportPayload = null
            pendingCsvRequiresUnlockedVault = false
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            activeImportJob?.cancel()
            pendingCsvExportPayload = null
            pendingCsvRequiresUnlockedVault = false
            pendingVaultBackupPayload = null
            pendingVaultArchiveBytes = null
            archivePassphraseInput = ""
            deviceVaultPassphraseInput = ""
            showArchivePassphrase = false
            showDiscardNoteDialog = false
        }
    }

    val createCsvLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("text/csv"),
    ) { uri ->
        val payload = pendingCsvExportPayload
        pendingCsvExportPayload = null
        pendingCsvRequiresUnlockedVault = false
        if (uri != null && payload != null) {
            coroutineScope.launch(Dispatchers.IO) {
                val ok = runCatching {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(payload.toByteArray(Charsets.UTF_8))
                    } != null
                }.getOrDefault(false)
                viewModel.onCsvExportSaved(saved = ok, writeFailed = !ok)
            }
        } else {
            viewModel.onCsvExportSaved(saved = false, writeFailed = false)
        }
    }

    val createVaultBackupLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/json"),
    ) { uri ->
        val payload = pendingVaultBackupPayload
        pendingVaultBackupPayload = null
        if (uri != null && payload != null) {
            coroutineScope.launch(Dispatchers.IO) {
                val ok = runCatching {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(payload.toByteArray(Charsets.UTF_8))
                    } != null
                }.getOrDefault(false)
                viewModel.onVaultBackupSaved(ok)
            }
        } else {
            viewModel.onVaultBackupSaved(false)
        }
    }

    var pendingCameraCaptureUri by remember { mutableStateOf<Uri?>(null) }
    var pendingCameraCaptureFile by remember { mutableStateOf<File?>(null) }

    val pickPhotoLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(),
    ) { uris ->
        if (uris.isNotEmpty()) {
            activeImportJob?.cancel()
            activeImportJob = coroutineScope.launch {
                uris.forEachIndexed { index, uri ->
                    when (val outcome = attachmentReader.read(uri, decodeImageBounds = true)) {
                        is BoundedReadOutcome.Success -> {
                            viewModel.onAttachImage(
                                filename = outcome.displayName,
                                mime = outcome.mimeType,
                                bytes = outcome.bytes,
                                width = outcome.imageWidth ?: 0,
                                height = outcome.imageHeight ?: 0,
                                thumbnailBytes = outcome.thumbnailBytes,
                                append = index > 0,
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
    }

    val takeCameraPictureLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.TakePicture(),
    ) { saved ->
        val captureUri = pendingCameraCaptureUri
        val captureFile = pendingCameraCaptureFile
        pendingCameraCaptureUri = null
        pendingCameraCaptureFile = null
        if (saved && captureUri != null) {
            activeImportJob?.cancel()
            activeImportJob = coroutineScope.launch {
                try {
                    when (val outcome = attachmentReader.read(captureUri, decodeImageBounds = true)) {
                        is BoundedReadOutcome.Success -> {
                            viewModel.onAttachImage(
                                filename = outcome.displayName,
                                mime = outcome.mimeType,
                                bytes = outcome.bytes,
                                width = outcome.imageWidth ?: 0,
                                height = outcome.imageHeight ?: 0,
                                thumbnailBytes = outcome.thumbnailBytes,
                                append = true,
                            )
                        }
                        is BoundedReadOutcome.QuotaExceeded,
                        is BoundedReadOutcome.InvalidInput,
                        is BoundedReadOutcome.Cancelled,
                        is BoundedReadOutcome.IoFailure -> Unit
                    }
                } finally {
                    runCatching { captureFile?.delete() }
                }
            }
        } else {
            runCatching { captureFile?.delete() }
        }
    }

    fun launchFullResCamera() {
        runCatching {
            val (uri, file) = attachmentReader.createTempCameraCaptureUri(context)
            pendingCameraCaptureUri = uri
            pendingCameraCaptureFile = file
            takeCameraPictureLauncher.launch(uri)
        }
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            launchFullResCamera()
        }
    }

    val pickChatDocumentLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        if (uris.isNotEmpty()) {
            activeImportJob?.cancel()
            activeImportJob = coroutineScope.launch {
                uris.forEachIndexed { index, uri ->
                    val claimedMime = runCatching { context.contentResolver.getType(uri) }.getOrNull().orEmpty()
                    if (claimedMime.startsWith("image/", ignoreCase = true)) {
                        when (val outcome = attachmentReader.read(uri, decodeImageBounds = true)) {
                            is BoundedReadOutcome.Success -> {
                                viewModel.onAttachImage(
                                    filename = outcome.displayName,
                                    mime = outcome.mimeType,
                                    bytes = outcome.bytes,
                                    width = outcome.imageWidth ?: 0,
                                    height = outcome.imageHeight ?: 0,
                                    thumbnailBytes = outcome.thumbnailBytes,
                                    append = index > 0,
                                )
                            }
                            is BoundedReadOutcome.QuotaExceeded,
                            is BoundedReadOutcome.InvalidInput,
                            is BoundedReadOutcome.Cancelled,
                            is BoundedReadOutcome.IoFailure -> Unit
                        }
                    } else {
                        when (val outcome = attachmentReader.read(uri, markIndexingOnSuccess = true)) {
                            is BoundedReadOutcome.Success -> {
                                viewModel.onImportDocument(
                                    filename = outcome.displayName,
                                    mime = outcome.mimeType,
                                    bytes = outcome.bytes,
                                    attachToChatScope = true,
                                    onComplete = { ok ->
                                        if (ok) {
                                            attachmentReader.markReady()
                                        } else {
                                            attachmentReader.markFailed(
                                                viewModel.state.value.chat.statusAnnouncement
                                                    .ifBlank { "Unable to import attachment." },
                                            )
                                        }
                                    },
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
        }
    }

    val pickKnowledgeDocumentLauncher = rememberLauncherForActivityResult(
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
                            attachToChatScope = false,
                            onComplete = { ok ->
                                if (ok) {
                                    attachmentReader.markReady()
                                } else {
                                    attachmentReader.markFailed(
                                        viewModel.state.value.chat.statusAnnouncement
                                            .ifBlank { "Unable to import document." },
                                    )
                                }
                            },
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

    val pickVaultArchiveLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri != null) {
            activeImportJob?.cancel()
            activeImportJob = coroutineScope.launch {
                when (val outcome = attachmentReader.read(uri, markIndexingOnSuccess = false)) {
                    is BoundedReadOutcome.Success -> {
                        attachmentReader.clearStatus()
                        pendingVaultArchiveBytes = outcome.bytes
                        archivePassphraseInput = ""
                        deviceVaultPassphraseInput = ""
                        showArchivePassphrase = false
                    }
                    is BoundedReadOutcome.QuotaExceeded,
                    is BoundedReadOutcome.InvalidInput,
                    is BoundedReadOutcome.Cancelled,
                    is BoundedReadOutcome.IoFailure -> Unit
                }
            }
        }
    }

    val recordAudioPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            viewModel.onStartDictation()
        } else {
            viewModel.onDictationPermissionDenied()
        }
    }

    val liveVoiceAudioPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            viewModel.onToggleLiveVoiceSession()
        } else {
            viewModel.onDictationPermissionDenied()
        }
    }

    fun launchBiometricPrompt(
        title: String,
        subtitle: String,
        cipher: Cipher,
        onAuthenticated: (Cipher?) -> Unit,
        onFallbackError: () -> Unit,
    ) {
        if (activity == null) {
            onFallbackError()
            return
        }
        val executor = ContextCompat.getMainExecutor(activity)
        val prompt = BiometricPrompt(
            activity,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    onAuthenticated(result.cryptoObject?.cipher)
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    if (errorCode != BiometricPrompt.ERROR_USER_CANCELED &&
                        errorCode != BiometricPrompt.ERROR_NEGATIVE_BUTTON &&
                        errorCode != BiometricPrompt.ERROR_CANCELED
                    ) {
                        onFallbackError()
                    }
                }
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle(subtitle)
            .setNegativeButtonText("Use Passphrase")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .build()
        prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
    }

    if (pendingVaultArchiveBytes != null) {
        val trust = LocalTrustColors.current
        val needsDeviceVaultUnlock = !state.vault.isUnlocked && state.vault.isVaultInitialized
        AlertDialog(
            onDismissRequest = {
                pendingVaultArchiveBytes = null
                archivePassphraseInput = ""
                deviceVaultPassphraseInput = ""
                showArchivePassphrase = false
            },
            properties = DialogProperties(usePlatformDefaultWidth = false),
            modifier = Modifier
                .padding(horizontal = 24.dp)
                .widthIn(min = 280.dp, max = 560.dp),
            shape = MaterialTheme.shapes.large,
            title = { Text("Import Encrypted Vault Archive") },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "Enter the passphrase that originally sealed this .vaultlens.json backup archive.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                    OutlinedTextField(
                        value = archivePassphraseInput,
                        onValueChange = { archivePassphraseInput = it },
                        label = { Text("Archive Passphrase") },
                        singleLine = true,
                        visualTransformation = if (showArchivePassphrase) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            autoCorrectEnabled = false,
                        ),
                        trailingIcon = {
                            IconButton(
                                onClick = { showArchivePassphrase = !showArchivePassphrase },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                            ) {
                                Icon(
                                    imageVector = if (showArchivePassphrase) VaultIcons.EyeOff else VaultIcons.Eye,
                                    contentDescription = if (showArchivePassphrase) "Hide passphrase" else "Show passphrase",
                                )
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("vault_archive_passphrase_input"),
                    )
                    if (needsDeviceVaultUnlock) {
                        OutlinedTextField(
                            value = deviceVaultPassphraseInput,
                            onValueChange = { deviceVaultPassphraseInput = it },
                            label = { Text("Device Vault Passphrase (if different)") },
                            singleLine = true,
                            visualTransformation = if (showArchivePassphrase) VisualTransformation.None else PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Password,
                                autoCorrectEnabled = false,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("vault_archive_device_passphrase_input"),
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val bytes = pendingVaultArchiveBytes
                        val pass = archivePassphraseInput
                        val devicePass = deviceVaultPassphraseInput.ifEmpty { null }
                        pendingVaultArchiveBytes = null
                        archivePassphraseInput = ""
                        deviceVaultPassphraseInput = ""
                        showArchivePassphrase = false
                        if (bytes != null && pass.isNotEmpty()) {
                            viewModel.onImportVaultBackupArchive(bytes, pass, devicePass)
                        }
                    },
                    enabled = archivePassphraseInput.isNotEmpty(),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("vault_archive_import_confirm_btn"),
                ) { Text("Verify & Restore") }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        pendingVaultArchiveBytes = null
                        archivePassphraseInput = ""
                        deviceVaultPassphraseInput = ""
                        showArchivePassphrase = false
                    },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Cancel") }
            },
        )
    }

    if (showDiscardNoteDialog) {
        AlertDialog(
            onDismissRequest = { showDiscardNoteDialog = false },
            shape = MaterialTheme.shapes.large,
            title = { Text("Discard unsaved changes?") },
            text = { Text("You have unsaved edits in this note.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDiscardNoteDialog = false
                        viewModel.onCloseNoteEditor()
                    },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Discard") }
            },
            dismissButton = {
                TextButton(
                    onClick = { showDiscardNoteDialog = false },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Keep Editing") }
            },
        )
    }

    VaultLensTheme(
        reducedMotion = state.settings.reducedMotion,
        appearanceMode = state.settings.appearanceMode,
    ) {
        if (showFirstLaunchLanding) {
            VaultLensLandingScreen(
                onEnterMainApp = {
                    landingPrefs.edit().putBoolean("has_entered_main_app", true).apply()
                    showFirstLaunchLanding = false
                },
                reducedMotion = state.settings.reducedMotion,
            )
        } else {
            if (state.firstTimeSetup.isOpen) {
                FirstTimeSetupDialog(
                    state = state.firstTimeSetup,
                    onToggleDeviceOnly = viewModel::onToggleDeviceOnly,
                    onSetupVaultPassphrase = viewModel::onUnlockVaultWithPassphrase,
                    onDownloadNano = viewModel::onDownloadNanoModel,
                    onSignInGoogle = { viewModel.onSyncSignInGoogle(context) },
                    onToggleSync = viewModel::onToggleSyncSetting,
                    onCompleteSetup = viewModel::onCompleteFirstTimeSetup,
                    onSkipSetup = viewModel::onSkipFirstTimeSetup,
                    onStepChange = viewModel::onFirstTimeSetupStep,
                    onDismiss = viewModel::onSkipFirstTimeSetup,
                )
            }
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
                        BackHandler { viewModel.onCancelSanitizeConsent() }
                        SanitizeConsentSheet(
                            state = state.pendingConsent,
                            onPublicQuestionChange = viewModel::onUpdateSanitizeDraft,
                            onApproveAndSend = viewModel::onApproveAndSendCloud,
                            onCancel = viewModel::onCancelSanitizeConsent,
                            onStripAttachment = viewModel::onStripSanitizeAttachment,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    state.showInspector -> {
                        BackHandler { viewModel.onToggleShowInspector(false) }
                        ExecutionInspectorSheet(
                            traces = state.traces,
                            onDismiss = { viewModel.onToggleShowInspector(false) },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    state.showSyncHub -> {
                        BackHandler {
                            if (state.syncHub.recoverySheet?.isOpen == true) {
                                viewModel.onDismissRecoverySheet()
                            } else {
                                viewModel.onToggleShowSyncHub(false)
                            }
                        }
                        SyncHubScreen(
                            state = state.syncHub,
                            onSignInGoogle = { viewModel.onSyncSignInGoogle(context) },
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
                            onBack = { viewModel.onToggleShowSyncHub(false) },
                            onGenerateRecoveryKey = viewModel::onGenerateRecoveryKey,
                            onCopyExportedEnvelope = { exported ->
                                val clipboard = context.getSystemService(ClipboardManager::class.java)
                                clipboard?.setPrimaryClip(ClipData.newPlainText("VaultLens Recovery Key", exported))
                                viewModel.onRecoveryEnvelopeCopied()
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    state.noteEditor != null &&
                        !(state.currentDestination == TopLevelDestination.CHATS &&
                            state.artifactWorkspace.isOpen &&
                            state.artifactWorkspace.activeTab == ArtifactWorkspaceTabKind.NOTE) -> {
                        BackHandler {
                            val ed = state.noteEditor
                            if (ed.dirty && !ed.isLocked) {
                                showDiscardNoteDialog = true
                            } else {
                                viewModel.onCloseNoteEditor()
                            }
                        }
                        MarkdownNoteEditorScreen(
                            state = state.noteEditor,
                            onTitleChange = viewModel::onEditorTitleChange,
                            onBodyChange = viewModel::onEditorBodyChange,
                            onTogglePreview = viewModel::onEditorTogglePreview,
                            onInsertSnippet = viewModel::onEditorInsertSnippet,
                            onSave = viewModel::onSaveNoteFromEditor,
                            onBack = viewModel::onCloseNoteEditor,
                            onToggleAllowCloudAi = viewModel::onEditorToggleAllowCloudAi,
                            onToggleAllowEncryptedSync = viewModel::onEditorToggleAllowEncryptedSync,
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
                                sheetPages = state.artifactWorkspaceSheetPages,
                                onSelectSheet = viewModel::onSelectWorkbookSheet,
                                associatedSource = associatedSource,
                                onAskAboutSource = viewModel::onAskAboutKnowledgeSource,
                                onSourcePageChange = viewModel::onKnowledgePageChange,
                                noteEditorState = state.noteEditor,
                                onNoteTitleChange = viewModel::onEditorTitleChange,
                                onNoteBodyChange = viewModel::onEditorBodyChange,
                                onNoteTogglePreview = viewModel::onEditorTogglePreview,
                                onNoteInsertSnippet = viewModel::onEditorInsertSnippet,
                                onNoteSave = viewModel::onSaveNoteFromEditor,
                                onNoteBack = viewModel::onCloseNoteEditor,
                                onNoteToggleAllowCloudAi = viewModel::onEditorToggleAllowCloudAi,
                                onNoteToggleAllowEncryptedSync = viewModel::onEditorToggleAllowEncryptedSync,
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
                                            val clipboard = context.getSystemService(ClipboardManager::class.java)
                                            clipboard?.setPrimaryClip(ClipData.newPlainText("VaultLens", outcome.payload))
                                        }
                                    }
                                },
                                onExportCsv = { block ->
                                    viewModel.onExportArtifactCsv(block) { outcome ->
                                        if (outcome.allowed && outcome.payload != null) {
                                            pendingCsvRequiresUnlockedVault = block.requiresSecureWindow ||
                                                block.provenance.storageTier == StorageTier.VAULT
                                            pendingCsvExportPayload = outcome.payload
                                            val safeName = block.title
                                                .replace(Regex("[^A-Za-z0-9._-]+"), "_")
                                                .trim('_')
                                                .take(48)
                                                .ifBlank { "vaultlens_export" }
                                            createCsvLauncher.launch("${safeName}.csv")
                                        } else {
                                            pendingCsvRequiresUnlockedVault = false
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
                                                onDismiss = { viewModel.onToggleShowNanoCard(false) },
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
                                            onRegenerate = viewModel::onRegenerateTurn,
                                            onEditAndResend = viewModel::onEditAndResendTurn,
                                            onSaveAsNote = viewModel::onSaveTurnAsNote,
                                            onCitationClick = viewModel::onCitationClick,
                                            onPickPhoto = {
                                                pickPhotoLauncher.launch(
                                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                                )
                                            },
                                            onPickDocument = {
                                                pickChatDocumentLauncher.launch(
                                                    arrayOf(
                                                        "application/pdf",
                                                        "text/plain",
                                                        "text/markdown",
                                                        "text/x-markdown",
                                                        "application/markdown",
                                                        "text/csv",
                                                        "text/comma-separated-values",
                                                        "application/csv",
                                                        "application/vnd.ms-excel",
                                                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                                                        "text/tab-separated-values",
                                                        "application/json",
                                                        "image/*",
                                                        "application/octet-stream",
                                                    )
                                                )
                                            },
                                            onDismissModeExplanation = viewModel::dismissModeExplanation,
                                            modifier = Modifier.weight(1f),
                                            onQuickActionAskLocal = viewModel::onQuickActionAskLocal,
                                            onQuickActionImportCsv = {
                                                pickChatDocumentLauncher.launch(
                                                    arrayOf(
                                                        "text/csv",
                                                        "text/comma-separated-values",
                                                        "application/csv",
                                                        "application/vnd.ms-excel",
                                                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                                        "text/tab-separated-values",
                                                        "text/plain",
                                                        "application/octet-stream",
                                                    )
                                                )
                                            },
                                            onQuickActionNewNote = viewModel::onOpenNewNoteEditor,
                                            onExternalLinkConfirmed = { url ->
                                                if (viewModel.onExternalLinkConfirmed(url)) {
                                                    runCatching {
                                                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                                                        context.startActivity(intent)
                                                    }
                                                }
                                            },
                                            onCopyTurnOrCode = { text ->
                                                if (viewModel.onCopyChatContent(text)) {
                                                    val clipboard = context.getSystemService(ClipboardManager::class.java)
                                                    clipboard?.setPrimaryClip(ClipData.newPlainText("VaultLens", text))
                                                }
                                            },
                                            evaluateUrlPolicy = { rawUrl, confirmed -> viewModel.evaluateSafeUrl(rawUrl, confirmed) },
                                            evaluateClipboardPolicy = { viewModel.evaluateSafeClipboardCopy() },
                                            onNewChat = viewModel::onNewChatThread,
                                            onRemoveAttachment = viewModel::onRemovePendingAttachment,
                                            onRemoveScopedContext = viewModel::onClearScopedContext,
                                            onStartDictation = {
                                                val granted = ContextCompat.checkSelfPermission(
                                                    context,
                                                    Manifest.permission.RECORD_AUDIO,
                                                ) == PackageManager.PERMISSION_GRANTED
                                                if (granted) {
                                                    viewModel.onStartDictation()
                                                } else {
                                                    recordAudioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                                }
                                            },
                                            onStopDictation = viewModel::onStopDictation,
                                            onDeleteThread = viewModel::onDeleteChatThread,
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
                                            activeArtifactTurnId = state.artifactWorkspace.selection?.turnId,
                                            onSelectCloudModel = viewModel::onSelectCloudModel,
                                            onGoogleSignInClick = { viewModel.onSyncSignInGoogle(context) },
                                            onOpenAccountProfile = { viewModel.onToggleShowSyncHub(true) },
                                            onTakeCameraPhoto = {
                                                val cameraDeclaredInManifest = runCatching {
                                                    context.packageManager
                                                        .getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
                                                        .requestedPermissions
                                                        ?.contains(Manifest.permission.CAMERA) == true
                                                }.getOrDefault(false)
                                                if (cameraDeclaredInManifest &&
                                                    ContextCompat.checkSelfPermission(
                                                        context,
                                                        Manifest.permission.CAMERA,
                                                    ) != PackageManager.PERMISSION_GRANTED
                                                ) {
                                                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                                                } else {
                                                    launchFullResCamera()
                                                }
                                            },
                                            onToggleAttachmentScanMode = viewModel::onToggleAttachmentScanMode,
                                            onToggleSpeakTurn = viewModel::onToggleSpeakTurn,
                                            onToggleLiveVoiceSession = {
                                                val audioGranted = ContextCompat.checkSelfPermission(
                                                    context,
                                                    Manifest.permission.RECORD_AUDIO,
                                                ) == PackageManager.PERMISSION_GRANTED
                                                if (state.chat.isLiveVoiceActive || audioGranted) {
                                                    viewModel.onToggleLiveVoiceSession()
                                                } else {
                                                    liveVoiceAudioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                                }
                                            },
                                            onToggleProtectedLocalAi = viewModel::onToggleProtectedLocalAi,
                                            onConfirmProtectedLocalAiPassword = viewModel::onConfirmProtectedLocalAiPassword,
                                            onDismissProtectedLocalAiPrompt = viewModel::onDismissProtectedLocalAiPrompt,
                                            onTogglePinThread = viewModel::onTogglePinThread,
                                            onThreadSearchQueryChange = viewModel::onThreadSearchQueryChange,
                                            onSelectThinkingMode = viewModel::onSelectThinkingMode,
                                            onCycleTtsSpeed = viewModel::onCycleTtsSpeed,
                                        )
                                    }
                                },
                                modifier = Modifier.fillMaxSize(),
                            )
                        }
                        TopLevelDestination.KNOWLEDGE -> {
                            KnowledgeBrowserScreen(
                                state = state.knowledge,
                                onQueryChange = viewModel::onKnowledgeQueryChange,
                                onFilterChange = viewModel::onKnowledgeFilterChange,
                                onImportFile = {
                                    pickKnowledgeDocumentLauncher.launch(
                                        arrayOf(
                                            "application/pdf",
                                            "text/plain",
                                            "text/markdown",
                                            "text/x-markdown",
                                            "application/markdown",
                                            "text/csv",
                                            "text/comma-separated-values",
                                            "application/csv",
                                            "application/vnd.ms-excel",
                                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                                            "text/tab-separated-values",
                                            "application/json",
                                            "image/*",
                                            "application/octet-stream",
                                        )
                                    )
                                },
                                onImportCsv = {
                                    pickKnowledgeDocumentLauncher.launch(
                                        arrayOf(
                                            "text/csv",
                                            "text/comma-separated-values",
                                            "application/csv",
                                            "application/vnd.ms-excel",
                                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                            "text/tab-separated-values",
                                            "text/plain",
                                            "application/octet-stream",
                                        )
                                    )
                                },
                                onSelectSource = viewModel::onSelectKnowledgeSource,
                                onDismissViewer = viewModel::onDismissSourceViewer,
                                onMoveToVault = viewModel::onMoveToVault,
                                onDeleteSource = viewModel::onDeleteNormalSource,
                                onPageChange = viewModel::onKnowledgePageChange,
                                onNewNote = viewModel::onOpenNewNoteEditor,
                                onEditNote = { noteId ->
                                    viewModel.onDismissSourceViewer()
                                    viewModel.onOpenNoteInEditor(noteId)
                                },
                                onAskAboutSource = viewModel::onAskAboutKnowledgeSource,
                                modifier = Modifier.fillMaxSize(),
                            )
                        }
                        TopLevelDestination.VAULT -> {
                            VaultScreen(
                                state = state.vault,
                                onUnlockWithPassphrase = viewModel::onUnlockVaultWithPassphrase,
                                onUnlockWithBiometric = {
                                    coroutineScope.launch {
                                        val cipher = viewModel.prepareBiometricUnlockCipher()
                                        if (cipher != null) {
                                            launchBiometricPrompt(
                                                title = "Unlock VaultLens Vault",
                                                subtitle = "Authenticate to unseal your hardware-wrapped Vault key",
                                                cipher = cipher,
                                                onAuthenticated = viewModel::onUnlockWithBiometricCipher,
                                                onFallbackError = viewModel::onUnlockWithBiometric,
                                            )
                                        } else {
                                            viewModel.onUnlockWithBiometric()
                                        }
                                    }
                                },
                                onLockNow = viewModel::onLockVaultNow,
                                onExportPackage = {
                                    viewModel.prepareVaultBackupExport { archiveJson ->
                                        pendingVaultBackupPayload = archiveJson
                                        createVaultBackupLauncher.launch("vaultlens_backup.vaultlens.json")
                                    }
                                },
                                onImportPackage = {
                                    pickVaultArchiveLauncher.launch(
                                        arrayOf("application/json", "application/octet-stream", "text/plain"),
                                    )
                                },
                                modifier = Modifier.fillMaxSize(),
                                onRevealSecret = viewModel::onRevealVaultSecret,
                                onHideSecret = viewModel::onHideVaultSecret,
                                onCreateSecret = viewModel::onCreateVaultSecret,
                                onCreateVaultNote = viewModel::onCreateVaultNote,
                                onOpenVaultPackage = viewModel::onOpenVaultPackage,
                                onDeleteVaultItem = viewModel::onDeleteVaultItem,
                                onEnableProtectedLocalAi = viewModel::onConfirmProtectedLocalAiPassword,
                                onDisableProtectedLocalAi = viewModel::onToggleProtectedLocalAi,
                                onCopySecretValue = { secretValue ->
                                    val clipboard = context.getSystemService(ClipboardManager::class.java)
                                    val clip = ClipData.newPlainText("VaultLens Secret", secretValue).apply {
                                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                            description.extras = PersistableBundle().apply {
                                                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                                            }
                                        }
                                    }
                                    clipboard?.setPrimaryClip(clip)
                                },
                            )
                        }
                        TopLevelDestination.SETTINGS -> {
                            SettingsScreen(
                                state = state.settings,
                                onToggleDeviceOnly = viewModel::onToggleDeviceOnly,
                                onSelectVaultTimeout = viewModel::onSelectVaultTimeout,
                                onToggleSync = viewModel::onToggleSyncSetting,
                                onOpenInspector = { viewModel.onToggleShowInspector(true) },
                                onExportBackup = {
                                    viewModel.prepareVaultBackupExport { archiveJson ->
                                        pendingVaultBackupPayload = archiveJson
                                        createVaultBackupLauncher.launch("vaultlens_backup.vaultlens.json")
                                    }
                                },
                                onImportBackup = {
                                    pickVaultArchiveLauncher.launch(
                                        arrayOf("application/json", "application/octet-stream", "text/plain"),
                                    )
                                },
                                onConfirmDeleteAll = viewModel::onDeleteAllLocalData,
                                modifier = Modifier.fillMaxSize(),
                                onSelectAppearanceMode = viewModel::onSelectAppearanceMode,
                                onToggleReducedMotion = viewModel::onToggleReducedMotion,
                                onOpenSyncHub = { viewModel.onToggleShowSyncHub(true) },
                                onOpenSetupWizard = viewModel::onOpenFirstTimeSetup,
                                onToggleBiometric = { enabled ->
                                    if (!enabled || !state.vault.isUnlocked || !state.vault.biometricAvailable) {
                                        viewModel.onToggleVaultBiometric(enabled)
                                    } else {
                                        coroutineScope.launch {
                                            val cipher = viewModel.prepareBiometricEnrollmentCipher()
                                            if (cipher != null) {
                                                launchBiometricPrompt(
                                                    title = "Enable Biometric Vault Unlock",
                                                    subtitle = "Confirm biometrics to wrap your Vault key in Android Keystore",
                                                    cipher = cipher,
                                                    onAuthenticated = viewModel::onCompleteEnableBiometric,
                                                    onFallbackError = { viewModel.onToggleVaultBiometric(false) },
                                                )
                                            } else {
                                                viewModel.onBiometricEnrollmentUnavailable()
                                            }
                                        }
                                    }
                                },
                                onSelectCloudModel = viewModel::onSelectCloudModel,
                                onToggleGrounding = viewModel::onToggleGroundingSetting,
                                onToggleUrlContext = viewModel::onToggleUrlContextSetting,
                                onToggleLiveVoice = viewModel::onToggleLiveVoiceSetting,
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
