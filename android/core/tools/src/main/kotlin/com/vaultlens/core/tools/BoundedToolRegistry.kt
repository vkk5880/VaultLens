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
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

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
    private var counter = 0

    fun register(evidence: RetrievedEvidence): String {
        val handle = "ev_${counter++}_${evidence.revision}"
        entries[handle] = OpaqueEvidenceHandle(
            handle = handle,
            profileId = profileId,
            recordId = evidence.recordId,
            revision = evidence.revision,
            policyEpoch = policyEpoch,
            evidence = evidence,
        )
        return handle
    }

    fun resolve(handle: String, expectedProfileId: String, expectedEpoch: Long): OpaqueEvidenceHandle? {
        val entry = entries[handle] ?: return null
        if (entry.profileId != expectedProfileId || entry.policyEpoch != expectedEpoch) return null
        return entry
    }

    fun allEntries(): List<OpaqueEvidenceHandle> = entries.values.toList()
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
    private val datasetLoader: suspend (recordId: String, profileId: String) -> CsvParsedTable? = { _, _ -> null },
) {
    suspend fun execute(
        ctx: OperationContext,
        toolName: String,
        args: Map<String, JsonElement>,
        retrievalScope: RetrievalScope,
        evidenceTable: EvidenceTable,
        vaultAccess: VaultAccessScope? = null,
    ): ToolExecutionResult {
        val currentEpoch = activeEpochProvider()
        if (!ctx.isCurrent(currentEpoch, ctx.profileId, System.nanoTime() / 1_000_000L, cancelled = false)) {
            return ToolExecutionResult.DeniedOrInvalid("STALE_OPERATION")
        }
        if (evidenceTable.profileId != ctx.profileId || evidenceTable.policyEpoch != currentEpoch) {
            return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        }

        return when (toolName) {
            "search_memory" -> executeSearchMemory(ctx, args, retrievalScope, evidenceTable, currentEpoch, vaultAccess)
            "get_record" -> executeGetRecord(ctx, args, retrievalScope, evidenceTable, currentEpoch)
            "list_related" -> executeListRelated(ctx, args, evidenceTable, currentEpoch)
            "query_records" -> executeQueryRecords(ctx, args, retrievalScope, evidenceTable, currentEpoch)
            "aggregate_dataset" -> executeAggregateDataset(ctx, args, evidenceTable, currentEpoch)
            "calculate" -> executeCalculate(args)
            "propose_save", "propose_update", "propose_delete" ->
                executeProposeMemory(ctx, toolName, args, currentEpoch)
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
            ?: return ToolExecutionResult.Success(mapOf("hits" to "[]", "count" to "0"))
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
            if (currentRow.revision != resolved.revision || currentRow.kind == "secret") {
                return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            }
            if (scope == RetrievalScope.CLOUD_ELIGIBLE && currentRow.egressPolicy != "APPROVED_CLOUD") {
                return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
            }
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
        evidenceTable: EvidenceTable,
        currentEpoch: Long,
    ): ToolExecutionResult {
        val handleStr = (args["handle"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        val resolved = evidenceTable.resolve(handleStr, ctx.profileId, currentEpoch)
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")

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
            .filter { it.storageTier == "NORMAL" && it.kind != "secret" }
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
        evidenceTable: EvidenceTable,
        currentEpoch: Long,
    ): ToolExecutionResult {
        val handleStr = (args["handle"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        val metricColumn = (args["metricColumn"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        val opStr = (args["operation"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "SUM"
        val groupBy = (args["groupByColumn"] as? JsonPrimitive)?.takeIf { it.isString }?.content

        val resolved = evidenceTable.resolve(handleStr, ctx.profileId, currentEpoch)
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        val table = datasetLoader(resolved.recordId, ctx.profileId)
            ?: return ToolExecutionResult.DeniedOrInvalid("POLICY_DENIED")
        val op = runCatching { AggregateOp.valueOf(opStr.uppercase()) }.getOrElse {
            return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }

        return try {
            val result = DeterministicAnalyticsEngine.evaluate(
                table,
                AnalyticsQueryPlan(
                    datasetRevision = resolved.revision,
                    metricColumn = metricColumn,
                    operation = op,
                    groupByColumn = groupBy,
                ),
            )
            ToolExecutionResult.Success(
                mapOf(
                    "total" to (result.totalValue?.toPlainString() ?: "null"),
                    "currency" to (result.currency ?: ""),
                    "rowCount" to result.rowCount.toString(),
                    "nullCount" to result.nullCount.toString(),
                )
            )
        } catch (_: AnalyticsException) {
            ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }
    }

    private fun executeCalculate(args: Map<String, JsonElement>): ToolExecutionResult {
        val op = (args["op"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        val leftRaw = (args["a"] as? JsonPrimitive)?.content ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        val rightRaw = (args["b"] as? JsonPrimitive)?.content ?: return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")

        val a = runCatching { BigDecimal(leftRaw) }.getOrElse { return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT") }
        val b = runCatching { BigDecimal(rightRaw) }.getOrElse { return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT") }

        val res = when (op) {
            "add" -> a.add(b)
            "sub" -> a.subtract(b)
            "mul" -> a.multiply(b)
            "div" -> {
                if (b.compareTo(BigDecimal.ZERO) == 0) {
                    return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
                }
                a.divide(b, MathContext(16, RoundingMode.HALF_EVEN))
            }
            else -> return ToolExecutionResult.DeniedOrInvalid("INVALID_INPUT")
        }
        return ToolExecutionResult.Success(mapOf("result" to res.stripTrailingZeros().toPlainString()))
    }

    /**
     * Inert proposal tool: creates a reviewable ProposalEntity ONLY, never auto-mutating canonical DB tables.
     */
    private suspend fun executeProposeMemory(
        ctx: OperationContext,
        toolName: String,
        args: Map<String, JsonElement>,
        currentEpoch: Long,
    ): ToolExecutionResult {
        val proposalId = UUID.randomUUID().toString()
        val summary = (args["summary"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.take(2048)
            ?: args.toString().take(2048)

        writerLock.withProfileTransaction(db, ctx.profileId) {
            db.proposalDao().upsert(
                ProposalEntity(
                    profileId = ctx.profileId,
                    id = proposalId,
                    recordId = UUID.randomUUID().toString(),
                    revision = 1L,
                    policyEpoch = currentEpoch,
                    valueJson = """{"action":"$toolName","summary":"${summary.replace("\"", "\\\"")}"}""",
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
}
