pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "VaultLensAndroid"

include(":app")
include(":core:contracts")
include(":core:crypto")
include(":core:storage")
include(":core:policy")
include(":core:ai")
include(":core:tools")
include(":core:sync")
include(":core:ui")
