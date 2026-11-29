package com.vaultlens.android.ui

import androidx.room.Room
import com.vaultlens.android.bootstrap.FirebaseBackendPort
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.android.runtime.VaultLensAppContainer
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatRunKey
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.ai.ExecutionTrace
import com.vaultlens.core.ai.TraceStatus
import com.vaultlens.core.contracts.ChartGeometryKind
import com.vaultlens.core.contracts.DiagramEdgeProposal
import com.vaultlens.core.contracts.DiagramKind
import com.vaultlens.core.contracts.DiagramNodeProposal
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.KpiTileProposal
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
import com.vaultlens.core.contracts.TableColumnProposal
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.contracts.Utf16Offsets
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.storage.CanonicalBudgetLedger
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.storage.VaultEnvelopeEntity
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.tools.AggregateOp
import com.vaultlens.core.tools.AnalyticsQueryPlan
import com.vaultlens.core.tools.CsvDatasetParser
import com.vaultlens.core.tools.DeterministicAnalyticsEngine
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.tools.OpaqueEvidenceHandle
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.math.BigDecimal

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RichResponseBinderTest {

    private val profileId = VaultLensAppContainer.DEFAULT_PROFILE_ID
    private val namespace = VaultLensAppContainer.DEFAULT_NAMESPACE
    private val chatId = "33333333-3333-4333-8333-333333333333"
    private val csvRecordId = "44444444-4444-4444-8444-444444444444"
    private val noteRecordId = "55555555-5555-4555-8555-555555555555"
    private val vaultRecordId = "66666666-6666-4666-8666-666666666666"

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var vaultSession: VaultSession
    private lateinit var vaultCipher: VaultCipher

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        vaultSession = VaultSession()
        val ledger = CanonicalBudgetLedger(db, writerLock)
        vaultCipher = VaultCipher(
            object : KeyUsageBudget {
                override suspend fun reserve(
                    profileId: String,
                    namespace: String,
                    keyId: String,
                    policyEpoch: Long,
                    isCancelled: () -> Boolean,
                ): Long = ledger.reserveKeyInvocation(namespace, keyId)
            }
        )
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `richResponsesEnabled false emits zero rich blocks while preserving text and citations`() = runTest {
        seedNormalDatasetRecord(revision = 2L)
        val (table, chartDataset) = sampleParsedCsvAndChart(revision = 2L)
        val evidenceTable = EvidenceTable(profileId, policyEpoch = 0L)
        val evHandle = evidenceTable.register(
            RetrievedEvidence(
                recordId = csvRecordId,
                revision = 2L,
                policyVersion = 1L,
                storageTier = StorageTier.NORMAL,
                title = "Budget_Q3.csv",
                snippet = "Category,Amount",
                score = 1.0,
            )
        )
        val resolvedEv = evidenceTable.resolve(evHandle, profileId, 0L)!!

        val binder = RichResponseBinder(
            db = db,
            vaultSession = vaultSession,
            activeEpochProvider = { 0L },
        )
        val key = ChatRunKey(profileId, chatId, "turn_1", "attempt_1", policyEpoch = 0L)
        val completed = ChatRunEvent.Completed(
            key = key,
            finalText = "Q3 spend totaled USD 195.50 across Travel and Meals.",
            citations = listOf(resolvedEv),
            trace = sampleTrace(key, ObservedInferenceSource.ON_DEVICE),
        )
        val proposal = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.ChartProposal(
                    blockId = "chart_1",
                    title = "Spend by Category",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = evHandle,
                    resultHandle = "res_q3",
                )
            ),
        )

        val outcome = binder.bind(
            richResponsesEnabled = false,
            event = completed,
            expectedKey = key,
            proposal = proposal,
            evidenceTable = evidenceTable,
            datasetBindings = mapOf(
                "res_q3" to DeterministicDatasetBinding(
                    handle = "res_q3",
                    profileId = profileId,
                    policyEpoch = 0L,
                    sourceRecordId = csvRecordId,
                    sourceTitle = "Budget_Q3.csv",
                    sourceRevision = 2L,
                    chartDataset = chartDataset,
                    parsedTable = table,
                )
            ),
            vaultAccess = null,
        )

        assertTrue(outcome.boundBlocks.isEmpty())
        assertEquals("Q3 spend totaled USD 195.50 across Travel and Meals.", outcome.safeMarkdownBody)

        // Verify ViewModel enables richResponsesEnabled by default, and setRichResponsesEnabled(false) gates blocks off
        val appContainer = VaultLensAppContainer(
            RuntimeEnvironment.getApplication(),
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        val vm = VaultLensWorkspaceViewModel(appContainer)
        assertTrue(vm.state.value.richResponsesEnabled)
        vm.setRichResponsesEnabled(false)
        assertFalse(vm.state.value.richResponsesEnabled)
        val vmKey = ChatRunKey(appContainer.profileId, chatId, "turn_vm", "att_vm", policyEpoch = 0L)
        vm.onSelectChatThread(chatId)
        vm.processChatEvent(
            event = ChatRunEvent.Completed(
                key = vmKey,
                finalText = "Verified default off prose.",
                citations = listOf(
                    OpaqueEvidenceHandle(
                        handle = "ev_0_1",
                        profileId = appContainer.profileId,
                        recordId = csvRecordId,
                        revision = 1L,
                        policyEpoch = 0L,
                        evidence = RetrievedEvidence(csvRecordId, 1L, 1L, StorageTier.NORMAL, "Budget_Q3.csv", "row", 1.0),
                    )
                ),
                trace = sampleTrace(vmKey, ObservedInferenceSource.ON_DEVICE),
            ),
            proposal = proposal,
        )
        val vmTurn = vm.state.value.chat.turns.single { it.turnId == "turn_vm" }
        assertEquals("Verified default off prose.", vmTurn.markdownBody)
        assertEquals(1, vmTurn.citations.size)
        assertTrue(vm.state.value.richBlocksByTurnId["turn_vm"].orEmpty().isEmpty())
        appContainer.db.close()
    }

    @Test
    fun `auto-attaches deterministic KPI Chart Table Sheet and SourcePreview cards when local CSV or note matches live query`() = runTest {
        val app = RuntimeEnvironment.getApplication()
        app.deleteDatabase("vaultlens.db")
        val appContainer = VaultLensAppContainer(
            app,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        try {
            val vm = VaultLensWorkspaceViewModel(appContainer)
            assertTrue(vm.state.value.richResponsesEnabled)

            val epoch = appContainer.epochStore.epoch.value
            val csvText = "Category,Amount\nTravel,USD 140.50\nMeals,USD 55.00\nLodging,N/A"
            appContainer.db.normalRecordDao().upsert(
                NormalRecordEntity(
                    profileId = appContainer.profileId,
                    id = csvRecordId,
                    revision = 1L,
                    kind = "dataset",
                    title = "Budget_Q3.csv",
                    storageTier = "NORMAL",
                    egressPolicy = "NEVER",
                    syncPolicy = "NEVER",
                    policyVersion = 1L,
                    policyEpoch = epoch,
                    recordJson = csvText,
                    payloadBytes = csvText.length.toLong(),
                    updatedAt = "2026-11-29T10:00:00.000Z",
                )
            )
            appContainer.ftsIndex.indexNormalRecord(
                profileId = appContainer.profileId,
                recordId = csvRecordId,
                title = "Budget_Q3.csv",
                body = csvText,
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
            )
            val noteBody = "Q3 field audit confirmed zero policy exceptions."
            appContainer.db.normalRecordDao().upsert(
                NormalRecordEntity(
                    profileId = appContainer.profileId,
                    id = noteRecordId,
                    revision = 1L,
                    kind = "note",
                    title = "Audit_Field_Note",
                    storageTier = "NORMAL",
                    egressPolicy = "NEVER",
                    syncPolicy = "NEVER",
                    policyVersion = 1L,
                    policyEpoch = epoch,
                    recordJson = noteBody,
                    payloadBytes = noteBody.length.toLong(),
                    updatedAt = "2026-11-29T10:05:00.000Z",
                )
            )
            appContainer.ftsIndex.indexNormalRecord(
                profileId = appContainer.profileId,
                recordId = noteRecordId,
                title = "Audit_Field_Note",
                body = noteBody,
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
            )

            // Verify unclosed streaming fence is stripped cleanly without flashing raw JSON
            val strippedStreaming = RichResponseBinder.stripRichProposalFence(
                "Live prose answer\n```vaultlens-rich-v1\n{\"schemaVersion\":1,\"blocks\":["
            )
            assertEquals("Live prose answer", strippedStreaming)

            // Dispatch a Completed turn citing both local CSV dataset and note WITHOUT any staged proposal
            vm.onSelectChatThread(chatId)
            val ev = EvidenceTable(appContainer.profileId, epoch)
            ev.register(RetrievedEvidence(csvRecordId, 1L, 1L, StorageTier.NORMAL, "Budget_Q3.csv", "Travel,USD 140.50", 1.0))
            ev.register(RetrievedEvidence(noteRecordId, 1L, 1L, StorageTier.NORMAL, "Audit_Field_Note", noteBody, 0.9))
            val liveKey = ChatRunKey(appContainer.profileId, chatId, "turn_auto", "att_auto", epoch)

            vm.processChatEvent(
                event = ChatRunEvent.Completed(
                    key = liveKey,
                    finalText = "Here is the Q3 budget and audit summary.\n```vaultlens-rich-v1\n{\"schemaVersion\":1,\"blocks\":[{\"kind\":\"DIAGRAM\",\"blockId\":\"diag_live\",\"title\":\"Review Flow\",\"diagramKind\":\"FLOWCHART\",\"groundingMode\":\"ILLUSTRATIVE\",\"nodes\":[{\"nodeId\":\"n1\",\"label\":\"Ingest\"},{\"nodeId\":\"n2\",\"label\":\"Verify\"}],\"edges\":[{\"fromNodeId\":\"n1\",\"toNodeId\":\"n2\",\"label\":\"ok\",\"directed\":true}]}]}\n```",
                    citations = ev.allEntries(),
                    trace = sampleTrace(liveKey, ObservedInferenceSource.ON_DEVICE),
                ),
                proposal = null,
                evidenceTable = ev,
            )

            val bound = vm.state.value.richBlocksByTurnId["turn_auto"].orEmpty()
            assertTrue("Expected KPI + Chart + Table + Sheet + SourcePreviews + Diagram", bound.size >= 6)
            assertTrue(bound.any { it is RichArtifactBlockUi.KpiMetricsBlockUi })
            assertTrue(bound.any { it is RichArtifactBlockUi.ChartBlockUi })
            assertTrue(bound.any { it is RichArtifactBlockUi.DataTableBlockUi })
            assertTrue(bound.any { it is RichArtifactBlockUi.SheetViewBlockUi })
            assertTrue(bound.any { it is RichArtifactBlockUi.SourcePreviewBlockUi && it.isEditableNote })
            assertTrue(bound.any { it is RichArtifactBlockUi.DiagramBlockUi })

            val kpi = bound.filterIsInstance<RichArtifactBlockUi.KpiMetricsBlockUi>().first()
            assertEquals(ArtifactGroundingKind.EXACT_BIG_DECIMAL, kpi.provenance.groundingKind)
            assertEquals(0, BigDecimal("195.50").compareTo(kpi.tiles.first().exactValue))
        } finally {
            appContainer.db.close()
            app.deleteDatabase("vaultlens.db")
        }
    }

    @Test
    fun `binds exact BigDecimal dataset results on Completed with provenance, observed source, and revision metadata`() = runTest {
        seedNormalDatasetRecord(revision = 2L)
        val (table, chartDataset) = sampleParsedCsvAndChart(revision = 2L)
        val evidenceTable = EvidenceTable(profileId, policyEpoch = 3L)
        val evHandle = evidenceTable.register(
            RetrievedEvidence(
                recordId = csvRecordId,
                revision = 2L,
                policyVersion = 1L,
                storageTier = StorageTier.NORMAL,
                title = "Budget_Q3.csv",
                snippet = "Category,Amount",
                score = 1.0,
            )
        )

        val binder = RichResponseBinder(
            db = db,
            vaultSession = vaultSession,
            activeEpochProvider = { 3L },
        )
        val key = ChatRunKey(profileId, chatId, "turn_2", "attempt_2", policyEpoch = 3L)
        // Prose mentions a hallucinated number 999999.99 — binder MUST bind exact BigDecimal from ChartDataset!
        val completed = ChatRunEvent.Completed(
            key = key,
            finalText = "Model prose says 999999.99, but cards use host BigDecimal.",
            citations = evidenceTable.allEntries(),
            trace = sampleTrace(key, ObservedInferenceSource.IN_CLOUD),
        )
        val proposal = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.KpiMetricsProposal(
                    blockId = "kpi_exact",
                    title = "Q3 Totals",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = evHandle,
                    resultHandle = "res_q3",
                    tiles = listOf(
                        KpiTileProposal(label = "Total Spend", metricKey = "total", unitOrCurrency = "USD"),
                        KpiTileProposal(label = "Null Rows", metricKey = "nullCount"),
                    ),
                ),
                RichResponseProposal.ChartProposal(
                    blockId = "chart_exact",
                    title = "Spend by Category",
                    geometry = ChartGeometryKind.HORIZONTAL_BAR,
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = evHandle,
                    resultHandle = "res_q3",
                ),
            ),
        )

        val outcome = binder.bind(
            richResponsesEnabled = true,
            event = completed,
            expectedKey = key,
            proposal = proposal,
            evidenceTable = evidenceTable,
            datasetBindings = mapOf(
                "res_q3" to DeterministicDatasetBinding(
                    handle = "res_q3",
                    profileId = profileId,
                    policyEpoch = 3L,
                    sourceRecordId = csvRecordId,
                    sourceTitle = "Budget_Q3.csv",
                    sourceRevision = 2L,
                    chartDataset = chartDataset,
                    parsedTable = table,
                )
            ),
            vaultAccess = null,
        )

        assertEquals(2, outcome.boundBlocks.size)
        val kpi = outcome.boundBlocks[0] as RichArtifactBlockUi.KpiMetricsBlockUi
        assertEquals(ArtifactGroundingKind.EXACT_BIG_DECIMAL, kpi.provenance.groundingKind)
        assertEquals("Exact · BigDecimal", kpi.provenance.groundingBadgeLabel)
        assertEquals(ObservedInferenceSource.IN_CLOUD, kpi.provenance.observedSource)
        assertEquals(2L, kpi.provenance.sourceRevision)
        assertTrue(kpi.provenance.sourceLineageSummary.orEmpty().contains("Budget_Q3.csv"))
        assertTrue(kpi.provenance.sourceLineageSummary.orEmpty().contains("rev 2"))
        assertEquals(0, BigDecimal("195.50").compareTo(kpi.tiles[0].exactValue))
        assertEquals(0, BigDecimal("1").compareTo(kpi.tiles[1].exactValue))

        val chart = outcome.boundBlocks[1] as RichArtifactBlockUi.ChartBlockUi
        assertEquals(ArtifactGroundingKind.EXACT_BIG_DECIMAL, chart.provenance.groundingKind)
        assertEquals(ObservedInferenceSource.IN_CLOUD, chart.provenance.observedSource)
        assertEquals(3, chart.series.single().points.size)
        val travelPoint = chart.series.single().points.single { it.label == "Travel" }
        assertEquals(0, BigDecimal("140.50").compareTo(travelPoint.exactValue))
        assertEquals(0, BigDecimal("195.50").compareTo(chart.totalValue))
        assertEquals(1, chart.nullCount)
    }

    @Test
    fun `rejects streaming, cancelled, epoch-mismatched, revision-stale, locked-Vault, and unbacked-numeric proposals`() = runTest {
        seedNormalDatasetRecord(revision = 2L)
        val (table, chartDataset) = sampleParsedCsvAndChart(revision = 2L)

        // Seed Vault record at revision 1, then lock Vault
        val keyEnv = KeyEnvelopeService.createKeyEnvelope("vault-secret-pass", namespace)
        val unlockedAccess = vaultSession.unlock(profileId, "vault-secret-pass", keyEnv, policyEpoch = 5L)
        val pkg = VaultPackage(
            value = VaultPackageEntry(
                metadata = RecordMetadata(
                    id = vaultRecordId,
                    profileId = profileId,
                    revision = 1L,
                    kind = RecordKind.NOTE,
                    origin = RecordOrigin.CAPTURED,
                    state = RecordState.ACTIVE,
                    policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                    createdAt = "2026-11-29T10:00:00.000Z",
                    updatedAt = "2026-11-29T10:00:00.000Z",
                ),
                title = "Confidential Vault Ledger",
                capturedAt = "2026-11-29T10:00:00.000Z",
                text = "Private vault note content",
            )
        )
        val sealedBytes = VaultPackageCodec.sealPackage(vaultCipher, unlockedAccess, pkg)
        db.vaultEnvelopeDao().upsert(VaultEnvelopeEntity(profileId, vaultRecordId, 1L, 1, sealedBytes))

        val evidenceTable = EvidenceTable(profileId, policyEpoch = 5L)
        val vaultEvHandle = evidenceTable.register(
            RetrievedEvidence(vaultRecordId, 1L, 1L, StorageTier.VAULT, "Confidential Vault Ledger", "Private", 1.0)
        )
        val normalEvHandle = evidenceTable.register(
            RetrievedEvidence(csvRecordId, 2L, 1L, StorageTier.NORMAL, "Budget_Q3.csv", "Category", 1.0)
        )

        var activeEpoch = 5L
        val binder = RichResponseBinder(
            db = db,
            vaultSession = vaultSession,
            activeEpochProvider = { activeEpoch },
        )
        val key = ChatRunKey(profileId, chatId, "turn_3", "attempt_3", policyEpoch = 5L)

        val validChartProposal = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.ChartProposal(
                    blockId = "c_valid",
                    title = "Chart",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = normalEvHandle,
                    resultHandle = "res_q3",
                )
            ),
        )
        val bindings = mapOf(
            "res_q3" to DeterministicDatasetBinding(
                handle = "res_q3",
                profileId = profileId,
                policyEpoch = 5L,
                sourceRecordId = csvRecordId,
                sourceTitle = "Budget_Q3.csv",
                sourceRevision = 2L,
                chartDataset = chartDataset,
                parsedTable = table,
            )
        )

        // 1. Streaming event -> zero blocks
        val streamingOutcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Generating(key, "Partial stream...", ObservedInferenceSource.ON_DEVICE),
            expectedKey = key,
            proposal = validChartProposal,
            evidenceTable = evidenceTable,
            datasetBindings = bindings,
            vaultAccess = unlockedAccess,
        )
        assertTrue(streamingOutcome.boundBlocks.isEmpty())

        // 2. Cancelled event -> zero blocks
        val cancelledOutcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Cancelled(key, "Stopped text", sampleTrace(key, ObservedInferenceSource.ON_DEVICE)),
            expectedKey = key,
            proposal = validChartProposal,
            evidenceTable = evidenceTable,
            datasetBindings = bindings,
            vaultAccess = unlockedAccess,
        )
        assertTrue(cancelledOutcome.boundBlocks.isEmpty())

        // 3. Epoch-mismatched -> zero blocks
        activeEpoch = 6L
        val epochMismatchOutcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Completed(key, "Safe fallback prose", emptyList(), sampleTrace(key, ObservedInferenceSource.ON_DEVICE)),
            expectedKey = key,
            proposal = validChartProposal,
            evidenceTable = evidenceTable,
            datasetBindings = bindings,
            vaultAccess = unlockedAccess,
        )
        assertTrue(epochMismatchOutcome.boundBlocks.isEmpty())
        assertEquals("Safe fallback prose", epochMismatchOutcome.safeMarkdownBody)
        activeEpoch = 5L

        // 4. Unbacked numeric proposal claiming EXACT_BIG_DECIMAL without host dataset -> rejected cleanly
        val unbackedProposal = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.KpiMetricsProposal(
                    blockId = "kpi_unbacked",
                    title = "Unbacked KPI",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    resultHandle = "res_nonexistent",
                    tiles = listOf(KpiTileProposal(label = "Revenue", metricKey = "total")),
                )
            ),
        )
        val unbackedOutcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Completed(key, "Prose survives unbacked block.", emptyList(), sampleTrace(key, ObservedInferenceSource.ON_DEVICE)),
            expectedKey = key,
            proposal = unbackedProposal,
            evidenceTable = evidenceTable,
            datasetBindings = bindings,
            vaultAccess = unlockedAccess,
        )
        assertTrue(unbackedOutcome.boundBlocks.isEmpty())
        assertEquals(listOf("kpi_unbacked"), unbackedOutcome.rejectedBlockIds)
        assertEquals("Prose survives unbacked block.", unbackedOutcome.safeMarkdownBody)

        // 5. Locked Vault handle -> rejected cleanly without leaking Vault title/text
        vaultSession.lock(LockReason.MANUAL)
        val vaultProposal = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.SourcePreviewProposal(
                    blockId = "src_vault",
                    title = "Preview",
                    evidenceHandle = vaultEvHandle,
                )
            ),
        )
        val lockedVaultOutcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Completed(key, "Vault locked fallback.", emptyList(), sampleTrace(key, ObservedInferenceSource.ON_DEVICE)),
            expectedKey = key,
            proposal = vaultProposal,
            evidenceTable = evidenceTable,
            datasetBindings = emptyMap(),
            vaultAccess = unlockedAccess,
        )
        assertTrue(lockedVaultOutcome.boundBlocks.isEmpty())
        assertFalse(lockedVaultOutcome.safeMarkdownBody.contains("Confidential Vault Ledger"))
        assertFalse(lockedVaultOutcome.safeMarkdownBody.contains("Private vault note content"))

        // 6. Revision-stale normal record (canonical DB updated from rev 2 -> rev 3) -> rejected cleanly
        seedNormalDatasetRecord(revision = 3L)
        val staleRevOutcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Completed(key, "Stale revision fallback.", emptyList(), sampleTrace(key, ObservedInferenceSource.ON_DEVICE)),
            expectedKey = key,
            proposal = validChartProposal,
            evidenceTable = evidenceTable,
            datasetBindings = bindings,
            vaultAccess = null,
        )
        assertTrue(staleRevOutcome.boundBlocks.isEmpty())
        assertEquals("Stale revision fallback.", staleRevOutcome.safeMarkdownBody)
    }

    @Test
    fun `populates ArtifactWorkspaceTabKind dynamically matching block and source capabilities`() = runTest {
        seedNormalDatasetRecord(revision = 1L)
        seedNormalNoteRecord(revision = 1L)
        val (table, chartDataset) = sampleParsedCsvAndChart(revision = 1L)

        val evidenceTable = EvidenceTable(profileId, policyEpoch = 1L)
        val csvEvHandle = evidenceTable.register(
            RetrievedEvidence(csvRecordId, 1L, 1L, StorageTier.NORMAL, "Budget_Q3.csv", "Category,Amount", 1.0)
        )
        val noteEvHandle = evidenceTable.register(
            RetrievedEvidence(noteRecordId, 1L, 1L, StorageTier.NORMAL, "Editable Field Note", "Draft note markdown", 1.0)
        )

        val binder = RichResponseBinder(
            db = db,
            vaultSession = vaultSession,
            activeEpochProvider = { 1L },
        )
        val key = ChatRunKey(profileId, chatId, "turn_tabs", "attempt_tabs", policyEpoch = 1L)

        val proposal = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                // 1. Single-CSV sheet view WITHOUT AuthorizedWorkbookFacade -> workbookSheets empty
                RichResponseProposal.SheetViewProposal(
                    blockId = "sheet_single",
                    title = "Single CSV Explorer",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = csvEvHandle,
                    resultHandle = "ds_single",
                ),
                // 2. Multi-sheet workbook WITH AuthorizedWorkbookFacade -> workbookSheets populated
                RichResponseProposal.SheetViewProposal(
                    blockId = "sheet_multi",
                    title = "Workbook Explorer",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = csvEvHandle,
                    resultHandle = "ds_workbook",
                ),
                // 3. Source preview of dataset (NOT a note) -> SOURCE only, omits NOTE edit tab
                RichResponseProposal.SourcePreviewProposal(
                    blockId = "src_dataset",
                    title = "Dataset Source",
                    evidenceHandle = csvEvHandle,
                ),
                // 4. Source preview of editable NOTE -> includes both SOURCE and NOTE tabs
                RichResponseProposal.SourcePreviewProposal(
                    blockId = "src_note",
                    title = "Editable Note Source",
                    evidenceHandle = noteEvHandle,
                ),
                // 5. Cyclic flowchart diagram -> omits DIAGRAM tab and defaults to OUTLINE
                RichResponseProposal.DiagramProposal(
                    blockId = "diag_cyclic",
                    title = "Cyclic Loop",
                    diagramKind = DiagramKind.FLOWCHART,
                    nodes = listOf(
                        DiagramNodeProposal("a", "Step A"),
                        DiagramNodeProposal("b", "Step B"),
                    ),
                    edges = listOf(
                        DiagramEdgeProposal("a", "b"),
                        DiagramEdgeProposal("b", "a"),
                    ),
                ),
                // 6. Acyclic flowchart diagram -> includes DIAGRAM and OUTLINE
                RichResponseProposal.DiagramProposal(
                    blockId = "diag_dag",
                    title = "Acyclic Pipeline",
                    diagramKind = DiagramKind.FLOWCHART,
                    nodes = listOf(
                        DiagramNodeProposal("a", "Step A"),
                        DiagramNodeProposal("b", "Step B"),
                    ),
                    edges = listOf(
                        DiagramEdgeProposal("a", "b"),
                    ),
                ),
            ),
        )

        val workbookFacade = object : AuthorizedWorkbookFacade {
            override val sheets: List<AuthorizedSheetTab> = listOf(
                AuthorizedSheetTab("s1", "Q3_Actuals", table),
                AuthorizedSheetTab("s2", "Q3_Targets", table),
            )
        }

        val outcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Completed(key, "All blocks bound.", evidenceTable.allEntries(), sampleTrace(key, ObservedInferenceSource.ON_DEVICE)),
            expectedKey = key,
            proposal = proposal,
            evidenceTable = evidenceTable,
            datasetBindings = mapOf(
                "ds_single" to DeterministicDatasetBinding(
                    handle = "ds_single",
                    profileId = profileId,
                    policyEpoch = 1L,
                    sourceRecordId = csvRecordId,
                    sourceTitle = "Budget_Q3.csv",
                    sourceRevision = 1L,
                    chartDataset = chartDataset,
                    parsedTable = table,
                    workbookFacade = null,
                ),
                "ds_workbook" to DeterministicDatasetBinding(
                    handle = "ds_workbook",
                    profileId = profileId,
                    policyEpoch = 1L,
                    sourceRecordId = csvRecordId,
                    sourceTitle = "Budget_Q3.csv",
                    sourceRevision = 1L,
                    chartDataset = chartDataset,
                    parsedTable = table,
                    workbookFacade = workbookFacade,
                ),
            ),
            vaultAccess = null,
        )

        assertEquals(6, outcome.boundBlocks.size)

        val singleSheet = outcome.boundBlocks[0] as RichArtifactBlockUi.SheetViewBlockUi
        assertFalse(singleSheet.canPageWorkbookSheets)
        assertTrue(singleSheet.workbookSheets.isEmpty())
        assertEquals(
            listOf(ArtifactWorkspaceTabKind.SHEET, ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
            singleSheet.availableTabs,
        )

        val multiSheet = outcome.boundBlocks[1] as RichArtifactBlockUi.SheetViewBlockUi
        assertTrue(multiSheet.canPageWorkbookSheets)
        assertEquals(2, multiSheet.workbookSheets.size)

        val datasetPreview = outcome.boundBlocks[2] as RichArtifactBlockUi.SourcePreviewBlockUi
        assertFalse(datasetPreview.isEditableNote)
        assertEquals(listOf(ArtifactWorkspaceTabKind.SOURCE), datasetPreview.availableTabs)

        val notePreview = outcome.boundBlocks[3] as RichArtifactBlockUi.SourcePreviewBlockUi
        assertNotNull(notePreview)
        assertTrue(notePreview.isEditableNote)
        assertEquals(
            listOf(ArtifactWorkspaceTabKind.SOURCE, ArtifactWorkspaceTabKind.NOTE),
            notePreview.availableTabs,
        )

        val cyclicDiagram = outcome.boundBlocks[4] as RichArtifactBlockUi.DiagramBlockUi
        assertTrue(cyclicDiagram.defaultToOutline)
        assertEquals(listOf(ArtifactWorkspaceTabKind.OUTLINE), cyclicDiagram.availableTabs)

        val dagDiagram = outcome.boundBlocks[5] as RichArtifactBlockUi.DiagramBlockUi
        assertFalse(dagDiagram.defaultToOutline)
        assertEquals(
            listOf(ArtifactWorkspaceTabKind.DIAGRAM, ArtifactWorkspaceTabKind.OUTLINE),
            dagDiagram.availableTabs,
        )
    }

    @Test
    fun `extracts Gemini vaultlens-rich, vaultlens_rich, and json schema fences with CRLF while preserving normal json blocks`() = runTest {
        seedNormalNoteRecord(revision = 1L)
        val evidenceTable = EvidenceTable(profileId, policyEpoch = 1L)
        val noteHandle = evidenceTable.register(
            RetrievedEvidence(noteRecordId, 1L, 1L, StorageTier.NORMAL, "Editable Field Note", "Draft note markdown for Q3 review", 1.0)
        )
        val binder = RichResponseBinder(
            db = db,
            vaultSession = vaultSession,
            activeEpochProvider = { 1L },
        )
        val key = ChatRunKey(profileId, chatId, "turn_fences", "attempt_fences", policyEpoch = 1L)

        // 1. Streaming strips unclosed vaultlens-rich, vaultlens_rich, and speculative/partial json rich fences
        assertEquals(
            "Streaming summary",
            RichResponseBinder.stripRichProposalFence("Streaming summary\r\n```vaultlens-rich\r\n{\"schemaVersion\":1,\"blocks\":["),
        )
        assertEquals(
            "Streaming summary",
            RichResponseBinder.stripRichProposalFence("Streaming summary\n```vaultlens_rich\n{\"schemaVersion\":1"),
        )
        assertEquals(
            "Streaming summary",
            RichResponseBinder.stripRichProposalFence("Streaming summary\n```json\n{\n  \"schemaVersion\": 1,\n  \"blocks\": ["),
        )
        assertEquals(
            "Streaming summary",
            RichResponseBinder.stripRichProposalFence("Streaming summary\n```json\n{\n  \"schem"),
        )

        // 2. Normal non-proposal JSON code block is preserved untouched during streaming and completion
        val userJsonReply = "Sample config:\n```json\n{\n  \"name\": \"Alice\",\n  \"port\": 8080\n}\n```"
        assertEquals(userJsonReply, RichResponseBinder.stripRichProposalFence(userJsonReply))
        val (cleanNormalJson, extractedNormal) = RichResponseBinder.extractFence(userJsonReply)
        assertEquals(userJsonReply, cleanNormalJson)
        assertEquals(null, extractedNormal)

        // 3. Completed turn with ```json fence + CRLF + trailing spaces binds cleanly & rebases highlightOffsets
        val jsonFencedFinal = "Reviewed your field note.\r\n```json  \r\n" +
            "{\"schemaVersion\":1,\"blocks\":[" +
            "{\"kind\":\"DIAGRAM\",\"blockId\":\"d_json\",\"title\":\"Flow\",\"diagramKind\":\"FLOWCHART\",\"groundingMode\":\"ILLUSTRATIVE\",\"nodes\":[{\"nodeId\":\"n1\",\"label\":\"Start\"},{\"nodeId\":\"n2\",\"label\":\"Done\"}],\"edges\":[{\"fromNodeId\":\"n1\",\"toNodeId\":\"n2\",\"label\":\"next\",\"directed\":true}]}," +
            "{\"kind\":\"SOURCE_PREVIEW\",\"blockId\":\"s_rebased\",\"title\":\"Note Excerpt\",\"evidenceHandle\":\"$noteHandle\",\"highlightOffsets\":{\"start\":6,\"end\":19}}" +
            "]}\r\n  ```"

        val outcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Completed(key, jsonFencedFinal, evidenceTable.allEntries(), sampleTrace(key, ObservedInferenceSource.IN_CLOUD)),
            expectedKey = key,
            evidenceTable = evidenceTable,
        )
        assertEquals("Reviewed your field note.", outcome.safeMarkdownBody)
        assertEquals(2, outcome.boundBlocks.size)
        val preview = outcome.boundBlocks.filterIsInstance<RichArtifactBlockUi.SourcePreviewBlockUi>().single()
        assertNotNull(preview.highlightOffsets)
        assertTrue(preview.highlightOffsets!!.isValidFor(preview.excerpt))
        assertEquals("note markdown", preview.excerpt.substring(preview.highlightOffsets!!.start.toInt(), preview.highlightOffsets!!.end.toInt()))

        // 4. Illustrative table with comma and signed currency cells parses exact BigDecimal numericValues
        val tableProposal = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.DataTableProposal(
                    blockId = "t_money",
                    title = "Formatted Money",
                    groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                    columns = listOf(
                        TableColumnProposal("Item", TableColumnTypeHint.TEXT),
                        TableColumnProposal("Amount", TableColumnTypeHint.MONEY),
                    ),
                    illustrativeRows = listOf(
                        listOf("Enterprise", "$1,240.50"),
                        listOf("Credit", "-$42.50"),
                    ),
                )
            ),
        )
        val moneyOutcome = binder.bind(
            richResponsesEnabled = true,
            event = ChatRunEvent.Completed(key, "Money parsed.", emptyList(), sampleTrace(key, ObservedInferenceSource.ON_DEVICE)),
            expectedKey = key,
            proposal = tableProposal,
        )
        val boundTable = moneyOutcome.boundBlocks.single() as RichArtifactBlockUi.DataTableBlockUi
        assertEquals(0, BigDecimal("1240.50").compareTo(boundTable.rows[0].cells[1].numericValue))
        assertEquals(0, BigDecimal("-42.50").compareTo(boundTable.rows[1].cells[1].numericValue))
    }

    private suspend fun seedNormalDatasetRecord(revision: Long) {
        val csvText = "Category,Amount\nTravel,USD 140.50\nMeals,USD 55.00\nLodging,N/A"
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = csvRecordId,
                revision = revision,
                kind = "dataset",
                title = "Budget_Q3.csv",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 0L,
                recordJson = csvText,
                payloadBytes = csvText.length.toLong(),
                updatedAt = "2026-11-29T10:00:00.000Z",
            )
        )
    }

    private suspend fun seedNormalNoteRecord(revision: Long) {
        val body = "Draft note markdown for Q3 review"
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = noteRecordId,
                revision = revision,
                kind = "note",
                title = "Editable Field Note",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 0L,
                recordJson = body,
                payloadBytes = body.length.toLong(),
                updatedAt = "2026-11-29T10:00:00.000Z",
            )
        )
    }

    private fun sampleParsedCsvAndChart(revision: Long) = run {
        val csvBytes = "Category,Amount\nTravel,USD 140.50\nMeals,USD 55.00\nLodging,N/A".encodeToByteArray()
        val parsed = CsvDatasetParser.parse(csvBytes)
        val chart = DeterministicAnalyticsEngine.evaluate(
            parsed,
            AnalyticsQueryPlan(
                datasetRevision = revision,
                metricColumn = "Amount",
                operation = AggregateOp.SUM,
                groupByColumn = "Category",
            ),
        )
        parsed to chart
    }

    private fun sampleTrace(key: ChatRunKey, source: ObservedInferenceSource) = ExecutionTrace(
        traceId = "77777777-7777-4777-8777-777777777777",
        attemptId = key.attemptId,
        policyEpoch = key.policyEpoch,
        requestedComposerMode = ComposerMode.AUTO,
        effectiveSdkMode = RequestedSdkMode.ONLY_ON_DEVICE,
        observedSource = source,
        routeReason = "test-route",
        redactionApplied = false,
        toolCallCount = 1,
        firstTokenDurationMs = 45L,
        totalDurationMs = 120L,
        status = TraceStatus.COMPLETED,
    )
}
