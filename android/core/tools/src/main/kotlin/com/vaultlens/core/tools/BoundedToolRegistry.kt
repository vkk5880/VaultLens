package com.vaultlens.core.tools

import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.storage.NormalFtsIndex
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.ProposalEntity
import com.vaultlens.core.storage.RetrievalScope
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.storage.ScopedRetrieval
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

data class OpaqueEvidenceHandle(
    val handle: String,
    val profileId: String,
    val recordId: String,
    val revision: Long,
    val policyEpoch: Long,
    val evidence: RetrievedEvidence,
)

/**
 * Operation-scoped immutable handle registry preventing raw DB primary key probing from model output.
 */
class EvidenceTable(
    val profileId: String,
    val policyEpoch: Long,
) {
    private val entries = ConcurrentHashMap<String, OpaqueEvidenceHandle>()
    private val sequenceByHandle = ConcurrentHashMap<String, Int>()
    private val counter = AtomicInteger(0)

    fun register(evidence: RetrievedEvidence): String {
        val seq = counter.getAndIncrement()
        val handle = "ev_${seq}_${evidence.revision}"
        entries[handle] = OpaqueEvidenceHandle(
            handle = handle,
            profileId = profileId,
            recordId = evidence.recordId,
            revision = evidence.revision,
            policyEpoch = policyEpoch,
            evidence = evidence,
        )
        sequenceByHandle[handle] = seq
        return handle
    }

    fun resolve(handle: String, expectedProfileId: String, expectedEpoch: Long): OpaqueEvidenceHandle? {
        val entry = entries[handle] ?: return null
        if (entry.profileId != expectedProfileId || entry.policyEpoch != expectedEpoch) return null
        return entry
    }

    fun allEntries(): List<OpaqueEvidenceHandle> =
        entries.values.sortedBy { sequenceByHandle[it.handle] ?: Int.MAX_VALUE }
}

sealed class ToolExecutionResult {
    data class Success(val payload: Map<String, String>) : ToolExecutionResult()
    data class DeniedOrInvalid(val code: String = "POLICY_DENIED") : ToolExecutionResult()
}

/**
 * Bounded static allowlisted tool dispatcher:
 * `search_memory`, `get_record`, `list_related`, `query_records`, `aggregate_dataset`,
 * `calculate`, `propose_save`, `propose_update`, `propose_delete`.
 * Never auto-mutates canonical records; re-checks active revision & PolicyEpoch on every call.
 */
class BoundedToolRegistry(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
    private val retrieval: ScopedRetrieval,
    private val activeEpochProvider: () -> Long,
    private val datasetLoader: (suspend (recordId: String, profileId: String) -> CsvParsedTable?)? = null,
    private val nowElapsedMs: () -> Long = { System.nanoTime() / 1_000_000L },
    @Volatile var allowProtectedForLocalAi: Boolean = false,
) {
    private fun isSecretBlocked(scope: RetrievalScope): Boolean =
        scope == RetrievalScope.CLOUD_ELIGIBLE || !allowProtectedForLocalAi
    suspend fun execute(
        ctx: OperationContext,
        toolName: String,
        args: Map<String, JsonElement>,
        retrievalScope: RetrievalScope,
        evidenceTable: EvidenceTable,
        vaultAccess: VaultAccessScope? = null,
    ): ToolExecutionResult = withContext(Dispatchers.IO) {
        val currentEpoch = activeEpochProvider()
        if (!ctx.isCurrent(currentEpoch, ctx.profileId, nowElapsedMs(), cancelled = false)) {
            return@withContext ToolExecutionResult.DeniedOrInvalid("STALE_OPERATION")
        }
        if (evidenceTable.profileId != ctx.profileId || evidenceTable.policyEpoch != currentEpoch) {
            return@withContext ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        }

        when (toolName) {
            "search_memory" -> executeSearchMemory(ctx, args, retrievalScope, evidenceTable, currentEpoch, vaultAccess)
            "get_record" -> executeGetRecord(ctx, args, retrievalScope, evidenceTable, currentEpoch)
            "list_related" -> executeListRelated(ctx, args, retrievalScope, evidenceTable, currentEpoch)
            "query_records" -> executeQueryRecords(ctx, args, retrievalScope, evidenceTable, currentEpoch)
            "aggregate_dataset" -> executeAggregateDataset(ctx, args, retrievalScope, evidenceTable, currentEpoch)
            "calculate" -> executeCalculate(args)
            "propose_save", "propose_update", "propose_delete" ->
                executeProposeMemory(ctx, toolName, args, evidenceTable, currentEpoch)
            else -> ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }
    }

    private suspend fun executeSearchMemory(
        ctx: OperationContext,
        args: Map<String, JsonElement>,
        scope: RetrievalScope,
        evidenceTable: EvidenceTable,
        currentEpoch: Long,
        vaultAccess: VaultAccessScope?,
    ): ToolExecutionResult {
        val query = (args["query"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.take(256)
            ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        val safeQuery = NormalFtsIndex.escapeFtsQuery(query)
            ?: return ToolExecutionResult.Success(mapOf("hits" to "[]", "handles" to "", "count" to "0"))
        val limit = ((args["limit"] as? JsonPrimitive)?.intOrNull ?: 10).coerceIn(1, 20)

        val hits = retrieval.search(
            profileId = ctx.profileId,
            query = safeQuery,
            scope = scope,
            policyEpoch = currentEpoch,
            vaultAccess = vaultAccess,
            limit = limit,
        )
        val handles = hits.map { hit ->
            val h = evidenceTable.register(hit)
            "$h:${hit.title}"
        }
        return ToolExecutionResult.Success(
            mapOf(
                "count" to handles.size.toString(),
                "handles" to handles.joinToString("|"),
            )
        )
    }

    private suspend fun executeGetRecord(
        ctx: OperationContext,
        args: Map<String, JsonElement>,
        scope: RetrievalScope,
        evidenceTable: EvidenceTable,
        currentEpoch: Long,
    ): ToolExecutionResult {
        val handleStr = (args["handle"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        val resolved = evidenceTable.resolve(handleStr, ctx.profileId, currentEpoch)
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")

        if (resolved.evidence.storageTier == StorageTier.NORMAL) {
            val currentRow = db.normalRecordDao().getById(ctx.profileId, resolved.recordId)
                ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            if (currentRow.revision != resolved.revision ||
                (currentRow.kind.equals("secret", ignoreCase = true) && isSecretBlocked(scope))
            ) {
                return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            }
            if (scope == RetrievalScope.CLOUD_ELIGIBLE && currentRow.egressPolicy != "APPROVED_CLOUD") {
                return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            }
        } else if (scope == RetrievalScope.CLOUD_ELIGIBLE) {
            return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        }
        return ToolExecutionResult.Success(
            mapOf(
                "handle" to resolved.handle,
                "title" to resolved.evidence.title,
                "snippet" to resolved.evidence.snippet,
                "revision" to resolved.revision.toString(),
            )
        )
    }

    private suspend fun executeListRelated(
        ctx: OperationContext,
        args: Map<String, JsonElement>,
        scope: RetrievalScope,
        evidenceTable: EvidenceTable,
        currentEpoch: Long,
    ): ToolExecutionResult {
        val handleStr = (args["handle"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        val resolved = evidenceTable.resolve(handleStr, ctx.profileId, currentEpoch)
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")

        if (resolved.evidence.storageTier == StorageTier.NORMAL) {
            val currentRow = db.normalRecordDao().getById(ctx.profileId, resolved.recordId)
                ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            if (currentRow.revision != resolved.revision ||
                (currentRow.kind.equals("secret", ignoreCase = true) && isSecretBlocked(scope))
            ) {
                return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            }
            if (scope == RetrievalScope.CLOUD_ELIGIBLE && currentRow.egressPolicy != "APPROVED_CLOUD") {
                return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            }
        } else if (scope == RetrievalScope.CLOUD_ELIGIBLE) {
            return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        }

        val ancestors = db.lineageDao().getAncestors(ctx.profileId, resolved.recordId)
        return ToolExecutionResult.Success(
            mapOf(
                "ancestorCount" to ancestors.size.toString(),
            )
        )
    }

    private suspend fun executeQueryRecords(
        ctx: OperationContext,
        args: Map<String, JsonElement>,
        scope: RetrievalScope,
        evidenceTable: EvidenceTable,
        currentEpoch: Long,
    ): ToolExecutionResult {
        val kindFilter = (args["kind"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val limit = ((args["limit"] as? JsonPrimitive)?.intOrNull ?: 20).coerceIn(1, 50)
        val rows = db.normalRecordDao().listByProfile(ctx.profileId)
            .asSequence()
            .filter {
                it.storageTier == "NORMAL" &&
                    (!it.kind.equals("secret", ignoreCase = true) || !isSecretBlocked(scope))
            }
            .filter { scope != RetrievalScope.CLOUD_ELIGIBLE || it.egressPolicy == "APPROVED_CLOUD" }
            .filter { kindFilter == null || it.kind == kindFilter }
            .take(limit)
            .toList()

        val handles = rows.map { row ->
            val ev = RetrievedEvidence(
                recordId = row.id,
                revision = row.revision,
                policyVersion = row.policyVersion,
                storageTier = StorageTier.NORMAL,
                title = row.title,
                snippet = row.recordJson.take(180),
                score = 1.0,
            )
            evidenceTable.register(ev)
        }
        return ToolExecutionResult.Success(mapOf("count" to handles.size.toString(), "handles" to handles.joinToString("|")))
    }

    private suspend fun executeAggregateDataset(
        ctx: OperationContext,
        args: Map<String, JsonElement>,
        scope: RetrievalScope,
        evidenceTable: EvidenceTable,
        currentEpoch: Long,
    ): ToolExecutionResult {
        val handleStr = (args["handle"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        val metricColumn = (args["metricColumn"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        val opStr = (args["operation"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "SUM"
        val groupBy = (args["groupByColumn"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val filterColumn = (args["filterColumn"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        val filterEquals = (args["filterEquals"] as? JsonPrimitive)?.takeIf { it.isString }?.content

        val resolved = evidenceTable.resolve(handleStr, ctx.profileId, currentEpoch)
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")

        if (resolved.evidence.storageTier == StorageTier.VAULT) {
            if (scope == RetrievalScope.CLOUD_ELIGIBLE) {
                return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            }
            if (datasetLoader != null) {
                val env = db.vaultEnvelopeDao().getById(ctx.profileId, resolved.recordId)
                if (env != null && env.revision != resolved.revision) {
                    return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
                }
            }
        }

        val canonicalNormalRow = if (resolved.evidence.storageTier == StorageTier.NORMAL) {
            val row = db.normalRecordDao().getById(ctx.profileId, resolved.recordId)
            if (row != null) {
                if (row.revision != resolved.revision ||
                    (row.kind.equals("secret", ignoreCase = true) && isSecretBlocked(scope))
                ) {
                    return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
                }
                if (scope == RetrievalScope.CLOUD_ELIGIBLE && row.egressPolicy != "APPROVED_CLOUD") {
                    return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
                }
            }
            row
        } else {
            null
        }

        val table = if (datasetLoader != null) {
            datasetLoader.invoke(resolved.recordId, ctx.profileId)
                ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        } else {
            val csvSource = canonicalNormalRow?.recordJson
                ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            runCatching { CsvDatasetParser.parse(csvSource.toByteArray(Charsets.UTF_8)) }
                .getOrNull() ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }

        val op = runCatching { AggregateOp.valueOf(opStr.trim().uppercase()) }.getOrElse {
            return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }
        val filters = if (filterColumn != null && filterEquals != null) {
            listOf(AnalyticsFilter.Equals(filterColumn, filterEquals))
        } else {
            emptyList()
        }

        return try {
            val result = DeterministicAnalyticsEngine.evaluate(
                table,
                AnalyticsQueryPlan(
                    datasetRevision = resolved.revision,
                    metricColumn = metricColumn,
                    operation = op,
                    groupByColumn = groupBy,
                    filters = filters,
                ),
            )
            ToolExecutionResult.Success(
                buildMap {
                    put("total", result.totalValue?.toPlainString() ?: "null")
                    put("currency", result.currency ?: "")
                    put("rowCount", result.rowCount.toString())
                    put("nullCount", result.nullCount.toString())
                    put("zeroCount", result.zeroCount.toString())
                    if (groupBy != null && result.series.isNotEmpty()) {
                        put(
                            "series",
                            result.series.take(50).joinToString("|") { pt ->
                                "${pt.label}=${pt.value.toPlainString()} (${pt.count})"
                            },
                        )
                    }
                }
            )
        } catch (_: AnalyticsException) {
            ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }
    }

    private fun executeCalculate(args: Map<String, JsonElement>): ToolExecutionResult {
        val rawOp = (args["op"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.lowercase()
            ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        val leftRaw = (args["a"] as? JsonPrimitive)?.content ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        val rightRaw = (args["b"] as? JsonPrimitive)?.content ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")

        val (a, leftCurrency) = parseOperand(leftRaw) ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        val (b, rightCurrency) = parseOperand(rightRaw) ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")

        if ((rawOp in setOf("add", "+", "sum", "sub", "-", "subtract")) &&
            leftCurrency != null &&
            rightCurrency != null &&
            leftCurrency != rightCurrency
        ) {
            return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }

        val res = when (rawOp) {
            "add", "+", "sum" -> a.add(b)
            "sub", "-", "subtract" -> a.subtract(b)
            "mul", "*", "multiply" -> a.multiply(b)
            "div", "/", "divide" -> {
                if (b.compareTo(BigDecimal.ZERO) == 0) {
                    return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
                }
                a.divide(b, MathContext(16, RoundingMode.HALF_EVEN))
            }
            else -> return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }
        if (!isWithinExponentBounds(res)) {
            return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }
        return ToolExecutionResult.Success(mapOf("result" to res.stripTrailingZeros().toPlainString()))
    }

    private fun parseOperand(raw: String): Pair<BigDecimal, String?>? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_OPERAND_CHARS) return null
        CsvDatasetParser.parseMoneyCell(trimmed)?.let { (amount, currency) ->
            return if (isWithinExponentBounds(amount)) amount to currency else null
        }
        CsvDatasetParser.parsePlainNumericCell(trimmed)?.let { (amount, _) ->
            return if (isWithinExponentBounds(amount)) amount to null else null
        }
        CsvDatasetParser.parsePercentageCell(trimmed)?.let { pct ->
            return if (isWithinExponentBounds(pct)) pct to null else null
        }
        val parsed = runCatching { BigDecimal(trimmed) }.getOrNull() ?: return null
        return if (isWithinExponentBounds(parsed)) parsed to null else null
    }

    private fun isWithinExponentBounds(value: BigDecimal): Boolean {
        if (kotlin.math.abs(value.scale().toLong()) > MAX_CALCULATE_EXPONENT) return false
        val exponent = value.precision().toLong() - value.scale().toLong() - 1L
        return kotlin.math.abs(exponent) <= MAX_CALCULATE_EXPONENT
    }

    /**
     * Inert proposal tool: creates a reviewable ProposalEntity ONLY, never auto-mutating canonical DB tables.
     */
    private suspend fun executeProposeMemory(
        ctx: OperationContext,
        toolName: String,
        args: Map<String, JsonElement>,
        evidenceTable: EvidenceTable,
        currentEpoch: Long,
    ): ToolExecutionResult {
        val proposalId = UUID.randomUUID().toString()
        val summary = (args["summary"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.take(2048)
            ?: args.toString().take(2048)
        val title = (args["title"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.take(256)
        val handleStr = (args["handle"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        val requiresHandle = toolName == "propose_update" || toolName == "propose_delete"
        val resolvedRecordId = if (requiresHandle) {
            val h = handleStr ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
            evidenceTable.resolve(h, ctx.profileId, currentEpoch)?.recordId
                ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        } else if (handleStr != null) {
            evidenceTable.resolve(handleStr, ctx.profileId, currentEpoch)?.recordId
                ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        } else {
            UUID.randomUUID().toString()
        }

        val serializedProposal = buildJsonObject {
            put("action", toolName)
            put("summary", summary)
            if (!title.isNullOrBlank()) {
                put("title", title)
            }
            if (handleStr != null) {
                put("handle", handleStr)
            }
        }.toString()

        writerLock.withProfileTransaction(db, ctx.profileId) {
            db.proposalDao().upsert(
                ProposalEntity(
                    profileId = ctx.profileId,
                    id = proposalId,
                    recordId = resolvedRecordId,
                    revision = 1L,
                    policyEpoch = currentEpoch,
                    valueJson = serializedProposal,
                )
            )
        }
        return ToolExecutionResult.Success(
            mapOf(
                "status" to "PROPOSAL_CREATED",
                "proposalId" to proposalId,
                "action" to toolName,
            )
        )
    }

    companion object {
        private const val MAX_CALCULATE_EXPONENT = 1000L
        private const val MAX_OPERAND_CHARS = 1024
    }
}
