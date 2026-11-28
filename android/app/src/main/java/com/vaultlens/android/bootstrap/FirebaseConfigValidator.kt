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
        if (config.projectId.isBlank()) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.MISSING_PROJECT_ID)
        }
        if (config.applicationId.isBlank()) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.MISSING_APPLICATION_ID)
        }
        if (config.apiKey.isBlank()) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.MISSING_API_KEY)
        }

        val expectedForEnv = config.expectedProjectByEnv[config.environment]
        if (!expectedForEnv.isNullOrBlank() && expectedForEnv != config.projectId) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.ENV_PROJECT_MISMATCH)
        }

        val conflictingEnvEntry = config.expectedProjectByEnv.entries.any { (env, id) ->
            env != config.environment && id.isNotBlank() && id == config.projectId
        }
        if (conflictingEnvEntry) {
            return ConfigValidationResult.Invalid(ConfigDiagnosticCode.NON_ISOLATED_DEV_PROJECT)
        }

        return ConfigValidationResult.Valid
    }
}
