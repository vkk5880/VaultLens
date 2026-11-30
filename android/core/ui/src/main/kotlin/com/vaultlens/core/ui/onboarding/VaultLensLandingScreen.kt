package com.vaultlens.core.ui.onboarding

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.TrustColors
import com.vaultlens.core.ui.theme.VaultIcons

private data class LandingPlatformSpec(
    val name: String,
    val badge: String,
    val summary: String,
    val accentColor: (TrustColors) -> Color,
    val containerColor: (TrustColors) -> Color,
    val borderColor: (TrustColors) -> Color,
)

private data class LandingFeatureSpec(
    val title: String,
    val tag: String,
    val description: String,
    val icon: ImageVector,
    val accentColor: (TrustColors) -> Color,
    val containerColor: (TrustColors) -> Color,
)

private val CROSS_PLATFORM_ECOSYSTEM = listOf(
    LandingPlatformSpec(
        name = "Android",
        badge = "THIS DEVICE",
        summary = "Jetpack Compose workspace, Gemini Nano 4 AICore, Keystore Biometric Vault & FLAG_SECURE.",
        accentColor = { it.onDeviceTeal },
        containerColor = { it.onDeviceContainer },
        borderColor = { it.onDeviceBorder },
    ),
    LandingPlatformSpec(
        name = "Web App",
        badge = "CHROME & PWA",
        summary = "React + TypeScript workspace, Chrome Nano 4, local DuckDB analytics & Firebase Hosting.",
        accentColor = { it.approvedCloudSky },
        containerColor = { it.approvedCloudContainer },
        borderColor = { it.approvedCloudBorder },
    ),
    LandingPlatformSpec(
        name = "iOS",
        badge = "IPHONE & IPAD",
        summary = "Native SwiftUI workspace, Face ID & Keychain Vault, Hybrid AI & encrypted sync.",
        accentColor = { it.vaultIndigo },
        containerColor = { it.vaultContainer },
        borderColor = { it.vaultBorder },
    ),
    LandingPlatformSpec(
        name = "Extension",
        badge = "BROWSER",
        summary = "Instant web page capture, side-panel AI assistant & one-click clip to Knowledge or Vault.",
        accentColor = { it.deviceOnlyAmber },
        containerColor = { it.deviceOnlyContainer },
        borderColor = { it.deviceOnlyBorder },
    ),
)

private val CORE_FEATURES = listOf(
    LandingFeatureSpec(
        title = "Hybrid AI: Gemini Nano 4 + Cloud",
        tag = "ON-DEVICE & CLOUD",
        description = "Runs privately on-device with Gemini Nano 4 via AICore, or routes to Gemini Cloud with Thinking Mode, Search Grounding, URL Context, and honest per-turn engine attribution.",
        icon = VaultIcons.Chats,
        accentColor = { it.onDeviceTeal },
        containerColor = { it.onDeviceContainer },
    ),
    LandingFeatureSpec(
        title = "Hardware-Sealed Protected Vault",
        tag = "AES-256-GCM",
        description = "Zero-egress encrypted storage wrapped with Android Keystore biometrics, automatic inactivity locking, sensitive clipboard masking, and FLAG_SECURE screen protection.",
        icon = VaultIcons.VaultLocked,
        accentColor = { it.vaultIndigo },
        containerColor = { it.vaultContainer },
    ),
    LandingFeatureSpec(
        title = "Sanitize & Cloud Diff Review",
        tag = "CONSENT GATE",
        description = "Scans prompts for private details locally, prepares a sanitized public question, and shows an exact side-by-side diff before any byte leaves your device.",
        icon = VaultIcons.Shield,
        accentColor = { it.deviceOnlyAmber },
        containerColor = { it.deviceOnlyContainer },
    ),
    LandingFeatureSpec(
        title = "Knowledge Base & <2ms Search",
        tag = "OFFLINE INDEX",
        description = "Import PDF, .docx, .xlsx, .csv, Markdown notes, and high-res camera photos. Search locally in under 2ms with verified source citations.",
        icon = VaultIcons.Knowledge,
        accentColor = { it.approvedCloudSky },
        containerColor = { it.approvedCloudContainer },
    ),
    LandingFeatureSpec(
        title = "Interactive Charts & Artifact Studio",
        tag = "BIGDECIMAL EXACT",
        description = "Explore deterministic Canvas charts with touch scrubbing, exact data tables, and multi-tabbed Artifact Studio workspaces.",
        icon = VaultIcons.Search,
        accentColor = { it.onDeviceTeal },
        containerColor = { it.onDeviceContainer },
    ),
    LandingFeatureSpec(
        title = "Gemini Live Voice & Local Speech",
        tag = "VOICE & TTS",
        description = "Have real-time Gemini Live Voice audio conversations, dictate notes hands-free, or listen to responses with Markdown-aware offline Text-to-Speech.",
        icon = VaultIcons.Eye,
        accentColor = { it.approvedCloudSky },
        containerColor = { it.approvedCloudContainer },
    ),
    LandingFeatureSpec(
        title = "Share Target & Encrypted Sync",
        tag = "ALL 4 PLATFORMS",
        description = "Share text, files, and images from any app straight into VaultLens, export .vaultlens.json backups, or sync end-to-end encrypted across Android, Web, iOS, and Extension.",
        icon = VaultIcons.Check,
        accentColor = { it.vaultIndigo },
        containerColor = { it.vaultContainer },
    ),
)

/**
 * Expressive first-launch landing page showcasing VaultLens's privacy-first hybrid AI
 * capabilities and 4-platform ecosystem before entering the main workspace.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VaultLensLandingScreen(
    onEnterMainApp: () -> Unit,
    reducedMotion: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    var contentVisible by remember { mutableStateOf(reducedMotion) }
    LaunchedEffect(reducedMotion) {
        contentVisible = true
    }

    val pulseTransition = rememberInfiniteTransition(label = "landing_pulse")
    val glowPulse by pulseTransition.animateFloat(
        initialValue = if (reducedMotion) 1f else 0.88f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 2600, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "glow_pulse",
    )

    val scrollState = rememberScrollState()

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(trust.canvasBackground)
            .testTag("vaultlens_landing_screen"),
    ) {
        // Ambient Cipher Glass radial aura behind hero
        Canvas(modifier = Modifier.fillMaxSize()) {
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        trust.onDeviceTeal.copy(alpha = 0.14f * glowPulse),
                        Color.Transparent,
                    ),
                    center = Offset(size.width * 0.22f, size.height * 0.12f),
                    radius = size.maxDimension * 0.48f,
                ),
                radius = size.maxDimension * 0.48f,
                center = Offset(size.width * 0.22f, size.height * 0.12f),
            )
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        trust.vaultIndigo.copy(alpha = 0.14f * glowPulse),
                        Color.Transparent,
                    ),
                    center = Offset(size.width * 0.85f, size.height * 0.24f),
                    radius = size.maxDimension * 0.42f,
                ),
                radius = size.maxDimension * 0.42f,
                center = Offset(size.width * 0.85f, size.height * 0.24f),
            )
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentAlignment = Alignment.TopCenter,
            ) {
                androidx.compose.animation.AnimatedVisibility(
                    visible = contentVisible,
                    enter = if (reducedMotion) {
                        fadeIn(tween(0))
                    } else {
                        fadeIn(tween(450)) + slideInVertically(tween(450)) { it / 18 }
                    },
                ) {
                    Column(
                        modifier = Modifier
                            .widthIn(max = 720.dp)
                            .fillMaxWidth()
                            .verticalScroll(scrollState)
                            .padding(horizontal = 20.dp, vertical = 20.dp),
                        verticalArrangement = Arrangement.spacedBy(22.dp),
                    ) {
                        // Hero Header
                        LandingHeroSection(trust = trust, glowPulse = glowPulse)

                        // Quick Trust Metrics Strip
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            TrustMetricChip(
                                label = "AES-256-GCM",
                                sublabel = "Hardware Vault",
                                accent = trust.vaultIndigo,
                                container = trust.vaultContainer,
                                border = trust.vaultBorder,
                            )
                            TrustMetricChip(
                                label = "< 2 ms",
                                sublabel = "Local Search",
                                accent = trust.onDeviceTeal,
                                container = trust.onDeviceContainer,
                                border = trust.onDeviceBorder,
                            )
                            TrustMetricChip(
                                label = "4 Platforms",
                                sublabel = "Encrypted Sync",
                                accent = trust.approvedCloudSky,
                                container = trust.approvedCloudContainer,
                                border = trust.approvedCloudBorder,
                            )
                        }

                        // Cross-Platform Ecosystem Card (All 4 Platforms)
                        CrossPlatformSection(trust = trust)

                        // Full Feature Showcase
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Text(
                                text = "EVERYTHING BUILT IN",
                                style = MaterialTheme.typography.labelSmall,
                                color = trust.onDeviceTeal,
                                letterSpacing = 1.2.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                text = "Private intelligence without compromises",
                                style = MaterialTheme.typography.headlineSmall,
                                color = trust.primaryInk,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.semantics { heading() },
                            )
                            CORE_FEATURES.forEach { feature ->
                                LandingFeatureCard(feature = feature, trust = trust)
                            }
                        }

                        Spacer(modifier = Modifier.height(8.dp))
                    }
                }
            }

            // Pinned Glass Bottom Action Bar
            Surface(
                color = trust.cipherGlassBar,
                border = BorderStroke(1.dp, trust.outlineSubtle),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Box(
                    modifier = Modifier.fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        modifier = Modifier
                            .widthIn(max = 720.dp)
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp, vertical = 14.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = onEnterMainApp,
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = trust.onDeviceTeal,
                                contentColor = Color(0xFF06201D),
                            ),
                            contentPadding = PaddingValues(horizontal = 28.dp, vertical = 15.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .sizeIn(minHeight = 54.dp)
                                .testTag("landing_enter_app_btn"),
                        ) {
                            Text(
                                text = "Enter VaultLens",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold,
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = "→",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        Text(
                            text = "Shown once on first launch • Device Only & Vault controls stay one tap away",
                            style = MaterialTheme.typography.labelSmall,
                            color = trust.mutedMetadata,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LandingHeroSection(
    trust: TrustColors,
    glowPulse: Float,
) {
    Surface(
        color = trust.surfaceContainerLow,
        shape = RoundedCornerShape(28.dp),
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(22.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Custom Cipher Shield + Lens Emblem
            Box(
                modifier = Modifier.size(88.dp),
                contentAlignment = Alignment.Center,
            ) {
                Canvas(modifier = Modifier.fillMaxSize()) {
                    val cx = size.width / 2f
                    val cy = size.height / 2f
                    val outerRadius = size.minDimension * 0.46f
                    drawCircle(
                        brush = Brush.linearGradient(
                            colors = listOf(trust.onDeviceTeal, trust.vaultIndigo),
                        ),
                        radius = outerRadius * glowPulse,
                        center = Offset(cx, cy),
                        alpha = 0.16f,
                    )
                    drawCircle(
                        brush = Brush.linearGradient(
                            colors = listOf(trust.onDeviceTeal, trust.approvedCloudSky, trust.vaultIndigo),
                        ),
                        radius = outerRadius,
                        center = Offset(cx, cy),
                        style = Stroke(width = 2.5.dp.toPx()),
                    )
                    // Shield silhouette inside emblem
                    val w = size.width * 0.42f
                    val h = size.height * 0.48f
                    val top = cy - h * 0.48f
                    val shield = Path().apply {
                        moveTo(cx, top)
                        lineTo(cx + w * 0.5f, top + h * 0.22f)
                        lineTo(cx + w * 0.5f, top + h * 0.56f)
                        cubicTo(
                            cx + w * 0.5f, top + h * 0.82f,
                            cx + w * 0.2f, top + h * 0.94f,
                            cx, top + h,
                        )
                        cubicTo(
                            cx - w * 0.2f, top + h * 0.94f,
                            cx - w * 0.5f, top + h * 0.82f,
                            cx - w * 0.5f, top + h * 0.56f,
                        )
                        lineTo(cx - w * 0.5f, top + h * 0.22f)
                        close()
                    }
                    drawPath(
                        path = shield,
                        brush = Brush.verticalGradient(
                            colors = listOf(
                                trust.onDeviceTeal.copy(alpha = 0.28f),
                                trust.vaultIndigo.copy(alpha = 0.28f),
                            ),
                        ),
                    )
                    drawPath(
                        path = shield,
                        color = trust.onDeviceTeal,
                        style = Stroke(
                            width = 2.2.dp.toPx(),
                            cap = StrokeCap.Round,
                            join = StrokeJoin.Round,
                        ),
                    )
                    // Lens aperture core
                    drawCircle(
                        color = trust.primaryInk,
                        radius = size.minDimension * 0.085f,
                        center = Offset(cx, cy + size.height * 0.01f),
                        style = Stroke(width = 2.dp.toPx()),
                    )
                }
            }

            // Brand Pill
            Surface(
                color = trust.onDeviceContainer,
                shape = RoundedCornerShape(999.dp),
                border = BorderStroke(1.dp, trust.onDeviceBorder),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(trust.onDeviceTeal),
                    )
                    Text(
                        text = "VAULTLENS • PRIVACY-FIRST HYBRID AI",
                        style = MaterialTheme.typography.labelSmall,
                        color = trust.onDeviceTeal,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.8.sp,
                    )
                }
            }

            Text(
                text = "Your private knowledge,\nreasoned on-device & verified in cloud.",
                style = MaterialTheme.typography.headlineMedium,
                color = trust.primaryInk,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                modifier = Modifier.semantics { heading() },
            )

            Text(
                text = "Ask questions across notes, receipts, PDFs, spreadsheets, and live voice — backed by an AES-256-GCM hardware Vault, Gemini Nano 4, and Sanitize & Cloud review.",
                style = MaterialTheme.typography.bodyMedium,
                color = trust.mutedMetadata,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun TrustMetricChip(
    label: String,
    sublabel: String,
    accent: Color,
    container: Color,
    border: Color,
) {
    Surface(
        color = container,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, border),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.titleSmall,
                color = accent,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = sublabel,
                style = MaterialTheme.typography.labelSmall,
                color = LocalTrustColors.current.primaryInk,
            )
        }
    }
}

@Composable
private fun CrossPlatformSection(trust: TrustColors) {
    Surface(
        color = trust.surfaceContainer,
        shape = RoundedCornerShape(24.dp),
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("landing_cross_platform_section"),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = "CROSS-PLATFORM ECOSYSTEM",
                        style = MaterialTheme.typography.labelSmall,
                        color = trust.approvedCloudSky,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 1.sp,
                    )
                    Text(
                        text = "One encrypted workspace across all 4 platforms",
                        style = MaterialTheme.typography.titleMedium,
                        color = trust.primaryInk,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.semantics { heading() },
                    )
                }
            }

            // 2x2 grid of all 4 platforms
            val rows = CROSS_PLATFORM_ECOSYSTEM.chunked(2)
            rows.forEach { pair ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    pair.forEach { platform ->
                        PlatformCard(
                            platform = platform,
                            trust = trust,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }

            Surface(
                color = trust.surfaceContainerLow,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, trust.outlineSubtle),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = "Opt-in end-to-end encrypted Firestore sync keeps Normal & Vault notes seamlessly aligned across Android, Web, iOS, and Browser Extension — your passphrase never leaves your device.",
                    style = MaterialTheme.typography.bodySmall,
                    color = trust.mutedMetadata,
                    modifier = Modifier.padding(12.dp),
                )
            }
        }
    }
}

@Composable
private fun PlatformCard(
    platform: LandingPlatformSpec,
    trust: TrustColors,
    modifier: Modifier = Modifier,
) {
    val accent = platform.accentColor(trust)
    val container = platform.containerColor(trust)
    val border = platform.borderColor(trust)

    Surface(
        color = trust.responseSurface,
        shape = RoundedCornerShape(18.dp),
        border = BorderStroke(1.dp, border.copy(alpha = 0.55f)),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = platform.name,
                    style = MaterialTheme.typography.titleSmall,
                    color = trust.primaryInk,
                    fontWeight = FontWeight.Bold,
                )
                Surface(
                    color = container,
                    shape = RoundedCornerShape(999.dp),
                ) {
                    Text(
                        text = platform.badge,
                        style = MaterialTheme.typography.labelSmall,
                        fontSize = 10.sp,
                        color = accent,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                    )
                }
            }
            Text(
                text = platform.summary,
                style = MaterialTheme.typography.bodySmall,
                color = trust.mutedMetadata,
            )
        }
    }
}

@Composable
private fun LandingFeatureCard(
    feature: LandingFeatureSpec,
    trust: TrustColors,
) {
    val accent = feature.accentColor(trust)
    val container = feature.containerColor(trust)

    Surface(
        color = trust.responseSurface,
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Surface(
                color = container,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, accent.copy(alpha = 0.35f)),
                modifier = Modifier.size(44.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = feature.icon,
                        contentDescription = null,
                        tint = accent,
                        modifier = Modifier.size(22.dp),
                    )
                }
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = feature.title,
                        style = MaterialTheme.typography.titleSmall,
                        color = trust.primaryInk,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = feature.tag,
                        style = MaterialTheme.typography.labelSmall,
                        fontSize = 10.sp,
                        color = accent,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Text(
                    text = feature.description,
                    style = MaterialTheme.typography.bodySmall,
                    color = trust.mutedMetadata,
                )
            }
        }
    }
}
