package com.vaultlens.android.e2e

import android.net.Uri
import android.os.Looper
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import com.vaultlens.android.bootstrap.FirebaseBackendPort
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.android.runtime.VaultLensAppContainer
import com.vaultlens.android.ui.AttachmentIngressStage
import com.vaultlens.android.ui.AttachmentMetadata
import com.vaultlens.android.ui.AttachmentStreamOpener
import com.vaultlens.android.ui.BoundedAttachmentReader
import com.vaultlens.android.ui.BoundedReadOutcome
import com.vaultlens.android.ui.DeterministicDatasetBinding
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatRunKey
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.ai.ExecutionTrace
import com.vaultlens.core.ai.GroundedCloudAdapter
import com.vaultlens.core.ai.GroundedQueryResult
import com.vaultlens.core.ai.GroundedSearchPort
import com.vaultlens.core.ai.LiveTransportHandle
import com.vaultlens.core.ai.LiveVoiceSessionController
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
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.ScopedEffect
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultEnvelopeEntity
import com.vaultlens.core.tools.AggregateOp
import com.vaultlens.core.tools.AnalyticsQueryPlan
import com.vaultlens.core.tools.CsvDatasetParser
import com.vaultlens.core.tools.DeterministicAnalyticsEngine
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.tools.speech.SpeechStatus
import com.vaultlens.core.ui.analytics.DataTablePresentationMode
import com.vaultlens.core.ui.analytics.ResponseDataTable
import com.vaultlens.core.ui.analytics.SelectionStatsOmissionReason
import com.vaultlens.core.ui.analytics.SheetCellCoord
import com.vaultlens.core.ui.analytics.SheetCellRange
import com.vaultlens.core.ui.analytics.TableSortDirection
import com.vaultlens.core.ui.analytics.TableSortState
import com.vaultlens.core.ui.analytics.computeBarExtentPx
import com.vaultlens.core.ui.analytics.computeSelectionQuickStats
import com.vaultlens.core.ui.analytics.sortDataTableRows
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactProvenanceFooterUi
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceUiState
import com.vaultlens.core.ui.artifact.DataTableCellUi
import com.vaultlens.core.ui.artifact.DataTableColumnUi
import com.vaultlens.core.ui.artifact.DataTableRowUi
import com.vaultlens.core.ui.artifact.KpiTileUi
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.chat.ChatComposerCard
import com.vaultlens.core.ui.chat.ChatThreadSummaryUi
import com.vaultlens.core.ui.chat.ChatTurnUi
import com.vaultlens.core.ui.chat.ChatUiState
import com.vaultlens.core.ui.chat.ComposerModeOptionUi
import com.vaultlens.core.ui.chat.HybridChatScreen
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserScreen
import com.vaultlens.core.ui.knowledge.KnowledgeFilterUi
import com.vaultlens.core.ui.shell.AdaptiveShellPosture
import com.vaultlens.core.ui.shell.ArtifactWorkspace
import com.vaultlens.core.ui.shell.ArtifactWorkspaceAdaptiveLayout
import com.vaultlens.core.ui.shell.LocalAdaptiveShellPosture
import com.vaultlens.core.ui.shell.LocalSecureWindowEffect
import com.vaultlens.core.ui.shell.TopLevelDestination
import com.vaultlens.core.ui.shell.TrustHeaderSummary
import com.vaultlens.core.ui.shell.VaultLensAdaptiveShell
import com.vaultlens.core.ui.theme.AppearanceMode
import com.vaultlens.core.ui.theme.LocalReducedMotion
import com.vaultlens.core.ui.theme.VaultLensTheme
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.InputStream
import java.math.BigDecimal
import java.util.UUID

/**
 * JVM/Robolectric companion journey suite for `A10.18` executing the full interactive rich UI
 * journey, adaptive/scale/theme/TalkBack matrix, and privacy/quota/default-OFF flag guards under
 * `./gradlew testDebugUnitTest`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w1000dp-h1000dp")
class UiEnhancementJourneyTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private fun drainMain() {
        Thread.sleep(40)
        shadowOf(Looper.getMainLooper()).idle()
    }

    @Test
    fun `production defaults enable richResponsesEnabled while keeping all P1 gates false under Device Only`() {
        val app = RuntimeEnvironment.getApplication()
        val container = VaultLensAppContainer(
            app,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        val store = ViewModelStore()
        try {
            val vm = ViewModelProvider(store, VaultLensWorkspaceViewModel.factory(container))[VaultLensWorkspaceViewModel::class.java]
            drainMain()
            val state = vm.state.value

            assertTrue(state.richResponsesEnabled)
            assertEquals(container.hasFirebaseConfig, container.syncEngine.syncReleaseEnabled)
            assertTrue(container.offlineSpeechController.canActivate())
            assertTrue(state.settings.speechGateEnabled)
            assertEquals(container.hasFirebaseConfig, state.settings.groundingGateEnabled)
            assertEquals(container.hasFirebaseConfig, state.settings.liveGateEnabled)
            assertEquals(container.hasFirebaseConfig, state.settings.isSyncAvailable)
            assertFalse(state.settings.isSyncEnabled)
            assertEquals(container.hasFirebaseConfig, state.syncHub.syncGateReady)

            val grounded = GroundedCloudAdapter(
                broker = container.broker,
                port = object : GroundedSearchPort {
                    override suspend fun queryWithGrounding(modelId: String, publicPrompt: String): GroundedQueryResult =
                        error("Grounded transport must remain gated")
                },
            )
            val live = LiveVoiceSessionController(
                broker = container.broker,
                transport = object : LiveTransportHandle {
                    override suspend fun connect(publicOnlyDisclosureAccepted: Boolean) = Unit
                    override suspend fun sendToolResult(callId: String, payload: String) = Unit
                    override suspend fun closeMicAndSocket() = Unit
                },
            )
            assertFalse(grounded.groundingGateEnabled)
            assertFalse(live.liveGateEnabled)
            assertTrue(state.chat.isDeviceOnly)
            assertFalse(state.vault.isUnlocked)
            assertFalse(state.requireSecureWindow)
        } finally {
            store.clear()
            container.db.close()
        }
    }

    @Test
    fun `end-to-end interactive studio journey from welcome zero-state to multi-artifact tabs scoped follow-up and focus restore`() {
        val app = RuntimeEnvironment.getApplication()
        val container = VaultLensAppContainer(
            app,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        val store = ViewModelStore()
        try {
            val vm = ViewModelProvider(
                store,
                object : ViewModelProvider.Factory {
                    @Suppress("UNCHECKED_CAST")
                    override fun <T : androidx.lifecycle.ViewModel> create(modelClass: Class<T>): T =
                        VaultLensWorkspaceViewModel(container, initialRichResponsesEnabled = true) as T
                },
            )[VaultLensWorkspaceViewModel::class.java]
            drainMain()

            val chatId = "bbbb1018-0000-4000-8000-000000000001"
            vm.onSelectChatThread(chatId)

            lateinit var transcriptListState: LazyListState
            composeRule.setContent {
                val uiState by vm.state.collectAsState()
                val listState = rememberLazyListState()
                transcriptListState = listState
                VaultLensTheme(
                    reducedMotion = true,
                    appearanceMode = AppearanceMode.DARK,
                ) {
                    CompositionLocalProvider(
                        LocalAdaptiveShellPosture provides AdaptiveShellPosture(
                            widthDp = 1000,
                            suiteType = NavigationSuiteType.NavigationDrawer,
                        )
                    ) {
                        ArtifactWorkspaceAdaptiveLayout(
                            workspaceState = uiState.artifactWorkspace,
                            showInspector = uiState.showInspector,
                            isVaultUnlocked = uiState.vault.isUnlocked,
                            onSelectArtifact = vm::onSelectArtifactInWorkspace,
                            onSelectTab = vm::onSelectArtifactWorkspaceTab,
                            onToggleFullscreen = vm::onToggleArtifactWorkspaceFullscreen,
                            onCloseWorkspace = vm::onCloseArtifactWorkspace,
                            onAskAboutView = { block, tab -> vm.onAskAboutArtifactView(block, tab) },
                            inspectorContent = {},
                            chatContent = {
                                HybridChatScreen(
                                    state = uiState.chat,
                                    onSelectThread = vm::onSelectChatThread,
                                    onDraftChange = vm::onChatDraftChanged,
                                    onSelectMode = vm::onSelectComposerMode,
                                    onToggleDeviceOnly = vm::onToggleDeviceOnly,
                                    onSend = vm::onSendChat,
                                    onStop = vm::onStopGeneration,
                                    onRegenerate = vm::onRegenerateTurn,
                                    onEditAndResend = vm::onEditAndResendTurn,
                                    onSaveAsNote = vm::onSaveTurnAsNote,
                                    onCitationClick = vm::onCitationClick,
                                    onPickPhoto = {},
                                    onPickDocument = {},
                                    onDismissModeExplanation = vm::dismissModeExplanation,
                                    onRemoveScopedContext = vm::onClearScopedContext,
                                    onOpenArtifactWorkspace = { key ->
                                        vm.onOpenArtifactWorkspace(key.turnId, key.blockId, key.activeTab)
                                    },
                                    transcriptListState = listState,
                                    isArtifactWorkspaceOpen = uiState.artifactWorkspace.isOpen,
                                    activeArtifactBlockId = uiState.artifactWorkspace.activeBlock?.blockId,
                                )
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
            }
            composeRule.waitForIdle()

            // 1. Welcome Zero-State -> 2-row composer (Device Only + Nano unavailable gates Send until local dataset/scope attached)
            composeRule.onNodeWithTag("chat_welcome_headline").assertIsDisplayed()
            composeRule.onNodeWithTag("quick_action_ask_local").assertHeightIsAtLeast(48.dp)
            composeRule.onNodeWithTag("quick_action_analyze_csv").assertHeightIsAtLeast(48.dp)
            assertNotNull(vm.state.value.chat.sendDisabledReason)
            composeRule.onNodeWithTag("composer_send_disabled_reason").assertIsDisplayed()
            composeRule.onNodeWithTag("send_generation_btn").assertIsNotEnabled()
            composeRule.onNodeWithTag("chat_composer_input").performTextReplacement("Summarize Q3 ledger")
            composeRule.waitForIdle()
            assertNotNull(vm.state.value.chat.sendDisabledReason)
            composeRule.onNodeWithTag("send_generation_btn").assertIsNotEnabled()

            // 2. Seed deterministic CSV dataset (> 8 rows, signed negative, zero, and null values)
            val recId = "bbbb1018-0000-4000-8000-000000000002"
            val csvText = buildString {
                append("Category,Amount\n")
                append("Travel,55.00\n")
                append("Refund,-12.50\n")
                append("Idle,0.00\n")
                append("Missing,\n")
                for (i in 5..10) {
                    append("Row_$i,${i * 10}.00\n")
                }
            }
            val csvBytes = csvText.toByteArray(Charsets.UTF_8)
            val epoch = container.epochStore.epoch.value
            val evTable = EvidenceTable(container.profileId, epoch)
            val evHandle = evTable.register(
                RetrievedEvidence(recId, 1L, 1L, StorageTier.NORMAL, "Q3_Ledger.csv", "Travel,55.00", 1.0)
            )
            val turnKey = ChatRunKey(container.profileId, chatId, "turn-rich", "att-rich", epoch)

            runBlocking {
                container.db.normalRecordDao().upsert(
                    NormalRecordEntity(
                        profileId = container.profileId,
                        id = recId,
                        revision = 1L,
                        kind = "dataset",
                        title = "Q3_Ledger.csv",
                        storageTier = "NORMAL",
                        egressPolicy = "NEVER",
                        syncPolicy = "NEVER",
                        policyVersion = 1L,
                        policyEpoch = epoch,
                        recordJson = csvText,
                        payloadBytes = csvBytes.size.toLong(),
                        updatedAt = "2026-11-29T12:00:00Z",
                    )
                )
                val parsedTable = CsvDatasetParser.parse(csvBytes)
                val chartDataset = DeterministicAnalyticsEngine.evaluate(
                    parsedTable,
                    AnalyticsQueryPlan(1L, "Amount", AggregateOp.SUM, "Category"),
                )
                vm.registerDeterministicDatasetBinding(
                    DeterministicDatasetBinding(
                        handle = "res_q3",
                        profileId = container.profileId,
                        policyEpoch = epoch,
                        sourceRecordId = recId,
                        sourceTitle = "Q3_Ledger.csv",
                        sourceRevision = 1L,
                        storageTier = StorageTier.NORMAL,
                        chartDataset = chartDataset,
                        parsedTable = parsedTable,
                    )
                )
                repeat(4) { idx ->
                    val priorKey = ChatRunKey(container.profileId, chatId, "prior-$idx", "att-p$idx", epoch)
                    vm.processChatEvent(
                        ChatRunEvent.Completed(
                            key = priorKey,
                            finalText = "Prior turn #$idx\n" + "Context line for scroll offset.\n".repeat(6),
                            citations = emptyList(),
                            trace = sampleTrace(priorKey),
                        )
                    )
                }
                vm.processChatEvent(
                    ChatRunEvent.Generating(turnKey, "Streaming Q3 summary...", ObservedInferenceSource.ON_DEVICE)
                )
            }
            composeRule.waitForIdle()
            assertEquals(0, composeRule.onAllNodesWithTag("turn_rich_blocks_turn-rich").fetchSemanticsNodes().size)

            // Complete turn with KPI + Chart + DataTable + SheetView + Diagram
            val proposal = RichResponseEnvelopeProposal(
                schemaVersion = 1,
                blocks = listOf(
                    RichResponseProposal.KpiMetricsProposal(
                        blockId = "b-kpi",
                        title = "Q3 KPIs",
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle,
                        resultHandle = "res_q3",
                        tiles = listOf(KpiTileProposal(label = "Net Spend", metricKey = "total")),
                    ),
                    RichResponseProposal.ChartProposal(
                        blockId = "b-chart",
                        title = "Category Breakdown",
                        geometry = ChartGeometryKind.HORIZONTAL_BAR,
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle,
                        resultHandle = "res_q3",
                    ),
                    RichResponseProposal.DataTableProposal(
                        blockId = "b-table",
                        title = "Ledger Table",
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle,
                        resultHandle = "res_q3",
                    ),
                    RichResponseProposal.SheetViewProposal(
                        blockId = "b-sheet",
                        title = "Ledger Sheet",
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle,
                        resultHandle = "res_q3",
                    ),
                    RichResponseProposal.DiagramProposal(
                        blockId = "b-diag",
                        title = "Audit Flow",
                        diagramKind = DiagramKind.FLOWCHART,
                        groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                        nodes = listOf(
                            DiagramNodeProposal("n1", "Ingest CSV"),
                            DiagramNodeProposal("n2", "Verify Epoch"),
                        ),
                        edges = listOf(DiagramEdgeProposal("n1", "n2", "bind")),
                    ),
                ),
            )
            runBlocking {
                vm.processChatEvent(
                    event = ChatRunEvent.Completed(
                        key = turnKey,
                        finalText = "Q3 analysis complete.",
                        citations = evTable.allEntries(),
                        trace = sampleTrace(turnKey),
                    ),
                    proposal = proposal,
                    evidenceTable = evTable,
                )
            }
            composeRule.waitForIdle()
            assertFalse("Workspace must not auto-open on turn completion", vm.state.value.artifactWorkspace.isOpen)

            // Scroll to turn-rich (index 4) at non-zero offset
            composeRule.runOnIdle {
                runBlocking {
                    transcriptListState.scrollToItem(index = 4, scrollOffset = 16)
                }
            }
            composeRule.waitForIdle()
            val expectedIndex = transcriptListState.firstVisibleItemIndex
            val expectedOffset = transcriptListState.firstVisibleItemScrollOffset
            assertEquals(4, expectedIndex)

            // Verify inline KPI card + Open Workspace -> side pane + multi-artifact switcher
            composeRule.onNodeWithTag("rich_response_card_b-kpi").assertIsDisplayed()
            composeRule.onNodeWithTag("artifact_open_workspace_b-kpi").performClick()
            composeRule.waitForIdle()

            composeRule.onNodeWithTag("artifact_workspace_side_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("artifact_switcher_strip").assertIsDisplayed()

            // Switch across Chart -> DataTable -> Sheet -> Diagram and verify dynamic tabs
            composeRule.onNodeWithTag("artifact_switcher_chip_b-chart").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_tab_CHART").assertIsSelected()
            composeRule.onNodeWithTag("artifact_workspace_tab_TABLE").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("response_table_b-chart_table").assertIsDisplayed()

            composeRule.onNodeWithTag("artifact_switcher_chip_b-table").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_tab_TABLE").assertIsSelected()
            composeRule.onNodeWithTag("artifact_workspace_tab_CHART").assertIsDisplayed()

            composeRule.onNodeWithTag("artifact_switcher_chip_b-sheet").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_tab_SHEET").assertIsDisplayed().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_tab_SHEET").assertIsSelected()

            composeRule.onNodeWithTag("artifact_switcher_chip_b-diag").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_tab_DIAGRAM").assertIsSelected()
            composeRule.onNodeWithTag("artifact_workspace_tab_OUTLINE").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_tab_OUTLINE").assertIsSelected()

            // Tap "Ask about this view" -> attaches single-prefixed Scoped context pill without auto-sending
            val turnsBefore = vm.state.value.chat.turns.size
            composeRule.onNodeWithTag("artifact_ask_about_view_btn").performClick()
            composeRule.waitForIdle()
            assertNotNull(vm.state.value.chat.scopedContext)
            assertNull(vm.state.value.chat.sendDisabledReason)
            composeRule.onNodeWithTag("send_generation_btn").assertIsEnabled()
            assertEquals(turnsBefore, vm.state.value.chat.turns.size)
            composeRule.onNodeWithText("Scoped: Audit Flow", substring = true).assertIsDisplayed()
            assertEquals(0, composeRule.onAllNodesWithText("Scoped: Scoped:", substring = true).fetchSemanticsNodes().size)

            // Switch back to b-kpi and close Workspace -> scroll offset & focus restored onto b-kpi trigger
            composeRule.onNodeWithTag("artifact_switcher_chip_b-kpi").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_close_btn").performClick()
            composeRule.waitForIdle()

            assertFalse(vm.state.value.artifactWorkspace.isOpen)
            assertEquals(expectedIndex, transcriptListState.firstVisibleItemIndex)
            assertEquals(expectedOffset, transcriptListState.firstVisibleItemScrollOffset)
            composeRule.onNodeWithTag("artifact_open_workspace_b-kpi").assertIsFocused()
        } finally {
            store.clear()
            container.db.close()
        }
    }

    @Test
    fun `adaptive 360dp 700dp 1000dp across dark and light themes reduced motion and TalkBack semantics pass`() {
        // Exact BigDecimal math & quick-stats invariants
        assertEquals(0f, computeBarExtentPx(0f, isZero = true, positiveRangePx = 180f), 0.0001f)
        val sortCols = listOf(
            DataTableColumnUi("Name", TableColumnTypeHint.TEXT),
            DataTableColumnUi("Val", TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
        )
        val sortRows = listOf(
            DataTableRowUi(0, listOf(DataTableCellUi("Ten", "Ten"), DataTableCellUi("10.00", "10.00", BigDecimal("10.00")))),
            DataTableRowUi(1, listOf(DataTableCellUi("NullRow", "NullRow"), DataTableCellUi(null, "", null, isNull = true))),
            DataTableRowUi(2, listOf(DataTableCellUi("Neg", "Neg"), DataTableCellUi("-5.00", "-5.00", BigDecimal("-5.00")))),
            DataTableRowUi(3, listOf(DataTableCellUi("Zero", "Zero"), DataTableCellUi("0.00", "0.00", BigDecimal.ZERO))),
        )
        val sorted = sortDataTableRows(sortRows, sortCols, TableSortState(1, TableSortDirection.ASCENDING))
        assertEquals(listOf("Neg", "Zero", "Ten", "NullRow"), sorted.map { it.cells[0].formattedText })

        val sheetCols = listOf(
            DataTableColumnUi("USD_Amt", TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
            DataTableColumnUi("EUR_Amt", TableColumnTypeHint.MONEY, unitOrCurrency = "EUR"),
        )
        val sheetRows = listOf(
            DataTableRowUi(0, listOf(DataTableCellUi("50.00", "USD 50.00", BigDecimal("50.00")), DataTableCellUi("40.00", "EUR 40.00", BigDecimal("40.00")))),
            DataTableRowUi(1, listOf(DataTableCellUi(null, "", null, isNull = true), DataTableCellUi("10.00", "EUR 10.00", BigDecimal("10.00")))),
            DataTableRowUi(2, listOf(DataTableCellUi("25.50", "USD 25.50", BigDecimal("25.50")), DataTableCellUi("5.00", "EUR 5.00", BigDecimal("5.00")))),
        )
        val usdStats = computeSelectionQuickStats(sheetCols, sheetRows, SheetCellRange(SheetCellCoord(0, 0), SheetCellCoord(2, 0)))
        assertEquals(BigDecimal("75.50"), usdStats.sum)
        assertEquals(BigDecimal("25.50"), usdStats.min)
        assertEquals(BigDecimal("50.00"), usdStats.max)
        val mixedCurrencyStats = computeSelectionQuickStats(sheetCols, sheetRows, SheetCellRange(SheetCellCoord(0, 0), SheetCellCoord(0, 1)))
        assertEquals(SelectionStatsOmissionReason.MIXED_CURRENCIES, mixedCurrencyStats.omissionReason)
        assertNull(mixedCurrencyStats.sum)

        val kpiBlock = RichArtifactBlockUi.KpiMetricsBlockUi(
            blockId = "matrix-kpi",
            title = "Matrix Spend",
            tiles = listOf(KpiTileUi("Total", "55.00", BigDecimal("55.00"), "USD")),
            provenance = ArtifactProvenanceFooterUi(
                observedSource = ObservedInferenceSource.ON_DEVICE,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                storageTier = StorageTier.NORMAL,
                sourceLineageSummary = "Matrix.csv · rev 1",
                policyEpoch = 1L,
            ),
            availableTabs = listOf(ArtifactWorkspaceTabKind.METRICS, ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
        )

        var widthDp by mutableStateOf(360)
        var appearance by mutableStateOf(AppearanceMode.DARK)
        var reducedMotionObserved = false

        composeRule.setContent {
            VaultLensTheme(
                reducedMotion = true,
                appearanceMode = appearance,
            ) {
                reducedMotionObserved = LocalReducedMotion.current
                val suiteType = when {
                    widthDp >= 840 -> NavigationSuiteType.NavigationDrawer
                    widthDp >= 600 -> NavigationSuiteType.NavigationRail
                    else -> NavigationSuiteType.NavigationBar
                }
                VaultLensAdaptiveShell(
                    currentDestination = TopLevelDestination.CHATS,
                    onSelectDestination = {},
                    trustSummary = TrustHeaderSummary(
                        isDeviceOnly = true,
                        isVaultUnlocked = false,
                        nanoReady = false,
                    ),
                    requireSecureWindow = false,
                    windowWidthDpOverride = widthDp,
                    postureOverride = AdaptiveShellPosture(
                        widthDp = widthDp,
                        suiteType = suiteType,
                        hingeGutterDp = if (widthDp == 700) 24.dp else 0.dp,
                        hasVerticalHinge = widthDp == 700,
                    ),
                ) { _ ->
                    ArtifactWorkspaceAdaptiveLayout(
                        workspaceState = ArtifactWorkspaceUiState(
                            isOpen = true,
                            turnBlocks = listOf(kpiBlock),
                            activeBlock = kpiBlock,
                            activeTab = ArtifactWorkspaceTabKind.METRICS,
                        ),
                        showInspector = false,
                        isVaultUnlocked = false,
                        onSelectArtifact = {},
                        onSelectTab = {},
                        onToggleFullscreen = {},
                        onCloseWorkspace = {},
                        onAskAboutView = { _, _ -> },
                        inspectorContent = {},
                        chatContent = {
                            HybridChatScreen(
                                state = ChatUiState(
                                    activeChatId = "c1",
                                    threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                                    turns = listOf(
                                        ChatTurnUi(
                                            turnId = "t1",
                                            isUser = false,
                                            markdownBody = "Completed local check.",
                                            isStreaming = false,
                                            observedSource = ObservedInferenceSource.ON_DEVICE,
                                            durationLabel = "50 ms",
                                            citations = emptyList(),
                                            richBlocks = listOf(kpiBlock),
                                        )
                                    ),
                                    statusAnnouncement = "Completed via ON_DEVICE",
                                ),
                                onSelectThread = {},
                                onDraftChange = {},
                                onSelectMode = {},
                                onToggleDeviceOnly = {},
                                onSend = {},
                                onStop = {},
                                onRegenerate = {},
                                onEditAndResend = {},
                                onSaveAsNote = {},
                                onCitationClick = {},
                                onPickPhoto = {},
                                onPickDocument = {},
                                onDismissModeExplanation = {},
                            )
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        // Compact 360dp DARK & LIGHT -> fullscreen modal
        composeRule.waitForIdle()
        assertTrue(reducedMotionObserved)
        composeRule.onNodeWithTag("artifact_workspace_fullscreen_modal").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_workspace_close_btn")
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)

        appearance = AppearanceMode.LIGHT
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_fullscreen_modal").assertIsDisplayed()

        // Medium/Foldable 700dp DARK & LIGHT
        widthDp = 700
        appearance = AppearanceMode.DARK
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_panel").assertIsDisplayed()
        appearance = AppearanceMode.LIGHT
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_panel").assertIsDisplayed()

        // Expanded 1000dp DARK & LIGHT -> side pane + TalkBack semantics + >= 48dp touch bounds
        widthDp = 1000
        appearance = AppearanceMode.DARK
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_side_pane").assertIsDisplayed()
        composeRule.onNodeWithTag("trust_pill").assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithTag("artifact_ask_about_view_btn").assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithTag("artifact_workspace_tab_METRICS").assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithText("Completed via ON_DEVICE").assert(
            SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        )
        composeRule.onNodeWithTag("artifact_observed_source_matrix-kpi").assert(
            SemanticsMatcher.keyIsDefined(SemanticsProperties.ContentDescription)
        )
        composeRule.onNodeWithTag("artifact_grounding_badge_matrix-kpi").assert(
            SemanticsMatcher.keyIsDefined(SemanticsProperties.ContentDescription)
        )

        appearance = AppearanceMode.LIGHT
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_side_pane").assertIsDisplayed()
    }

    @Test
    fun `fontScale 2_0x renders composer data table and artifact workspace without clipping`() {
        val tableBlock = RichArtifactBlockUi.DataTableBlockUi(
            blockId = "scale-tbl",
            title = "Scaled Ledger",
            columns = listOf(
                DataTableColumnUi("Category", TableColumnTypeHint.TEXT),
                DataTableColumnUi("Amount", TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
            ),
            rows = listOf(
                DataTableRowUi(0, listOf(DataTableCellUi("Travel", "Travel"), DataTableCellUi("55.00", "55.00", BigDecimal("55.00")))),
            ),
            totalRowCount = 1,
            provenance = ArtifactProvenanceFooterUi(
                observedSource = ObservedInferenceSource.ON_DEVICE,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                storageTier = StorageTier.NORMAL,
                sourceLineageSummary = "Scale.csv · rev 1",
                policyEpoch = 1L,
            ),
            availableTabs = listOf(ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
        )

        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = 2.0f)) {
                VaultLensTheme(reducedMotion = true, appearanceMode = AppearanceMode.DARK) {
                    androidx.compose.foundation.layout.Column(modifier = Modifier.fillMaxSize()) {
                        ArtifactWorkspace(
                            state = ArtifactWorkspaceUiState(
                                isOpen = true,
                                turnBlocks = listOf(tableBlock),
                                activeBlock = tableBlock,
                                activeTab = ArtifactWorkspaceTabKind.TABLE,
                            ),
                            isVaultUnlocked = false,
                            canToggleFullscreen = true,
                            onSelectArtifact = {},
                            onSelectTab = {},
                            onToggleFullscreen = {},
                            onClose = {},
                            onAskAboutView = { _, _ -> },
                            modifier = Modifier.weight(1f),
                        )
                        ChatComposerCard(
                            draftText = "Check 2.0x font scale",
                            isDeviceOnly = true,
                            isVaultUnlocked = false,
                            isGenerating = false,
                            selectedModeId = "AUTO",
                            composerModes = listOf(ComposerModeOptionUi("AUTO", "Auto", false, false, null)),
                            onDraftChange = {},
                            onSelectMode = {},
                            onSend = {},
                            onStop = {},
                            onPickPhoto = {},
                            onPickDocument = {},
                        )
                    }
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_ask_about_view_btn").assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithTag("send_generation_btn").assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithTag("response_table_scale-tbl").assertIsDisplayed()
    }

    @Test
    fun `15 MiB bounded URI rejection zero sealed Vault leakage synchronous FLAG_SECURE teardown and zero Device Only egress hold`() {
        // 1. 15 MiB bounded URI rejection
        val overLimit = BoundedAttachmentReader.MAX_IMPORT_BYTES + 1L
        val declaredReader = BoundedAttachmentReader(
            streamOpener = object : AttachmentStreamOpener {
                override fun queryMetadata(uri: Uri) = AttachmentMetadata("../private_dump.pdf", overLimit, "application/pdf")
                override fun openInputStream(uri: Uri): InputStream = error("Must reject before opening stream")
            },
        )
        val declaredOutcome = runBlocking { declaredReader.read(Uri.parse("content://com.vaultlens.test/over_declared")) }
        assertTrue(declaredOutcome is BoundedReadOutcome.QuotaExceeded)
        assertEquals(AttachmentIngressStage.FAILED, declaredReader.ingressStatus.value.stage)
        assertFalse(declaredReader.ingressStatus.value.message.contains("private_dump"))

        // 2. Zero leaked Vault counts/titles while sealed + zero Device Only cloud egress
        val app = RuntimeEnvironment.getApplication()
        val container = VaultLensAppContainer(
            app,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        val store = ViewModelStore()
        val pass = "vault-zero-leak-pass"
        try {
            val env = runBlocking {
                val created = KeyEnvelopeService.createKeyEnvelope(pass, container.namespace)
                container.db.settingDao().upsert(
                    SettingEntity("vault:key_envelope", "string", stringValue = Json.encodeToString(created))
                )
                val access = container.vaultSession.unlock(container.profileId, pass, created, container.epochStore.epoch.value)
                repeat(3) { idx ->
                    val id = UUID.randomUUID().toString()
                    val pkg = VaultPackage(
                        value = VaultPackageEntry(
                            metadata = RecordMetadata(
                                id = id,
                                profileId = container.profileId,
                                revision = 1L,
                                kind = RecordKind.NOTE,
                                origin = RecordOrigin.CAPTURED,
                                state = RecordState.ACTIVE,
                                policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                                createdAt = "2026-11-29T12:00:00Z",
                                updatedAt = "2026-11-29T12:00:00Z",
                            ),
                            title = "SealedCanary_$idx",
                            capturedAt = "2026-11-29T12:00:00Z",
                            text = "Secret body $idx",
                        )
                    )
                    container.db.vaultEnvelopeDao().upsert(
                        VaultEnvelopeEntity(
                            container.profileId,
                            id,
                            1L,
                            1,
                            VaultPackageCodec.sealPackage(container.vaultCipher, access, pkg),
                        )
                    )
                }
                container.vaultLockCoordinator.lockAndBump(LockReason.MANUAL)
                created
            }

            val vm = ViewModelProvider(store, VaultLensWorkspaceViewModel.factory(container))[VaultLensWorkspaceViewModel::class.java]
            drainMain()

            assertFalse(vm.state.value.vault.isUnlocked)
            assertTrue(vm.state.value.vault.packages.isEmpty())
            assertTrue(vm.state.value.vault.secrets.isEmpty())
            assertTrue(vm.state.value.knowledge.sources.none { it.isVault })

            vm.onKnowledgeFilterChange(KnowledgeFilterUi.VAULT)
            composeRule.setContent {
                val uiState by vm.state.collectAsState()
                VaultLensTheme {
                    LocalSecureWindowEffect(requireSecureWindow = uiState.requireSecureWindow)
                    KnowledgeBrowserScreen(
                        state = uiState.knowledge,
                        onQueryChange = vm::onKnowledgeQueryChange,
                        onFilterChange = vm::onKnowledgeFilterChange,
                        onImportFile = {},
                        onImportCsv = {},
                        onSelectSource = vm::onSelectKnowledgeSource,
                        onDismissViewer = vm::onDismissSourceViewer,
                        onMoveToVault = vm::onMoveToVault,
                        onDeleteSource = vm::onDeleteNormalSource,
                    )
                }
            }
            composeRule.waitForIdle()
            assertEquals(0, composeRule.onAllNodesWithText("SealedCanary", substring = true).fetchSemanticsNodes().size)
            assertTrue(
                composeRule.onAllNodesWithText("Vault is sealed", substring = true).fetchSemanticsNodes().isNotEmpty()
            )

            // Verify zero network egress in Device Only
            var outboundCalls = 0
            val err = runBlocking {
                val grant = EffectRequest.mint(
                    operationId = UUID.randomUUID().toString(),
                    profileId = container.profileId,
                    policyEpoch = container.epochStore.epoch.value,
                    accountGeneration = container.accountScopeManager.currentGeneration(),
                    unlockGeneration = container.vaultSession.currentGeneration(),
                    effectKind = EffectKind.CLOUD_AI,
                    humanConfirmed = true,
                )
                runCatching {
                    container.broker.executeEffect(
                        grant = grant,
                        effect = ScopedEffect.CloudAi("gemini-3-flash-preview", """{"prompt":"hello"}"""),
                    ) {
                        outboundCalls++
                    }
                }.exceptionOrNull()
            }
            assertTrue(err is PolicyDeniedException)
            assertEquals(0, outboundCalls)

            // 3. Unlock Vault -> verify synchronous FLAG_SECURE on window, then ON_STOP & SCREEN_OFF teardown
            vm.onUnlockVaultWithPassphrase(pass)
            composeRule.waitUntil(timeoutMillis = 10_000L) {
                drainMain()
                vm.state.value.vault.isUnlocked
            }
            composeRule.waitForIdle()
            assertTrue(vm.state.value.requireSecureWindow)
            assertTrue(
                "Expected FLAG_SECURE active on window while Vault is unlocked",
                (composeRule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0,
            )
            vm.onChatDraftChanged("Sensitive vault draft")

            val owner = object : LifecycleOwner {
                override val lifecycle = LifecycleRegistry(this).apply {
                    currentState = Lifecycle.State.STARTED
                }
            }
            container.vaultLockCoordinator.onStateChanged(owner, Lifecycle.Event.ON_STOP)
            composeRule.waitUntil(timeoutMillis = 10_000L) {
                drainMain()
                !vm.state.value.vault.isUnlocked
            }
            composeRule.waitForIdle()
            assertFalse(vm.state.value.requireSecureWindow)
            assertFalse(
                "Expected FLAG_SECURE cleared immediately after ON_STOP lock",
                (composeRule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0,
            )
            assertEquals("", vm.state.value.chat.draftText)

            // Re-unlock and verify SCREEN_OFF teardown clears FLAG_SECURE & Vault session
            runBlocking {
                container.vaultSession.unlock(container.profileId, pass, env, container.epochStore.epoch.value)
            }
            composeRule.waitUntil(timeoutMillis = 10_000L) {
                drainMain()
                vm.state.value.vault.isUnlocked
            }
            composeRule.waitForIdle()
            assertTrue((composeRule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0)
            runBlocking {
                container.vaultLockCoordinator.onScreenOff()
            }
            composeRule.waitUntil(timeoutMillis = 10_000L) {
                drainMain()
                !vm.state.value.vault.isUnlocked
            }
            composeRule.waitForIdle()
            assertFalse((composeRule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0)
        } finally {
            store.clear()
            container.db.close()
        }
    }

    private fun sampleTrace(key: ChatRunKey) = ExecutionTrace(
        traceId = "tr-${key.turnId}",
        attemptId = key.attemptId,
        policyEpoch = key.policyEpoch,
        requestedComposerMode = ComposerMode.AUTO,
        effectiveSdkMode = RequestedSdkMode.ONLY_ON_DEVICE,
        observedSource = ObservedInferenceSource.ON_DEVICE,
        routeReason = "local-ready",
        redactionApplied = false,
        toolCallCount = 1,
        firstTokenDurationMs = 15L,
        totalDurationMs = 55L,
        status = TraceStatus.COMPLETED,
    )
}
