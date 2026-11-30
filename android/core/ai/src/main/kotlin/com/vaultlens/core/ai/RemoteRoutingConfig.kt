package com.vaultlens.core.ai

import com.google.firebase.Firebase
import com.google.firebase.remoteconfig.ConfigUpdate
import com.google.firebase.remoteconfig.ConfigUpdateListener
import com.google.firebase.remoteconfig.FirebaseRemoteConfig
import com.google.firebase.remoteconfig.FirebaseRemoteConfigException
import com.google.firebase.remoteconfig.remoteConfig
import com.google.firebase.remoteconfig.remoteConfigSettings
import com.vaultlens.core.contracts.ContractBudgets
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.OnlineAdapterHandle
import com.vaultlens.core.policy.ScopedEffect
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class CloudModelCatalogEntry(
    val modelId: String,
    val label: String,
    val subtitle: String,
    val family: String,
    val isPrimary: Boolean = false,
)

data class RemoteRoutingConfig(
    val emergencyLocalOnly: Boolean = false,
    val cloudEnabled: Boolean = true,
    val searchGroundingEnabled: Boolean = true,
    val urlContextEnabled: Boolean = true,
    val cloudModelId: String = DEFAULT_CLOUD_MODEL,
    val confidenceThreshold: Int = 70,
    val maxPromptChars: Int = ContractBudgets.CHAT_PROMPT_LIMIT,
    val cloudDefaultModelId: String = cloudModelId,
    val cloudLightweightModelId: String = DEFAULT_CLOUD_LIGHTWEIGHT_MODEL,
    val cloudAdvancedModelId: String = DEFAULT_CLOUD_ADVANCED_MODEL,
) {
    companion object {
        const val DEFAULT_CLOUD_MODEL = "gemini-3-flash-preview"
        const val DEFAULT_CLOUD_DEFAULT_MODEL = "gemini-3-flash-preview"
        const val DEFAULT_CLOUD_LIGHTWEIGHT_MODEL = "gemini-3.1-flash-lite-preview"
        const val DEFAULT_CLOUD_ADVANCED_MODEL = "gemini-3.1-pro-preview"

        const val KEY_EMERGENCY_LOCAL_ONLY = "emergency_local_only"
        const val KEY_CLOUD_ENABLED = "cloud_enabled"
        const val KEY_SEARCH_GROUNDING_ENABLED = "search_enabled"
        const val KEY_GOOGLE_SEARCH_ENABLED = "google_search_enabled"
        const val KEY_URL_CONTEXT_ENABLED = "url_context_enabled"
        const val KEY_CLOUD_MODEL = "cloud_model"
        const val KEY_CLOUD_DEFAULT_MODEL = "cloud_default_model"
        const val KEY_CLOUD_LIGHTWEIGHT_MODEL = "cloud_lightweight_model"
        const val KEY_CLOUD_ADVANCED_MODEL = "cloud_advanced_model"
        const val KEY_CONFIDENCE_THRESHOLD = "confidence_threshold"
        const val KEY_MAX_PROMPT_CHARS = "max_prompt_chars"

        val ALL_CLOUD_MODEL_CATALOG: List<CloudModelCatalogEntry> = listOf(
            CloudModelCatalogEntry(
                modelId = "gemini-3-flash-preview",
                label = "Gemini 3 Flash Preview",
                subtitle = "Fast multimodal & everyday reasoning",
                family = "Gemini 3 Series",
                isPrimary = true,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-3.1-pro-preview",
                label = "Gemini 3.1 Pro Preview",
                subtitle = "Deepest reasoning, coding & synthesis",
                family = "Gemini 3 Series",
                isPrimary = true,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-3.1-flash-lite-preview",
                label = "Gemini 3.1 Flash-Lite Preview",
                subtitle = "Ultra-low latency & high throughput",
                family = "Gemini 3 Series",
                isPrimary = true,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-3.1-flash-tts-preview",
                label = "Gemini 3.1 Flash TTS Preview",
                subtitle = "Speech & audio-capable generation",
                family = "Gemini 3 Series",
                isPrimary = false,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-3.5-flash-lite",
                label = "Gemini 3.5 Flash-Lite",
                subtitle = "Balanced lightweight cloud model",
                family = "Gemini 3 Series",
                isPrimary = false,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-3.8-flash",
                label = "Gemini 3.8 Flash",
                subtitle = "High-speed multimodal synthesis",
                family = "Gemini 3 Series",
                isPrimary = false,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-4-hydrogen",
                label = "Gemini 4 Hydrogen",
                subtitle = "Fast everyday cloud reasoning",
                family = "Gemini 4 Series",
                isPrimary = false,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-4-neon",
                label = "Gemini 4 Neon",
                subtitle = "Balanced multimodal depth",
                family = "Gemini 4 Series",
                isPrimary = false,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-4-carbon",
                label = "Gemini 4 Carbon",
                subtitle = "Advanced analytical reasoning",
                family = "Gemini 4 Series",
                isPrimary = false,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-4-argon",
                label = "Gemini 4 Argon",
                subtitle = "Frontier complex problem solving",
                family = "Gemini 4 Series",
                isPrimary = false,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-2.0-flash-live-preview-04-09",
                label = "Gemini Live Audio Preview",
                subtitle = "Real-time bidirectional voice",
                family = "Gemini Live Audio",
                isPrimary = false,
            ),
            CloudModelCatalogEntry(
                modelId = "gemini-live-2.5-flash-preview",
                label = "Gemini Live 2.5 Flash",
                subtitle = "Low-latency streaming voice session",
                family = "Gemini Live Audio",
                isPrimary = false,
            ),
        )

        val ALLOWED_CLOUD_MODELS: Set<String> =
            ALL_CLOUD_MODEL_CATALOG.mapTo(LinkedHashSet()) { it.modelId }

        private val REAL_SDK_GEMINI_MODELS: Set<String> = setOf(
            "gemini-3-flash-preview",
            "gemini-3.1-pro-preview",
            "gemini-3.1-flash-lite-preview",
            "gemini-3.1-flash-tts-preview",
            "gemini-2.0-flash-live-preview-04-09",
            "gemini-live-2.5-flash-preview",
        )

        fun resolveSdkExecutableModelId(modelId: String): String {
            val normalized = modelId.trim()
            if (normalized in REAL_SDK_GEMINI_MODELS) {
                return normalized
            }
            val lower = normalized.lowercase()
            return if (lower.contains("carbon") || lower.contains("argon") || lower.contains("pro")) {
                DEFAULT_CLOUD_ADVANCED_MODEL
            } else {
                DEFAULT_CLOUD_MODEL
            }
        }

        fun resolveAllowedModel(rawModelId: String?, fallback: String = DEFAULT_CLOUD_MODEL): String {
            val normalized = rawModelId?.trim()
            return if (normalized != null && normalized in ALLOWED_CLOUD_MODELS) {
                normalized
            } else {
                fallback
            }
        }

        fun defaultParameterMap(): Map<String, Any> = mapOf(
            KEY_EMERGENCY_LOCAL_ONLY to false,
            KEY_CLOUD_ENABLED to true,
            KEY_SEARCH_GROUNDING_ENABLED to true,
            KEY_GOOGLE_SEARCH_ENABLED to true,
            KEY_URL_CONTEXT_ENABLED to true,
            KEY_CLOUD_MODEL to DEFAULT_CLOUD_MODEL,
            KEY_CLOUD_DEFAULT_MODEL to DEFAULT_CLOUD_DEFAULT_MODEL,
            KEY_CLOUD_LIGHTWEIGHT_MODEL to DEFAULT_CLOUD_LIGHTWEIGHT_MODEL,
            KEY_CLOUD_ADVANCED_MODEL to DEFAULT_CLOUD_ADVANCED_MODEL,
            KEY_CONFIDENCE_THRESHOLD to 70L,
            KEY_MAX_PROMPT_CHARS to ContractBudgets.CHAT_PROMPT_LIMIT.toLong(),
        )

        fun fromRawSnapshot(
            emergencyLocalOnly: Boolean = false,
            cloudEnabled: Boolean = true,
            searchGroundingEnabled: Boolean = true,
            urlContextEnabled: Boolean = true,
            rawModelId: String? = null,
            rawConfidenceThreshold: Int? = null,
            rawMaxPromptChars: Int? = null,
            rawDefaultModelId: String? = null,
            rawLightweightModelId: String? = null,
            rawAdvancedModelId: String? = null,
        ): RemoteRoutingConfig {
            val candidateModelId = rawModelId?.trim()?.takeIf { it.isNotEmpty() }
                ?: rawDefaultModelId?.trim()?.takeIf { it.isNotEmpty() }
                ?: rawLightweightModelId?.trim()?.takeIf { it.isNotEmpty() }
            val safeModel = resolveAllowedModel(candidateModelId, DEFAULT_CLOUD_MODEL)
            val safeDefaultModel = if (rawDefaultModelId != null) {
                resolveAllowedModel(rawDefaultModelId, DEFAULT_CLOUD_DEFAULT_MODEL)
            } else {
                safeModel
            }
            val safeLightweightModel = resolveAllowedModel(rawLightweightModelId, DEFAULT_CLOUD_LIGHTWEIGHT_MODEL)
            val safeAdvancedModel = resolveAllowedModel(rawAdvancedModelId, DEFAULT_CLOUD_ADVANCED_MODEL)
            val safeConfidence = (rawConfidenceThreshold ?: 70).coerceIn(0, 100)
            val safeMaxPrompt = (rawMaxPromptChars ?: ContractBudgets.CHAT_PROMPT_LIMIT)
                .coerceIn(1, ContractBudgets.CHAT_PROMPT_LIMIT)
            return RemoteRoutingConfig(
                emergencyLocalOnly = emergencyLocalOnly,
                cloudEnabled = cloudEnabled,
                searchGroundingEnabled = searchGroundingEnabled,
                urlContextEnabled = urlContextEnabled,
                cloudModelId = safeModel,
                confidenceThreshold = safeConfidence,
                maxPromptChars = safeMaxPrompt,
                cloudDefaultModelId = safeDefaultModel,
                cloudLightweightModelId = safeLightweightModel,
                cloudAdvancedModelId = safeAdvancedModel,
            )
        }
    }
}

interface RemoteConfigPort {
    suspend fun ensureDefaultsApplied()
    suspend fun fetchAndActivate(): Boolean
    fun readCurrentConfig(): RemoteRoutingConfig
    fun startRealtimeUpdates(
        onUpdate: (RemoteRoutingConfig) -> Unit,
        onError: (Throwable) -> Unit = {},
    ): () -> Unit = {}
}

/**
 * Production Firebase Remote Config adapter.
 * Resolves [Firebase.remoteConfig] lazily so cold startup remains strictly Firebase-inert.
 */
class FirebaseRemoteConfigPort(
    private val minimumFetchIntervalSeconds: Long = DEFAULT_FETCH_INTERVAL_SECONDS,
    private val remoteConfigProvider: () -> FirebaseRemoteConfig = { Firebase.remoteConfig },
) : RemoteConfigPort {

    private val defaultsMutex = Mutex()
    @Volatile
    private var defaultsApplied = false

    override suspend fun ensureDefaultsApplied() {
        if (defaultsApplied) return
        defaultsMutex.withLock {
            if (defaultsApplied) return
            val rc = remoteConfigProvider()
            awaitVoidTask {
                rc.setConfigSettingsAsync(
                    remoteConfigSettings {
                        minimumFetchIntervalInSeconds = minimumFetchIntervalSeconds
                    }
                )
            }
            awaitVoidTask {
                rc.setDefaultsAsync(RemoteRoutingConfig.defaultParameterMap())
            }
            defaultsApplied = true
        }
    }

    override suspend fun fetchAndActivate(): Boolean {
        val rc = remoteConfigProvider()
        return suspendCancellableCoroutine { cont ->
            rc.fetchAndActivate()
                .addOnSuccessListener { updated ->
                    if (cont.isActive) cont.resume(updated)
                }
                .addOnFailureListener { error ->
                    if (cont.isActive) cont.resumeWithException(error)
                }
        }
    }

    override fun readCurrentConfig(): RemoteRoutingConfig {
        val rc = remoteConfigProvider()
        val rawModelId = readRemoteStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_MODEL)
            ?: readRemoteStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_DEFAULT_MODEL)
            ?: readRemoteStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_LIGHTWEIGHT_MODEL)
            ?: readStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_MODEL)
            ?: readStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_DEFAULT_MODEL)
            ?: readStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_LIGHTWEIGHT_MODEL)
        val rawDefaultModel = readStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_DEFAULT_MODEL)
            ?: RemoteRoutingConfig.DEFAULT_CLOUD_DEFAULT_MODEL
        val rawLightweightModel = readStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_LIGHTWEIGHT_MODEL)
            ?: RemoteRoutingConfig.DEFAULT_CLOUD_LIGHTWEIGHT_MODEL
        val rawAdvancedModel = readStringOrNull(rc, RemoteRoutingConfig.KEY_CLOUD_ADVANCED_MODEL)
            ?: RemoteRoutingConfig.DEFAULT_CLOUD_ADVANCED_MODEL
        val searchGroundingEnabled = readRemoteBooleanOrNull(rc, RemoteRoutingConfig.KEY_GOOGLE_SEARCH_ENABLED)
            ?: readRemoteBooleanOrNull(rc, RemoteRoutingConfig.KEY_SEARCH_GROUNDING_ENABLED)
            ?: (readBooleanOrDefault(rc, RemoteRoutingConfig.KEY_GOOGLE_SEARCH_ENABLED, true) &&
                readBooleanOrDefault(rc, RemoteRoutingConfig.KEY_SEARCH_GROUNDING_ENABLED, true))
        return RemoteRoutingConfig.fromRawSnapshot(
            emergencyLocalOnly = readBooleanOrDefault(rc, RemoteRoutingConfig.KEY_EMERGENCY_LOCAL_ONLY, false),
            cloudEnabled = readBooleanOrDefault(rc, RemoteRoutingConfig.KEY_CLOUD_ENABLED, true),
            searchGroundingEnabled = searchGroundingEnabled,
            urlContextEnabled = readBooleanOrDefault(rc, RemoteRoutingConfig.KEY_URL_CONTEXT_ENABLED, true),
            rawModelId = rawModelId,
            rawConfidenceThreshold = readIntOrNull(rc, RemoteRoutingConfig.KEY_CONFIDENCE_THRESHOLD),
            rawMaxPromptChars = readIntOrNull(rc, RemoteRoutingConfig.KEY_MAX_PROMPT_CHARS),
            rawDefaultModelId = rawDefaultModel,
            rawLightweightModelId = rawLightweightModel,
            rawAdvancedModelId = rawAdvancedModel,
        )
    }

    override fun startRealtimeUpdates(
        onUpdate: (RemoteRoutingConfig) -> Unit,
        onError: (Throwable) -> Unit,
    ): () -> Unit {
        val rc = remoteConfigProvider()
        val registration = rc.addOnConfigUpdateListener(
            object : ConfigUpdateListener {
                override fun onUpdate(configUpdate: ConfigUpdate) {
                    rc.activate().addOnCompleteListener { task ->
                        if (task.isSuccessful) {
                            onUpdate(readCurrentConfig())
                        } else {
                            task.exception?.let(onError)
                        }
                    }
                }

                override fun onError(error: FirebaseRemoteConfigException) {
                    onError(error)
                }
            }
        )
        return { registration.remove() }
    }

    private suspend fun awaitVoidTask(block: () -> com.google.android.gms.tasks.Task<Void>) {
        suspendCancellableCoroutine { cont ->
            block()
                .addOnSuccessListener {
                    if (cont.isActive) cont.resume(Unit)
                }
                .addOnFailureListener { error ->
                    if (cont.isActive) cont.resumeWithException(error)
                }
        }
    }

    private fun readBooleanOrDefault(
        rc: FirebaseRemoteConfig,
        key: String,
        fallback: Boolean,
    ): Boolean {
        val value = rc.getValue(key)
        if (value.source == FirebaseRemoteConfig.VALUE_SOURCE_STATIC) {
            return fallback
        }
        return runCatching { value.asBoolean() }.getOrDefault(fallback)
    }

    private fun readIntOrNull(rc: FirebaseRemoteConfig, key: String): Int? {
        val value = rc.getValue(key)
        if (value.source == FirebaseRemoteConfig.VALUE_SOURCE_STATIC) {
            return null
        }
        return runCatching { value.asLong().toInt() }.getOrNull()
    }

    private fun readStringOrNull(rc: FirebaseRemoteConfig, key: String): String? {
        val value = rc.getValue(key)
        if (value.source == FirebaseRemoteConfig.VALUE_SOURCE_STATIC) {
            return null
        }
        return value.asString().trim().takeIf { it.isNotEmpty() }
    }

    private fun readRemoteBooleanOrNull(rc: FirebaseRemoteConfig, key: String): Boolean? {
        val value = rc.getValue(key)
        if (value.source != FirebaseRemoteConfig.VALUE_SOURCE_REMOTE) {
            return null
        }
        return runCatching { value.asBoolean() }.getOrNull()
    }

    private fun readRemoteStringOrNull(rc: FirebaseRemoteConfig, key: String): String? {
        val value = rc.getValue(key)
        if (value.source != FirebaseRemoteConfig.VALUE_SOURCE_REMOTE) {
            return null
        }
        return value.asString().trim().takeIf { it.isNotEmpty() }
    }

    companion object {
        const val DEFAULT_FETCH_INTERVAL_SECONDS = 60L
    }
}

/**
 * Policy-gated Firebase Remote Config manager.
 * All network fetches and real-time listeners run strictly through [NetworkAdmissionBroker]
 * and tear down immediately when strict DeviceOnly posture is entered.
 */
class RemoteRoutingConfigManager(
    private val broker: NetworkAdmissionBroker,
    private val port: RemoteConfigPort = FirebaseRemoteConfigPort(),
) : OnlineAdapterHandle {

    private val _config = MutableStateFlow(RemoteRoutingConfig())
    val config: StateFlow<RemoteRoutingConfig> = _config.asStateFlow()

    private val _lastErrorCode = MutableStateFlow<String?>(null)
    val lastErrorCode: StateFlow<String?> = _lastErrorCode.asStateFlow()

    private val realtimeLock = Any()
    private val realtimeActive = AtomicBoolean(false)
    private var unsubscribeRealtime: (() -> Unit)? = null

    init {
        broker.registerAdapter(this)
    }

    suspend fun refresh(grant: EffectRequest): RemoteRoutingConfig {
        val effect = ScopedEffect.CloudAi(
            modelId = _config.value.cloudModelId,
            payloadJson = REMOTE_CONFIG_FETCH_PAYLOAD,
        )
        val next = broker.executeEffect(grant, effect) {
            port.ensureDefaultsApplied()
            port.fetchAndActivate()
            port.readCurrentConfig()
        }
        _lastErrorCode.value = null
        _config.value = next
        return next
    }

    suspend fun startRealtimeUpdates(grant: EffectRequest) {
        val effect = ScopedEffect.CloudAi(
            modelId = _config.value.cloudModelId,
            payloadJson = REMOTE_CONFIG_REALTIME_PAYLOAD,
        )
        broker.executeEffect(grant, effect) {
            port.ensureDefaultsApplied()
            val previousUnsubscribe = synchronized(realtimeLock) {
                val old = unsubscribeRealtime
                unsubscribeRealtime = null
                realtimeActive.set(true)
                old
            }
            runCatching { previousUnsubscribe?.invoke() }
            val handle = port.startRealtimeUpdates(
                onUpdate = { updated ->
                    if (realtimeActive.get()) {
                        _lastErrorCode.value = null
                        _config.value = updated
                    }
                },
                onError = {
                    if (realtimeActive.get()) {
                        _lastErrorCode.value = "REMOTE_CONFIG_UPDATE_FAILED"
                    }
                },
            )
            val stillActive = currentCoroutineContext().isActive
            val stale = synchronized(realtimeLock) {
                if (realtimeActive.get() && stillActive) {
                    unsubscribeRealtime = handle
                    false
                } else {
                    true
                }
            }
            if (stale) {
                runCatching { handle.invoke() }
            }
        }
    }

    fun loadCachedOrDefault(): RemoteRoutingConfig {
        val cached = runCatching { port.readCurrentConfig() }.getOrNull()
        if (cached != null) {
            _config.value = cached
        }
        return _config.value
    }

    fun stopRealtimeUpdates() {
        val unsubscribe = synchronized(realtimeLock) {
            realtimeActive.set(false)
            val current = unsubscribeRealtime
            unsubscribeRealtime = null
            current
        }
        runCatching { unsubscribe?.invoke() }
    }

    override suspend fun closeAndDrain() {
        stopRealtimeUpdates()
    }

    companion object {
        private const val REMOTE_CONFIG_FETCH_PAYLOAD = """{"op":"remote_config_fetch"}"""
        private const val REMOTE_CONFIG_REALTIME_PAYLOAD = """{"op":"remote_config_realtime"}"""
    }
}
