package com.vaultlens.android.e2e

import android.content.Context
import android.os.Looper
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import com.vaultlens.android.bootstrap.FirebaseBackendPort
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.android.runtime.VaultLensAppContainer
import com.vaultlens.android.ui.AuthorizedSheetTab
import com.vaultlens.android.ui.AuthorizedWorkbookFacade
import com.vaultlens.android.ui.DeterministicDatasetBinding
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ProposalGroundingMode
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.contracts.RichResponseEnvelopeProposal
import com.vaultlens.core.contracts.RichResponseProposal
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.policy.StrictState
import com.vaultlens.core.sync.AccountScopeState
import com.vaultlens.core.sync.DurableSyncOutbox
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.tools.CsvDatasetParser
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Pass2LifecycleJourneyTest {

    private lateinit var container: VaultLensAppContainer
    private lateinit var vmStore: ViewModelStore
    private lateinit var vm: VaultLensWorkspaceViewModel

    @Before
    fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        app.deleteDatabase("vaultlens.db")
        container = VaultLensAppContainer(
            app,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        vmStore = ViewModelStore()
        vm = ViewModelProvider(
            vmStore,
            VaultLensWorkspaceViewModel.factory(container),
        )[VaultLensWorkspaceViewModel::class.java]
        waitUntil { vm.state.value.settings.privacyAuditSummary.isNotBlank() }
    }

    @After
    fun tearDown() {
        vmStore.clear()
        container.db.close()
        RuntimeEnvironment.getApplication().deleteDatabase("vaultlens.db")
    }

    private fun waitUntil(timeoutMs: Long = 8_000L, detail: () -> String = { "" }, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            if (condition()) return
            Thread.sleep(25)
        }
        shadowOf(Looper.getMainLooper()).idle()
        val extra = detail().takeIf { it.isNotBlank() }?.let { " ($it)" }.orEmpty()
        assertTrue("Timed out after ${timeoutMs}ms waiting for condition$extra", condition())
    }

    private fun validPngBytes(): ByteArray = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
    )

    private fun validJpegBytes(): ByteArray = byteArrayOf(
        0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x00, 0x10,
    )

    @Test
    fun `chat thread switching restores turns and mode, clears draft attachment, and excludes Vault turns from SQLite`() = runBlocking {
        vm.onChatDraftChanged("Inspect turbine pressure log")
        vm.onSendChat()
        waitUntil {
            val id = vm.state.value.chat.activeChatId
            vm.state.value.chat.threads.any { it.chatId == id && it.title.startsWith("Inspect turbine") } &&
                !vm.state.value.chat.isGenerating
        }
        val firstChatId = vm.state.value.chat.activeChatId
        waitUntil {
            runBlocking {
                container.db.chatDao().listTurnsForChat(container.profileId, firstChatId)
                    .any { it.isUser && it.markdownBody.contains("Inspect turbine") }
            }
        }

        // Open a second thread, attach an image, then switch back to first thread
        vm.onNewChatThread()
        waitUntil { vm.state.value.chat.activeChatId != firstChatId }
        val secondChatId = vm.state.value.chat.activeChatId
        vm.onAttachImage("field.png", "image/png", validPngBytes(), 100, 100)
        assertNotNull(vm.state.value.pendingImageName)

        vm.onSelectChatThread(firstChatId)
        waitUntil {
            vm.state.value.chat.activeChatId == firstChatId &&
                vm.state.value.chat.turns.any { it.isUser && it.markdownBody.contains("Inspect turbine") }
        }
        assertNull("Pending image from second thread must clear on thread switch", vm.state.value.pendingImageName)
        assertEquals(ComposerMode.AUTO.name, vm.state.value.chat.selectedModeId)

        // Unlock Vault and attach a Vault image to second thread -> must NEVER persist Vault turn to ChatDao
        vm.onSelectChatThread(secondChatId)
        waitUntil { vm.state.value.chat.activeChatId == secondChatId }
        vm.onUnlockVaultWithPassphrase("vault-pass-chat-isolation")
        waitUntil { vm.state.value.vault.isUnlocked }

        vm.onAttachImage("vault_badge.png", "image/png", validPngBytes(), 120, 120)
        vm.onChatDraftChanged("Analyze confidential vault_badge secret")
        vm.onSendChat()
        waitUntil { !vm.state.value.chat.isGenerating && vm.state.value.chat.turns.isNotEmpty() }

        val persistedSecondTurns = container.db.chatDao().listTurnsForChat(container.profileId, secondChatId)
        assertTrue("Vault-tainted turn must not be written to SQLite", persistedSecondTurns.isEmpty())
    }

    @Test
    fun `downgrading synced note to Local Only quarantines pending outbox rows`() = runBlocking {
        vm.onToggleDeviceOnly(false)
        waitUntil { container.deviceOnlyStore.state.value == StrictState.ONLINE_ALLOWED }
        container.accountScopeManager.onGoogleAuthenticated(
            uid = "user-sync-quarantine",
            providerId = AccountScopeState.GOOGLE_PROVIDER_ID,
            isAnonymous = false,
            email = "sync@example.com",
            displayName = "Field Tech",
        )
        container.accountScopeManager.setNormalSyncOptIn(true)
        assertTrue(
            "Debug build with google-services.json must enable syncReleaseEnabled",
            container.syncEngine.syncReleaseEnabled,
        )
        vm.onOpenNewNoteEditor()
        vm.onEditorTitleChange("Pump Checklist")
        vm.onEditorBodyChange("Step 1: Verify seal pressure.")
        vm.onEditorToggleAllowCloudAi(true)
        vm.onEditorToggleAllowEncryptedSync(true)
        vm.onSaveNoteFromEditor()

        waitUntil {
            runBlocking {
                container.db.normalRecordDao().listByProfile(container.profileId)
                    .any { it.title == "Pump Checklist" }
            }
        }
        val created = container.db.normalRecordDao().listByProfile(container.profileId)
            .first { it.title == "Pump Checklist" }

        waitUntil {
            runBlocking {
                container.db.outboxDao().listByProfile(container.profileId)
                    .any { it.recordId == created.id && it.state == DurableSyncOutbox.STATE_PENDING }
            }
        }

        // Downgrade to Local Only (Cloud AI OFF / Encrypted Sync OFF)
        vm.onOpenNoteInEditor(created.id)
        waitUntil { vm.state.value.noteEditor?.noteId == created.id }
        vm.onEditorBodyChange("Step 1: Keep strictly local.")
        vm.onEditorToggleAllowCloudAi(false)
        vm.onSaveNoteFromEditor()

        waitUntil {
            runBlocking {
                container.db.normalRecordDao().getById(container.profileId, created.id)?.revision == 2L
            }
        }
        val downgraded = container.db.normalRecordDao().getById(container.profileId, created.id)!!
        assertEquals(EgressPolicy.NEVER.name, downgraded.egressPolicy)
        assertEquals(SyncPolicy.NEVER.name, downgraded.syncPolicy)

        waitUntil {
            runBlocking {
                container.db.outboxDao().listByProfile(container.profileId)
                    .filter { it.recordId == created.id }
                    .all { it.state == DurableSyncOutbox.STATE_QUARANTINED }
            }
        }
    }

    @Test
    fun `vault BOM archive imports across distinct device passphrase while Vault is locked`() = runBlocking {
        val archivePass = "Archive-Pass-Alpha-1"
        val devicePassB = "Device-Pass-Beta-2"

        vm.onUnlockVaultWithPassphrase(archivePass)
        waitUntil { vm.state.value.vault.isUnlocked && vm.state.value.vault.isVaultInitialized }
        vm.onCreateVaultSecret("Field Token", "tok-999-xyz")
        vm.onCreateVaultNote()
        vm.onEditorTitleChange("Private Ops")
        vm.onEditorBodyChange("Confidential rotor calibration table.")
        vm.onSaveNoteFromEditor()
        waitUntil {
            vm.state.value.vault.secrets.any { it.label == "Field Token" } &&
                vm.state.value.vault.packages.any { it.label == "Private Ops" }
        }

        val exportedJson = vm.exportVaultBackupJson()
        assertNotNull(exportedJson)
        val bomArchiveBytes = ("\uFEFF" + exportedJson!!).toByteArray(Charsets.UTF_8)

        // Wipe local Vault and re-initialize with a DIFFERENT device passphrase, then lock Vault
        vm.onDeleteAllLocalData()
        waitUntil(
            detail = {
                "isInit=${vm.state.value.vault.isVaultInitialized}, isUnlocked=${vm.state.value.vault.isUnlocked}, " +
                    "settingsBusy=${vm.state.value.settings.isBusy}, status=${vm.state.value.settings.recentActionStatus}"
            },
        ) { !vm.state.value.vault.isVaultInitialized && !vm.state.value.vault.isUnlocked }
        vm.onUnlockVaultWithPassphrase(devicePassB)
        waitUntil { vm.state.value.vault.isUnlocked && vm.state.value.vault.isVaultInitialized }
        vm.onLockVaultNow()
        waitUntil { !vm.state.value.vault.isUnlocked }

        // Import Pass-A BOM archive while providing Pass-B for local Vault envelope
        val imported = vm.importVaultBackupArchive(
            bytes = bomArchiveBytes,
            passphrase = archivePass,
            deviceVaultPassphrase = devicePassB,
        )
        assertTrue(
            "Cross-passphrase BOM archive import failed: ${vm.state.value.vault.errorMessage}",
            imported,
        )
        waitUntil {
            vm.state.value.vault.isUnlocked &&
                vm.state.value.vault.secrets.any { it.label == "Field Token" } &&
                vm.state.value.vault.packages.any { it.label == "Private Ops" }
        }

        // Verify records re-open cleanly after lock/unlock under devicePassB
        vm.onLockVaultNow()
        waitUntil { !vm.state.value.vault.isUnlocked }
        vm.onUnlockVaultWithPassphrase(devicePassB)
        waitUntil(
            detail = {
                "unlocked=${vm.state.value.vault.isUnlocked}, err=${vm.state.value.vault.errorMessage}, " +
                    "secrets=${vm.state.value.vault.secrets.map { it.label }}, " +
                    "packages=${vm.state.value.vault.packages.map { it.label }}"
            },
        ) {
            vm.state.value.vault.isUnlocked &&
                vm.state.value.vault.secrets.any { it.label == "Field Token" } &&
                vm.state.value.vault.packages.any { it.label == "Private Ops" }
        }
    }

    @Test
    fun `document import records blob manifest, Move to Vault preserves active VaultAccessScope epoch, and delete cleans blob`() = runBlocking {
        vm.onUnlockVaultWithPassphrase("move-to-vault-pass-11")
        waitUntil { vm.state.value.vault.isUnlocked }

        var importedOk = false
        val docBytes = "Hydraulic valve spec SHEET\nNominal PSI: 2400".toByteArray(Charsets.UTF_8)
        vm.onImportDocument(
            filename = "hydraulic_spec.txt",
            mime = "text/plain",
            bytes = docBytes,
            attachToChatScope = false,
        ) { importedOk = it }
        waitUntil {
            importedOk && vm.state.value.knowledge.sources.any { it.title == "hydraulic_spec.txt" }
        }
        val sourceId = vm.state.value.knowledge.sources.first { it.title == "hydraulic_spec.txt" }.sourceId

        val manifests = container.db.blobManifestDao().listForRecord(container.profileId, sourceId)
        assertEquals(1, manifests.size)
        val blobChecksum = manifests.first().checksum
        assertTrue(container.blobStore.hasNormalBlob(blobChecksum))

        val epochBefore = container.epochStore.epoch.value
        vm.onMoveToVault(sourceId)
        waitUntil(
            detail = {
                "vaultErr=${vm.state.value.vault.errorMessage}, status=${vm.state.value.chat.statusAnnouncement}, " +
                    "sources=${vm.state.value.knowledge.sources.map { it.title }}, " +
                    "packages=${vm.state.value.vault.packages.map { it.label }}"
            },
        ) {
            vm.state.value.knowledge.sources.none { it.sourceId == sourceId && !it.isVault } &&
                vm.state.value.vault.packages.any { it.label == "hydraulic_spec.txt" }
        }

        val epochAfter = container.epochStore.epoch.value
        assertTrue("Move to Vault must bump policy epoch", epochAfter > epochBefore)
        val reboundAccess = container.vaultSession.currentAccess(epochAfter)
        assertNotNull("Active VaultAccessScope must rebind to bumped epoch after Move to Vault", reboundAccess)

        // Delete a second normal document and confirm its blob manifest & blob file are cleaned
        var secondOk = false
        vm.onImportDocument(
            filename = "delete_me.txt",
            mime = "text/plain",
            bytes = "Temporary diagnostic note 889".toByteArray(Charsets.UTF_8),
            attachToChatScope = false,
        ) { secondOk = it }
        waitUntil {
            secondOk && vm.state.value.knowledge.sources.any { it.title == "delete_me.txt" }
        }
        val secondId = vm.state.value.knowledge.sources.first { it.title == "delete_me.txt" }.sourceId
        val secondChecksum = container.db.blobManifestDao().listForRecord(container.profileId, secondId).first().checksum
        assertTrue(container.blobStore.hasNormalBlob(secondChecksum))

        vm.onDeleteNormalSource(secondId)
        waitUntil {
            vm.state.value.knowledge.sources.none { it.sourceId == secondId }
        }
        waitUntil {
            runBlocking {
                container.db.blobManifestDao().listForRecord(container.profileId, secondId).isEmpty() &&
                    !container.blobStore.hasNormalBlob(secondChecksum)
            }
        }
    }

    @Test
    fun `sanitize consent reveals local original, strips photo attachment, and serializes Device Only toggles`() = runBlocking {
        // Device Only starts with zero cloud-capable options and sendDisabledReason active when Nano 4 is unavailable
        assertTrue(vm.state.value.chat.isDeviceOnly)
        assertTrue(vm.state.value.chat.composerModes.none { it.isCloudCapable })
        assertNotNull(vm.state.value.chat.sendDisabledReason)

        // Rapid back-to-back toggles serialize cleanly via mutex to final target state
        val epochBeforeToggles = container.epochStore.epoch.value
        vm.onToggleDeviceOnly(false)
        vm.onToggleDeviceOnly(true)
        vm.onToggleDeviceOnly(false)
        waitUntil {
            container.epochStore.epoch.value >= epochBeforeToggles + 3L &&
                container.deviceOnlyStore.state.value == StrictState.ONLINE_ALLOWED &&
                !vm.state.value.chat.isDeviceOnly
        }
        assertNull(vm.state.value.chat.sendDisabledReason)

        // 1. Direct-send SANITIZE_CLOUD auto-redacts PII locally and records exact sanitized payload in sentPayloads
        vm.onSelectComposerMode(ComposerMode.SANITIZE_CLOUD.name)
        vm.onChatDraftChanged("Email tech@example.com about transformer tap")
        vm.onSendChat()
        waitUntil {
            !vm.state.value.chat.isGenerating &&
                vm.state.value.chat.sentPayloads.isNotEmpty()
        }
        assertFalse("Direct-send must not block on modal consent sheet", vm.state.value.pendingConsent.isOpen)
        val sentPayload = vm.state.value.chat.sentPayloads.first()
        assertTrue(sentPayload.sentToModelText.contains("[EMAIL_1]"))
        assertFalse(sentPayload.sentToModelText.contains("tech@example.com"))
        assertEquals(1, sentPayload.redactionCount)

        // 2. Explicit SanitizeConsentSheet flow reveals local original, strips photo attachment, and closes on Device Only
        vm.onAttachImage("breaker.jpg", "image/jpeg", validJpegBytes(), 200, 150)
        vm.onChatDraftChanged("Contact alice@example.com about breaker panel")
        vm.openSanitizeConsentPreview()

        waitUntil { vm.state.value.pendingConsent.isOpen }
        val consent = vm.state.value.pendingConsent
        assertEquals("Contact alice@example.com about breaker panel", consent.originalQuestion)
        assertFalse("Sanitized draft must mask email", consent.sanitizedDraft.contains("alice@example.com"))
        assertEquals("breaker.jpg (200x150)", consent.attachedImageLabel)

        vm.onStripSanitizeAttachment()
        assertNull("Stripping photo removes attachedImageLabel", vm.state.value.pendingConsent.attachedImageLabel)

        vm.onToggleDeviceOnly(true)
        waitUntil {
            container.deviceOnlyStore.state.value == StrictState.STRICT_READY &&
                vm.state.value.chat.isDeviceOnly &&
                !vm.state.value.pendingConsent.isOpen
        }
        assertTrue(vm.state.value.chat.composerModes.none { it.isCloudCapable })
        assertNotNull(vm.state.value.chat.sendDisabledReason)
    }

    @Test
    fun `inline ArtifactWorkspace NOTE tab clears noteEditor on tab switch or close and workbook sheet paging updates rows`() = runBlocking {
        // 1. Create a local note and open its auto-generated SourcePreview card in ArtifactWorkspace
        vm.onOpenNewNoteEditor()
        vm.onEditorTitleChange("Rotor Inspection Memo")
        vm.onEditorBodyChange("Bearing clearance nominal at 0.12mm.")
        vm.onSaveNoteFromEditor()
        waitUntil {
            vm.state.value.knowledge.sources.any { it.title == "Rotor Inspection Memo" }
        }
        val noteSourceId = vm.state.value.knowledge.sources.first { it.title == "Rotor Inspection Memo" }.sourceId
        vm.onCloseNoteEditor()
        assertNull(vm.state.value.noteEditor)

        vm.onChatDraftChanged("Rotor Inspection Memo")
        vm.onSendChat()
        waitUntil {
            !vm.state.value.chat.isGenerating &&
                vm.state.value.chat.turns.any { !it.isUser && it.richBlocks.isNotEmpty() }
        }
        val noteTurn = vm.state.value.chat.turns.last { !it.isUser }
        val noteBlock = noteTurn.richBlocks.first { it.provenance.sourceRecordId == noteSourceId }

        vm.onOpenArtifactWorkspace(noteTurn.turnId, noteBlock.blockId, ArtifactWorkspaceTabKind.NOTE)
        waitUntil {
            vm.state.value.artifactWorkspace.isOpen &&
                vm.state.value.artifactWorkspace.activeTab == ArtifactWorkspaceTabKind.NOTE &&
                vm.state.value.noteEditor?.noteId == noteSourceId
        }

        // Switching from NOTE -> SOURCE inside ArtifactWorkspace must clear noteEditor so fullscreen editor never hijacks CHATS
        vm.onSelectArtifactWorkspaceTab(ArtifactWorkspaceTabKind.SOURCE)
        assertEquals(ArtifactWorkspaceTabKind.SOURCE, vm.state.value.artifactWorkspace.activeTab)
        assertNull("Switching away from inline NOTE tab must clear noteEditor", vm.state.value.noteEditor)

        // Re-enter NOTE tab, then close ArtifactWorkspace -> must also clear noteEditor
        vm.onSelectArtifactWorkspaceTab(ArtifactWorkspaceTabKind.NOTE)
        waitUntil { vm.state.value.noteEditor?.noteId == noteSourceId }
        vm.onCloseArtifactWorkspace()
        assertFalse(vm.state.value.artifactWorkspace.isOpen)
        assertNull("Closing ArtifactWorkspace from NOTE tab must clear noteEditor", vm.state.value.noteEditor)

        // 2. Multi-sheet AuthorizedWorkbookFacade populates distinct sheetPages and updates rows on sheet switch
        var csvOk = false
        val sheet1Csv = "Dept,Cost\nOps,100.00\nQA,50.00"
        val sheet2Csv = "Region,Revenue\nNorth,420.00\nSouth,310.00\nWest,190.00"
        vm.onImportDocument(
            filename = "workbook.csv",
            mime = "text/csv",
            bytes = sheet1Csv.toByteArray(Charsets.UTF_8),
            attachToChatScope = false,
        ) { csvOk = it }
        waitUntil { csvOk && vm.state.value.knowledge.sources.any { it.title == "workbook.csv" } }
        val csvRecordId = vm.state.value.knowledge.sources.first { it.title == "workbook.csv" }.sourceId

        val parsedSheet1 = CsvDatasetParser.parse(sheet1Csv.toByteArray(Charsets.UTF_8))
        val parsedSheet2 = CsvDatasetParser.parse(sheet2Csv.toByteArray(Charsets.UTF_8))
        vm.registerDeterministicDatasetBinding(
            DeterministicDatasetBinding(
                handle = "res_wb_1",
                profileId = container.profileId,
                policyEpoch = container.epochStore.epoch.value,
                sourceRecordId = csvRecordId,
                sourceTitle = "workbook.csv",
                sourceRevision = 1L,
                storageTier = StorageTier.NORMAL,
                parsedTable = parsedSheet1,
                workbookFacade = object : AuthorizedWorkbookFacade {
                    override val sheets = listOf(
                        AuthorizedSheetTab("s_cost", "Costs", parsedSheet1),
                        AuthorizedSheetTab("s_rev", "Revenue", parsedSheet2),
                    )
                },
            )
        )

        val wbEpoch = container.epochStore.epoch.value
        val evTable = EvidenceTable(container.profileId, wbEpoch)
        val evHandle = evTable.register(
            RetrievedEvidence(csvRecordId, 1L, 1L, StorageTier.NORMAL, "workbook.csv", sheet1Csv, 1.0)
        )
        val wbTurnId = "44444444-4444-4444-8444-444444444444"
        val wbProposal = RichResponseEnvelopeProposal(
            schemaVersion = RichProposalCaps.SUPPORTED_SCHEMA_VERSION,
            blocks = listOf(
                RichResponseProposal.DataTableProposal(
                    blockId = "wb_tbl_1",
                    title = "Workbook Table",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = evHandle,
                    resultHandle = "res_wb_1",
                )
            ),
        )
        vm.processChatEvent(
            event = com.vaultlens.core.ai.ChatRunEvent.Completed(
                key = com.vaultlens.core.ai.ChatRunKey(
                    profileId = container.profileId,
                    chatId = vm.state.value.chat.activeChatId,
                    turnId = wbTurnId,
                    attemptId = "55555555-5555-4555-8555-555555555555",
                    policyEpoch = wbEpoch,
                ),
                finalText = "Workbook summary ready.",
                citations = evTable.allEntries(),
                trace = com.vaultlens.core.ai.ExecutionTrace(
                    traceId = "66666666-6666-4666-8666-666666666666",
                    attemptId = "55555555-5555-4555-8555-555555555555",
                    policyEpoch = wbEpoch,
                    requestedComposerMode = ComposerMode.AUTO,
                    effectiveSdkMode = com.vaultlens.core.contracts.RequestedSdkMode.ONLY_ON_DEVICE,
                    observedSource = com.vaultlens.core.contracts.ObservedInferenceSource.ON_DEVICE,
                    routeReason = "test-workbook",
                    redactionApplied = false,
                    toolCallCount = 1,
                    firstTokenDurationMs = 10L,
                    totalDurationMs = 20L,
                    status = com.vaultlens.core.ai.TraceStatus.COMPLETED,
                ),
            ),
            proposal = wbProposal,
            evidenceTable = evTable,
        )
        assertTrue(vm.state.value.richBlocksByTurnId[wbTurnId]?.isNotEmpty() == true)

        vm.onOpenArtifactWorkspace(wbTurnId, "wb_tbl_1", ArtifactWorkspaceTabKind.SHEET)
        assertEquals(2, vm.state.value.artifactWorkspaceSheetPages.size)
        assertEquals(2, vm.state.value.artifactWorkspaceSheetPages["s_cost"]?.totalRowCount)
        assertEquals(3, vm.state.value.artifactWorkspaceSheetPages["s_rev"]?.totalRowCount)

        vm.onSelectWorkbookSheet("s_rev")
        val updatedActive = vm.state.value.artifactWorkspace.activeBlock as RichArtifactBlockUi.DataTableBlockUi
        assertEquals(3, updatedActive.totalRowCount)
        assertEquals("Region", updatedActive.columns.first().name)
    }
}
