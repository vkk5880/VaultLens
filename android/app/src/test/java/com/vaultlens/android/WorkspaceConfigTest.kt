package com.vaultlens.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class WorkspaceConfigTest {

    private fun androidRoot(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".")
        return if (cwd.name == "app") cwd.parentFile else cwd
    }

    @Test
    fun `version catalog has zero dynamic or snapshot versions`() {
        val toml = File(androidRoot(), "gradle/libs.versions.toml")
        assertTrue("libs.versions.toml must exist", toml.exists())
        val content = toml.readText()

        val versionLines = content.lines().filter { it.contains("=") && it.contains("\"") }
        assertTrue("libs.versions.toml must contain pinned version entries", versionLines.isNotEmpty())

        for (line in versionLines) {
            assertFalse("Dynamic '+' version forbidden: $line", line.contains("+"))
            assertFalse("SNAPSHOT version forbidden: $line", line.contains("SNAPSHOT", ignoreCase = true))
        }
    }

    @Test
    fun `all android modules enforce minSdk at least 26 and compileSdk 36`() {
        val root = androidRoot()
        val androidModuleBuilds = listOf(
            "app/build.gradle.kts",
            "core/crypto/build.gradle.kts",
            "core/storage/build.gradle.kts",
            "core/policy/build.gradle.kts",
            "core/ai/build.gradle.kts",
            "core/tools/build.gradle.kts",
            "core/sync/build.gradle.kts",
            "core/ui/build.gradle.kts"
        )
        val minSdkRegex = Regex("""minSdk\s*=\s*(\d+)""")
        val compileSdkRegex = Regex("""compileSdk\s*=\s*(\d+)""")

        for (relPath in androidModuleBuilds) {
            val file = File(root, relPath)
            assertTrue("Missing module build file: $relPath", file.exists())
            val text = file.readText()

            val minSdk = minSdkRegex.find(text)?.groupValues?.get(1)?.toIntOrNull()
            assertTrue("$relPath must set minSdk >= 26, got $minSdk", minSdk != null && minSdk >= 26)

            val compileSdk = compileSdkRegex.find(text)?.groupValues?.get(1)?.toIntOrNull()
            assertTrue("$relPath must set compileSdk == 36, got $compileSdk", compileSdk == 36)
        }
    }

    @Test
    fun `strict module isolation rules hold for contracts and ui`() {
        val root = androidRoot()

        val contractsBuild = File(root, "core/contracts/build.gradle.kts").readText()
        assertFalse(":core:contracts must not apply com.android plugin", contractsBuild.contains("android.library"))
        assertFalse(":core:contracts must not depend on Firebase", contractsBuild.contains("firebase"))

        val uiBuild = File(root, "core/ui/build.gradle.kts").readText()
        assertFalse(":core:ui must not depend on :core:storage", uiBuild.contains(":core:storage"))
        assertFalse(":core:ui must not depend on :core:crypto", uiBuild.contains(":core:crypto"))
        assertFalse(":core:ui must not depend on :core:sync", uiBuild.contains(":core:sync"))
        assertFalse(":core:ui must not depend on Firebase", uiBuild.contains("firebase"))
    }
}
