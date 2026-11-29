package com.vaultlens.core.policy

import com.vaultlens.core.contracts.ContractBudgets
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SafeContentPolicyTest {

    @Test
    fun `blocks javascript, encoded control-char schemes, data, intent, and remote HTML or images`() {
        val payload = """
            Hello [click1](javascript:alert(1))
            and [click2](java%0ascript:alert(1))
            and [click3](java&#x09;script:alert(1))
            and [click4](data:text/html,<script>alert(1)</script>)
            and [click5](intent://scan/#Intent;end)
            <script>evil()</script>
            <img src="https://tracker.example/pixel.png" onerror="steal()" />
            ![remote chart](https://evil.example/a.png)
            [citation](vaultlens-source:note-123#r1)
        """.trimIndent()

        val result = SafeContentPolicy.sanitizeMarkdown(payload, StrictState.STRICT_READY)
        assertFalse(result.safeMarkdown.contains("<script", ignoreCase = true))
        assertFalse(result.safeMarkdown.contains("<img", ignoreCase = true))
        assertFalse(result.safeMarkdown.contains("javascript:", ignoreCase = true))
        assertFalse(result.safeMarkdown.contains("tracker.example"))
        assertTrue(result.safeMarkdown.contains("[Image blocked: remote chart]"))
        assertTrue(result.blockedElementsCount >= 7)

        val internalLink = result.links.last()
        assertTrue(internalLink.isInternalSource)
        assertTrue(internalLink.isClickable)
        assertEquals("vaultlens-source:note-123#r1", internalLink.resolvedHref)

        for (link in result.links.dropLast(1)) {
            assertFalse(link.isClickable)
            assertNull(link.resolvedHref)
        }
    }

    @Test
    fun `external https links remain inert in DeviceOnly and require host confirmation online`() {
        val md = "See [docs](https://example.org/guide)"
        val strictRes = SafeContentPolicy.sanitizeMarkdown(md, StrictState.STRICT_READY, hostConfirmed = true)
        assertFalse(strictRes.links.single().isClickable)
        assertEquals("DEVICE_ONLY_INERT", strictRes.links.single().blockedReason)

        val unconfirmedOnline = SafeContentPolicy.sanitizeMarkdown(md, StrictState.ONLINE_ALLOWED, hostConfirmed = false)
        assertFalse(unconfirmedOnline.links.single().isClickable)
        assertEquals("HOST_CONFIRMATION_REQUIRED", unconfirmedOnline.links.single().blockedReason)

        val confirmedOnline = SafeContentPolicy.sanitizeMarkdown(md, StrictState.ONLINE_ALLOWED, hostConfirmed = true)
        assertTrue(confirmedOnline.links.single().isClickable)
        assertEquals("https://example.org/guide", confirmedOnline.links.single().resolvedHref)
    }

    @Test
    fun `clipboard and export enforce VAULT, SECRET, and StrictState boundaries`() {
        val approvedNormal = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)
        val vaultCipherOnly = RecordPolicy(StorageTier.VAULT, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L)

        val strictScope = PolicyScope(StrictState.STRICT_READY, true, false, true, true, true, true, true)
        assertFalse(SafeContentPolicy.evaluateClipboardCopy(approvedNormal, isSecret = false, strictScope, false).allowed)
        assertFalse(SafeContentPolicy.evaluateExport(approvedNormal, isSecret = false, strictScope))

        val onlineScope = strictScope.copy(strict = StrictState.ONLINE_ALLOWED)
        val normalCopy = SafeContentPolicy.evaluateClipboardCopy(approvedNormal, isSecret = false, onlineScope, false)
        assertTrue(normalCopy.allowed)
        assertTrue(normalCopy.osClipboardRetentionWarning)

        // VAULT / SECRET clipboard denied without explicit reveal confirmation
        val unconfirmedSecretCopy = SafeContentPolicy.evaluateClipboardCopy(vaultCipherOnly, isSecret = true, onlineScope, false)
        assertFalse(unconfirmedSecretCopy.allowed)

        val confirmedSecretCopy = SafeContentPolicy.evaluateClipboardCopy(vaultCipherOnly, isSecret = true, onlineScope, true)
        assertTrue(confirmedSecretCopy.allowed)
        assertTrue(confirmedSecretCopy.osClipboardRetentionWarning)
        assertNotNull(confirmedSecretCopy.userMessage)

        val vaultNever = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L)
        val neverVaultCopy = SafeContentPolicy.evaluateClipboardCopy(vaultNever, isSecret = false, onlineScope, true)
        assertFalse(neverVaultCopy.allowed)
        assertEquals("POLICY_DENIED", neverVaultCopy.deniedReason)
    }

    @Test
    fun `SafeContentPolicy preserves percent-encoding and balanced parentheses on valid https links`() {
        val md = "See [wiki](https://en.wikipedia.org/wiki/Foo_(bar)) and [search](https://example.org/q?x=a%26b%3Dc&s=%22hi%22)"
        val res = SafeContentPolicy.sanitizeMarkdown(md, StrictState.ONLINE_ALLOWED, hostConfirmed = true)
        assertEquals(2, res.links.size)
        assertEquals("https://en.wikipedia.org/wiki/Foo_(bar)", res.links[0].resolvedHref)
        assertTrue(res.links[0].isClickable)
        assertEquals("https://example.org/q?x=a%26b%3Dc&s=%22hi%22", res.links[1].resolvedHref)
        assertTrue(res.links[1].isClickable)
    }

    @Test
    fun `SafeContentPolicy blocks tab entities, astral truncation spoofs, and hostless https URLs`() {
        val obfuscated = SafeContentPolicy.sanitizeMarkdown(
            "[x](java&tab;script:alert(1)) [y](java&#x1003a;script:alert(1)) [z](https:example.com) [w](https:///path)",
            StrictState.ONLINE_ALLOWED,
            hostConfirmed = true,
        )
        assertEquals(4, obfuscated.links.size)
        obfuscated.links.forEach { link ->
            assertFalse(link.isClickable)
            assertNull(link.resolvedHref)
            assertNotNull(SafeContentPolicy.explainBlockedReason(link.blockedReason))
        }
    }

    @Test
    fun `PublicQuestionGuard allows everyday punctuation, code, math, dates, and newlines while catching PII with diagnostics`() {
        val everyday = """
            Compare 2026-11-29 vs 2025-2026 tax brackets:
            1) Formula: ∑(i=1..8) i² ≈ 204, √16 = 4, π ≈ 3.14
            2) Sequence: 1 2 3 4 5 6 7 8 and steps (1) (2) (3) (4) (5) (6) (7) (8)
            3) Code: `Authorization: Bearer <token>` with `api_key=<YOUR_KEY>` and `password=""`
            4) Reference: https://developer.android.com/guide (compare http:// vs https://)
        """.trimIndent()
        assertTrue(PublicQuestionGuard.isPublicQuestionValid(everyday))
        assertNull(PublicQuestionGuard.explainViolation(everyday))

        val longChatPrompt = "Explain Kotlin coroutines.\n".repeat(120) // ~2880 bytes > 2048, <= 4000
        assertFalse(PublicQuestionGuard.isPublicQuestionValid(longChatPrompt))
        assertTrue(PublicQuestionGuard.isPublicQuestionValid(longChatPrompt, maxUtf8Bytes = ContractBudgets.CHAT_PROMPT_LIMIT))

        assertNotNull(PublicQuestionGuard.explainViolation("Email alice@example.com"))
        assertNotNull(PublicQuestionGuard.explainViolation("Call (555) 123-4567"))
        assertNotNull(PublicQuestionGuard.explainViolation("SSN 123-45-6789"))
        assertNotNull(PublicQuestionGuard.explainViolation("Account 12345678"))
        assertNotNull(PublicQuestionGuard.explainViolation("sk-proj-abcdefghijklmnop1234"))
        assertNotNull(PublicQuestionGuard.explainViolation("http://localhost:8080/admin"))
        assertNotNull(PublicQuestionGuard.explainViolation("https://192.168.1.25/secret"))
        assertNotNull(PublicQuestionGuard.explainViolation("http://example.com/login"))
        assertNotNull(PublicQuestionGuard.explainViolation("http://169.254.169.254/latest/meta-data/"))
        assertNotNull(PublicQuestionGuard.explainViolation("https://0.0.0.0:8443/admin"))
        assertNotNull(PublicQuestionGuard.explainViolation("https://[::ffff:127.0.0.1]/admin"))
        assertNotNull(PublicQuestionGuard.explainViolation("https://localhost./admin"))
        assertNotNull(PublicQuestionGuard.explainViolation("ws://socket.example/stream"))
        assertNotNull(PublicQuestionGuard.explainViolation("ftp://files.example/export"))
        assertTrue(PublicQuestionGuard.isPublicQuestionValid("Revenue grew from 10 000 000 to 100.000.000 last year"))
        assertTrue(PublicQuestionGuard.isPublicQuestionValid("Use `token=null`, `api_key=undefined`, `secret=false`"))
        assertNotNull(PublicQuestionGuard.explainViolation("Check Acme\n  Corp quarterly numbers", listOf("Acme Corp")))
        assertFalse(
            PublicQuestionGuard.isPublicQuestionValid(
                "See https://developer.android.com/guide",
                allowPublicHttpsUrls = false,
            )
        )
        val omissionMsg = PublicQuestionGuard.explainViolation("What about ＡｃｍｅＣｏｒｐ?", listOf("AcmeCorp"))
        assertNotNull(omissionMsg)
        assertFalse(omissionMsg!!.contains("AcmeCorp", ignoreCase = true))

        // Natural trailing question mark after a clean public URL is allowed; actual query/fragment chars stay blocked
        assertTrue(PublicQuestionGuard.isPublicQuestionValid("Can you summarize https://developer.android.com/guide?"))
        assertTrue(PublicQuestionGuard.isPublicQuestionValid("Did you check https://developer.android.com/guide? Let me know."))
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("See https://example.com/a?x=1"))
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("See https://example.com/a#sec"))
    }

    @Test
    fun `evaluateUrl rejects userinfo and invalid internal source hrefs while evaluateClipboardCopy gives accurate guidance`() {
        val userInfoLink = SafeContentPolicy.evaluateUrl(
            "https://user@evil.example/path",
            StrictState.ONLINE_ALLOWED,
            hostConfirmed = true,
        )
        assertFalse(userInfoLink.isClickable)
        assertNull(userInfoLink.resolvedHref)

        val badInternal = SafeContentPolicy.evaluateUrl(
            "vaultlens-source:../../etc/passwd",
            StrictState.ONLINE_ALLOWED,
            hostConfirmed = true,
        )
        assertFalse(badInternal.isClickable)
        assertFalse(badInternal.isInternalSource)
        assertNull(badInternal.resolvedHref)

        val goodInternal = SafeContentPolicy.evaluateUrl(
            "vaultlens-source:doc_123.v1:chunk#0",
            StrictState.STRICT_READY,
            hostConfirmed = false,
        )
        assertTrue(goodInternal.isInternalSource)
        assertTrue(goodInternal.isClickable)

        val strictScope = PolicyScope(StrictState.STRICT_READY, true, false, true, true, true, true, true)
        val approvedNormal = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)
        val cipherNormal = RecordPolicy(StorageTier.NORMAL, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L)
        val neverNormal = RecordPolicy(StorageTier.NORMAL, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L)

        assertEquals(
            "Turn off Device Only Shield to allow copying to the system clipboard.",
            SafeContentPolicy.evaluateClipboardCopy(approvedNormal, isSecret = false, strictScope, false).userMessage,
        )
        assertEquals(
            "This item's privacy policy does not allow copying to the clipboard.",
            SafeContentPolicy.evaluateClipboardCopy(cipherNormal, isSecret = false, strictScope, false).userMessage,
        )
        assertEquals(
            "This item's privacy policy does not allow copying to the clipboard.",
            SafeContentPolicy.evaluateClipboardCopy(neverNormal, isSecret = false, strictScope, false).userMessage,
        )
    }
}
