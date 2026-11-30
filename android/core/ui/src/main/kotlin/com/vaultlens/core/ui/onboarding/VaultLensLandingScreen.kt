package com.vaultlens.core.ui.onboarding

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.ArrowForward
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Extension
import androidx.compose.material.icons.outlined.FactCheck
import androidx.compose.material.icons.outlined.Fingerprint
import androidx.compose.material.icons.outlined.GraphicEq
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Label
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Memory
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.ReceiptLong
import androidx.compose.material.icons.outlined.RecordVoiceOver
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.outlined.SyncLock
import androidx.compose.material.icons.outlined.TableChart
import androidx.compose.material.icons.outlined.TabletMac
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val Background = Color(0xFF08111F)
private val SurfaceColor = Color(0xFF142438)
private val CardColor = Color(0xFF17283A)
private val BorderColor = Color(0xFF293D50)

private val Teal = Color(0xFF2DD4BF)
private val Mint = Color(0xFF5EEAD4)
private val Purple = Color(0xFF818CF8)
private val Gold = Color(0xFFFBBF24)
private val Blue = Color(0xFF38BDF8)

private val PrimaryText = Color(0xFFF8FAFC)
private val SecondaryText = Color(0xFFA5B4C8)

@Composable
fun VaultLensLandingScreen(
    onEnter: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Scaffold(
        modifier = modifier.testTag("vaultlens_landing_screen"),
        containerColor = Background,
        bottomBar = {
            LandingBottomBar(onEnter)
        },
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Background)
                .padding(padding),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp)
                    .padding(top = 16.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                LandingHeader()
                HeroSection()
                HighlightsSection()
                HybridAISection()
                RAGEngineSection()
                RAGWorkflowSection()
                FeatureGrid()
                PrivacySection()
                EcosystemSection()
            }
        }
    }
}

@Composable
private fun LandingHeader() {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(42.dp)
                .background(
                    Teal.copy(alpha = 0.12f),
                    RoundedCornerShape(14.dp),
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                Icons.Outlined.Shield,
                contentDescription = null,
                tint = Mint,
                modifier = Modifier.size(26.dp),
            )
        }

        Spacer(Modifier.width(10.dp))

        Text(
            text = "VaultLens",
            color = PrimaryText,
            fontSize = 23.sp,
            fontWeight = FontWeight.Bold,
        )

        Spacer(Modifier.weight(1f))

        Text(
            text = "PRIVACY FIRST",
            color = Teal,
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 1.2.sp,
            modifier = Modifier
                .background(
                    Teal.copy(alpha = 0.09f),
                    RoundedCornerShape(50),
                )
                .padding(
                    horizontal = 12.dp,
                    vertical = 8.dp,
                ),
        )
    }
}

@Composable
private fun HeroSection() {
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        ShieldIllustration()

        Spacer(Modifier.height(12.dp))

        Text(
            "Your knowledge.",
            color = PrimaryText,
            fontSize = 34.sp,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
        )

        Text(
            "Your intelligence.",
            color = Mint,
            fontSize = 34.sp,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
        )

        Text(
            "Your control.",
            color = PrimaryText,
            fontSize = 34.sp,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
        )

        Spacer(Modifier.height(14.dp))

        Text(
            text = "A private AI workspace powered by " +
                "on-device intelligence and cloud AI — " +
                "on your terms.",
            color = SecondaryText,
            fontSize = 14.sp,
            lineHeight = 22.sp,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 12.dp),
        )
    }
}

@Composable
private fun ShieldIllustration() {
    val transition = rememberInfiniteTransition(
        label = "shield-glow",
    )

    val glow by transition.animateFloat(
        initialValue = 0.18f,
        targetValue = 0.38f,
        animationSpec = infiniteRepeatable(
            animation = tween(
                durationMillis = 2400,
                easing = FastOutSlowInEasing,
            ),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "glow-alpha",
    )

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(225.dp),
    ) {
        Canvas(
            modifier = Modifier.fillMaxSize(),
        ) {
            val cx = size.width / 2
            val cy = size.height / 2
            val unit = minOf(size.width, size.height)
            val center = Offset(cx, cy)

            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        Teal.copy(alpha = glow),
                        Background.copy(alpha = 0f),
                    ),
                    center = center,
                    radius = unit * 0.55f,
                ),
                radius = unit * 0.55f,
                center = center,
            )

            for (radius in listOf(0.24f, 0.34f, 0.44f)) {
                drawCircle(
                    color = Teal.copy(alpha = 0.24f),
                    center = center,
                    radius = unit * radius,
                    style = Stroke(
                        width = 1.dp.toPx(),
                        pathEffect = PathEffect.dashPathEffect(
                            floatArrayOf(4f, 8f),
                        ),
                    ),
                )
            }

            val shield = Path().apply {
                moveTo(cx, cy - unit * 0.30f)
                lineTo(
                    cx + unit * 0.22f,
                    cy - unit * 0.19f,
                )
                lineTo(
                    cx + unit * 0.19f,
                    cy + unit * 0.07f,
                )
                quadraticBezierTo(
                    cx + unit * 0.15f,
                    cy + unit * 0.23f,
                    cx,
                    cy + unit * 0.32f,
                )
                quadraticBezierTo(
                    cx - unit * 0.15f,
                    cy + unit * 0.23f,
                    cx - unit * 0.19f,
                    cy + unit * 0.07f,
                )
                lineTo(
                    cx - unit * 0.22f,
                    cy - unit * 0.19f,
                )
                close()
            }

            drawPath(
                path = shield,
                brush = Brush.linearGradient(
                    listOf(
                        Color(0xFF15463F),
                        Color(0xFF24294C),
                    ),
                ),
            )

            drawPath(
                path = shield,
                brush = Brush.linearGradient(
                    listOf(Mint, Purple),
                ),
                style = Stroke(width = 2.5.dp.toPx()),
            )

            val points = listOf(
                Offset(size.width * 0.12f, cy - unit * 0.24f),
                Offset(size.width * 0.88f, cy - unit * 0.24f),
                Offset(size.width * 0.12f, cy + unit * 0.24f),
                Offset(size.width * 0.88f, cy + unit * 0.24f),
            )

            points.forEachIndexed { index, point ->
                val left = index % 2 == 0
                val upper = index < 2

                val start = Offset(
                    cx + unit * if (left) -0.22f else 0.22f,
                    cy + unit * if (upper) -0.09f else 0.10f,
                )

                val elbow = Offset(point.x, start.y)

                drawLine(
                    Teal.copy(alpha = 0.45f),
                    start,
                    elbow,
                    strokeWidth = 1.dp.toPx(),
                )

                drawLine(
                    Teal.copy(alpha = 0.45f),
                    elbow,
                    point,
                    strokeWidth = 1.dp.toPx(),
                )

                drawCircle(
                    color = Teal,
                    radius = 3.5.dp.toPx(),
                    center = point,
                )
            }
        }

        Icon(
            imageVector = Icons.Outlined.Lock,
            contentDescription = null,
            tint = Mint,
            modifier = Modifier
                .align(Alignment.Center)
                .size(48.dp),
        )

        HeroLabel(
            "DEVICE AI",
            Modifier.align(Alignment.TopStart)
                .padding(top = 22.dp),
            Mint,
        )

        HeroLabel(
            "CLOUD AI",
            Modifier.align(Alignment.TopEnd)
                .padding(top = 22.dp),
            Purple,
        )

        HeroLabel(
            "KNOWLEDGE",
            Modifier.align(Alignment.BottomStart)
                .padding(bottom = 20.dp),
            Mint,
        )

        HeroLabel(
            "ANALYTICS",
            Modifier.align(Alignment.BottomEnd)
                .padding(bottom = 20.dp),
            Blue,
        )
    }
}

@Composable
private fun HeroLabel(
    text: String,
    modifier: Modifier,
    color: Color,
) {
    Text(
        text = text,
        color = color,
        fontSize = 9.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 0.8.sp,
        modifier = modifier,
    )
}

@Composable
private fun HighlightsSection() {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        HighlightCard(
            "Private RAG",
            "Knowledge Engine",
            Mint,
            Modifier.weight(1f),
        )

        HighlightCard(
            "AES-256",
            "Protected Vault",
            Purple,
            Modifier.weight(1f),
        )

        HighlightCard(
            "Hybrid AI",
            "Device + Cloud",
            Blue,
            Modifier.weight(1f),
        )
    }
}

@Composable
private fun HighlightCard(
    title: String,
    subtitle: String,
    color: Color,
    modifier: Modifier,
) {
    Column(
        modifier = modifier
            .background(
                color.copy(alpha = 0.08f),
                RoundedCornerShape(16.dp),
            )
            .border(
                1.dp,
                color.copy(alpha = 0.20f),
                RoundedCornerShape(16.dp),
            )
            .padding(horizontal = 6.dp, vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            title,
            color = color,
            fontSize = 18.sp,
            fontWeight = FontWeight.Bold,
        )

        Spacer(Modifier.height(4.dp))

        Text(
            subtitle,
            color = SecondaryText,
            fontSize = 10.sp,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun HybridAISection() {
    LandingPanel {
        Row(
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Outlined.Memory,
                contentDescription = null,
                tint = Mint,
            )

            Spacer(Modifier.width(10.dp))

            Text(
                "Two AI engines. One workspace.",
                color = PrimaryText,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }

        Spacer(Modifier.height(16.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            EngineCard(
                icon = Icons.Outlined.PhoneAndroid,
                title = "Gemini Nano",
                subtitle = "On-device",
                color = Mint,
                modifier = Modifier.weight(1f),
            )

            Icon(
                Icons.Outlined.SwapHoriz,
                contentDescription = null,
                tint = SecondaryText,
            )

            EngineCard(
                icon = Icons.Outlined.Cloud,
                title = "Gemini Cloud",
                subtitle = "With approval",
                color = Purple,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun EngineCard(
    icon: ImageVector,
    title: String,
    subtitle: String,
    color: Color,
    modifier: Modifier,
) {
    Column(
        modifier = modifier
            .background(
                color.copy(alpha = 0.10f),
                RoundedCornerShape(16.dp),
            )
            .padding(horizontal = 8.dp, vertical = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = color,
            modifier = Modifier.size(34.dp),
        )

        Spacer(Modifier.height(10.dp))

        Text(
            title,
            color = PrimaryText,
            fontSize = 14.sp,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
        )

        Spacer(Modifier.height(4.dp))

        Text(
            subtitle,
            color = color,
            fontSize = 11.sp,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun RAGEngineSection() {
    LandingPanel {
        Row(
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Outlined.Psychology,
                contentDescription = null,
                tint = Mint,
                modifier = Modifier.size(36.dp),
            )

            Spacer(Modifier.width(12.dp))

            Column {
                Text(
                    "Private RAG Engine",
                    color = PrimaryText,
                    fontSize = 21.sp,
                    fontWeight = FontWeight.Bold,
                )

                Text(
                    "PERSONAL KNOWLEDGE INTELLIGENCE",
                    color = Mint,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 0.8.sp,
                )
            }
        }

        Spacer(Modifier.height(20.dp))

        Text(
            "Ask anything.\nConnect everything.",
            color = PrimaryText,
            fontSize = 27.sp,
            lineHeight = 32.sp,
            fontWeight = FontWeight.Bold,
        )

        Spacer(Modifier.height(10.dp))

        Text(
            "Transform your scattered information into " +
                "an intelligent personal knowledge system.",
            color = SecondaryText,
            fontSize = 13.sp,
            lineHeight = 20.sp,
        )

        Spacer(Modifier.height(22.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            RAGSourceCard(
                Icons.Outlined.PictureAsPdf,
                "PDFs",
                Color(0xFFF87171),
                Modifier.weight(1f),
            )

            RAGSourceCard(
                Icons.Outlined.Description,
                "Notes",
                Gold,
                Modifier.weight(1f),
            )

            RAGSourceCard(
                Icons.Outlined.TableChart,
                "Sheets",
                Mint,
                Modifier.weight(1f),
            )

            RAGSourceCard(
                Icons.Outlined.ChatBubbleOutline,
                "Chats",
                Purple,
                Modifier.weight(1f),
            )
        }

        RAGConnectionLines()

        RAGPipelineCard(
            icon = Icons.Outlined.Storage,
            title = "Local Knowledge Index",
            description = "Extract · Chunk · Tag · Index",
            color = Mint,
        )

        RAGArrow(Mint)

        RAGPipelineCard(
            icon = Icons.Outlined.Search,
            title = "Intelligent Retrieval",
            description = "Privacy-filtered relevant context",
            color = Purple,
        )

        RAGArrow(Purple)

        RAGPipelineCard(
            icon = Icons.Outlined.Psychology,
            title = "Gemini AI Reasoning",
            description = "Grounded answers with citations",
            color = Mint,
        )

        Spacer(Modifier.height(22.dp))

        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RAGCapability(
                    Icons.Outlined.Storage,
                    "Persistent knowledge",
                    Modifier.weight(1f),
                )

                RAGCapability(
                    Icons.Outlined.WifiOff,
                    "Offline retrieval",
                    Modifier.weight(1f),
                )
            }

            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RAGCapability(
                    Icons.Outlined.Shield,
                    "Privacy-aware RAG",
                    Modifier.weight(1f),
                )

                RAGCapability(
                    Icons.Outlined.FactCheck,
                    "Source citations",
                    Modifier.weight(1f),
                )
            }

            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RAGCapability(
                    Icons.Outlined.AccountTree,
                    "Multi-document reasoning",
                    Modifier.weight(1f),
                )

                RAGCapability(
                    Icons.Outlined.Label,
                    "Intelligent indexing",
                    Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun RAGSourceCard(
    icon: ImageVector,
    title: String,
    color: Color,
    modifier: Modifier,
) {
    Column(
        modifier = modifier
            .background(
                Color(0xFF203247),
                RoundedCornerShape(14.dp),
            )
            .border(
                1.dp,
                color.copy(alpha = 0.18f),
                RoundedCornerShape(14.dp),
            )
            .padding(horizontal = 4.dp, vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = color,
            modifier = Modifier.size(28.dp),
        )

        Spacer(Modifier.height(8.dp))

        Text(
            title,
            color = PrimaryText,
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun RAGConnectionLines() {
    Canvas(
        modifier = Modifier
            .fillMaxWidth()
            .height(34.dp),
    ) {
        val centerX = size.width / 2
        val middleY = size.height * 0.45f
        val lineColor = Teal.copy(alpha = 0.55f)

        for (index in 0..3) {
            val startX = size.width * (index + 0.5f) / 4f

            val path = Path().apply {
                moveTo(startX, 0f)
                lineTo(startX, middleY)
                lineTo(centerX, middleY)
                lineTo(centerX, size.height)
            }

            drawPath(
                path = path,
                color = lineColor,
                style = Stroke(width = 1.4.dp.toPx()),
            )
        }

        drawCircle(
            color = Mint,
            radius = 3.dp.toPx(),
            center = Offset(centerX, middleY),
        )
    }
}

@Composable
private fun RAGPipelineCard(
    icon: ImageVector,
    title: String,
    description: String,
    color: Color,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                color.copy(alpha = 0.09f),
                RoundedCornerShape(16.dp),
            )
            .border(
                1.dp,
                color.copy(alpha = 0.35f),
                RoundedCornerShape(16.dp),
            )
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(44.dp)
                .background(
                    color.copy(alpha = 0.12f),
                    RoundedCornerShape(12.dp),
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                icon,
                contentDescription = null,
                tint = color,
                modifier = Modifier.size(27.dp),
            )
        }

        Spacer(Modifier.width(12.dp))

        Column(
            modifier = Modifier.weight(1f),
        ) {
            Text(
                title,
                color = color,
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
            )

            Spacer(Modifier.height(5.dp))

            Text(
                description,
                color = SecondaryText,
                fontSize = 11.sp,
                lineHeight = 17.sp,
            )
        }
    }
}

@Composable
private fun RAGArrow(color: Color) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(32.dp),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            Icons.Outlined.KeyboardArrowDown,
            contentDescription = null,
            tint = color,
            modifier = Modifier.size(25.dp),
        )
    }
}

@Composable
private fun RAGCapability(
    icon: ImageVector,
    title: String,
    modifier: Modifier,
) {
    Row(
        modifier = modifier
            .heightIn(min = 52.dp)
            .background(
                Color(0xFF203247),
                RoundedCornerShape(12.dp),
            )
            .padding(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = Mint,
            modifier = Modifier.size(19.dp),
        )

        Spacer(Modifier.width(8.dp))

        Text(
            title,
            color = PrimaryText,
            fontSize = 11.sp,
            lineHeight = 15.sp,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun RAGWorkflowSection() {
    LandingPanel {
        Row(
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Outlined.AutoAwesome,
                contentDescription = null,
                tint = Purple,
                modifier = Modifier.size(30.dp),
            )

            Spacer(Modifier.width(10.dp))

            Text(
                "Your knowledge. One question.",
                color = PrimaryText,
                fontSize = 19.sp,
                fontWeight = FontWeight.Bold,
            )
        }

        Spacer(Modifier.height(10.dp))

        Text(
            "ILLUSTRATIVE WORKFLOW",
            color = SecondaryText,
            fontSize = 10.sp,
            letterSpacing = 1.sp,
            fontWeight = FontWeight.Medium,
        )

        Spacer(Modifier.height(16.dp))

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    Color(0xFF203247),
                    RoundedCornerShape(18.dp),
                )
                .padding(16.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Outlined.Person,
                    contentDescription = null,
                    tint = Purple,
                    modifier = Modifier.size(20.dp),
                )

                Spacer(Modifier.width(8.dp))

                Text(
                    "YOU ASK",
                    color = Purple,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                )
            }

            Spacer(Modifier.height(10.dp))

            Text(
                "How much did I spend on travel this month, " +
                    "and which expenses are reimbursable?",
                color = PrimaryText,
                fontSize = 15.sp,
                lineHeight = 23.sp,
                fontWeight = FontWeight.Medium,
            )
        }

        Spacer(Modifier.height(18.dp))

        Row(
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Outlined.Search,
                contentDescription = null,
                tint = Mint,
            )

            Spacer(Modifier.width(8.dp))

            Text(
                "Retrieve relevant knowledge",
                color = Mint,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }

        Spacer(Modifier.height(12.dp))

        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            RAGDocumentRow(
                icon = Icons.Outlined.TableChart,
                title = "Travel expenses.csv",
                description = "Expense records",
                color = Mint,
            )

            RAGDocumentRow(
                icon = Icons.Outlined.PictureAsPdf,
                title = "Reimbursement policy.pdf",
                description = "Policy document",
                color = Color(0xFFF87171),
            )

            RAGDocumentRow(
                icon = Icons.Outlined.ReceiptLong,
                title = "Travel receipts",
                description = "Supporting evidence",
                color = Gold,
            )
        }

        RAGArrow(Mint)

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    Color(0xFF103B3B),
                    RoundedCornerShape(18.dp),
                )
                .border(
                    1.dp,
                    Teal.copy(alpha = 0.30f),
                    RoundedCornerShape(18.dp),
                )
                .padding(16.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Outlined.Psychology,
                    contentDescription = null,
                    tint = Mint,
                    modifier = Modifier.size(28.dp),
                )

                Spacer(Modifier.width(10.dp))

                Text(
                    "Grounded AI answer",
                    color = Mint,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                )
            }

            Spacer(Modifier.height(12.dp))

            Text(
                "Combine expense records, calculate exact " +
                    "totals and compare eligible expenses " +
                    "against the policy.",
                color = PrimaryText,
                fontSize = 13.sp,
                lineHeight = 21.sp,
            )

            HorizontalDivider(
                modifier = Modifier.padding(vertical = 14.dp),
                color = Teal.copy(alpha = 0.18f),
            )

            Column(
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                RAGWorkflowCheck(
                    "Retrieve authorized knowledge",
                )

                RAGWorkflowCheck(
                    "Calculate using local tools",
                )

                RAGWorkflowCheck(
                    "Reason across multiple documents",
                )

                RAGWorkflowCheck(
                    "Provide traceable source citations",
                )
            }
        }

        Spacer(Modifier.height(18.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Outlined.Shield,
                contentDescription = null,
                tint = Mint,
                modifier = Modifier.size(18.dp),
            )

            Spacer(Modifier.width(7.dp))

            Text(
                "Private retrieval · Grounded intelligence",
                color = Mint,
                fontSize = 10.sp,
                fontWeight = FontWeight.Medium,
            )
        }
    }
}

@Composable
private fun RAGDocumentRow(
    icon: ImageVector,
    title: String,
    description: String,
    color: Color,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                Color(0xFF203247),
                RoundedCornerShape(13.dp),
            )
            .padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(38.dp)
                .background(
                    color.copy(alpha = 0.12f),
                    RoundedCornerShape(10.dp),
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                icon,
                contentDescription = null,
                tint = color,
                modifier = Modifier.size(22.dp),
            )
        }

        Spacer(Modifier.width(12.dp))

        Column(
            modifier = Modifier.weight(1f),
        ) {
            Text(
                title,
                color = PrimaryText,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
            )

            Spacer(Modifier.height(4.dp))

            Text(
                description,
                color = SecondaryText,
                fontSize = 10.sp,
            )
        }

        Icon(
            Icons.Outlined.CheckCircle,
            contentDescription = null,
            tint = Mint,
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun RAGWorkflowCheck(
    text: String,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            Icons.Outlined.CheckCircle,
            contentDescription = null,
            tint = Mint,
            modifier = Modifier.size(16.dp),
        )

        Spacer(Modifier.width(9.dp))

        Text(
            text,
            color = PrimaryText,
            fontSize = 12.sp,
            lineHeight = 17.sp,
        )
    }
}

@Composable
private fun FeatureGrid() {
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            "Intelligence without compromise.",
            color = PrimaryText,
            fontSize = 20.sp,
            fontWeight = FontWeight.Bold,
        )

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            FeatureCard(
                title = "Protected Vault",
                description = "Encrypted private knowledge.",
                icon = Icons.Outlined.Lock,
                color = Gold,
                modifier = Modifier.weight(1f),
            )

            FeatureCard(
                title = "Knowledge Search",
                description = "Find answers in <2ms locally.",
                icon = Icons.Outlined.Search,
                color = Mint,
                modifier = Modifier.weight(1f),
            )
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            FeatureCard(
                title = "Private Analytics",
                description = "Exact calculations. Local data.",
                icon = Icons.Outlined.BarChart,
                color = Purple,
                modifier = Modifier.weight(1f),
                illustration = { AnalyticsIllustration() },
            )

            FeatureCard(
                title = "AI Voice",
                description = "Speak, capture and explore.",
                icon = Icons.Outlined.GraphicEq,
                color = Blue,
                modifier = Modifier.weight(1f),
                illustration = { VoiceIllustration() },
            )
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            FeatureCard(
                title = "Artifact Studio",
                description = "Create charts, tables and notes.",
                icon = Icons.Outlined.Dashboard,
                color = Purple,
                modifier = Modifier.weight(1f),
            )

            FeatureCard(
                title = "Smart Capture",
                description = "Import PDF, .docx, .xlsx & photos.",
                icon = Icons.Outlined.Description,
                color = Mint,
                modifier = Modifier.weight(1f),
            )
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            FeatureCard(
                title = "Live Voice & TTS",
                description = "Gemini Live audio & offline speech.",
                icon = Icons.Outlined.RecordVoiceOver,
                color = Blue,
                modifier = Modifier.weight(1f),
            )

            FeatureCard(
                title = "Share & Sync",
                description = "Share from apps & sync backups.",
                icon = Icons.Outlined.SyncLock,
                color = Teal,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun FeatureCard(
    title: String,
    description: String,
    icon: ImageVector,
    color: Color,
    modifier: Modifier,
    illustration: (@Composable () -> Unit)? = null,
) {
    Column(
        modifier = modifier
            .heightIn(min = 150.dp)
            .background(
                CardColor,
                RoundedCornerShape(20.dp),
            )
            .border(
                1.dp,
                BorderColor,
                RoundedCornerShape(20.dp),
            )
            .padding(16.dp),
    ) {
        Box(
            modifier = Modifier
                .size(42.dp)
                .background(
                    color.copy(alpha = 0.12f),
                    RoundedCornerShape(13.dp),
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                icon,
                contentDescription = null,
                tint = color,
                modifier = Modifier.size(25.dp),
            )
        }

        Spacer(Modifier.height(12.dp))

        Text(
            title,
            color = PrimaryText,
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
        )

        if (illustration != null) {
            Spacer(Modifier.height(12.dp))
            illustration()
        }

        Spacer(Modifier.height(7.dp))

        Text(
            description,
            color = SecondaryText,
            fontSize = 12.sp,
            lineHeight = 18.sp,
        )
    }
}

@Composable
private fun AnalyticsIllustration() {
    // Decorative chart illustration, not application data.
    Canvas(
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp),
    ) {
        val heights = listOf(
            0.28f, 0.55f, 0.42f, 0.76f,
            0.59f, 0.91f, 0.72f, 1f,
        )

        val spacing = size.width / heights.size

        heights.forEachIndexed { index, fraction ->
            val height = size.height * fraction

            drawRoundRect(
                brush = Brush.verticalGradient(
                    listOf(
                        if (index % 2 == 0) Mint else Purple,
                        SurfaceColor,
                    ),
                ),
                topLeft = Offset(
                    index * spacing + spacing * 0.13f,
                    size.height - height,
                ),
                size = Size(
                    spacing * 0.65f,
                    height,
                ),
                cornerRadius = CornerRadius(3.dp.toPx()),
            )
        }
    }
}

@Composable
private fun VoiceIllustration() {
    // Decorative waveform; does not activate the microphone.
    Canvas(
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp),
    ) {
        val heights = listOf(
            0.15f, 0.35f, 0.55f, 0.30f,
            0.85f, 1f, 0.48f, 0.90f,
            0.65f, 0.38f, 0.70f, 0.22f, 0.40f,
        )

        val spacing = size.width / heights.size

        heights.forEachIndexed { index, fraction ->
            val height = size.height * fraction

            drawRoundRect(
                color = Blue.copy(alpha = 0.85f),
                topLeft = Offset(
                    index * spacing,
                    (size.height - height) / 2,
                ),
                size = Size(spacing * 0.45f, height),
                cornerRadius = CornerRadius(5.dp.toPx()),
            )
        }
    }
}

@Composable
private fun PrivacySection() {
    LandingPanel {
        Text(
            "Privacy you can actually control.",
            color = PrimaryText,
            fontSize = 18.sp,
            fontWeight = FontWeight.Bold,
        )

        Spacer(Modifier.height(16.dp))

        PrivacyRow(
            Icons.Outlined.Shield,
            "Sanitize & Cloud Review",
            "Review requests before sharing.",
        )

        HorizontalDivider(
            modifier = Modifier.padding(vertical = 12.dp),
            color = BorderColor,
        )

        PrivacyRow(
            Icons.Outlined.WifiOff,
            "Device Only",
            "Keep supported workflows on-device.",
        )

        HorizontalDivider(
            modifier = Modifier.padding(vertical = 12.dp),
            color = BorderColor,
        )

        PrivacyRow(
            Icons.Outlined.Lock,
            "Independent Vault Lock",
            "Protect your private workspace.",
        )

        HorizontalDivider(
            modifier = Modifier.padding(vertical = 12.dp),
            color = BorderColor,
        )

        PrivacyRow(
            Icons.Outlined.Fingerprint,
            "Biometric & FLAG_SECURE",
            "Keystore unlock & screen capture shield.",
        )
    }
}

@Composable
private fun PrivacyRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = Mint,
            modifier = Modifier.size(25.dp),
        )

        Spacer(Modifier.width(12.dp))

        Column(
            modifier = Modifier.weight(1f),
        ) {
            Text(
                title,
                color = PrimaryText,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
            )

            Spacer(Modifier.height(3.dp))

            Text(
                subtitle,
                color = SecondaryText,
                fontSize = 11.sp,
            )
        }
    }
}

@Composable
private fun EcosystemSection() {
    LandingPanel {
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                "One connected ecosystem.",
                color = PrimaryText,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
            )

            Spacer(Modifier.height(8.dp))

            Text(
                "Your knowledge, across all 4 platforms.",
                color = SecondaryText,
                fontSize = 12.sp,
                textAlign = TextAlign.Center,
            )

            Spacer(Modifier.height(18.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                PlatformCard(
                    Icons.Outlined.PhoneAndroid,
                    "Android",
                    Modifier.weight(1f),
                )

                PlatformCard(
                    Icons.Outlined.Language,
                    "Web",
                    Modifier.weight(1f),
                )

                PlatformCard(
                    Icons.Outlined.TabletMac,
                    "iOS",
                    Modifier.weight(1f),
                )

                PlatformCard(
                    Icons.Outlined.Extension,
                    "Extension",
                    Modifier.weight(1f),
                )
            }

            Spacer(Modifier.height(18.dp))

            Text(
                "Share Target • Optional Encrypted Sync",
                color = Mint,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun PlatformCard(
    icon: ImageVector,
    name: String,
    modifier: Modifier,
) {
    Column(
        modifier = modifier
            .background(
                Color(0xFF203247),
                RoundedCornerShape(14.dp),
            )
            .padding(horizontal = 3.dp, vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = Purple,
            modifier = Modifier.size(27.dp),
        )

        Spacer(Modifier.height(8.dp))

        Text(
            name,
            color = PrimaryText,
            fontSize = 10.sp,
            fontWeight = FontWeight.Medium,
        )
    }
}

@Composable
private fun LandingPanel(
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                SurfaceColor,
                RoundedCornerShape(22.dp),
            )
            .border(
                1.dp,
                BorderColor,
                RoundedCornerShape(22.dp),
            )
            .padding(16.dp),
        content = content,
    )
}

@Composable
private fun LandingBottomBar(
    onEnter: () -> Unit,
) {
    Surface(
        color = Background,
        shadowElevation = 12.dp,
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding(),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .padding(
                        horizontal = 20.dp,
                        vertical = 12.dp,
                    ),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Button(
                    onClick = onEnter,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .testTag("landing_enter_app_btn"),
                    shape = RoundedCornerShape(18.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Teal,
                        contentColor = Background,
                    ),
                ) {
                    Text(
                        "Enter VaultLens",
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                    )

                    Spacer(Modifier.width(10.dp))

                    Icon(
                        Icons.Outlined.ArrowForward,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp),
                    )
                }

                Spacer(Modifier.height(9.dp))

                Text(
                    "Private by design. Powerful by choice.",
                    color = SecondaryText,
                    fontSize = 11.sp,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}
