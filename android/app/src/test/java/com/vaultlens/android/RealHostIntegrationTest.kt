package com.vaultlens.android

import android.os.Looper
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import com.vaultlens.android.bootstrap.FirebaseBackendPort
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.android.runtime.VaultLensAppContainer
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatRunKey
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.ai.ExecutionTrace
import com.vaultlens.core.ai.TraceStatus
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.SyncPolicy
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RealHostIntegrationTest {

    private lateinit var container: VaultLensAppContainer
    private lateinit var vmStore: ViewModelStore
    private lateinit var vm: VaultLensWorkspaceViewModel

    @Before
    fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        app.deleteDatabase("vaultlens.db")
        container = VaultLensAppContainer(
            app,
            FirebaseBootstrap(object : FirebaseBackendPort {
                override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
            }),
        )
        vmStore = ViewModelStore()
        vm = ViewModelProvider(vmStore, VaultLensWorkspaceViewModel.factory(container))[VaultLensWorkspaceViewModel::class.java]
        waitUntil { !vm.state.value.vault.isVaultInitialized && vm.state.value.settings.privacyAuditSummary.isNotBlank() }
    }

    @After
    fun tearDown() {
        vmStore.clear()
        container.db.close()
        RuntimeEnvironment.getApplication().deleteDatabase("vaultlens.db")
    }

    private fun drainMainAndIo() {
        Thread.sleep(40)
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun waitUntil(timeoutMs: Long = 5_000L, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            if (condition()) return
            Thread.sleep(25)
        }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("Timed out after ${timeoutMs}ms waiting for condition", condition())
    }

    @Test
    fun `chat turns persist across ViewModel recreation, auto-title first prompt, and delete cleanly`() = runBlocking {
        vm.onChatDraftChanged("Summarize my Q3 field maintenance checklist")
        vm.onSendChat()
        waitUntil {
            val active = vm.state.value.chat.activeChatId
            val summary = vm.state.value.chat.threads.firstOrNull { it.chatId == active }
            summary != null &&
                summary.title.startsWith("Summarize my Q3 field") &&
                !vm.state.value.chat.isGenerating
        }

        val firstThreadId = vm.state.value.chat.activeChatId
        waitUntil {
            runBlocking {
                container.db.chatDao().listTurnsForChat(container.profileId, firstThreadId)
                    .any { it.isUser && it.markdownBody.contains("Q3 field maintenance") }
            }
        }

        // Recreate a fresh ViewModel reading the same Room database
        val store2 = ViewModelStore()
        try {
            val vm2 = ViewModelProvider(store2, VaultLensWorkspaceViewModel.factory(container))[VaultLensWorkspaceViewModel::class.java]
            waitUntil {
                vm2.state.value.chat.activeChatId == firstThreadId &&
                    vm2.state.value.chat.turns.any { it.isUser && it.markdownBody.contains("Q3 field maintenance") }
            }

            vm2.onDeleteChatThread(firstThreadId)
            waitUntil {
                runBlocking { container.db.chatDao().getThread(container.profileId, firstThreadId) == null }
            }
            assertTrue(container.db.chatDao().listTurnsForChat(container.profileId, firstThreadId).isEmpty())
        } finally {
            store2.clear()
        }
    }

    @Test
    fun `note editor honors cloud and sync policies and increments revision on edit`() = runBlocking {
        vm.onOpenNewNoteEditor()
        vm.onEditorTitleChange("Shared Runbook")
        vm.onEditorBodyChange("## Steps\n1. Check pressure.")
        vm.onEditorToggleAllowCloudAi(true)
        vm.onEditorToggleAllowEncryptedSync(true)
        vm.onSaveNoteFromEditor()

        waitUntil {
            runBlocking {
                container.db.normalRecordDao().listByProfile(container.profileId)
                    .any { it.title == "Shared Runbook" }
            }
        }

        val created = container.db.normalRecordDao().listByProfile(container.profileId)
            .first { it.title == "Shared Runbook" }
        assertEquals(1L, created.revision)
        assertEquals(EgressPolicy.APPROVED_CLOUD.name, created.egressPolicy)
        assertEquals(SyncPolicy.CIPHERTEXT_OPT_IN.name, created.syncPolicy)

        // Edit and disable cloud AI -> should force NEVER for both egress & sync and bump revision to 2
        vm.onOpenNoteInEditor(created.id)
        waitUntil { vm.state.value.noteEditor?.noteId == created.id }
        vm.onEditorBodyChange("## Steps\n1. Updated step.")
        vm.onEditorToggleAllowCloudAi(false)
        vm.onSaveNoteFromEditor()

        waitUntil {
            runBlocking {
                container.db.normalRecordDao().getById(container.profileId, created.id)?.revision == 2L
            }
        }

        val updated = container.db.normalRecordDao().getById(container.profileId, created.id)!!
        assertEquals(2L, updated.revision)
        assertEquals(EgressPolicy.NEVER.name, updated.egressPolicy)
        assertEquals(SyncPolicy.NEVER.name, updated.syncPolicy)
    }

    @Test
    fun `vault secrets notes and portable backup archive export import work end to end`() = runBlocking {
        assertFalse(vm.state.value.vault.isVaultInitialized)
        val pass = "strong-vault-pass-987"
        vm.onUnlockVaultWithPassphrase(pass)
        waitUntil { vm.state.value.vault.isUnlocked && vm.state.value.vault.isVaultInitialized }

        vm.onCreateVaultSecret("Router Key", "sk-secret-value-42")
        waitUntil { vm.state.value.vault.secrets.any { it.label == "Router Key" } }

        vm.onCreateVaultNote()
        vm.onEditorTitleChange("Private Door Code")
        vm.onEditorBodyChange("Gate #1492")
        vm.onSaveNoteFromEditor()
        waitUntil { vm.state.value.vault.packages.any { it.label == "Private Door Code" } }

        val exportedJson = vm.exportVaultBackupJson()
        assertNotNull(exportedJson)

        // Secrets remain strictly in Protected Secrets (never duplicated in Vault Notes & Packages)
        assertEquals(1, vm.state.value.vault.secrets.size)
        assertEquals(1, vm.state.value.vault.packages.size)
        assertFalse(vm.state.value.vault.packages.any { it.label == "Router Key" })

        // Delete vault items then re-import backup archive while locked (simulating ON_STOP during SAF picker)
        val itemIds = vm.state.value.vault.packages.map { it.packageId } +
            vm.state.value.vault.secrets.map { it.secretId }
        assertEquals(2, itemIds.size)
        itemIds.forEach { id ->
            vm.onDeleteVaultItem(id)
        }
        waitUntil { vm.state.value.vault.packages.isEmpty() && vm.state.value.vault.secrets.isEmpty() }

        vm.onLockVaultNow()
        waitUntil { !vm.state.value.vault.isUnlocked }

        // Wrong passphrase must fail closed and trigger 500ms exponential backoff
        val wrongOk = vm.importVaultBackupArchive(exportedJson!!.toByteArray(Charsets.UTF_8), "wrong-pass")
        assertFalse(wrongOk)
        assertFalse(vm.state.value.vault.isUnlocked)

        // Wait past the 500ms lockout window, then verify correct passphrase unlocks and restores
        Thread.sleep(600)
        val importDone = vm.importVaultBackupArchive(exportedJson.toByteArray(Charsets.UTF_8), pass)
        assertTrue(
            "importVaultBackupArchive failed: error=${vm.state.value.vault.errorMessage}, isUnlocked=${vm.state.value.vault.isUnlocked}",
            importDone,
        )
        waitUntil(10_000L) {
            vm.state.value.vault.isUnlocked &&
                vm.state.value.vault.secrets.any { it.label == "Router Key" } &&
                vm.state.value.vault.packages.any { it.label == "Private Door Code" }
        }
    }

    @Test
    fun `normal chats persist while Vault is unlocked and regenerate plus edit-resend work cleanly`() = runBlocking {
        vm.onUnlockVaultWithPassphrase("chat-persist-pass-123")
        waitUntil { vm.state.value.vault.isUnlocked }

        vm.onChatDraftChanged("Check normal field log status")
        vm.onSendChat()
        waitUntil {
            !vm.state.value.chat.isGenerating &&
                vm.state.value.chat.turns.count { !it.isUser } >= 1
        }

        val activeId = vm.state.value.chat.activeChatId
        waitUntil {
            runBlocking {
                container.db.chatDao().listTurnsForChat(container.profileId, activeId).size >= 2
            }
        }
        val threadSummary = vm.state.value.chat.threads.first { it.chatId == activeId }
        assertEquals("Today", threadSummary.dateBucket)
        assertFalse(threadSummary.isVault)

        // Edit & Resend on assistant turn populates the preceding user prompt
        val assistantTurn = vm.state.value.chat.turns.last { !it.isUser }
        vm.onEditAndResendTurn(assistantTurn.turnId)
        assertEquals("Check normal field log status", vm.state.value.chat.draftText)

        // Regenerate completes via local FTS fallback without hanging
        vm.onRegenerateTurn()
        waitUntil { !vm.state.value.chat.isGenerating }
        assertEquals(1, vm.state.value.chat.turns.count { !it.isUser })
    }

    @Test
    fun `sanitize consent pre-populates PII-redacted draft and chat document attach scopes prompt`() {
        assertTrue(vm.state.value.chat.isDeviceOnly)
        assertTrue(vm.state.value.chat.composerModes.none { it.isCloudCapable })
        assertNotNull(vm.state.value.chat.sendDisabledReason)

        vm.onImportDocument(
            filename = "site_log.txt",
            mime = "text/plain",
            bytes = "Turbine 4 nominal at 62C.".toByteArray(Charsets.UTF_8),
            attachToChatScope = true,
        )
        waitUntil { vm.state.value.chat.scopedContext != null }

        val scoped = vm.state.value.chat.scopedContext
        assertNotNull(scoped)
        assertTrue(scoped!!.label.contains("site_log.txt"))
        assertNull("Scoped local document enables deterministic local send", vm.state.value.chat.sendDisabledReason)

        vm.onClearScopedContext()
        assertNotNull(vm.state.value.chat.sendDisabledReason)

        vm.onToggleDeviceOnly(false)
        waitUntil { !vm.state.value.chat.isDeviceOnly }
        assertNull(vm.state.value.chat.sendDisabledReason)

        // Direct-send SANITIZE_CLOUD auto-redacts PII locally without opening a blocking modal and logs exact sent payload
        vm.onSelectComposerMode("SANITIZE_CLOUD")
        vm.onChatDraftChanged("Contact alice@example.com or 415-555-0199 regarding outage")
        vm.onSendChat()
        waitUntil {
            !vm.state.value.chat.isGenerating &&
                vm.state.value.chat.sentPayloads.isNotEmpty()
        }
        assertFalse(vm.state.value.pendingConsent.isOpen)
        val dispatched = vm.state.value.chat.sentPayloads.first()
        assertEquals("Contact alice@example.com or 415-555-0199 regarding outage", dispatched.userPrompt)
        assertTrue(dispatched.sentToModelText.contains("[EMAIL_1]"))
        assertFalse(dispatched.sentToModelText.contains("alice@example.com"))
        assertFalse(dispatched.sentToModelText.contains("415-555-0199"))
        assertTrue(dispatched.redactionCount >= 2)

        // Explicit SanitizeConsentSheet preview remains available for manual side-by-side inspection
        vm.onChatDraftChanged("Contact bob@example.com or 415-555-0188 regarding relay")
        vm.openSanitizeConsentPreview()
        waitUntil { vm.state.value.pendingConsent.isOpen }

        val consent = vm.state.value.pendingConsent
        assertTrue(consent.isOpen)
        assertFalse(consent.sanitizedDraft.contains("bob@example.com"))
        assertFalse(consent.sanitizedDraft.contains("415-555-0188"))
        assertTrue(consent.redactions.isNotEmpty())
        vm.onCancelSanitizeConsent()
        drainMainAndIo()
    }

    @Test
    fun `awaiting approval and sanitize cancel clear active run key so grounded completion is not dropped`() = runBlocking {
        vm.onToggleDeviceOnly(false)
        waitUntil { !vm.state.value.chat.isDeviceOnly }
        vm.onSelectComposerMode("SANITIZE_CLOUD")

        val chatId = vm.state.value.chat.activeChatId.ifBlank { "22222222-2222-4222-8222-222222222222" }
        vm.onSelectChatThread(chatId)
        val epoch = container.epochStore.epoch.value

        vm.onChatDraftChanged("Explain solar inverter efficiency")
        vm.openSanitizeConsentPreview()
        waitUntil { vm.state.value.pendingConsent.isOpen }

        // Cancel consent first and verify Planning -> Cancel also leaves activeChatRunKey clear
        vm.onCancelSanitizeConsent()
        assertFalse(vm.state.value.pendingConsent.isOpen)
        assertFalse(vm.state.value.chat.isGenerating)

        val cancelledThenGroundedKey = ChatRunKey(
            profileId = container.profileId,
            chatId = chatId,
            turnId = "grounded-after-cancel-turn",
            attemptId = "grounded-after-cancel-attempt",
            policyEpoch = epoch,
        )
        vm.processChatEvent(
            ChatRunEvent.Planning(
                key = ChatRunKey(
                    profileId = container.profileId,
                    chatId = chatId,
                    turnId = "stale-planning-turn",
                    attemptId = "stale-planning-attempt",
                    policyEpoch = epoch,
                )
            )
        )
        vm.onCancelSanitizeConsent()
        vm.processChatEvent(
            ChatRunEvent.Completed(
                key = cancelledThenGroundedKey,
                finalText = "Grounded answer after cancel",
                citations = emptyList(),
                trace = ExecutionTrace(
                    traceId = "trace-after-cancel",
                    attemptId = cancelledThenGroundedKey.attemptId,
                    policyEpoch = epoch,
                    requestedComposerMode = ComposerMode.CLOUD_ONLY,
                    effectiveSdkMode = RequestedSdkMode.ONLY_IN_CLOUD,
                    observedSource = ObservedInferenceSource.IN_CLOUD,
                    routeReason = "grounded-cloud-search",
                    redactionApplied = false,
                    toolCallCount = 1,
                    firstTokenDurationMs = 10L,
                    totalDurationMs = 15L,
                    status = TraceStatus.COMPLETED,
                ),
            )
        )
        waitUntil {
            vm.state.value.chat.turns.any { !it.isUser && it.markdownBody.contains("Grounded answer after cancel") }
        }

        // Now trigger AwaitingApproval and immediately deliver a new-turn grounded completion
        val awaitingKey = ChatRunKey(
            profileId = container.profileId,
            chatId = chatId,
            turnId = "awaiting-approval-turn",
            attemptId = "awaiting-approval-attempt",
            policyEpoch = epoch,
        )
        vm.processChatEvent(ChatRunEvent.Planning(key = awaitingKey))
        vm.processChatEvent(
            ChatRunEvent.AwaitingApproval(
                key = awaitingKey,
                reason = "awaiting-sanitize-approval",
            )
        )
        waitUntil { vm.state.value.pendingConsent.isOpen }

        val groundedAfterApprovalKey = ChatRunKey(
            profileId = container.profileId,
            chatId = chatId,
            turnId = "grounded-after-approval-turn",
            attemptId = "grounded-after-approval-attempt",
            policyEpoch = epoch,
        )
        vm.processChatEvent(
            ChatRunEvent.Completed(
                key = groundedAfterApprovalKey,
                finalText = "Grounded answer after approval",
                citations = emptyList(),
                trace = ExecutionTrace(
                    traceId = "trace-after-approval",
                    attemptId = groundedAfterApprovalKey.attemptId,
                    policyEpoch = epoch,
                    requestedComposerMode = ComposerMode.CLOUD_ONLY,
                    effectiveSdkMode = RequestedSdkMode.ONLY_IN_CLOUD,
                    observedSource = ObservedInferenceSource.IN_CLOUD,
                    routeReason = "grounded-cloud-search",
                    redactionApplied = false,
                    toolCallCount = 1,
                    firstTokenDurationMs = 12L,
                    totalDurationMs = 18L,
                    status = TraceStatus.COMPLETED,
                ),
            )
        )
        waitUntil {
            vm.state.value.chat.turns.any { !it.isUser && it.markdownBody.contains("Grounded answer after approval") }
        }
        vm.onCancelSanitizeConsent()
    }

    @Test
    fun `attaching normal photo while Device Only is ON preserves cloud attachment eligibility once turned OFF`() {
        assertTrue(vm.state.value.chat.isDeviceOnly)
        assertFalse(vm.state.value.vault.isUnlocked)

        val minimalJpeg = byteArrayOf(
            0xFF.toByte(),
            0xD8.toByte(),
            0xFF.toByte(),
            0xE0.toByte(),
        )
        vm.onAttachImage(
            filename = "meter.jpg",
            mime = "image/jpeg",
            bytes = minimalJpeg,
            width = 640,
            height = 480,
        )
        assertEquals("meter.jpg", vm.state.value.pendingImageName)
        assertEquals("NORMAL", vm.state.value.chat.pendingAttachments.single().tierLabel)

        vm.onToggleDeviceOnly(false)
        waitUntil { !vm.state.value.chat.isDeviceOnly }

        // Verify explicit SanitizeConsentSheet sees the attached normal photo
        vm.onSelectComposerMode("SANITIZE_CLOUD")
        vm.onChatDraftChanged("Check this meter reading")
        vm.openSanitizeConsentPreview()
        waitUntil { vm.state.value.pendingConsent.isOpen }

        assertEquals(1, vm.state.value.pendingConsent.attachmentCount)
        assertEquals("meter.jpg (640x480)", vm.state.value.pendingConsent.attachedImageLabel)
        vm.onCancelSanitizeConsent()

        // Also verify direct-send preserves normal photo attachment on the user turn & outbound cloud dispatch
        vm.onSendChat()
        waitUntil {
            !vm.state.value.chat.isGenerating &&
                vm.state.value.chat.sentPayloads.isNotEmpty()
        }
        assertTrue(vm.state.value.chat.turns.any { it.isUser && it.attachedImageLabel == "meter.jpg" })
        drainMainAndIo()
    }

    @Test
    fun `onRegenerateTurn mints fresh cloud grant or clears consumed grant without STALE_OPERATION`() {
        vm.onToggleDeviceOnly(false)
        waitUntil { !vm.state.value.chat.isDeviceOnly }
        vm.onSelectComposerMode("CLOUD_FAST")
        vm.onChatDraftChanged("Explain standard torque spec conversion")
        val tracesBeforeSend = vm.state.value.traces.size
        vm.onSendChat()
        waitUntil {
            !vm.state.value.chat.isGenerating &&
                vm.state.value.traces.size > tracesBeforeSend &&
                vm.state.value.chat.sentPayloads.isNotEmpty()
        }
        assertEquals(
            "Explain standard torque spec conversion",
            vm.state.value.chat.sentPayloads.first().sentToModelText.lines().last(),
        )
        val assistantTurnId = vm.state.value.chat.turns.last { !it.isUser }.turnId

        // Regenerate while still online (passing turnId): must mint a fresh grant rather than replaying consumed grant
        val tracesBeforeRegen = vm.state.value.traces.size
        vm.onRegenerateTurn(assistantTurnId)
        waitUntil {
            !vm.state.value.chat.isGenerating &&
                vm.state.value.traces.size > tracesBeforeRegen
        }
        assertFalse(vm.state.value.chat.statusAnnouncement.contains("STALE_OPERATION"))
        assertNotEquals("policy-denied", vm.state.value.traces.first().routeReason)

        // Toggle Device Only back ON and regenerate: must clear grant/approval and evaluate live strict state
        vm.onToggleDeviceOnly(true)
        waitUntil { vm.state.value.chat.isDeviceOnly }
        val tracesBeforeStrictRegen = vm.state.value.traces.size
        vm.onRegenerateTurn(assistantTurnId)
        waitUntil {
            !vm.state.value.chat.isGenerating &&
                vm.state.value.traces.size > tracesBeforeStrictRegen
        }
        assertFalse(vm.state.value.chat.statusAnnouncement.contains("STALE_OPERATION"))
        assertNotEquals("policy-denied", vm.state.value.traces.first().routeReason)
    }
}
