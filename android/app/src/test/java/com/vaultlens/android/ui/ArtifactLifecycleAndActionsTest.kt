package com.vaultlens.android.ui

import android.os.Looper
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import com.vaultlens.android.bootstrap.FirebaseBackendPort
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.android.runtime.VaultLensAppContainer
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatRunKey
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.ai.ExecutionTrace
import com.vaultlens.core.ai.TraceStatus
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.ProposalGroundingMode
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.RichResponseEnvelopeProposal
import com.vaultlens.core.contracts.RichResponseProposal
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultEnvelopeEntity
import com.vaultlens.core.tools.CsvDatasetParser
import com.vaultlens.core.tools.DeterministicAnalyticsEngine
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.tools.AnalyticsQueryPlan
import com.vaultlens.core.tools.AggregateOp
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactProvenanceFooterUi
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.DataTableCellUi
import com.vaultlens.core.ui.artifact.DataTableColumnUi
import com.vaultlens.core.ui.artifact.DataTableRowUi
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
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
import java.math.BigDecimal

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ArtifactLifecycleAndActionsTest {

    private lateinit var container: VaultLensAppContainer
    private lateinit var vmStore: ViewModelStore
    private lateinit var vm: VaultLensWorkspaceViewModel
    private val chatId = "77777777-7777-4777-8777-777777777777"

    @Before
    fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        app.deleteDatabase("vaultlens.db")
        container = VaultLensAppContainer(
            app,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        vmStore = ViewModelStore()
        vm = ViewModelProvider(
            vmStore,
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : androidx.lifecycle.ViewModel> create(modelClass: Class<T>): T =
                    VaultLensWorkspaceViewModel(container, initialRichResponsesEnabled = true) as T
            },
        )[VaultLensWorkspaceViewModel::class.java]
        drainMainAndIo()
    }

    @After
    fun tearDown() {
        vmStore.clear()
        container.db.close()
        RuntimeEnvironment.getApplication().deleteDatabase("vaultlens.db")
    }

    private fun drainMainAndIo() {
        Thread.sleep(60)
        shadowOf(Looper.getMainLooper()).idle()
    }

    @Test
    fun `Ask about this view attaches removable scoped context pill without auto sending`() = runBlocking {
        val recId = "88888888-8888-4888-8888-888888888888"
        seedNormalRecord(recId, title = "Q3 Ledger", egress = "NEVER")
        val block = sampleTableBlock(blockId = "tbl-1", sourceRecordId = recId, tier = StorageTier.NORMAL)

        vm.onSelectChatThread(chatId)
        val turnsBefore = vm.state.value.chat.turns.size
        vm.onAskAboutArtifactView(
            block = block,
            activeTab = ArtifactWorkspaceTabKind.TABLE,
            selectedDetailLabel = "Travel 55.00",
        )
        drainMainAndIo()

        val chip = vm.state.value.chat.scopedContext
        assertNotNull(chip)
        assertTrue(chip!!.label.contains("Scoped:"))
        assertTrue(chip.label.contains("Q3 Table"))
        assertTrue(chip.label.contains("Table"))
        assertFalse(vm.state.value.chat.isGenerating)
        assertEquals(turnsBefore, vm.state.value.chat.turns.size)

        vm.onClearScopedContext()
        assertNull(vm.state.value.chat.scopedContext)
    }

    @Test
    fun `scoped follow-up retains prefix past 6 turns and enforces VAULT and NEVER policy flags`() = runBlocking {
        val neverRecId = "88888888-8888-4888-8888-888888888899"
        seedNormalRecord(neverRecId, title = "Never Ledger", egress = "NEVER")
        container.deviceOnlyStore.setDeviceOnlyEnabled(false, container.epochStore, container.profileId)
        drainMainAndIo()

        vm.onSelectChatThread(chatId)
        // Populate 7 turns so thread has >= 6 prior turns
        repeat(7) { idx ->
            val tKey = ChatRunKey(container.profileId, chatId, "hist-$idx", "att-$idx", container.epochStore.epoch.value)
            vm.processChatEvent(
                ChatRunEvent.Completed(
                    key = tKey,
                    finalText = "Prior answer $idx",
                    citations = emptyList(),
                    trace = sampleTrace(tKey, ObservedInferenceSource.ON_DEVICE),
                )
            )
        }
        drainMainAndIo()
        assertEquals(7, vm.state.value.chat.turns.size)

        val neverBlock = sampleTableBlock(
            blockId = "tbl-never-follow",
            sourceRecordId = neverRecId,
            tier = StorageTier.NORMAL,
            policyEpoch = container.epochStore.epoch.value,
        )
        vm.onAskAboutArtifactView(neverBlock, ArtifactWorkspaceTabKind.TABLE, "Travel 55.00")
        vm.onChatDraftChanged("Explain Travel row")
        vm.onSendChat()
        delay(80)
        drainMainAndIo()

        val lastReqField = VaultLensWorkspaceViewModel::class.java.getDeclaredField("lastTurnRequest").apply {
            isAccessible = true
        }
        val capturedReq = lastReqField.get(vm) as com.vaultlens.core.ai.ChatTurnRequest
        assertEquals(6, capturedReq.hostConversationHistory.size)
        assertTrue(capturedReq.hostConversationHistory.last().startsWith("[Scoped Artifact Context] Scoped:"))
        assertFalse("NEVER-egress scoped context must forbid publicEligible", capturedReq.publicEligible)

        // Ensure first run is idle before dispatching second turn
        vm.onStopGeneration()
        vm.onCancelSanitizeConsent()
        delay(80)
        drainMainAndIo()

        // Also verify VAULT-scoped follow-up sets vaultActive = true even when currentDestination == CHATS
        val pass = "vault-follow-pass"
        val env = KeyEnvelopeService.createKeyEnvelope(pass, container.namespace)
        container.vaultSession.unlock(container.profileId, pass, env, container.epochStore.epoch.value)
        delay(80)
        drainMainAndIo()
        val vaultBlock = sampleTableBlock(
            blockId = "tbl-vault-follow",
            sourceRecordId = "eeee5555-5555-4555-8555-555555555555",
            tier = StorageTier.VAULT,
            policyEpoch = container.epochStore.epoch.value,
        )
        vm.onAskAboutArtifactView(vaultBlock, ArtifactWorkspaceTabKind.TABLE)
        vm.onChatDraftChanged("Check sealed variance")
        vm.onSendChat()
        delay(120)
        drainMainAndIo()

        val vaultReq = lastReqField.get(vm) as com.vaultlens.core.ai.ChatTurnRequest
        assertTrue("VAULT-scoped follow-up must set vaultActive=true", vaultReq.vaultActive)
        assertFalse("VAULT-scoped follow-up must set publicEligible=false", vaultReq.publicEligible)
    }

    @Test
    fun `policy-gated copy and CSV export reject secret and never-egress and escape formulas when permitted`() = runBlocking {
        val secretRecId = "99999999-9999-4999-8999-999999999991"
        val neverRecId = "99999999-9999-4999-8999-999999999992"
        val cloudRecId = "99999999-9999-4999-8999-999999999993"
        seedNormalRecord(neverRecId, title = "Private Ledger", egress = "NEVER")
        seedNormalRecord(cloudRecId, title = "Public Ledger", egress = "APPROVED_CLOUD")

        val secretBlock = RichArtifactBlockUi.SourcePreviewBlockUi(
            blockId = "src-secret",
            title = "Secret Preview",
            sourceId = secretRecId,
            sourceTitle = "API Key",
            sourceKind = "SECRET",
            excerpt = "sk-secret",
            revision = 1L,
            egressPolicyLabel = "NEVER",
            provenance = ArtifactProvenanceFooterUi(
                observedSource = ObservedInferenceSource.ON_DEVICE,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                storageTier = StorageTier.VAULT,
                sourceRecordId = secretRecId,
                sourceRevision = 1L,
                policyEpoch = 0L,
            ),
            availableTabs = listOf(ArtifactWorkspaceTabKind.SOURCE),
        )
        val neverBlock = sampleTableBlock("tbl-never", neverRecId, StorageTier.NORMAL)
        val cloudFormulaBlock = sampleTableBlock(
            blockId = "tbl-cloud",
            sourceRecordId = cloudRecId,
            tier = StorageTier.NORMAL,
            firstCell = "=HYPERLINK(\"https://evil.example\")",
            secondCell = "+SUM(A1:A2)",
        )

        // Even online, SECRET and NEVER-egress reject copy and export
        container.deviceOnlyStore.setDeviceOnlyEnabled(false, container.epochStore, container.profileId)
        drainMainAndIo()

        val secretCopy = vm.copyArtifactWithPolicy(secretBlock)
        val secretExport = vm.exportArtifactCsvWithPolicy(secretBlock)
        assertFalse(secretCopy.allowed)
        assertFalse(secretExport.allowed)

        val neverCopy = vm.copyArtifactWithPolicy(neverBlock)
        val neverExport = vm.exportArtifactCsvWithPolicy(neverBlock)
        assertFalse(neverCopy.allowed)
        assertFalse(neverExport.allowed)

        // Permitted online APPROVED_CLOUD export succeeds and neutralizes leading formula prefixes
        val cloudCopy = vm.copyArtifactWithPolicy(cloudFormulaBlock)
        val cloudExport = vm.exportArtifactCsvWithPolicy(cloudFormulaBlock)
        assertTrue(cloudCopy.allowed)
        assertTrue(cloudExport.allowed)
        val csv = cloudExport.payload.orEmpty()
        assertTrue(csv.contains("'=HYPERLINK"))
        assertTrue(csv.contains("'+SUM(A1:A2)"))
    }

    @Test
    fun `Save as Note preserves strictest ancestor storage and egress policy`() = runBlocking {
        val neverRecId = "aaaa1111-1111-4111-8111-111111111111"
        seedNormalRecord(neverRecId, title = "Never Ledger", egress = "NEVER")
        val normalNeverBlock = sampleTableBlock("tbl-save-never", neverRecId, StorageTier.NORMAL)

        val normalSaved = vm.saveArtifactAsNote(normalNeverBlock)
        assertTrue(normalSaved.allowed)
        val savedRow = container.db.normalRecordDao().getById(container.profileId, normalSaved.savedRecordId!!)
        assertNotNull(savedRow)
        assertEquals("NORMAL", savedRow!!.storageTier)
        assertEquals("NEVER", savedRow.egressPolicy)

        // Unlock Vault and verify VAULT-derived artifact saves strictly as sealed Vault envelope (never Normal)
        val pass = "vault-pass-123"
        val env = KeyEnvelopeService.createKeyEnvelope(pass, container.namespace)
        container.db.settingDao().upsert(
            SettingEntity("vault:key_envelope", "string", stringValue = Json.encodeToString(env))
        )
        container.vaultSession.unlock(container.profileId, pass, env, container.epochStore.epoch.value)
        drainMainAndIo()

        val vaultRecId = "bbbb2222-2222-4222-8222-222222222222"
        val access = container.vaultSession.currentAccess(container.epochStore.epoch.value)!!
        val pkg = VaultPackage(
            value = VaultPackageEntry(
                metadata = RecordMetadata(
                    id = vaultRecId,
                    profileId = container.profileId,
                    revision = 1L,
                    kind = RecordKind.DATASET,
                    origin = RecordOrigin.CAPTURED,
                    state = RecordState.ACTIVE,
                    policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L),
                    createdAt = "2026-11-29T10:00:00Z",
                    updatedAt = "2026-11-29T10:00:00Z",
                ),
                title = "Vault Budget",
                capturedAt = "2026-11-29T10:00:00Z",
                text = "Category,Amount\nTravel,55.00",
            )
        )
        val sealed = VaultPackageCodec.sealPackage(container.vaultCipher, access, pkg)
        container.db.vaultEnvelopeDao().upsert(
            VaultEnvelopeEntity(container.profileId, vaultRecId, 1L, 1, sealed)
        )

        val vaultBlock = sampleTableBlock(
            blockId = "tbl-vault",
            sourceRecordId = vaultRecId,
            tier = StorageTier.VAULT,
            policyEpoch = container.epochStore.epoch.value,
        )
        val vaultSaved = vm.saveArtifactAsNote(vaultBlock)
        assertTrue(vaultSaved.allowed)
        assertNull(container.db.normalRecordDao().getById(container.profileId, vaultSaved.savedRecordId!!))
        assertNotNull(container.db.vaultEnvelopeDao().getById(container.profileId, vaultSaved.savedRecordId!!))
    }

    @Test
    fun `teardown triggers purge protected workspace blocks scoped pills FLAG_SECURE and late completions`() = runBlocking {
        // 1. Unlock Vault and bind a VAULT-derived rich artifact on a completed turn
        val pass = "vault-teardown-pass"
        val env = KeyEnvelopeService.createKeyEnvelope(pass, container.namespace)
        container.vaultSession.unlock(container.profileId, pass, env, container.epochStore.epoch.value)
        drainMainAndIo()

        val access = container.vaultSession.currentAccess(container.epochStore.epoch.value)!!
        val vaultRecId = "cccc3333-3333-4333-8333-333333333333"
        val csvBytes = "Category,Amount\nTravel,55.00\n".toByteArray()
        val parsed = CsvDatasetParser.parse(csvBytes)
        val dataset = DeterministicAnalyticsEngine.evaluate(
            parsed,
            AnalyticsQueryPlan(1L, "Amount", AggregateOp.SUM, "Category"),
        )
        val pkg = VaultPackage(
            value = VaultPackageEntry(
                metadata = RecordMetadata(
                    id = vaultRecId,
                    profileId = container.profileId,
                    revision = 1L,
                    kind = RecordKind.DATASET,
                    origin = RecordOrigin.CAPTURED,
                    state = RecordState.ACTIVE,
                    policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                    createdAt = "2026-11-29T10:00:00Z",
                    updatedAt = "2026-11-29T10:00:00Z",
                ),
                title = "Sealed Ledger",
                capturedAt = "2026-11-29T10:00:00Z",
                text = String(csvBytes),
            )
        )
        container.db.vaultEnvelopeDao().upsert(
            VaultEnvelopeEntity(
                container.profileId,
                vaultRecId,
                1L,
                1,
                VaultPackageCodec.sealPackage(container.vaultCipher, access, pkg),
            )
        )

        val epoch0 = container.epochStore.epoch.value
        val evTable = EvidenceTable(container.profileId, epoch0)
        val handle = evTable.register(
            RetrievedEvidence(vaultRecId, 1L, 1L, StorageTier.VAULT, "Sealed Ledger", "Travel,55.00", 1.0)
        )
        vm.registerDeterministicDatasetBinding(
            DeterministicDatasetBinding(
                handle = "res_vault",
                profileId = container.profileId,
                policyEpoch = epoch0,
                sourceRecordId = vaultRecId,
                sourceTitle = "Sealed Ledger",
                sourceRevision = 1L,
                storageTier = StorageTier.VAULT,
                chartDataset = dataset,
                parsedTable = parsed,
            )
        )
        vm.onSelectChatThread(chatId)
        val key0 = ChatRunKey(container.profileId, chatId, "turn-vault", "att-1", epoch0)
        val proposal = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.DataTableProposal(
                    blockId = "vault-tbl",
                    title = "Sealed Spend",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = handle,
                    resultHandle = "res_vault",
                )
            ),
        )
        vm.processChatEvent(
            event = ChatRunEvent.Completed(
                key = key0,
                finalText = "Sealed summary",
                citations = evTable.allEntries(),
                trace = sampleTrace(key0, ObservedInferenceSource.ON_DEVICE),
            ),
            proposal = proposal,
            evidenceTable = evTable,
        )
        drainMainAndIo()

        assertTrue(vm.state.value.requireSecureWindow)
        assertEquals(1, vm.state.value.richBlocksByTurnId["turn-vault"]?.size)
        assertEquals(1, vm.state.value.chat.turns.single { it.turnId == "turn-vault" }.richBlocks.size)

        vm.onOpenArtifactWorkspace("turn-vault", "vault-tbl")
        vm.onAskAboutArtifactView(vm.state.value.artifactWorkspace.activeBlock!!, ArtifactWorkspaceTabKind.TABLE)
        assertTrue(vm.state.value.artifactWorkspace.isOpen)
        assertNotNull(vm.state.value.chat.scopedContext)

        // Trigger ON_STOP lifecycle backgrounding via VaultLockCoordinator -> must lock, close workspace, purge blocks, clear FLAG_SECURE
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry(this).apply {
                currentState = Lifecycle.State.STARTED
            }
        }
        container.vaultLockCoordinator.onStateChanged(owner, Lifecycle.Event.ON_STOP)
        delay(80)
        drainMainAndIo()

        assertFalse(vm.state.value.vault.isUnlocked)
        assertFalse(vm.state.value.artifactWorkspace.isOpen)
        assertTrue(vm.state.value.richBlocksByTurnId.isEmpty())
        assertTrue(vm.state.value.chat.turns.single { it.turnId == "turn-vault" }.richBlocks.isEmpty())
        assertNull(vm.state.value.chat.scopedContext)
        assertFalse(vm.state.value.requireSecureWindow)

        // Late completion arriving with stale epoch0 after epoch bump must be dropped!
        val normalRecId = "dddd4444-4444-4444-8444-444444444444"
        seedNormalRecord(normalRecId, title = "Normal Ledger", egress = "NEVER")
        val epochAfterLock = container.epochStore.epoch.value
        assertTrue(epochAfterLock > epoch0)

        vm.processChatEvent(
            event = ChatRunEvent.Completed(
                key = ChatRunKey(container.profileId, chatId, "turn-stale", "att-stale", epoch0),
                finalText = "Late stale event",
                citations = emptyList(),
                trace = sampleTrace(ChatRunKey(container.profileId, chatId, "turn-stale", "att-stale", epoch0), ObservedInferenceSource.ON_DEVICE),
            ),
            proposal = proposal,
        )
        drainMainAndIo()
        assertFalse(vm.state.value.chat.turns.any { it.turnId == "turn-stale" })

        // Bind a Normal block on epochAfterLock, open workspace + scoped pill, then test source deletion AND account switch teardown
        val ev2 = EvidenceTable(container.profileId, epochAfterLock)
        val h2 = ev2.register(RetrievedEvidence(normalRecId, 1L, 1L, StorageTier.NORMAL, "Normal Ledger", "row", 1.0))
        vm.registerDeterministicDatasetBinding(
            DeterministicDatasetBinding(
                handle = "res_norm",
                profileId = container.profileId,
                policyEpoch = epochAfterLock,
                sourceRecordId = normalRecId,
                sourceTitle = "Normal Ledger",
                sourceRevision = 1L,
                storageTier = StorageTier.NORMAL,
                chartDataset = dataset.copy(datasetRevision = 1L),
                parsedTable = parsed,
            )
        )
        val key2 = ChatRunKey(container.profileId, chatId, "turn-norm", "att-2", epochAfterLock)
        vm.processChatEvent(
            event = ChatRunEvent.Completed(
                key = key2,
                finalText = "Normal summary",
                citations = ev2.allEntries(),
                trace = sampleTrace(key2, ObservedInferenceSource.ON_DEVICE),
            ),
            proposal = RichResponseEnvelopeProposal(
                schemaVersion = 1,
                blocks = listOf(
                    RichResponseProposal.DataTableProposal(
                        blockId = "norm-tbl",
                        title = "Normal Spend",
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = h2,
                        resultHandle = "res_norm",
                    )
                ),
            ),
            evidenceTable = ev2,
        )
        drainMainAndIo()
        vm.onOpenArtifactWorkspace("turn-norm", "norm-tbl")
        vm.onAskAboutArtifactView(vm.state.value.artifactWorkspace.activeBlock!!, ArtifactWorkspaceTabKind.TABLE)
        assertTrue(vm.state.value.artifactWorkspace.isOpen)
        assertNotNull(vm.state.value.chat.scopedContext)

        // Delete source record -> tears down workspace, rich blocks, and scoped pill
        vm.onDeleteNormalSource(normalRecId)
        drainMainAndIo()
        assertFalse(vm.state.value.artifactWorkspace.isOpen)
        assertTrue(vm.state.value.richBlocksByTurnId.isEmpty())
        assertNull(vm.state.value.chat.scopedContext)

        // Account switch -> tears down any active workspace/blocks/scoped context
        vm.onAskAboutArtifactView(
            sampleTableBlock("tmp", "other", StorageTier.NORMAL, policyEpoch = container.epochStore.epoch.value),
            ArtifactWorkspaceTabKind.TABLE,
        )
        assertNotNull(vm.state.value.chat.scopedContext)
        container.accountScopeManager.signOutOrSwitchAccount()
        drainMainAndIo()
        assertNull(vm.state.value.chat.scopedContext)
        assertFalse(vm.state.value.artifactWorkspace.isOpen)
    }

    private suspend fun seedNormalRecord(recordId: String, title: String, egress: String) {
        container.db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = container.profileId,
                id = recordId,
                revision = 1L,
                kind = "dataset",
                title = title,
                storageTier = "NORMAL",
                egressPolicy = egress,
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = container.epochStore.epoch.value,
                recordJson = "Category,Amount\nTravel,55.00",
                payloadBytes = 28L,
                updatedAt = "2026-11-29T10:00:00Z",
            )
        )
    }

    private fun sampleTableBlock(
        blockId: String,
        sourceRecordId: String,
        tier: StorageTier,
        policyEpoch: Long = 0L,
        firstCell: String = "Travel",
        secondCell: String = "55.00",
    ) = RichArtifactBlockUi.DataTableBlockUi(
        blockId = blockId,
        title = "Q3 Table",
        columns = listOf(
            DataTableColumnUi("Category", TableColumnTypeHint.TEXT),
            DataTableColumnUi("Amount", TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
        ),
        rows = listOf(
            DataTableRowUi(
                0,
                listOf(
                    DataTableCellUi(firstCell, firstCell),
                    DataTableCellUi(secondCell, secondCell, BigDecimal("55.00").takeIf { secondCell == "55.00" }),
                ),
            )
        ),
        totalRowCount = 1,
        provenance = ArtifactProvenanceFooterUi(
            observedSource = ObservedInferenceSource.ON_DEVICE,
            groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
            storageTier = tier,
            sourceLineageSummary = "Q3.csv · rev 1",
            sourceRecordId = sourceRecordId,
            sourceRevision = 1L,
            policyEpoch = policyEpoch,
        ),
        availableTabs = listOf(ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
    )

    private fun sampleTrace(key: ChatRunKey, source: ObservedInferenceSource) = ExecutionTrace(
        traceId = "tr-${key.turnId}",
        attemptId = key.attemptId,
        policyEpoch = key.policyEpoch,
        requestedComposerMode = ComposerMode.AUTO,
        effectiveSdkMode = RequestedSdkMode.ONLY_ON_DEVICE,
        observedSource = source,
        routeReason = "local-ready",
        redactionApplied = false,
        toolCallCount = 1,
        firstTokenDurationMs = 20L,
        totalDurationMs = 80L,
        status = TraceStatus.COMPLETED,
    )
}
