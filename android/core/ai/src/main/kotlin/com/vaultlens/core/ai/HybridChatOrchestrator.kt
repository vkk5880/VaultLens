package com.vaultlens.core.ai

import com.vaultlens.core.contracts.ContractBudgets
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.OperationPurpose
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.storage.DraftEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.RetrievalScope
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.tools.BoundedToolRegistry
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.tools.OpaqueEvidenceHandle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.time.Instant
import java.util.UUID
import javax.net.ssl.SSLException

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

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is LocalImageInput) return false
        return mime == other.mime &&
            width == other.width &&
            height == other.height &&
            isPrivateOrVault == other.isPrivateOrVault &&
            bytes.contentEquals(other.bytes)
    }

    override fun hashCode(): Int {
        var result = mime.hashCode()
        result = 31 * result + bytes.contentHashCode()
        result = 31 * result + width
        result = 31 * result + height
        result = 31 * result + isPrivateOrVault.hashCode()
        return result
    }

    override fun toString(): String =
        "LocalImageInput(mime=$mime, size=${bytes.size}, width=$width, height=$height, isPrivateOrVault=$isPrivateOrVault)"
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
        val sentPromptText: String = "",
    ) : ChatRunEvent()

    data class Completed(
        override val key: ChatRunKey,
        val finalText: String,
        val citations: List<OpaqueEvidenceHandle>,
        val trace: ExecutionTrace,
        val sentPromptText: String = "",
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
    val fallbackVerified: Boolean = true,
    val cloudReady: Boolean,
    val routingConfig: RemoteRoutingConfig = RemoteRoutingConfig(),
    val imageInput: LocalImageInput? = null,
    val cloudGrant: EffectRequest? = null,
    val vaultAccess: VaultAccessScope? = null,
    val richResponsesEnabled: Boolean = true,
    val scopedRecordId: String? = null,
    val singleTurnPublicNoTools: Boolean = false,
    val redactionApplied: Boolean = false,
    val targetModelOverride: String? = null,
    val allowProtectedLocalAi: Boolean = false,
    val thinkingMode: String = "AUTO",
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
    private class ActiveRunState(
        val key: ChatRunKey,
        val job: Job,
        val composerMode: ComposerMode,
        val startMs: Long,
        val redactionApplied: Boolean = false,
        @Volatile var preview: String = "",
        @Volatile var sdkMode: RequestedSdkMode? = null,
        @Volatile var observedSource: ObservedInferenceSource = ObservedInferenceSource.UNKNOWN,
        @Volatile var toolCount: Int = 0,
        @Volatile var firstTokenMs: Long? = null,
    )

    private val runMutex = Mutex()
    @Volatile
    private var activeRun: ActiveRunState? = null

    private val _events = MutableStateFlow<ChatRunEvent?>(null)
    val events: StateFlow<ChatRunEvent?> = _events.asStateFlow()

    private val _eventStream = MutableSharedFlow<ChatRunEvent>(
        replay = 0,
        extraBufferCapacity = 128,
        onBufferOverflow = BufferOverflow.SUSPEND,
    )
    val eventStream: SharedFlow<ChatRunEvent> = _eventStream.asSharedFlow()

    suspend fun runTurn(request: ChatTurnRequest): ChatRunEvent {
        val startMs = nowMs()
        val epoch = activeEpochProvider()
        val key = ChatRunKey(request.profileId, request.chatId, request.turnId, request.attemptId, epoch)
        val effectiveRedactionApplied = request.redactionApplied || request.singleTurnPublicNoTools
        val callerJob = currentCoroutineContext()[Job]
        val runJob = Job(callerJob)
        val runState = ActiveRunState(
            key = key,
            job = runJob,
            composerMode = request.mode,
            startMs = startMs,
            redactionApplied = effectiveRedactionApplied,
        )
        runMutex.withLock {
            activeRun?.job?.cancel(CancellationException("Replaced by newer attempt"))
            activeRun = runState
        }

        var sdkMode: RequestedSdkMode? = null
        var ctxDeadlineElapsedMs: Long? = null
        var toolCount = 0
        var firstTokenMs: Long? = null
        var observedSource = ObservedInferenceSource.UNKNOWN
        val previewBuilder = StringBuilder()
        var previewUtf8Bytes = 0

        try {
            return try {
                withContext(runJob) {
                    val maxAllowedPrompt = minOf(
                        ContractBudgets.CHAT_PROMPT_LIMIT,
                        request.routingConfig.maxPromptChars.coerceAtLeast(1),
                    )
                    if (request.prompt.isBlank() || request.prompt.length > maxAllowedPrompt) {
                        val trace = buildTrace(key, request.mode, null, ObservedInferenceSource.UNKNOWN, "invalid-prompt", effectiveRedactionApplied, 0, null, startMs, TraceStatus.FAILED)
                        return@withContext publishTerminal(key, ChatRunEvent.Failed(key, "INVALID_INPUT", trace))
                    }

                    request.imageInput?.let { img ->
                        if (!img.validateBounds()) {
                            val trace = buildTrace(key, request.mode, null, ObservedInferenceSource.UNKNOWN, "invalid-image", effectiveRedactionApplied, 0, null, startMs, TraceStatus.FAILED)
                            return@withContext publishTerminal(key, ChatRunEvent.Failed(key, "INVALID_INPUT", trace))
                        }
                    }

                    emitIfCurrent(key, ChatRunEvent.Planning(key))

                    val modeAllowsCloud = allowsCloudEgress(request.mode)
                    val effectiveChatLocalOnly = request.chatLocalOnly || !modeAllowsCloud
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
                            chatLocalOnly = effectiveChatLocalOnly,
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
                        val draftId = if (shouldSaveOfflineCloudDraft(request.mode, request.strictDeviceOnly)) {
                            saveOfflineCloudDraft(request.profileId, request.chatId, epoch, request.prompt)
                        } else {
                            null
                        }
                        val trace = buildTrace(key, request.mode, decision.effectiveSdkMode, ObservedInferenceSource.UNKNOWN, decision.reason, effectiveRedactionApplied, 0, null, startMs, TraceStatus.BLOCKED)
                        return@withContext publishTerminal(key, ChatRunEvent.Blocked(key, decision.reason, draftId, trace))
                    }

                    if (decision.nextAction == RouteNextAction.REVIEW_APPROVAL ||
                        decision.nextAction == RouteNextAction.REWRITE_SANITIZE
                    ) {
                        val awaiting = ChatRunEvent.AwaitingApproval(key, decision.reason)
                        return@withContext publishTerminal(key, awaiting)
                    }

                    val selectedSdkMode = decision.effectiveSdkMode
                        ?: run {
                            val trace = buildTrace(key, request.mode, null, ObservedInferenceSource.UNKNOWN, decision.reason, effectiveRedactionApplied, 0, null, startMs, TraceStatus.BLOCKED)
                            return@withContext publishTerminal(key, ChatRunEvent.Blocked(key, decision.reason, null, trace))
                        }
                    val isLocalWithoutCloudFallback =
                        selectedSdkMode == RequestedSdkMode.ONLY_ON_DEVICE ||
                            (selectedSdkMode == RequestedSdkMode.PREFER_ON_DEVICE &&
                                (!modeAllowsCloud || effectiveChatLocalOnly || request.strictDeviceOnly || !request.cloudReady || request.cloudGrant == null))
                    val allowProtectedLocalContext = request.allowProtectedLocalAi && isLocalWithoutCloudFallback
                    val effectiveSdkMode = if (allowProtectedLocalContext) {
                        RequestedSdkMode.ONLY_ON_DEVICE
                    } else {
                        selectedSdkMode
                    }
                    sdkMode = effectiveSdkMode
                    runState.sdkMode = effectiveSdkMode

                    val ctx = OperationContext(
                        operationId = UUID.randomUUID().toString(),
                        profileId = request.profileId,
                        policyEpoch = epoch,
                        configVersion = 1L,
                        capabilityVersion = 1L,
                        purpose = OperationPurpose.INFER,
                        deadlineElapsedMs = startMs + 30_000L,
                    )
                    ctxDeadlineElapsedMs = ctx.deadlineElapsedMs
                    val retrievalScope = if (effectiveSdkMode == RequestedSdkMode.ONLY_ON_DEVICE || allowProtectedLocalContext) {
                        RetrievalScope.LOCAL_READ
                    } else {
                        RetrievalScope.CLOUD_ELIGIBLE
                    }

                    val evidenceTable: EvidenceTable?
                    val promptEvidence = if (request.singleTurnPublicNoTools) {
                        evidenceTable = null
                        emptyList()
                    } else {
                        emitIfCurrent(key, ChatRunEvent.Retrieving(key))
                        val table = EvidenceTable(request.profileId, epoch)
                        evidenceTable = table
                        withContext(Dispatchers.IO) {
                            suspend fun executeRetrievalTool(toolName: String, args: Map<String, JsonPrimitive>) {
                                if (allowProtectedLocalContext) {
                                    try {
                                        toolRegistry.execute(
                                            ctx = ctx,
                                            toolName = toolName,
                                            args = args,
                                            retrievalScope = retrievalScope,
                                            evidenceTable = table,
                                            vaultAccess = request.vaultAccess,
                                        )
                                    } catch (_: PolicyDeniedException) {
                                        return
                                    }
                                } else {
                                    toolRegistry.execute(
                                        ctx = ctx,
                                        toolName = toolName,
                                        args = args,
                                        retrievalScope = retrievalScope,
                                        evidenceTable = table,
                                        vaultAccess = request.vaultAccess,
                                    )
                                }
                                toolCount++
                                runState.toolCount = toolCount
                            }

                            loadScopedRecordEvidence(
                                profileId = request.profileId,
                                expectedEpoch = epoch,
                                scopedRecordId = request.scopedRecordId,
                                retrievalScope = retrievalScope,
                                vaultAccess = request.vaultAccess,
                                evidenceTable = table,
                            )

                            if (classification.searchTerms.isNotEmpty() && toolCount < MAX_TOOL_HOPS) {
                                executeRetrievalTool(
                                    toolName = "search_memory",
                                    args = mapOf("query" to JsonPrimitive(classification.searchTerms.joinToString(" "))),
                                )
                            }

                            // Multi-keyword fallback when implicit-AND FTS query found zero exact conjunction hits
                            if (table.allEntries().isEmpty() && classification.searchTerms.size > 1 && toolCount < MAX_TOOL_HOPS) {
                                val candidateTerms = classification.searchTerms
                                    .sortedByDescending { it.length }
                                    .take(MAX_TOOL_HOPS - toolCount)
                                for (term in candidateTerms) {
                                    if (toolCount >= MAX_TOOL_HOPS) break
                                    executeRetrievalTool(
                                        toolName = "search_memory",
                                        args = mapOf("query" to JsonPrimitive(term)),
                                    )
                                }
                            }

                            // Broad summary/analytics fallback when user asks "Summarize my notes/dataset" without literal body terms
                            if (table.allEntries().isEmpty() &&
                                toolCount < MAX_TOOL_HOPS &&
                                classification.intent in setOf(RequestKind.SUMMARIZE, RequestKind.ANALYTICS, RequestKind.VAULT_SYNTHESIS)
                            ) {
                                val kindArg = if (classification.intent == RequestKind.ANALYTICS) {
                                    mapOf("kind" to JsonPrimitive("dataset"), "limit" to JsonPrimitive(MAX_GROUNDED_EVIDENCE_ITEMS))
                                } else {
                                    mapOf("limit" to JsonPrimitive(MAX_GROUNDED_EVIDENCE_ITEMS))
                                }
                                executeRetrievalTool(
                                    toolName = "query_records",
                                    args = kindArg,
                                )
                            }

                            verifyCitations(
                                profileId = request.profileId,
                                expectedEpoch = epoch,
                                evidenceTable = table,
                                retrievalScope = retrievalScope,
                                vaultAccess = request.vaultAccess,
                            ).take(MAX_GROUNDED_EVIDENCE_ITEMS)
                        }
                    }

                    val inputPolicy = if (effectiveSdkMode == RequestedSdkMode.ONLY_ON_DEVICE) {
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
                        history = if (request.singleTurnPublicNoTools) emptyList() else request.hostConversationHistory,
                        prompt = request.prompt,
                        imageInput = request.imageInput,
                        richResponsesEnabled = request.richResponsesEnabled,
                        groundedEvidence = promptEvidence,
                        thinkingMode = request.thinkingMode,
                    )

                    val effectiveModelId = request.targetModelOverride
                        ?.trim()
                        ?.takeIf {
                            it.isNotEmpty() &&
                                (it in HybridInferenceAdapter.ALLOWED_CLOUD_MODELS || it.startsWith("gemini-"))
                        }
                        ?: request.routingConfig.cloudModelId

                    val effectiveGrant = if (modeAllowsCloud && effectiveSdkMode != RequestedSdkMode.ONLY_ON_DEVICE) {
                        request.cloudGrant
                    } else {
                        null
                    }

                    adapter.stream(
                        request = HybridInferenceRequest(
                            context = ctx,
                            requestedMode = effectiveSdkMode,
                            modelId = effectiveModelId,
                            prompt = boundedPrompt,
                            inputPolicy = inputPolicy,
                            isSecret = false,
                            imageInput = request.imageInput,
                        ),
                        grant = effectiveGrant,
                    ).collect { chunk ->
                        if (!isActiveAttempt(key, runJob)) {
                            throw CancellationException("Stopped or superseded")
                        }
                        if (firstTokenMs == null) {
                            firstTokenMs = maxOf(0L, nowMs() - startMs)
                            runState.firstTokenMs = firstTokenMs
                        }
                        observedSource = chunk.observedSource
                        runState.observedSource = observedSource
                        previewUtf8Bytes = appendBoundedPreview(previewBuilder, previewUtf8Bytes, chunk.textDelta)
                        val previewText = previewBuilder.toString()
                        runState.preview = previewText
                        emitIfCurrent(
                            key,
                            ChatRunEvent.Generating(
                                key = key,
                                previewText = previewText,
                                observedSource = observedSource,
                                sentPromptText = boundedPrompt,
                            ),
                        )
                    }

                    if (!isActiveAttempt(key, runJob)) {
                        throw CancellationException("Stopped or superseded")
                    }

                    // Re-verify citations against EvidenceTable + current canonical DB revisions and scope
                    val verifiedCitations = if (evidenceTable == null) {
                        emptyList()
                    } else {
                        withContext(Dispatchers.IO) {
                            verifyCitations(
                                profileId = request.profileId,
                                expectedEpoch = epoch,
                                evidenceTable = evidenceTable,
                                retrievalScope = retrievalScope,
                                vaultAccess = request.vaultAccess,
                            )
                        }
                    }
                    val finalText = previewBuilder.toString()
                    val trace = buildTrace(key, request.mode, effectiveSdkMode, observedSource, decision.reason, effectiveRedactionApplied, toolCount, firstTokenMs, startMs, TraceStatus.COMPLETED)
                    publishTerminal(
                        key,
                        ChatRunEvent.Completed(
                            key = key,
                            finalText = finalText,
                            citations = verifiedCitations,
                            trace = trace,
                            sentPromptText = boundedPrompt,
                        ),
                    )
                }
            } catch (_: TimeoutCancellationException) {
                val trace = buildTrace(key, request.mode, sdkMode, observedSource, "inference-timeout", effectiveRedactionApplied, toolCount, firstTokenMs, startMs, TraceStatus.FAILED)
                publishTerminal(key, ChatRunEvent.Failed(key, "TIMEOUT", trace))
            } catch (ce: CancellationException) {
                val deadline = ctxDeadlineElapsedMs
                val timedOut = ce.message == "STALE_OPERATION" && deadline != null && nowMs() >= deadline
                val terminal = if (timedOut) {
                    val trace = buildTrace(key, request.mode, sdkMode, observedSource, "inference-timeout", effectiveRedactionApplied, toolCount, firstTokenMs, startMs, TraceStatus.FAILED)
                    publishTerminal(key, ChatRunEvent.Failed(key, "TIMEOUT", trace))
                } else {
                    val trace = buildTrace(key, request.mode, sdkMode, observedSource, "cancelled", effectiveRedactionApplied, toolCount, firstTokenMs, startMs, TraceStatus.CANCELLED)
                    publishTerminal(key, ChatRunEvent.Cancelled(key, previewBuilder.toString(), trace))
                }
                if (callerJob?.isCancelled == true) {
                    throw ce
                }
                terminal
            } catch (pde: PolicyDeniedException) {
                val trace = buildTrace(key, request.mode, sdkMode, observedSource, "policy-denied", effectiveRedactionApplied, toolCount, firstTokenMs, startMs, TraceStatus.BLOCKED)
                publishTerminal(key, ChatRunEvent.Blocked(key, pde.message ?: "POLICY_DENIED", null, trace))
            } catch (t: Exception) {
                val (safeCode, safeReason) = classifySafeInferenceError(t)
                val trace = buildTrace(key, request.mode, sdkMode, observedSource, safeReason, effectiveRedactionApplied, toolCount, firstTokenMs, startMs, TraceStatus.FAILED)
                publishTerminal(key, ChatRunEvent.Failed(key, safeCode, trace))
            }
        } finally {
            runJob.complete()
        }
    }

    suspend fun stop() {
        runMutex.withLock {
            val current = activeRun ?: return@withLock
            current.job.cancel(CancellationException("User stopped generation"))
            val trace = ExecutionTrace(
                traceId = UUID.randomUUID().toString(),
                attemptId = current.key.attemptId,
                policyEpoch = current.key.policyEpoch,
                requestedComposerMode = current.composerMode,
                effectiveSdkMode = current.sdkMode,
                observedSource = current.observedSource,
                routeReason = "user-stopped",
                redactionApplied = current.redactionApplied,
                toolCallCount = current.toolCount,
                firstTokenDurationMs = current.firstTokenMs,
                totalDurationMs = maxOf(0L, nowMs() - current.startMs),
                status = TraceStatus.CANCELLED,
            )
            val cancelledEvent = ChatRunEvent.Cancelled(current.key, current.preview, trace)
            _events.value = cancelledEvent
            _eventStream.emit(cancelledEvent)
            activeRun = null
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
        val updatedIso = Instant.now().toString()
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
                    updatedAt = updatedIso,
                )
            )
        }
        return draftId
    }

    private suspend fun loadScopedRecordEvidence(
        profileId: String,
        expectedEpoch: Long,
        scopedRecordId: String?,
        retrievalScope: RetrievalScope,
        vaultAccess: VaultAccessScope?,
        evidenceTable: EvidenceTable,
    ) {
        val recordId = scopedRecordId?.trim()?.takeIf { it.isNotEmpty() } ?: return
        if (activeEpochProvider() != expectedEpoch) return

        val normalRow = db.normalRecordDao().getById(profileId, recordId)
        if (normalRow != null) {
            if (normalRow.storageTier != "NORMAL") return
            if (normalRow.kind.equals("secret", ignoreCase = true)) return
            if (retrievalScope == RetrievalScope.CLOUD_ELIGIBLE &&
                normalRow.egressPolicy != EgressPolicy.APPROVED_CLOUD.name
            ) {
                return
            }
            val rawBody = normalRow.recordJson.takeIf { it.isNotBlank() && it != "{}" }
                ?: db.chunkDao().listForRecord(profileId, recordId)
                    .take(3)
                    .joinToString("\n") { it.text }
            evidenceTable.register(
                RetrievedEvidence(
                    recordId = normalRow.id,
                    revision = normalRow.revision,
                    policyVersion = normalRow.policyVersion,
                    storageTier = StorageTier.NORMAL,
                    title = normalRow.title,
                    snippet = rawBody.take(MAX_EVIDENCE_SNIPPET_CHARS),
                    score = 2.0,
                )
            )
            return
        }

        if (retrievalScope == RetrievalScope.LOCAL_READ &&
            vaultAccess != null &&
            vaultAccess.profileId == profileId &&
            vaultAccess.policyEpoch == expectedEpoch &&
            !vaultAccess.job.isCancelled
        ) {
            val env = db.vaultEnvelopeDao().getById(profileId, recordId) ?: return
            val opened = runCatching {
                VaultPackageCodec.openPackage(vaultAccess, env.id, env.revision, env.ciphertext)
            }.getOrNull() ?: return
            val meta = opened.value.metadata
            if (meta.kind == RecordKind.SECRET || meta.state != RecordState.ACTIVE) return
            evidenceTable.register(
                RetrievedEvidence(
                    recordId = env.id,
                    revision = env.revision,
                    policyVersion = meta.policy.version,
                    storageTier = StorageTier.VAULT,
                    title = opened.value.title,
                    snippet = opened.value.text.take(MAX_EVIDENCE_SNIPPET_CHARS),
                    score = 2.0,
                )
            )
        }
    }

    private suspend fun verifyCitations(
        profileId: String,
        expectedEpoch: Long,
        evidenceTable: EvidenceTable,
        retrievalScope: RetrievalScope = RetrievalScope.LOCAL_READ,
        vaultAccess: VaultAccessScope? = null,
    ): List<OpaqueEvidenceHandle> {
        if (activeEpochProvider() != expectedEpoch) return emptyList()
        val ordered = evidenceTable.allEntries()
            .sortedWith(compareBy({ extractHandleOrder(it.handle) }, { it.handle }))
        val seenRecordIds = HashSet<String>()
        val verified = mutableListOf<OpaqueEvidenceHandle>()

        for (entry in ordered) {
            if (entry.profileId != profileId || entry.policyEpoch != expectedEpoch) continue
            if (!seenRecordIds.add(entry.recordId)) continue

            when (entry.evidence.storageTier) {
                StorageTier.NORMAL -> {
                    val row = db.normalRecordDao().getById(profileId, entry.recordId) ?: continue
                    if (row.storageTier != "NORMAL") continue
                    if (row.revision != entry.revision || row.kind.equals("secret", ignoreCase = true)) continue
                    if (retrievalScope == RetrievalScope.CLOUD_ELIGIBLE &&
                        row.egressPolicy != EgressPolicy.APPROVED_CLOUD.name
                    ) {
                        continue
                    }
                    verified.add(entry)
                }
                StorageTier.VAULT -> {
                    if (retrievalScope != RetrievalScope.LOCAL_READ ||
                        vaultAccess == null ||
                        vaultAccess.job.isCancelled ||
                        vaultAccess.profileId != profileId ||
                        vaultAccess.policyEpoch != expectedEpoch
                    ) {
                        continue
                    }
                    val env = db.vaultEnvelopeDao().getById(profileId, entry.recordId) ?: continue
                    if (env.revision != entry.revision) continue
                    verified.add(entry)
                }
            }
        }
        return verified
    }

    private fun extractHandleOrder(handle: String): Int =
        handle.removePrefix("ev_").substringBefore('_').toIntOrNull() ?: Int.MAX_VALUE

    internal fun buildHostPrompt(
        history: List<String>,
        prompt: String,
        imageInput: LocalImageInput?,
        richResponsesEnabled: Boolean = true,
        groundedEvidence: List<OpaqueEvidenceHandle> = emptyList(),
        thinkingMode: String = "AUTO",
    ): String {
        val staticInstructions = buildList {
            if (richResponsesEnabled) {
                add(RICH_RESPONSE_SCHEMA_GUIDE)
            }
            when (thinkingMode.trim().uppercase()) {
                "FAST" -> add(THINKING_DIRECTIVE_FAST)
                "DEEP" -> add(THINKING_DIRECTIVE_DEEP)
            }
        }.joinToString("\n\n")

        val recent = capHistoryBudget(history.takeLast(6), MAX_HISTORY_CHARS)
        val imgNote = imageInput?.let { "[Image:${it.mime} ${it.width}x${it.height}] " } ?: ""
        val currentTurn = if (recent.isBlank()) "$imgNote$prompt" else "User: $imgNote$prompt"

        val evidenceBlock = if (groundedEvidence.isEmpty()) {
            ""
        } else {
            buildString {
                append("[Grounded Local Evidence]\n")
                append("Use the verified sources below to answer accurately and cite relevant sources inline using [Source: Title (id)]:\n")
                for (entry in groundedEvidence.take(MAX_GROUNDED_EVIDENCE_ITEMS)) {
                    val safeTitle = entry.evidence.title
                        .replace(EVIDENCE_BRACKET_NEWLINE_REGEX, " ")
                        .trim()
                        .ifBlank { "Untitled" }
                        .take(120)
                    val safeSnippet = entry.evidence.snippet
                        .replace(WHITESPACE_REGEX, " ")
                        .trim()
                        .take(MAX_EVIDENCE_SNIPPET_CHARS)
                    append("- [Source: ")
                    append(safeTitle)
                    append(" (")
                    append(entry.handle)
                    append(")]: ")
                    append(safeSnippet)
                    append('\n')
                }
            }.trimEnd()
        }

        // Ordered for Gemini prefix caching in Cloud and accurate local grounding on Gemini Nano 4:
        // 1) Static instructions, 2) Conversation history, 3) Grounded Local Evidence + current user prompt.
        val tailBlock = when {
            evidenceBlock.isNotBlank() && recent.isNotBlank() -> "$recent\n\n$evidenceBlock\n\n$currentTurn"
            evidenceBlock.isNotBlank() -> "$evidenceBlock\n\n$currentTurn"
            recent.isNotBlank() -> "$recent\n$currentTurn"
            else -> currentTurn
        }

        return if (staticInstructions.isNotBlank()) {
            "$staticInstructions\n\n$tailBlock"
        } else {
            tailBlock
        }
    }

    private fun capHistoryBudget(recentTurns: List<String>, maxChars: Int): String {
        if (recentTurns.isEmpty() || maxChars <= 0) return ""
        val keptReversed = ArrayList<String>(recentTurns.size)
        var remaining = maxChars
        for (turn in recentTurns.asReversed()) {
            if (remaining <= 0) break
            if (turn.length <= remaining) {
                keptReversed.add(turn)
                remaining -= turn.length + 1
            } else if (keptReversed.isEmpty()) {
                keptReversed.add(turn.take(remaining))
                remaining = 0
            } else {
                break
            }
        }
        return keptReversed.asReversed().joinToString("\n")
    }

    private fun appendBoundedPreview(builder: StringBuilder, currentBytes: Int, delta: String): Int {
        if (delta.isEmpty()) return currentBytes
        if (builder.length + delta.length > ContractBudgets.CHAT_RESPONSE_BYTES) return currentBytes
        val deltaBytes = delta.encodeToByteArray().size
        val needsFullByteCheck = builder.isNotEmpty() &&
            Character.isHighSurrogate(builder[builder.length - 1]) &&
            Character.isLowSurrogate(delta[0])
        val projectedBytes = if (needsFullByteCheck) {
            (builder.toString() + delta).encodeToByteArray().size
        } else {
            currentBytes + deltaBytes
        }
        if (projectedBytes > ContractBudgets.CHAT_RESPONSE_BYTES) return currentBytes
        builder.append(delta)
        return projectedBytes
    }

    private fun isActiveAttempt(key: ChatRunKey, runJob: Job): Boolean =
        !runJob.isCancelled && activeRun?.key == key && activeEpochProvider() == key.policyEpoch

    private suspend fun emitIfCurrent(key: ChatRunKey, event: ChatRunEvent) {
        runMutex.withLock {
            if (activeRun?.key == key && activeEpochProvider() == key.policyEpoch) {
                _events.value = event
                _eventStream.emit(event)
            }
        }
    }

    private suspend fun publishTerminal(key: ChatRunKey, event: ChatRunEvent): ChatRunEvent {
        withContext(NonCancellable) {
            runMutex.withLock {
                if (activeRun?.key == key) {
                    _events.value = event
                    _eventStream.emit(event)
                    activeRun = null
                }
            }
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
        const val MAX_GROUNDED_EVIDENCE_ITEMS = 6
        const val MAX_EVIDENCE_SNIPPET_CHARS = 320
        const val MAX_HISTORY_CHARS = 24_000

        private val EVIDENCE_BRACKET_NEWLINE_REGEX = Regex("""[\r\n\[\]]+""")
        private val WHITESPACE_REGEX = Regex("""\s+""")

        internal fun allowsCloudEgress(mode: ComposerMode): Boolean = when (mode) {
            ComposerMode.ONLY_DEVICE -> false
            ComposerMode.AUTO,
            ComposerMode.PREFER_DEVICE,
            ComposerMode.SANITIZE_CLOUD,
            ComposerMode.PREFER_CLOUD,
            ComposerMode.CLOUD_ONLY -> true
        }

        internal fun shouldSaveOfflineCloudDraft(mode: ComposerMode, strictDeviceOnly: Boolean): Boolean = when (mode) {
            ComposerMode.CLOUD_ONLY -> strictDeviceOnly
            ComposerMode.ONLY_DEVICE,
            ComposerMode.AUTO,
            ComposerMode.PREFER_DEVICE,
            ComposerMode.SANITIZE_CLOUD,
            ComposerMode.PREFER_CLOUD -> false
        }

        /**
         * Maps runtime exceptions from Firebase AI Logic, AICore, and Android network stacks to
         * constant diagnostic codes and metadata-safe trace reasons — never echoing prompt text.
         */
        internal fun classifySafeInferenceError(throwable: Throwable): Pair<String, String> {
            val chain = generateSequence(throwable) { it.cause }.take(6).toList()

            for (cause in chain) {
                if (cause is IllegalArgumentException &&
                    (cause.message == "INVALID_INPUT" || cause.message == "INVALID_IMAGE_DECODE")
                ) {
                    return "INVALID_INPUT" to "invalid-input"
                }
            }

            for (cause in chain) {
                if (cause is TimeoutCancellationException || cause is SocketTimeoutException) {
                    return "TIMEOUT" to "inference-timeout"
                }
            }

            for (cause in chain) {
                if (cause is UnknownHostException ||
                    cause is ConnectException ||
                    cause is NoRouteToHostException ||
                    cause is SSLException ||
                    cause.javaClass.simpleName == "FirebaseNetworkException"
                ) {
                    return "NETWORK_UNAVAILABLE" to "network-unavailable"
                }
            }

            for (cause in chain) {
                val cls = cause.javaClass.simpleName.lowercase()
                val msg = cause.message?.lowercase().orEmpty()

                if (cls.contains("quotaexceeded") ||
                    msg.contains("resource_exhausted") ||
                    msg.contains("quota") ||
                    msg.contains("rate limit") ||
                    msg.contains("too many requests") ||
                    Regex("""\b429\b""").containsMatchIn(msg)
                ) {
                    return "QUOTA_EXCEEDED" to "quota-exceeded"
                }

                if (msg.contains("app check") ||
                    msg.contains("appcheck") ||
                    msg.contains("play integrity") ||
                    msg.contains("attestation")
                ) {
                    return "APP_CHECK_REJECTED" to "app-check-rejected"
                }

                if (msg.contains("firebaseapp is not initialized") ||
                    msg.contains("has not been used in project") ||
                    msg.contains("api_key_service_blocked") ||
                    msg.contains("api key not valid") ||
                    msg.contains("firebasevertexai") ||
                    msg.contains("firebaseai.googleapis.com") ||
                    msg.contains("permission_denied") ||
                    msg.contains("unauthenticated") ||
                    cls.contains("servicedisabled")
                ) {
                    return "FIREBASE_AI_UNPROVISIONED" to "firebase-ai-unprovisioned"
                }

                if (cls.contains("promptblocked") ||
                    cls.contains("responsestopped") ||
                    msg.contains("finish_reason: safety") ||
                    msg.contains("blocked due to safety")
                ) {
                    return "SAFETY_BLOCKED" to "safety-blocked"
                }

                if (cls.contains("unsupporteduserlocation") ||
                    cls.contains("ondevice") ||
                    msg.contains("aicore") ||
                    msg.contains("model_not_found") ||
                    (msg.contains("model") && (msg.contains("not found") || msg.contains("unavailable") || msg.contains("not supported"))) ||
                    Regex("""\b(404|503)\b""").containsMatchIn(msg)
                ) {
                    return "MODEL_UNAVAILABLE" to "model-unavailable"
                }

                if (msg.contains("deadline_exceeded") || Regex("""\b504\b""").containsMatchIn(msg)) {
                    return "TIMEOUT" to "inference-timeout"
                }

                if (cause is IOException ||
                    msg.contains("unable to resolve host") ||
                    msg.contains("failed to connect") ||
                    msg.contains("network is unreachable") ||
                    msg.contains("connection reset")
                ) {
                    return "NETWORK_UNAVAILABLE" to "network-unavailable"
                }
            }

            return "INTERNAL" to "inference-failed"
        }

        fun describeUserFacingError(errorCode: String): String = when (errorCode) {
            "NETWORK_UNAVAILABLE" -> "No internet connection available for Cloud AI. Check your connection or switch to local mode."
            "APP_CHECK_REJECTED" -> "Cloud AI attestation was rejected by Firebase App Check. Register your debug token or use a verified Play Integrity build."
            "FIREBASE_AI_UNPROVISIONED" -> "Firebase AI Logic is not enabled for this project yet. Run `npx firebase-tools@latest init ailogic`."
            "QUOTA_EXCEEDED" -> "Gemini API quota or rate limit reached. Wait a moment and try again."
            "MODEL_UNAVAILABLE" -> "The requested Gemini model is temporarily unavailable in this region or device."
            "TIMEOUT" -> "The AI request timed out before finishing. Try a shorter prompt or check your network."
            "INVALID_INPUT" -> "The prompt or attached image exceeds supported limits (JPEG/PNG up to 4096px and 15 MiB)."
            "SAFETY_BLOCKED" -> "Gemini declined to generate a response due to safety policy."
            else -> "Unable to complete AI generation right now. Please try again."
        }

        const val THINKING_DIRECTIVE_FAST =
            "[Response Style: Fast]\nGive a direct, concise answer right away. Keep explanations brief and skip unnecessary preamble."

        const val THINKING_DIRECTIVE_DEEP =
            "[Response Style: Deep Analysis]\nThink step by step, verify edge cases and local evidence carefully, and provide a thorough, well-structured answer."

        const val RICH_RESPONSE_SCHEMA_GUIDE = """[VaultLens Rich Response Schema v1]
Write clear, well-structured Markdown first (headings, bullet points, Markdown tables, and fenced code blocks) so prose streams smoothly.
Whenever the user asks for a diagram, flowchart, workflow, sequence, hierarchy, architecture, chart, graph, comparison, KPI metrics, or structured table — or when visual structure clarifies the answer — append ONE fenced JSON block at the very end using ```vaultlens-rich-v1 with `"groundingMode":"ILLUSTRATIVE"`:
```vaultlens-rich-v1
{"schemaVersion":1,"blocks":[...]}
```
Rules: strict single JSON object only (no text after closing fence); use `"groundingMode":"ILLUSTRATIVE"` for `DIAGRAM`, `CHART`, `KPI_METRICS`, `COMPARISON_CALLOUT`, and `DATA_TABLE`; use only the keys shown below; IDs match [A-Za-z0-9_-]{1,64}; finite decimal strings for numbers; plain text only (no HTML tags, URLs, SQL, or leading =/+/-/@ formulas).
Block shapes:
- {"kind":"DIAGRAM","blockId":"diag_1","title":"...","diagramKind":"FLOWCHART","groundingMode":"ILLUSTRATIVE","nodes":[{"nodeId":"n1","label":"Step 1"},{"nodeId":"n2","label":"Step 2"}],"edges":[{"fromNodeId":"n1","toNodeId":"n2","label":"next","directed":true}]} (diagramKind: FLOWCHART|SEQUENCE|HIERARCHY|COMPARISON; up to 24 nodes, 48 edges, 80-char node labels)
- {"kind":"CHART","blockId":"chart_1","title":"...","geometry":"HORIZONTAL_BAR","groundingMode":"ILLUSTRATIVE","xAxisLabel":"Category","yAxisLabel":"Value","series":[{"seriesName":"Series","unitOrCurrency":"USD","points":[{"label":"Item","illustrativeValue":"10.5"}]}]} (geometry: HORIZONTAL_BAR|VERTICAL_BAR|GROUPED_BAR|LINE|AREA_TREND|SCATTER|VALIDATED_DONUT)
- {"kind":"KPI_METRICS","blockId":"kpi_1","title":"...","groundingMode":"ILLUSTRATIVE","tiles":[{"label":"Metric","illustrativeValue":"42","unitOrCurrency":"ms","deltaLabel":"target met"}]} (1..6 tiles)
- {"kind":"COMPARISON_CALLOUT","blockId":"cmp_1","title":"...","leftHeader":"Option A","rightHeader":"Option B","groundingMode":"ILLUSTRATIVE","rows":[{"criterion":"Factor","leftValue":"...","rightValue":"..."}]} (1..8 rows)
- {"kind":"DATA_TABLE","blockId":"tbl_1","title":"...","groundingMode":"ILLUSTRATIVE","columns":[{"name":"Col","typeHint":"TEXT"}],"illustrativeRows":[["Val"]]} (typeHint: TEXT|INTEGER|DECIMAL|MONEY|DATE_ONLY|BOOLEAN; row width must match columns)"""
    }
}
