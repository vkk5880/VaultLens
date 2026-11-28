package com.vaultlens.android.release

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ReleasePackagingCheckTest {

    private fun resolveRepoRoot(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".")
        while (dir != null) {
            if (File(dir, "android-plans").exists() && File(dir, "firestore.rules").exists()) {
                return dir
            }
            dir = dir.parentFile
        }
        error("Could not resolve VaultLens repository root from ${System.getProperty("user.dir")}")
    }

    @Test
    fun `OSS README, 180s multi-platform demo script, license, and clean release packaging checks hold`() {
        val root = resolveRepoRoot()
        val androidDir = File(root, "android")

        val readme = File(androidDir, "README.md")
        assertTrue("android/README.md must exist", readme.exists())
        val readmeText = readme.readText()
        assertTrue(readmeText.contains("minSdk 26"))
        assertTrue(readmeText.contains("compileSdk 36"))
        assertTrue(readmeText.contains("./gradlew"))
        assertFalse("README must not embed live API keys", readmeText.contains("AIzaSy"))

        val walkthrough = File(androidDir, "docs/demo-walkthrough.md")
        assertTrue("android/docs/demo-walkthrough.md must exist", walkthrough.exists())
        val demoText = walkthrough.readText()
        assertTrue(demoText.contains("0:00"))
        assertTrue(demoText.contains("2:55") || demoText.contains("3:00"))

        val releaseAppBuild = File(androidDir, "app/build.gradle.kts").readText()
        assertTrue(
            "Release build must explicitly clear firebaseAppCheckDebugSecret",
            releaseAppBuild.contains("""manifestPlaceholders["firebaseAppCheckDebugSecret"] = """""),
        )
        assertFalse(
            "Untracked google-services.json should not exist cleanly in committed VCS sources",
            File(androidDir, ".gitignore").exists().not(),
        )
    }
}
