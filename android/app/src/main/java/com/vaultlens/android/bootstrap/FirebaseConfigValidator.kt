package com.vaultlens.android.bootstrap

enum class FirebaseEnv(val envName: String) {
    DEV("dev"),
    STAGING("staging"),
    PROD("prod"),
}

data class FirebasePairingConfig(
    val environment: FirebaseEnv,
    val projectId: String,
    val applicationId: String,
    val apiKey: String,
    val expectedProjectByEnv: Map<FirebaseEnv, String> = emptyMap(),
) {
    override fun toString(): String =
        "FirebasePairingConfig(environment=$environment, projectId=$projectId, applicationId=[REDACTED], apiKey=[REDACTED])"
}

enum class ConfigDiagnosticCode {
    MISSING_PROJECT_ID,
    MISSING_APPLICATION_ID,
    MISSING_API_KEY,
    ENV_PROJECT_MISMATCH,
    NON_ISOLATED_DEV_PROJECT,
}

sealed class ConfigValidationResult {
    data object Valid : ConfigValidationResult()
    data class Invalid(val code: ConfigDiagnosticCode) : ConfigValidationResult()
}

object FirebaseConfigValidator {
    fun validate(config: FirebasePairingConfig): ConfigValidationResult {
        val projectId = config.projectId.trim()
        val applicationId = config.applicationId.trim()
        val apiKey = config.apiKey.trim()

        if (projectId.isBlank() || isUnreplacedPlaceholder(projectId)) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.MISSING_PROJECT_ID)
        }
        if (applicationId.isBlank() || isUnreplacedPlaceholder(applicationId)) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.MISSING_APPLICATION_ID)
        }
        if (apiKey.isBlank() || isUnreplacedPlaceholder(apiKey)) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.MISSING_API_KEY)
        }

        val expectedForEnv = config.expectedProjectByEnv[config.environment]?.trim()
        if (!expectedForEnv.isNullOrBlank() && expectedForEnv != projectId) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.ENV_PROJECT_MISMATCH)
        }

        val conflictingEnvEntry = config.expectedProjectByEnv.entries.any { (env, id) ->
            val trimmedId = id.trim()
            env != config.environment && trimmedId.isNotBlank() && trimmedId == projectId
        }
        if (conflictingEnvEntry) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.NON_ISOLATED_DEV_PROJECT)
        }

        return ConfigValidationResult.Valid
    }

    private fun isUnreplacedPlaceholder(value: String): Boolean {
        val upper = value.uppercase()
        return upper.startsWith("REPLACE_WITH_") ||
            upper.startsWith("YOUR_") ||
            (value.startsWith("<") && value.endsWith(">"))
    }
}
