package com.vaultlens.android

import android.os.Looper
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import com.vaultlens.android.bootstrap.FirebaseBackendPort
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.android.runtime.VaultLensAppContainer
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.SyncPolicy
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

        // Delete vault items then re-import backup archive
        val itemIds = vm.state.value.vault.packages.map { it.packageId }
        assertTrue(itemIds.size >= 2)
        itemIds.forEach { id ->
            vm.onDeleteVaultItem(id)
        }
        waitUntil { vm.state.value.vault.packages.isEmpty() }

        vm.onImportVaultBackupArchive(exportedJson!!.toByteArray(Charsets.UTF_8), pass)
        waitUntil {
            vm.state.value.vault.secrets.any { it.label == "Router Key" } &&
                vm.state.value.vault.packages.any { it.label == "Private Door Code" }
        }
    }

    @Test
    fun `sanitize consent pre-populates PII-redacted draft and chat document attach scopes prompt`() {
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

        vm.onClearScopedContext()
        vm.onToggleDeviceOnly(false)
        waitUntil { !vm.state.value.chat.isDeviceOnly }
        vm.onSelectComposerMode("SANITIZE_CLOUD")
        vm.onChatDraftChanged("Contact alice@example.com or 415-555-0199 regarding outage")
        vm.onSendChat()
        waitUntil { vm.state.value.pendingConsent.isOpen }

        val consent = vm.state.value.pendingConsent
        assertTrue(consent.isOpen)
        assertFalse(consent.sanitizedDraft.contains("alice@example.com"))
        assertFalse(consent.sanitizedDraft.contains("415-555-0199"))
        assertTrue(consent.redactions.isNotEmpty())
        vm.onCancelSanitizeConsent()
        drainMainAndIo()
    }
}
