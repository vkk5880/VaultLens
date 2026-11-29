package com.vaultlens.core.tools

import androidx.room.Room
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.OperationPurpose
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.storage.NormalFtsIndex
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.RetrievalScope
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.storage.ScopedRetrieval
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.storage.VaultRamSearchIndex
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BoundedToolRegistryTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var ftsIndex: NormalFtsIndex
    private lateinit var vaultSession: VaultSession
    private val epoch = AtomicLong(1L)

    private val profileId = "11111111-1111-4111-8111-111111111111"

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        ftsIndex = NormalFtsIndex(db)
        vaultSession = VaultSession()
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `rejects forged handles, wrong-profile handles, divide-by-zero, and keeps propose inert`() = runTest {
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epoch.get() })

        val recordId = "22222222-2222-4222-8222-222222222222"
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = recordId,
                revision = 1L,
                kind = "note",
                title = "Field Budget",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = "budget 100",
                payloadBytes = 10L,
                updatedAt = "2026-11-28T12:00:00.000Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, recordId, "Field Budget", "budget 100", "NORMAL", "NEVER")

        val ctx = OperationContext("33333333-3333-4333-8333-333333333333", profileId, 1L, 1L, 1L, OperationPurpose.INFER)
        val table = EvidenceTable(profileId, 1L)

        // Forged raw record ID handle fails closed
        val forged = registry.execute(
            ctx,
            "get_record",
            mapOf("handle" to JsonPrimitive(recordId)),
            RetrievalScope.LOCAL_READ,
            table,
        )
        assertTrue(forged is ToolExecutionResult.DeniedOrInvalid)

        // Wrong-profile handle probe fails closed
        val foreignTable = EvidenceTable("99999999-9999-4999-8999-999999999999", 1L)
        val foreignHandle = foreignTable.register(
            RetrievedEvidence(recordId, 1L, 1L, StorageTier.NORMAL, "X", "Y", 1.0)
        )
        val crossProfile = registry.execute(
            ctx,
            "get_record",
            mapOf("handle" to JsonPrimitive(foreignHandle)),
            RetrievalScope.LOCAL_READ,
            table,
        )
        assertTrue(crossProfile is ToolExecutionResult.DeniedOrInvalid)

        // FTS syntax injection inside search_memory escapes safely
        val searchRes = registry.execute(
            ctx,
            "search_memory",
            mapOf("query" to JsonPrimitive("\"budget\" OR * NEAR(a, 1)")),
            RetrievalScope.LOCAL_READ,
            table,
        )
        assertTrue(searchRes is ToolExecutionResult.Success)
        assertEquals("0", (searchRes as ToolExecutionResult.Success).payload["count"])

        // Divide-by-zero in calculate fails closed
        val divZero = registry.execute(
            ctx,
            "calculate",
            mapOf("op" to JsonPrimitive("div"), "a" to JsonPrimitive("10"), "b" to JsonPrimitive("0")),
            RetrievalScope.LOCAL_READ,
            table,
        )
        assertTrue(divZero is ToolExecutionResult.DeniedOrInvalid)

        // Valid BigDecimal calculation
        val addOk = registry.execute(
            ctx,
            "calculate",
            mapOf("op" to JsonPrimitive("add"), "a" to JsonPrimitive("0.1"), "b" to JsonPrimitive("0.2")),
            RetrievalScope.LOCAL_READ,
            table,
        )
        assertEquals("0.3", (addOk as ToolExecutionResult.Success).payload["result"])

        // propose_save with quotes, backslashes, and newlines writes valid RFC-8259 JSON and leaves canonical normal_records untouched
        val beforeCount = db.normalRecordDao().countByProfile(profileId)
        val trickySummary = "Remember C:\\Vault\\budget\n\"Q4\" = $1,250.50"
        val propRes = registry.execute(
            ctx,
            "propose_save",
            mapOf("summary" to JsonPrimitive(trickySummary)),
            RetrievalScope.LOCAL_READ,
            table,
        )
        assertEquals("PROPOSAL_CREATED", (propRes as ToolExecutionResult.Success).payload["status"])
        assertEquals(beforeCount, db.normalRecordDao().countByProfile(profileId))

        val storedProposalJson = db.openHelper.readableDatabase
            .query("SELECT valueJson FROM proposals WHERE profileId = ?", arrayOf(profileId))
            .use { cursor ->
                assertTrue(cursor.moveToFirst())
                cursor.getString(0)
            }
        val parsedProposal = Json.parseToJsonElement(storedProposalJson).jsonObject
        assertEquals("propose_save", parsedProposal["action"]?.jsonPrimitive?.content)
        assertEquals(trickySummary, parsedProposal["summary"]?.jsonPrimitive?.content)
    }

    @Test
    fun `aggregates canonical CSV dataset out-of-the-box and enforces CLOUD_ELIGIBLE egress checks`() = runTest {
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epoch.get() })

        val csvRecordId = "44444444-4444-4444-8444-444444444444"
        val csvBody = "Category,Amount\r\nMeals,\"$1,250.50\"\r\nMeals,($250.50)\r\nTravel,$400.00\r\n"
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = csvRecordId,
                revision = 2L,
                kind = "dataset",
                title = "Q4 Expenses.csv",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = csvBody,
                payloadBytes = csvBody.length.toLong(),
                updatedAt = "2026-11-29T12:00:00.000Z",
            )
        )

        val ctx = OperationContext("55555555-5555-4555-8555-555555555555", profileId, 1L, 1L, 1L, OperationPurpose.INFER)
        val table = EvidenceTable(profileId, 1L)
        val handle = table.register(
            RetrievedEvidence(csvRecordId, 2L, 1L, StorageTier.NORMAL, "Q4 Expenses.csv", csvBody.take(80), 1.0)
        )

        // Local read aggregates $1,250.50 - $250.50 + $400.00 = 1400.00 and returns grouped series
        val localAgg = registry.execute(
            ctx = ctx,
            toolName = "aggregate_dataset",
            args = mapOf(
                "handle" to JsonPrimitive(handle),
                "metricColumn" to JsonPrimitive("Amount"),
                "operation" to JsonPrimitive("SUM"),
                "groupByColumn" to JsonPrimitive("Category"),
            ),
            retrievalScope = RetrievalScope.LOCAL_READ,
            evidenceTable = table,
        )
        assertTrue(localAgg is ToolExecutionResult.Success)
        val payload = (localAgg as ToolExecutionResult.Success).payload
        assertEquals("1400.00", payload["total"])
        assertEquals("USD", payload["currency"])
        assertEquals("3", payload["rowCount"])
        assertTrue(payload["series"].orEmpty().contains("Meals=1000.00 (2)"))
        assertTrue(payload["series"].orEmpty().contains("Travel=400.00 (1)"))

        // Cloud-eligible scope blocks NEVER-egress dataset
        val cloudDenied = registry.execute(
            ctx = ctx,
            toolName = "aggregate_dataset",
            args = mapOf(
                "handle" to JsonPrimitive(handle),
                "metricColumn" to JsonPrimitive("Amount"),
                "operation" to JsonPrimitive("SUM"),
            ),
            retrievalScope = RetrievalScope.CLOUD_ELIGIBLE,
            evidenceTable = table,
        )
        assertTrue(cloudDenied is ToolExecutionResult.DeniedOrInvalid)

        // Formatted currency calculate works for matching currency and rejects mismatched currencies
        val calcUsd = registry.execute(
            ctx = ctx,
            toolName = "calculate",
            args = mapOf(
                "op" to JsonPrimitive("+"),
                "a" to JsonPrimitive("$1,250.50"),
                "b" to JsonPrimitive("($250.50)"),
            ),
            retrievalScope = RetrievalScope.LOCAL_READ,
            evidenceTable = table,
        )
        assertEquals("1000", (calcUsd as ToolExecutionResult.Success).payload["result"])

        val calcMismatch = registry.execute(
            ctx = ctx,
            toolName = "calculate",
            args = mapOf(
                "op" to JsonPrimitive("add"),
                "a" to JsonPrimitive("$100.00"),
                "b" to JsonPrimitive("€50.00"),
            ),
            retrievalScope = RetrievalScope.LOCAL_READ,
            evidenceTable = table,
        )
        assertTrue(calcMismatch is ToolExecutionResult.DeniedOrInvalid)
    }

    @Test
    fun `blocks uppercase and mixed-case SECRET records across all record tools`() = runTest {
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epoch.get() })

        val upperSecretId = "66666666-6666-4666-8666-666666666661"
        val mixedSecretId = "66666666-6666-4666-8666-666666666662"
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = upperSecretId,
                revision = 1L,
                kind = "SECRET",
                title = "Master Token",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = "Amount\n100\n",
                payloadBytes = 11L,
                updatedAt = "2026-11-29T12:00:00.000Z",
            )
        )
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = mixedSecretId,
                revision = 1L,
                kind = "Secret",
                title = "Secondary Token",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = "secret-value",
                payloadBytes = 12L,
                updatedAt = "2026-11-29T12:00:00.000Z",
            )
        )

        val ctx = OperationContext("77777777-7777-4777-8777-777777777777", profileId, 1L, 1L, 1L, OperationPurpose.INFER)
        val table = EvidenceTable(profileId, 1L)

        val queryAll = registry.execute(ctx, "query_records", emptyMap(), RetrievalScope.LOCAL_READ, table)
        assertEquals("0", (queryAll as ToolExecutionResult.Success).payload["count"])

        val queryFiltered = registry.execute(
            ctx,
            "query_records",
            mapOf("kind" to JsonPrimitive("SECRET")),
            RetrievalScope.LOCAL_READ,
            table,
        )
        assertEquals("0", (queryFiltered as ToolExecutionResult.Success).payload["count"])

        val secretHandle = table.register(
            RetrievedEvidence(upperSecretId, 1L, 1L, StorageTier.NORMAL, "Master Token", "Amount", 1.0)
        )
        assertTrue(
            registry.execute(ctx, "get_record", mapOf("handle" to JsonPrimitive(secretHandle)), RetrievalScope.LOCAL_READ, table)
                is ToolExecutionResult.DeniedOrInvalid
        )
        assertTrue(
            registry.execute(ctx, "list_related", mapOf("handle" to JsonPrimitive(secretHandle)), RetrievalScope.LOCAL_READ, table)
                is ToolExecutionResult.DeniedOrInvalid
        )
        assertTrue(
            registry.execute(
                ctx,
                "aggregate_dataset",
                mapOf("handle" to JsonPrimitive(secretHandle), "metricColumn" to JsonPrimitive("Amount")),
                RetrievalScope.LOCAL_READ,
                table,
            ) is ToolExecutionResult.DeniedOrInvalid
        )
    }
}
