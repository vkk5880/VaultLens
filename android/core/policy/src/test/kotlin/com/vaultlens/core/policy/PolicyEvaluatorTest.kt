package com.vaultlens.core.policy

import androidx.room.Room
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PolicyEvaluatorTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var epochStore: PolicyEpochStore
    private lateinit var deviceOnlyStore: DeviceOnlyStore

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        epochStore = PolicyEpochStore(db, writerLock)
        deviceOnlyStore = DeviceOnlyStore(db, writerLock)
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `DeviceOnly defaults to STRICT_READY and bumps epoch monotonically on toggles`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        assertEquals(StrictState.STRICT_READY, deviceOnlyStore.load())
        assertEquals(0L, epochStore.load())

        assertEquals(StrictState.ONLINE_ALLOWED, deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId))
        assertEquals(1L, epochStore.load())

        assertEquals(StrictState.STRICT_READY, deviceOnlyStore.setDeviceOnlyEnabled(true, epochStore, profileId))
        assertEquals(2L, epochStore.load())

        assertEquals(3L, epochStore.bump(profileId))
    }

    @Test
    fun `exhaustive policy matrix enforces VAULT, SECRET, and StrictState boundaries`() {
        val validPolicies = buildList {
            for (storage in StorageTier.entries) {
                for (egress in EgressPolicy.entries) {
                    for (sync in SyncPolicy.entries) {
                        if (storage == StorageTier.VAULT && egress == EgressPolicy.APPROVED_CLOUD) continue
                        if (egress == EgressPolicy.NEVER && sync != SyncPolicy.NEVER) continue
                        add(RecordPolicy(storage, egress, sync, 1L))
                    }
                }
            }
        }

        for (policy in validPolicies) {
            for (isSecret in listOf(false, true)) {
                if (isSecret && (policy.storage != StorageTier.VAULT || policy.sync != SyncPolicy.NEVER)) continue
                for (strict in StrictState.entries) {
                    for (vaultUnlocked in listOf(false, true)) {
                        for (op in PolicyOperation.entries) {
                            val scope = PolicyScope(
                                strict = strict,
                                vaultUnlocked = vaultUnlocked,
                                chatLocalOnly = false,
                                humanConfirmed = true,
                                publicReviewed = true,
                                capabilityVerified = true,
                                ciphertextVerified = true,
                                ciphertextOptIn = true,
                            )
                            val permitted = PolicyEvaluator.permits(policy, isSecret, op, scope)

                            if (isSecret && op in setOf(
                                    PolicyOperation.MODEL_READ,
                                    PolicyOperation.INDEX,
                                    PolicyOperation.CLOUD_AI,
                                    PolicyOperation.LIVE,
                                    PolicyOperation.CIPHERTEXT_SYNC,
                                )
                            ) {
                                assertFalse("SECRET must never allow $op", permitted)
                            }
                            if (policy.storage == StorageTier.VAULT && op in setOf(PolicyOperation.CLOUD_AI, PolicyOperation.LIVE, PolicyOperation.CLIPBOARD, PolicyOperation.SHARE, PolicyOperation.EXTERNAL_NAVIGATION)) {
                                assertFalse("VAULT must never allow $op", permitted)
                            }
                            if (op.isTransfer && strict != StrictState.ONLINE_ALLOWED) {
                                assertFalse("Transfer $op must deny in $strict", permitted)
                            }
                            if (policy.storage == StorageTier.VAULT && !vaultUnlocked && op != PolicyOperation.CIPHERTEXT_BACKUP && op != PolicyOperation.CIPHERTEXT_SYNC) {
                                assertFalse("Locked VAULT must deny $op", permitted)
                            }
                        }
                    }
                }
            }
        }
        assertFalse(PolicyEvaluator.permits(null, false, PolicyOperation.VIEW, PolicyScope(StrictState.ONLINE_ALLOWED, true, false, true, true, true, true, true)))
    }

    @Test
    fun `ancestor policy intersection retains strictest storage, egress, and sync`() {
        val approvedNormal = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.CIPHERTEXT_OPT_IN, 2L)
        val vaultCipherOnly = RecordPolicy(StorageTier.VAULT, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.CIPHERTEXT_OPT_IN, 3L)
        val normalNever = RecordPolicy(StorageTier.NORMAL, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L)

        val intersected1 = PolicyEvaluator.intersectAncestorPolicies(listOf(approvedNormal, vaultCipherOnly))
        assertEquals(StorageTier.VAULT, intersected1.storage)
        assertEquals(EgressPolicy.CIPHERTEXT_ONLY, intersected1.egress)
        assertEquals(SyncPolicy.CIPHERTEXT_OPT_IN, intersected1.sync)
        assertEquals(3L, intersected1.version)

        val intersected2 = PolicyEvaluator.intersectAncestorPolicies(listOf(approvedNormal, vaultCipherOnly, normalNever))
        assertEquals(StorageTier.VAULT, intersected2.storage)
        assertEquals(EgressPolicy.NEVER, intersected2.egress)
        assertEquals(SyncPolicy.NEVER, intersected2.sync)
    }
}
