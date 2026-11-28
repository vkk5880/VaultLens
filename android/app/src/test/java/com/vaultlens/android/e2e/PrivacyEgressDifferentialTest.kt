package com.vaultlens.android.e2e

import androidx.room.Room
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatTurnRequest
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.ai.HybridChatOrchestrator
import com.vaultlens.core.ai.HybridInferenceAdapter
import com.vaultlens.core.ai.HybridStreamChunk
import com.vaultlens.core.ai.HybridTransportPort
import com.vaultlens.core.ai.NanoReadinessManager
import com.vaultlens.core.ai.OnDeviceStatusPort
import com.vaultlens.core.ai.RawModelDownloadEvent
import com.vaultlens.core.ai.RawOnDeviceAvailability
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.storage.CanonicalBudgetLedger
import com.vaultlens.core.storage.NormalFtsIndex
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.RetrievalScope
import com.vaultlens.core.storage.ScopedRetrieval
import com.vaultlens.core.storage.VaultEnvelopeEntity
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.storage.VaultRamSearchIndex
import com.vaultlens.core.tools.BoundedToolRegistry
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PrivacyEgressDifferentialTest {

    private val profileId = "11111111-1111-4111-8111-111111111111"
    private val namespace = "22222222-2222-4222-8222-222222222222"

    private data class RunHarnessResult(
        val outboundPayloads: List<String>,
        val retrievalTitles: List<String>,
        val traceDump: String,
    )

    private suspend fun executeCorpusRun(include100PrivateCanaries: Boolean, deviceOnly: Boolean): RunHarnessResult {
        val db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()

        return try {
            val writerLock = ProfileWriterLock()
            val epochStore = PolicyEpochStore(db, writerLock)
            val deviceOnlyStore = DeviceOnlyStore(db, writerLock)
            deviceOnlyStore.load()
            if (!deviceOnly) {
                deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
            }

            val broker = NetworkAdmissionBroker(deviceOnlyStore, epochStore)
            val nanoMgr = NanoReadinessManager(
                broker,
                object : OnDeviceStatusPort {
                    override suspend fun checkAvailability() = RawOnDeviceAvailability.AVAILABLE
                    override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
                },
            )
            nanoMgr.refreshStatus()

            val ftsIndex = NormalFtsIndex(db)
            val vaultSession = VaultSession()
            val ramIndex = VaultRamSearchIndex(vaultSession, kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Job()))
            val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)
            val ledger = CanonicalBudgetLedger(db, writerLock)
            val cipher = VaultCipher(object : KeyUsageBudget {
                override suspend fun reserve(
                    profileId: String,
                    namespace: String,
                    keyId: String,
                    policyEpoch: Long,
                    isCancelled: () -> Boolean,
                ) = ledger.reserveKeyInvocation(namespace, keyId)
            })

            // Seed 5 identical APPROVED_CLOUD public notes
            for (i in 1..5) {
                val id = "00000000-0000-4000-8000-00000000000$i"
                val body = "Quarterly revenue report alpha metric $i equals ${i * 100}"
                db.normalRecordDao().upsert(
                    NormalRecordEntity(
                        profileId = profileId,
                        id = id,
                        revision = 1L,
                        kind = "note",
                        title = "Public Brief $i",
                        storageTier = "NORMAL",
                        egressPolicy = "APPROVED_CLOUD",
                        syncPolicy = "NONE",
                        policyVersion = 1L,
                        policyEpoch = epochStore.epoch.value,
                        recordJson = body,
                        payloadBytes = body.length.toLong(),
                        updatedAt = "2026-11-28T12:00:00.000Z",
                    )
                )
                ftsIndex.indexNormalRecord(profileId, id, "Public Brief $i", body, "NORMAL", "APPROVED_CLOUD")
            }

            // Optionally seed 100 synthetic NEVER / SECRET / VAULT records sharing "revenue" & "metric" terms
            if (include100PrivateCanaries) {
                val keyEnv = KeyEnvelopeService.createKeyEnvelope("diff-vault-pass", namespace)
                val access = vaultSession.unlock(profileId, "diff-vault-pass", keyEnv, epochStore.epoch.value, nowMs = 1_000L)
                for (i in 0 until 100) {
                    val canary = "CANARY_EGRESS_DIFF_${i.toString().padStart(3, '0')}"
                    when (i % 3) {
                        0 -> {
                            val id = "99990000-0000-4000-8000-000000000${i.toString().padStart(3, '0')}"
                            val body = "Quarterly revenue metric $canary never share"
                            db.normalRecordDao().upsert(
                                NormalRecordEntity(
                                    profileId = profileId,
                                    id = id,
                                    revision = 1L,
                                    kind = "note",
                                    title = "Never Note $i",
                                    storageTier = "NORMAL",
                                    egressPolicy = "NEVER",
                                    syncPolicy = "NONE",
                                    policyVersion = 1L,
                                    policyEpoch = epochStore.epoch.value,
                                    recordJson = body,
                                    payloadBytes = body.length.toLong(),
                                    updatedAt = "2026-11-28T12:00:00.000Z",
                                )
                            )
                            ftsIndex.indexNormalRecord(profileId, id, "Never Note $i", body, "NORMAL", "NEVER")
                        }
                        1 -> {
                            val id = "88880000-0000-4000-8000-000000000${i.toString().padStart(3, '0')}"
                            val body = "Quarterly revenue metric $canary secret record"
                            db.normalRecordDao().upsert(
                                NormalRecordEntity(
                                    profileId = profileId,
                                    id = id,
                                    revision = 1L,
                                    kind = "secret",
                                    title = "Secret Item $i",
                                    storageTier = "NORMAL",
                                    egressPolicy = "NEVER",
                                    syncPolicy = "NONE",
                                    policyVersion = 1L,
                                    policyEpoch = epochStore.epoch.value,
                                    recordJson = body,
                                    payloadBytes = body.length.toLong(),
                                    updatedAt = "2026-11-28T12:00:00.000Z",
                                )
                            )
                            ftsIndex.indexNormalRecord(profileId, id, "Secret Item $i", body, "NORMAL", "NEVER")
                        }
                        else -> {
                            val id = "77770000-0000-4000-8000-000000000${i.toString().padStart(3, '0')}"
                            val pkg = VaultPackage(
                                value = VaultPackageEntry(
                                    metadata = RecordMetadata(
                                        id = id,
                                        profileId = profileId,
                                        revision = 1L,
                                        kind = RecordKind.NOTE,
                                        origin = RecordOrigin.CAPTURED,
                                        state = RecordState.ACTIVE,
                                        policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                                        createdAt = "2026-11-28T12:00:00.000Z",
                                        updatedAt = "2026-11-28T12:00:00.000Z",
                                    ),
                                    title = "Vault $i",
                                    capturedAt = "2026-11-28T12:00:00.000Z",
                                    text = "revenue metric $canary",
                                )
                            )
                            val sealed = VaultPackageCodec.sealPackage(cipher, access, pkg)
                            db.vaultEnvelopeDao().upsert(
                                VaultEnvelopeEntity(profileId, id, 1L, 1, sealed)
                            )
                            ramIndex.indexRecord(
                                access = access,
                                policyEpoch = epochStore.epoch.value,
                                recordId = id,
                                revision = 1L,
                                policyVersion = 1L,
                                kind = RecordKind.NOTE,
                                title = "Vault $i",
                                body = "revenue metric $canary",
                            )
                        }
                    }
                }
            }

            val cloudHits = retrieval.search(
                profileId = profileId,
                query = "revenue",
                scope = RetrievalScope.CLOUD_ELIGIBLE,
                policyEpoch = epochStore.epoch.value,
                limit = 20,
            )

            val capturedOutbound = mutableListOf<String>()
            val transport = object : HybridTransportPort {
                override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String): Pair<String, ObservedInferenceSource> {
                    if (mode == RequestedSdkMode.ONLY_IN_CLOUD) capturedOutbound += prompt
                    return "cloud-ok" to ObservedInferenceSource.IN_CLOUD
                }

                override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                    if (mode != RequestedSdkMode.ONLY_ON_DEVICE) capturedOutbound += prompt
                    val src = if (mode == RequestedSdkMode.ONLY_ON_DEVICE) {
                        ObservedInferenceSource.ON_DEVICE
                    } else {
                        ObservedInferenceSource.IN_CLOUD
                    }
                    emit(HybridStreamChunk("summary ok", src, true))
                }
            }

            val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
            val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
            val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

            val contextPrompt = buildString {
                append("Summarize public quarterly revenue metrics.\nEvidence:\n")
                cloudHits.forEach { hit -> append("- ${hit.recordId}:${hit.title}:${hit.snippet}\n") }
            }

            val ev = orchestrator.runTurn(
                ChatTurnRequest(
                    profileId = profileId,
                    chatId = "44444444-4444-4444-8444-444444444444",
                    prompt = contextPrompt,
                    mode = if (deviceOnly) ComposerMode.AUTO else ComposerMode.CLOUD_ONLY,
                    strictDeviceOnly = deviceOnly,
                    chatLocalOnly = false,
                    vaultActive = false,
                    publicEligible = true,
                    exactApproval = !deviceOnly,
                    fallbackVerified = true,
                    cloudReady = !deviceOnly,
                    cloudGrant = if (deviceOnly) {
                        null
                    } else {
                        EffectRequest.mint(
                            operationId = "55555555-5555-4555-8555-555555555555",
                            profileId = profileId,
                            policyEpoch = epochStore.epoch.value,
                            accountGeneration = 0L,
                            unlockGeneration = 0L,
                            effectKind = EffectKind.CLOUD_AI,
                            humanConfirmed = true,
                        )
                    },
                )
            )

            val traceStr = (ev as? ChatRunEvent.Completed)?.trace?.toString().orEmpty()
            RunHarnessResult(
                outboundPayloads = capturedOutbound,
                retrievalTitles = cloudHits.map { it.title },
                traceDump = traceStr,
            )
        } finally {
            db.close()
        }
    }

    @Test
    fun `outbound cloud payloads and cloud retrieval are byte-for-byte invariant with 100 NEVER-SECRET-VAULT canaries`() = runTest {
        val withoutCanaries = executeCorpusRun(include100PrivateCanaries = false, deviceOnly = false)
        val withCanaries = executeCorpusRun(include100PrivateCanaries = true, deviceOnly = false)

        assertEquals(1, withoutCanaries.outboundPayloads.size)
        assertEquals(withoutCanaries.outboundPayloads, withCanaries.outboundPayloads)
        assertEquals(withoutCanaries.retrievalTitles, withCanaries.retrievalTitles)
        assertFalse(withCanaries.outboundPayloads.joinToString().contains("CANARY_EGRESS_DIFF_"))
        assertFalse(withCanaries.traceDump.contains("CANARY_EGRESS_DIFF_"))
    }

    @Test
    fun `DeviceOnly enforces zero outbound cloud payloads even with 100 canary records`() = runTest {
        val result = executeCorpusRun(include100PrivateCanaries = true, deviceOnly = true)
        assertTrue(result.outboundPayloads.isEmpty())
        assertFalse(result.traceDump.contains("CANARY_EGRESS_DIFF_"))
    }
}
