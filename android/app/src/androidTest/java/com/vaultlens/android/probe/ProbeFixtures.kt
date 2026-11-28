@file:OptIn(PublicPreviewAPI::class)

package com.vaultlens.android.probe

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.Schema
import com.vaultlens.core.contracts.ObservedInferenceSource

/**
 * Immutable synthetic public test fixtures strictly for isolated androidTest capability probes.
 * Contains zero real user data, private files, or secrets.
 */
object ProbeFixtures {
    const val SYNTHETIC_CLOUD_MODEL = "gemini-3-flash-preview"
    const val SYNTHETIC_TEXT_PROMPT = "Summarize in one sentence: The public lighthouse operates from 09:00 to 17:00 daily."
    const val SYNTHETIC_JSON_PROMPT = "Classify category as PUBLIC_INFO and summarize in <= 12 words: Harbor ferry departs hourly."

    val ALL_INFERENCE_MODES: List<InferenceMode> = listOf(
        InferenceMode.ONLY_ON_DEVICE,
        InferenceMode.ONLY_IN_CLOUD,
        InferenceMode.PREFER_ON_DEVICE,
        InferenceMode.PREFER_IN_CLOUD,
    )

    fun structuredProbeSchema(): Schema = Schema.obj(
        properties = mapOf(
            "category" to Schema.enumeration(
                values = listOf("PUBLIC_INFO", "OTHER"),
                description = "Synthetic classification label",
            ),
            "summary" to Schema.string(description = "Brief public summary"),
        ),
        optionalProperties = emptyList(),
        description = "Synthetic hybrid capability probe response",
    )

    fun createSyntheticReceiptBitmap(): Bitmap {
        val bitmap = Bitmap.createBitmap(320, 160, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        val paint = Paint().apply {
            color = Color.BLACK
            textSize = 24f
            isAntiAlias = true
        }
        canvas.drawText("SYNTHETIC TEST CAFE", 20f, 50f, paint)
        canvas.drawText("TOTAL USD 12.50", 20f, 100f, paint)
        return bitmap
    }

    fun mapObservedSource(source: InferenceSource?): ObservedInferenceSource =
        when (source) {
            InferenceSource.ON_DEVICE -> ObservedInferenceSource.ON_DEVICE
            InferenceSource.IN_CLOUD -> ObservedInferenceSource.IN_CLOUD
            else -> ObservedInferenceSource.UNKNOWN
        }
}
