package com.vaultlens.android.acceptance

import android.net.Uri
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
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
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultlens.android.bootstrap.FirebaseBackendPort
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.android.runtime.VaultLensAppContainer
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
import com.vaultlens.core.ui.analytics.SelectionStatsOmissionReason
import com.vaultlens.core.ui.analytics.SheetCellCoord
import com.vaultlens.core.ui.analytics.SheetCellRange
import com.vaultlens.core.ui.analytics.computeBarExtentPx
import com.vaultlens.core.ui.analytics.computeSelectionQuickStats
import com.vaultlens.core.ui.analytics.computeSignedZeroAxisFraction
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
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.math.BigDecimal
import java.util.UUID

/**
 * End-to-end native visual, adaptive, accessibility, and zero-egress instrumentation acceptance
 * suite (`A10.18`) per `/android-plans/ANDROID_UI_DESIGN_SYSTEM.md` §6–7.
 */
@RunWith(AndroidJUnit4::class)
class UiEnhancementAcceptanceTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun verifyDefaultRichResponsesEnabledAndStrictP1PrivacyPosture() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val container = VaultLensAppContainer(
            context,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        val store = ViewModelStore()
        try {
            val defaultVm = ViewModelProvider(store, VaultLensWorkspaceViewModel.factory(container))[VaultLensWorkspaceViewModel::class.java]
            val state = defaultVm.state.value

            assertTrue("richResponsesEnabled must default to true in production", state.richResponsesEnabled)
            assertEquals(
                "syncReleaseEnabled follows Firebase configuration presence",
                container.hasFirebaseConfig,
                container.syncEngine.syncReleaseEnabled,
            )
            assertTrue("speechGateEnabled is enabled for on-device dictation", container.offlineSpeechController.canActivate())
            assertTrue("settings.speechGateEnabled must be true", state.settings.speechGateEnabled)
            assertEquals(
                "settings.groundingGateEnabled follows Firebase configuration presence",
                container.hasFirebaseConfig,
                state.settings.groundingGateEnabled,
            )
            assertEquals(
                "settings.liveGateEnabled follows Firebase configuration presence",
                container.hasFirebaseConfig,
                state.settings.liveGateEnabled,
            )
            assertEquals(
                "syncHub.syncGateReady follows Firebase configuration presence",
                container.hasFirebaseConfig,
                state.syncHub.syncGateReady,
            )

            val groundedAdapter = GroundedCloudAdapter(
                broker = container.broker,
                port = object : GroundedSearchPort {
                    override suspend fun queryWithGrounding(modelId: String, publicPrompt: String): GroundedQueryResult =
                        error("Grounded transport must never execute when gate is disabled")
                },
            )
            assertFalse("GroundedCloudAdapter.groundingGateEnabled must default to false", groundedAdapter.groundingGateEnabled)

            val liveController = LiveVoiceSessionController(
                broker = container.broker,
                transport = object : LiveTransportHandle {
                    override suspend fun connect(publicOnlyDisclosureAccepted: Boolean) = Unit
                    override suspend fun sendToolResult(callId: String, payload: String) = Unit
                    override suspend fun closeMicAndSocket() = Unit
                },
            )
            assertFalse("LiveVoiceSessionController.liveGateEnabled must default to false", liveController.liveGateEnabled)

            assertTrue("Default privacy posture must be Device Only", state.chat.isDeviceOnly)
            assertFalse("Vault must start sealed by default", state.vault.isUnlocked)
            assertFalse("FLAG_SECURE must start false while Vault is sealed", state.requireSecureWindow)
        } finally {
            store.clear()
            container.db.close()
        }
    }

    @Test
    fun verifyInteractiveRichWorkspaceJourneyScrollAndFocusRestoration() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val container = VaultLensAppContainer(
            context,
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

            val chatId = "a1018000-0000-4000-8000-000000000001"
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
                                    onRegenerate = { vm.onRegenerateTurn() },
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

            // 1. Welcome zero-state & 2-row composer
            composeRule.onNodeWithTag("chat_welcome_headline").assertIsDisplayed()
            composeRule.onNodeWithTag("quick_action_ask_local").assertHeightIsAtLeast(48.dp)
            composeRule.onNodeWithTag("send_generation_btn").assertIsNotEnabled()
            composeRule.onNodeWithTag("chat_composer_input").performTextReplacement("Analyze Q3 ledger")
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("send_generation_btn").assertIsEnabled()

            // 2. Seed canonical CSV dataset with positive, negative, zero, and null values (> 8 rows)
            val recId = "a1018000-0000-4000-8000-000000000002"
            val csvText = buildString {
                append("Category,Amount\n")
                append("Travel,55.00\n")
                append("Refund,-12.50\n")
                append("Idle,0.00\n")
                append("Missing,\n")
                for (i in 5..10) {
                    append("Item_$i,${i * 10}.00\n")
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
                repeat(3) { idx ->
                    val priorKey = ChatRunKey(container.profileId, chatId, "prior-$idx", "att-p$idx", epoch)
                    vm.processChatEvent(
                        ChatRunEvent.Completed(
                            key = priorKey,
                            finalText = "Prior context turn #$idx\n" + "Detail line.\n".repeat(4),
                            citations = emptyList(),
                            trace = sampleTrace(priorKey),
                        )
                    )
                }
                vm.processChatEvent(
                    ChatRunEvent.Generating(turnKey, "Computing exact Q3 figures...", ObservedInferenceSource.ON_DEVICE)
                )
            }
            composeRule.waitForIdle()
            assertEquals(0, composeRule.onAllNodesWithTag("turn_rich_blocks_turn-rich").fetchSemanticsNodes().size)

            val proposal = RichResponseEnvelopeProposal(
                schemaVersion = 1,
                blocks = listOf(
                    RichResponseProposal.KpiMetricsProposal(
                        blockId = "b-kpi",
                        title = "Q3 Summary KPIs",
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle,
                        resultHandle = "res_q3",
                        tiles = listOf(KpiTileProposal(label = "Net Total", metricKey = "total")),
                    ),
                    RichResponseProposal.ChartProposal(
                        blockId = "b-chart",
                        title = "Net Spend by Category",
                        geometry = ChartGeometryKind.HORIZONTAL_BAR,
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle,
                        resultHandle = "res_q3",
                    ),
                    RichResponseProposal.DataTableProposal(
                        blockId = "b-table",
                        title = "Q3 Ledger Rows",
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle,
                        resultHandle = "res_q3",
                    ),
                    RichResponseProposal.SheetViewProposal(
                        blockId = "b-sheet",
                        title = "Q3 Sheet Grid",
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle,
                        resultHandle = "res_q3",
                    ),
                    RichResponseProposal.DiagramProposal(
                        blockId = "b-diag",
                        title = "Verification Pipeline",
                        diagramKind = DiagramKind.FLOWCHART,
                        groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                        nodes = listOf(
                            DiagramNodeProposal("n1", "Parse CSV"),
                            DiagramNodeProposal("n2", "BigDecimal Sum"),
                        ),
                        edges = listOf(DiagramEdgeProposal("n1", "n2", "exact")),
                    ),
                ),
            )
            runBlocking {
                vm.processChatEvent(
                    event = ChatRunEvent.Completed(
                        key = turnKey,
                        finalText = "Completed exact Q3 analysis.",
                        citations = evTable.allEntries(),
                        trace = sampleTrace(turnKey),
                    ),
                    proposal = proposal,
                    evidenceTable = evTable,
                )
            }
            composeRule.waitForIdle()
            assertFalse(vm.state.value.artifactWorkspace.isOpen)

            composeRule.runOnIdle {
                runBlocking {
                    transcriptListState.scrollToItem(index = 3, scrollOffset = 12)
                }
            }
            composeRule.waitForIdle()
            val savedIndex = transcriptListState.firstVisibleItemIndex
            val savedOffset = transcriptListState.firstVisibleItemScrollOffset
            assertEquals(3, savedIndex)

            composeRule.onNodeWithTag("artifact_open_workspace_b-kpi").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_side_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("artifact_switcher_strip").assertIsDisplayed()

            composeRule.onNodeWithTag("artifact_switcher_chip_b-chart").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_tab_CHART").assertIsDisplayed()
            composeRule.onNodeWithTag("artifact_workspace_tab_TABLE").assertIsDisplayed()

            composeRule.onNodeWithTag("artifact_switcher_chip_b-diag").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_tab_DIAGRAM").assertIsDisplayed()
            composeRule.onNodeWithTag("artifact_workspace_tab_OUTLINE").performClick()
            composeRule.waitForIdle()

            val turnsBeforeFollowUp = vm.state.value.chat.turns.size
            composeRule.onNodeWithTag("artifact_ask_about_view_btn").performClick()
            composeRule.waitForIdle()
            assertNotNull(vm.state.value.chat.scopedContext)
            assertEquals(turnsBeforeFollowUp, vm.state.value.chat.turns.size)
            assertEquals(0, composeRule.onAllNodesWithText("Scoped: Scoped:", substring = true).fetchSemanticsNodes().size)

            composeRule.onNodeWithTag("artifact_switcher_chip_b-kpi").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("artifact_workspace_close_btn").performClick()
            composeRule.waitForIdle()

            assertFalse(vm.state.value.artifactWorkspace.isOpen)
            assertEquals(savedIndex, transcriptListState.firstVisibleItemIndex)
            assertEquals(savedOffset, transcriptListState.firstVisibleItemScrollOffset)
            composeRule.onNodeWithTag("artifact_open_workspace_b-kpi").assertIsFocused()
        } finally {
            store.clear()
            container.db.close()
        }
    }

    @Test
    fun verifyAdaptiveMatrixThemesReducedMotionAndTalkBackSemantics() {
        assertEquals(0f, computeBarExtentPx(0f, isZero = true, positiveRangePx = 200f), 0.0001f)
        val mixedCols = listOf(
            DataTableColumnUi("USD_Col", TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
            DataTableColumnUi("EUR_Col", TableColumnTypeHint.MONEY, unitOrCurrency = "EUR"),
        )
        val mixedRows = listOf(
            DataTableRowUi(
                0,
                listOf(
                    DataTableCellUi("10.00", "USD 10.00", BigDecimal("10.00")),
                    DataTableCellUi("20.00", "EUR 20.00", BigDecimal("20.00")),
                ),
            )
        )
        val mixedStats = computeSelectionQuickStats(
            mixedCols,
            mixedRows,
            SheetCellRange(SheetCellCoord(0, 0), SheetCellCoord(0, 1)),
        )
        assertEquals(SelectionStatsOmissionReason.MIXED_CURRENCIES, mixedStats.omissionReason)
        assertNull(mixedStats.sum)
        assertEquals(0f, computeSignedZeroAxisFraction(emptyList()), 0.0001f)

        val kpiBlock = RichArtifactBlockUi.KpiMetricsBlockUi(
            blockId = "m-kpi",
            title = "Adaptive Spend",
            tiles = listOf(KpiTileUi("Total", "55.00", BigDecimal("55.00"), "USD")),
            provenance = ArtifactProvenanceFooterUi(
                observedSource = ObservedInferenceSource.ON_DEVICE,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                storageTier = StorageTier.NORMAL,
                sourceLineageSummary = "Budget.csv · rev 1",
                policyEpoch = 1L,
            ),
            availableTabs = listOf(ArtifactWorkspaceTabKind.METRICS, ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
        )

        var widthDp by mutableStateOf(360)
        var appearance by mutableStateOf(AppearanceMode.DARK)
        var observedReducedMotion = false

        composeRule.setContent {
            VaultLensTheme(
                reducedMotion = true,
                appearanceMode = appearance,
            ) {
                observedReducedMotion = LocalReducedMotion.current
                val suite = when {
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
                        suiteType = suite,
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
                                    threads = listOf(ChatThreadSummaryUi("c1", "Chat", false, "Now")),
                                    turns = listOf(
                                        ChatTurnUi(
                                            turnId = "t1",
                                            isUser = false,
                                            markdownBody = "Analysis ready.",
                                            isStreaming = false,
                                            observedSource = ObservedInferenceSource.ON_DEVICE,
                                            durationLabel = "80 ms",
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

        composeRule.waitForIdle()
        assertTrue(observedReducedMotion)
        composeRule.onNodeWithTag("artifact_workspace_fullscreen_modal").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_workspace_close_btn")
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)

        widthDp = 700
        appearance = AppearanceMode.LIGHT
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_panel").assertIsDisplayed()

        widthDp = 1000
        appearance = AppearanceMode.DARK
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_side_pane").assertIsDisplayed()
        composeRule.onNodeWithTag("trust_pill").assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithTag("artifact_ask_about_view_btn").assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithText("Completed via ON_DEVICE").assert(
            SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        )
        composeRule.onNodeWithTag("artifact_grounding_badge_m-kpi").assert(
            SemanticsMatcher.keyIsDefined(SemanticsProperties.ContentDescription)
        )
    }

    @Test
    fun verifyFontScale2xNonClippingAcrossStudioAndComposer() {
        val tableBlock = RichArtifactBlockUi.DataTableBlockUi(
            blockId = "acc-scale-tbl",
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
            val base = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density = base.density, fontScale = 2.0f)) {
                VaultLensTheme(reducedMotion = true, appearanceMode = AppearanceMode.DARK) {
                    Column(modifier = Modifier.fillMaxSize()) {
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
    }

    @Test
    fun verifyQuota15MiBRejectionZeroSealedLeakageSecureWindowTeardownAndZeroDeviceOnlyEgress() {
        val overCapBytes = BoundedAttachmentReader.MAX_IMPORT_BYTES + 1L
        val reader = BoundedAttachmentReader(
            streamOpener = object : AttachmentStreamOpener {
                override fun queryMetadata(uri: Uri) = AttachmentMetadata("../../secret.csv", overCapBytes, "text/csv")
                override fun openInputStream(uri: Uri): InputStream = ByteArrayInputStream(ByteArray(0))
            },
        )
        val quotaOutcome = runBlocking { reader.read(Uri.parse("content://com.vaultlens.test/oversized")) }
        assertTrue(quotaOutcome is BoundedReadOutcome.QuotaExceeded)
        assertFalse(reader.ingressStatus.value.message.contains("secret.csv"))

        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val container = VaultLensAppContainer(
            context,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        val store = ViewModelStore()
        val pass = "vault-a1018-passphrase"
        try {
            runBlocking {
                val env = KeyEnvelopeService.createKeyEnvelope(pass, container.namespace)
                container.db.settingDao().upsert(
                    SettingEntity("vault:key_envelope", "string", stringValue = Json.encodeToString(env))
                )
                val epoch0 = container.epochStore.epoch.value
                val access = container.vaultSession.unlock(container.profileId, pass, env, epoch0)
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
                            title = "TopSecretVaultTitle_$idx",
                            capturedAt = "2026-11-29T12:00:00Z",
                            text = "Confidential payload $idx",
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
            }

            val vm = ViewModelProvider(store, VaultLensWorkspaceViewModel.factory(container))[VaultLensWorkspaceViewModel::class.java]
            composeRule.setContent {
                val uiState by vm.state.collectAsState()
                VaultLensTheme {
                    LocalSecureWindowEffect(requireSecureWindow = uiState.requireSecureWindow)
                }
            }
            composeRule.waitForIdle()

            assertFalse(vm.state.value.vault.isUnlocked)
            assertTrue("Sealed Vault must expose 0 package summaries", vm.state.value.vault.packages.isEmpty())
            assertTrue("Sealed Vault must expose 0 secret summaries", vm.state.value.vault.secrets.isEmpty())
            assertTrue("Sealed Vault must expose 0 Vault sources in Knowledge", vm.state.value.knowledge.sources.none { it.isVault })

            var cloudNetworkCalls = 0
            val denied = runBlocking {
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
                        cloudNetworkCalls++
                    }
                }.exceptionOrNull()
            }
            assertTrue(denied is PolicyDeniedException)
            assertEquals(0, cloudNetworkCalls)

            vm.onUnlockVaultWithPassphrase(pass)
            composeRule.waitUntil(timeoutMillis = 10_000L) {
                vm.state.value.vault.isUnlocked
            }
            composeRule.waitForIdle()
            composeRule.runOnUiThread {
                val secure = (composeRule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
                assertTrue("Expected FLAG_SECURE set while Vault unlocked", secure)
            }

            runBlocking { container.vaultLockCoordinator.onScreenOff() }
            composeRule.waitUntil(timeoutMillis = 10_000L) {
                !vm.state.value.vault.isUnlocked
            }
            composeRule.waitForIdle()
            composeRule.runOnUiThread {
                val secure = (composeRule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
                assertFalse("Expected FLAG_SECURE cleared on SCREEN_OFF", secure)
            }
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
        firstTokenDurationMs = 18L,
        totalDurationMs = 64L,
        status = TraceStatus.COMPLETED,
    )
}
