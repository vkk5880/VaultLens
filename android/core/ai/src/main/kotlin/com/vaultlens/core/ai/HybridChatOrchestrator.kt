package com.vaultlens.core.ai

import com.vaultlens.core.contracts.ContractBudgets
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.OperationPurpose
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.contracts.appendChatPreview
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.storage.DraftEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.RetrievalScope
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.tools.BoundedToolRegistry
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.tools.OpaqueEvidenceHandle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID

data class ChatRunKey(
    val profileId: String,
    val chatId: String,
    val turnId: String,
    val attemptId: String,
    val policyEpoch: Long,
)

data class LocalImageInput(
    val mime: String,
    val bytes: ByteArray,
    val width: Int,
    val height: Int,
    val isPrivateOrVault: Boolean,
) {
    fun validateBounds(): Boolean {
        if (mime !in setOf("image/jpeg", "image/png")) return false
        if (width !in 1..4096 || height !in 1..4096) return false
        if (bytes.isEmpty() || bytes.size > 15 * 1024 * 1024) return false
        return if (mime == "image/jpeg") {
            bytes.size >= 3 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte()
        } else {
            bytes.size >= 8 && bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() &&
                bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte()
        }
    }
}

sealed class ChatRunEvent {
    abstract val key: ChatRunKey

    data class Planning(override val key: ChatRunKey) : ChatRunEvent()
    data class Retrieving(override val key: ChatRunKey) : ChatRunEvent()
    data class AwaitingApproval(override val key: ChatRunKey, val reason: String) : ChatRunEvent()
    data class Generating(
        override val key: ChatRunKey,
        val previewText: String,
        val observedSource: ObservedInferenceSource,
    ) : ChatRunEvent()

    data class Completed(
        override val key: ChatRunKey,
        val finalText: String,
        val citations: List<OpaqueEvidenceHandle>,
        val trace: ExecutionTrace,
    ) : ChatRunEvent()

    data class Cancelled(
        override val key: ChatRunKey,
        val partialText: String,
        val trace: ExecutionTrace,
    ) : ChatRunEvent()

    data class Blocked(
        override val key: ChatRunKey,
        val reason: String,
        val savedOfflineDraftId: String? = null,
        val trace: ExecutionTrace,
    ) : ChatRunEvent()

    data class Failed(
        override val key: ChatRunKey,
        val errorCode: String,
        val trace: ExecutionTrace,
    ) : ChatRunEvent()
}

data class ChatTurnRequest(
    val profileId: String,
    val chatId: String,
    val turnId: String = UUID.randomUUID().toString(),
    val attemptId: String = UUID.randomUUID().toString(),
    val prompt: String,
    val hostConversationHistory: List<String> = emptyList(),
    val mode: ComposerMode,
    val strictDeviceOnly: Boolean,
    val chatLocalOnly: Boolean,
    val vaultActive: Boolean,
    val publicEligible: Boolean,
    val exactApproval: Boolean,
    val fallbackVerified: Boolean,
    val cloudReady: Boolean,
    val routingConfig: RemoteRoutingConfig = RemoteRoutingConfig(),
    val imageInput: LocalImageInput? = null,
    val cloudGrant: EffectRequest? = null,
    val vaultAccess: VaultAccessScope? = null,
    val richResponsesEnabled: Boolean = true,
)

/**
 * Coordinates single-turn bounded hybrid chat runs under a shared OperationContext deadline,
 * host-reconstructed context, verified EvidenceTable citations, and metadata-only ExecutionTrace.
 */
class HybridChatOrchestrator(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
    private val adapter: HybridInferenceAdapter,
    private val nanoReadinessManager: NanoReadinessManager,
    private val toolRegistry: BoundedToolRegistry,
    private val activeEpochProvider: () -> Long,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000L },
) {
    private val runMutex = Mutex()
    private var activeRunKey: ChatRunKey? = null
    private var activeJob: Job? = null
    private var currentPreview = ""

    private val _events = MutableStateFlow<ChatRunEvent?>(null)
    val events: StateFlow<ChatRunEvent?> = _events.asStateFlow()

    suspend fun runTurn(request: ChatTurnRequest): ChatRunEvent {
        val startMs = nowMs()
        val epoch = activeEpochProvider()
        val key = ChatRunKey(request.profileId, request.chatId, request.turnId, request.attemptId, epoch)
        val runJob = Job()
        runMutex.withLock {
            activeJob?.cancel(CancellationException("Replaced by newer attempt"))
            activeRunKey = key
            activeJob = runJob
            currentPreview = ""
        }

        if (request.prompt.isBlank() || request.prompt.length > ContractBudgets.CHAT_PROMPT_LIMIT) {
            val trace = buildTrace(key, request.mode, null, ObservedInferenceSource.UNKNOWN, "invalid-prompt", false, 0, null, startMs, TraceStatus.FAILED)
            return publishTerminal(key, ChatRunEvent.Failed(key, "INVALID_INPUT", trace))
        }

        request.imageInput?.let { img ->
            if (!img.validateBounds()) {
                val trace = buildTrace(key, request.mode, null, ObservedInferenceSource.UNKNOWN, "invalid-image", false, 0, null, startMs, TraceStatus.FAILED)
                return publishTerminal(key, ChatRunEvent.Failed(key, "INVALID_INPUT", trace))
            }
        }

        emitIfCurrent(key, ChatRunEvent.Planning(key))

        val effectivePublicEligible = request.publicEligible && (request.imageInput?.isPrivateOrVault != true)
        val classification = LocalRequestClassifier.classify(
            prompt = request.prompt,
            inVaultView = request.vaultActive,
        )
        val nanoReady = nanoReadinessManager.state.value is NanoReadinessState.Ready
        val decision = RoutePolicyEngine.decideRoute(
            RouteInput(
                mode = request.mode,
                kind = classification.intent,
                strictDeviceOnly = request.strictDeviceOnly,
                chatLocalOnly = request.chatLocalOnly,
                vaultActive = request.vaultActive,
                publicEligible = effectivePublicEligible,
                exactApproval = request.exactApproval,
                fallbackVerified = request.fallbackVerified,
                nanoReady = nanoReady,
                cloudReady = request.cloudReady,
                config = request.routingConfig,
            )
        )

        if (decision.nextAction == RouteNextAction.LOCAL_ALTERNATIVE ||
            decision.nextAction == RouteNextAction.BLOCKED
        ) {
            val draftId = if (request.strictDeviceOnly && request.mode == ComposerMode.CLOUD_ONLY) {
                saveOfflineCloudDraft(request.profileId, request.chatId, epoch, request.prompt)
            } else {
                null
            }
            val trace = buildTrace(key, request.mode, decision.effectiveSdkMode, ObservedInferenceSource.UNKNOWN, decision.reason, false, 0, null, startMs, TraceStatus.BLOCKED)
            return publishTerminal(key, ChatRunEvent.Blocked(key, decision.reason, draftId, trace))
        }

        if (decision.nextAction == RouteNextAction.REVIEW_APPROVAL ||
            decision.nextAction == RouteNextAction.REWRITE_SANITIZE
        ) {
            val awaiting = ChatRunEvent.AwaitingApproval(key, decision.reason)
            emitIfCurrent(key, awaiting)
            return awaiting
        }

        val sdkMode = decision.effectiveSdkMode
            ?: run {
                val trace = buildTrace(key, request.mode, null, ObservedInferenceSource.UNKNOWN, decision.reason, false, 0, null, startMs, TraceStatus.BLOCKED)
                return publishTerminal(key, ChatRunEvent.Blocked(key, decision.reason, null, trace))
            }

        emitIfCurrent(key, ChatRunEvent.Retrieving(key))

        val ctx = OperationContext(
            operationId = UUID.randomUUID().toString(),
            profileId = request.profileId,
            policyEpoch = epoch,
            configVersion = 1L,
            capabilityVersion = 1L,
            purpose = OperationPurpose.INFER,
            deadlineElapsedMs = startMs + 30_000L,
        )
        val evidenceTable = EvidenceTable(request.profileId, epoch)
        val retrievalScope = if (sdkMode == RequestedSdkMode.ONLY_ON_DEVICE) {
            RetrievalScope.LOCAL_READ
        } else {
            RetrievalScope.CLOUD_ELIGIBLE
        }

        var toolCount = 0
        if (classification.searchTerms.isNotEmpty() && toolCount < MAX_TOOL_HOPS) {
            toolRegistry.execute(
                ctx = ctx,
                toolName = "search_memory",
                args = mapOf("query" to JsonPrimitive(classification.searchTerms.joinToString(" "))),
                retrievalScope = retrievalScope,
                evidenceTable = evidenceTable,
                vaultAccess = request.vaultAccess,
            )
            toolCount++
        }

        val inputPolicy = if (sdkMode == RequestedSdkMode.ONLY_ON_DEVICE) {
            RecordPolicy(
                storage = if (request.vaultActive) StorageTier.VAULT else StorageTier.NORMAL,
                egress = EgressPolicy.NEVER,
                sync = SyncPolicy.NEVER,
                version = 1L,
            )
        } else {
            RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)
        }

        val boundedPrompt = buildHostPrompt(
            history = request.hostConversationHistory,
            prompt = request.prompt,
            imageInput = request.imageInput,
            richResponsesEnabled = request.richResponsesEnabled,
        )
        var firstTokenMs: Long? = null
        var observedSource = ObservedInferenceSource.UNKNOWN

        return try {
            adapter.stream(
                request = HybridInferenceRequest(
                    context = ctx,
                    requestedMode = sdkMode,
                    modelId = request.routingConfig.cloudModelId,
                    prompt = boundedPrompt,
                    inputPolicy = inputPolicy,
                    isSecret = false,
                ),
                grant = request.cloudGrant,
            ).collect { chunk ->
                if (!isActiveAttempt(key, runJob)) {
                    throw CancellationException("Stopped or superseded")
                }
                if (firstTokenMs == null) {
                    firstTokenMs = nowMs() - startMs
                }
                observedSource = chunk.observedSource
                currentPreview = appendChatPreview(currentPreview, chunk.textDelta)
                emitIfCurrent(key, ChatRunEvent.Generating(key, currentPreview, observedSource))
            }

            if (!isActiveAttempt(key, runJob)) {
                throw CancellationException("Stopped or superseded")
            }

            // Re-verify citations against EvidenceTable + current canonical DB revisions
            val verifiedCitations = verifyCitations(request.profileId, epoch, evidenceTable)
            val trace = buildTrace(key, request.mode, sdkMode, observedSource, decision.reason, false, toolCount, firstTokenMs, startMs, TraceStatus.COMPLETED)
            publishTerminal(key, ChatRunEvent.Completed(key, currentPreview, verifiedCitations, trace))
        } catch (_: CancellationException) {
            val trace = buildTrace(key, request.mode, sdkMode, observedSource, "cancelled", false, toolCount, firstTokenMs, startMs, TraceStatus.CANCELLED)
            publishTerminal(key, ChatRunEvent.Cancelled(key, currentPreview, trace))
        } catch (pde: PolicyDeniedException) {
            val trace = buildTrace(key, request.mode, sdkMode, observedSource, "policy-denied", false, toolCount, firstTokenMs, startMs, TraceStatus.BLOCKED)
            publishTerminal(key, ChatRunEvent.Blocked(key, pde.message ?: "POLICY_DENIED", null, trace))
        } catch (_: Exception) {
            val trace = buildTrace(key, request.mode, sdkMode, observedSource, "inference-failed", false, toolCount, firstTokenMs, startMs, TraceStatus.FAILED)
            publishTerminal(key, ChatRunEvent.Failed(key, "INTERNAL", trace))
        }
    }

    suspend fun stop() {
        runMutex.withLock {
            activeJob?.cancel(CancellationException("User stopped generation"))
            val key = activeRunKey ?: return@withLock
            val trace = ExecutionTrace(
                traceId = UUID.randomUUID().toString(),
                attemptId = key.attemptId,
                policyEpoch = key.policyEpoch,
                requestedComposerMode = ComposerMode.AUTO,
                effectiveSdkMode = null,
                observedSource = ObservedInferenceSource.UNKNOWN,
                routeReason = "user-stopped",
                redactionApplied = false,
                toolCallCount = 0,
                firstTokenDurationMs = null,
                totalDurationMs = 0L,
                status = TraceStatus.CANCELLED,
            )
            _events.value = ChatRunEvent.Cancelled(key, currentPreview, trace)
            activeRunKey = null
        }
    }

    suspend fun regenerate(previous: ChatTurnRequest): ChatRunEvent =
        runTurn(previous.copy(attemptId = UUID.randomUUID().toString()))

    suspend fun editAndResend(previous: ChatTurnRequest, editedPrompt: String): ChatRunEvent =
        runTurn(
            previous.copy(
                turnId = UUID.randomUUID().toString(),
                attemptId = UUID.randomUUID().toString(),
                prompt = editedPrompt,
                exactApproval = false,
                cloudGrant = null,
            )
        )

    private suspend fun saveOfflineCloudDraft(
        profileId: String,
        chatId: String,
        epoch: Long,
        prompt: String,
    ): String {
        val draftId = UUID.randomUUID().toString()
        writerLock.withProfileTransaction(db, profileId) {
            db.draftDao().upsert(
                DraftEntity(
                    profileId = profileId,
                    id = draftId,
                    kind = "cloud-review",
                    recordId = chatId,
                    revision = 1L,
                    policyEpoch = epoch,
                    text = prompt.take(ContractBudgets.CHAT_DRAFT_LIMIT),
                    updatedAt = "2026-11-28T12:00:00.000Z",
                )
            )
        }
        return draftId
    }

    private suspend fun verifyCitations(
        profileId: String,
        expectedEpoch: Long,
        evidenceTable: EvidenceTable,
    ): List<OpaqueEvidenceHandle> {
        if (activeEpochProvider() != expectedEpoch) return emptyList()
        val verified = mutableListOf<OpaqueEvidenceHandle>()
        for (entry in evidenceTable.allEntries()) {
            if (entry.evidence.storageTier == StorageTier.NORMAL) {
                val row = db.normalRecordDao().getById(profileId, entry.recordId) ?: continue
                if (row.revision != entry.revision || row.kind == "secret") continue
            }
            verified.add(entry)
        }
        return verified
    }

    internal fun buildHostPrompt(
        history: List<String>,
        prompt: String,
        imageInput: LocalImageInput?,
        richResponsesEnabled: Boolean = true,
    ): String {
        val recent = history.takeLast(6).joinToString("\n")
        val imgNote = imageInput?.let { "[Image:${it.mime} ${it.width}x${it.height}] " } ?: ""
        val convoBody = if (recent.isBlank()) "$imgNote$prompt" else "$recent\nUser: $imgNote$prompt"
        return if (richResponsesEnabled) {
            "$RICH_RESPONSE_SCHEMA_GUIDE\n\n$convoBody"
        } else {
            convoBody
        }
    }

    private fun isActiveAttempt(key: ChatRunKey, runJob: Job): Boolean =
        !runJob.isCancelled && activeRunKey == key && activeEpochProvider() == key.policyEpoch

    private fun emitIfCurrent(key: ChatRunKey, event: ChatRunEvent) {
        if (activeRunKey == key && activeEpochProvider() == key.policyEpoch) {
            _events.value = event
        }
    }

    private fun publishTerminal(key: ChatRunKey, event: ChatRunEvent): ChatRunEvent {
        if (activeRunKey == key) {
            _events.value = event
        }
        return event
    }

    private fun buildTrace(
        key: ChatRunKey,
        requestedMode: ComposerMode,
        sdkMode: RequestedSdkMode?,
        observedSource: ObservedInferenceSource,
        routeReason: String,
        redactionApplied: Boolean,
        toolCallCount: Int,
        firstTokenMs: Long?,
        startMs: Long,
        status: TraceStatus,
    ): ExecutionTrace = ExecutionTrace(
        traceId = UUID.randomUUID().toString(),
        attemptId = key.attemptId,
        policyEpoch = key.policyEpoch,
        requestedComposerMode = requestedMode,
        effectiveSdkMode = sdkMode,
        observedSource = observedSource,
        routeReason = routeReason.take(64),
        redactionApplied = redactionApplied,
        toolCallCount = toolCallCount,
        firstTokenDurationMs = firstTokenMs,
        totalDurationMs = maxOf(0L, nowMs() - startMs),
        status = status,
    )

    companion object {
        const val MAX_TOOL_HOPS = 4

        const val RICH_RESPONSE_SCHEMA_GUIDE = """[VaultLens Rich Response Schema v1]
Write clear Markdown prose first. When the answer benefits from a workflow/architecture diagram, side-by-side comparison, structured table, chart, or KPI summary, append ONE fenced JSON block at the very end using ```vaultlens-rich-v1:
```vaultlens-rich-v1
{"schemaVersion":1,"blocks":[...]}
```
Rules: strict JSON object only; use only the keys shown below; IDs match [A-Za-z0-9_-]{1,64}; finite decimal strings for numbers; plain text only (no HTML tags, URLs, SQL, or leading =/+/-/@ formulas).
Block shapes:
- {"kind":"DIAGRAM","blockId":"diag_1","title":"...","diagramKind":"FLOWCHART","groundingMode":"ILLUSTRATIVE","nodes":[{"nodeId":"n1","label":"Step 1"},{"nodeId":"n2","label":"Step 2"}],"edges":[{"fromNodeId":"n1","toNodeId":"n2","label":"next","directed":true}]} (diagramKind: FLOWCHART|SEQUENCE|HIERARCHY|COMPARISON)
- {"kind":"COMPARISON_CALLOUT","blockId":"cmp_1","title":"...","leftHeader":"Option A","rightHeader":"Option B","groundingMode":"ILLUSTRATIVE","rows":[{"criterion":"Factor","leftValue":"...","rightValue":"..."}]}
- {"kind":"DATA_TABLE","blockId":"tbl_1","title":"...","groundingMode":"ILLUSTRATIVE","columns":[{"name":"Col","typeHint":"TEXT"}],"illustrativeRows":[["Val"]]} (typeHint: TEXT|INTEGER|DECIMAL|MONEY|DATE_ONLY|BOOLEAN)
- {"kind":"CHART","blockId":"chart_1","title":"...","geometry":"HORIZONTAL_BAR","groundingMode":"ILLUSTRATIVE","series":[{"seriesName":"Series","points":[{"label":"Item","illustrativeValue":"10.5"}]}]} (geometry: HORIZONTAL_BAR|VERTICAL_BAR|LINE|AREA_TREND|VALIDATED_DONUT)
- {"kind":"KPI_METRICS","blockId":"kpi_1","title":"...","groundingMode":"ILLUSTRATIVE","tiles":[{"label":"Metric","illustrativeValue":"42","unitOrCurrency":"ms"}]}"""
    }
}
