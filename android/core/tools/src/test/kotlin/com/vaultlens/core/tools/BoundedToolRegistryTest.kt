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
import kotlinx.serialization.json.JsonPrimitive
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

        // propose_save leaves canonical normal_records untouched (count == 1)
        val beforeCount = db.normalRecordDao().countByProfile(profileId)
        val propRes = registry.execute(
            ctx,
            "propose_save",
            mapOf("summary" to JsonPrimitive("Remember budget 100")),
            RetrievalScope.LOCAL_READ,
            table,
        )
        assertEquals("PROPOSAL_CREATED", (propRes as ToolExecutionResult.Success).payload["status"])
        assertEquals(beforeCount, db.normalRecordDao().countByProfile(profileId))
    }
}
