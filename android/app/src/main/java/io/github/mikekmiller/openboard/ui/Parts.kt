package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.BugReport
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.foundation.border
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.material.icons.automirrored.outlined.TrendingUp
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.mikekmiller.openboard.ConnectionState
import io.github.mikekmiller.openboard.Priority
import io.github.mikekmiller.openboard.Project
import io.github.mikekmiller.openboard.TaskKind
import io.github.mikekmiller.openboard.TaskLabel
import io.github.mikekmiller.openboard.TaskStatus
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

val TaskKind.icon: ImageVector
    get() = when (this) {
        TaskKind.Task -> Icons.Outlined.CheckCircle
        TaskKind.Bug -> Icons.Outlined.BugReport
        TaskKind.Feature -> Icons.Outlined.AutoAwesome
        TaskKind.Improvement -> Icons.AutoMirrored.Outlined.TrendingUp
    }

val TaskStatus.color: Color
    get() = when (this) {
        TaskStatus.Backlog -> Color(0xFF8A8886)
        TaskStatus.Todo -> Color(0xFF0078D4)
        TaskStatus.Doing -> Color(0xFFF7A60C)
        TaskStatus.Done -> Color(0xFF10893E)
    }

/** Signal bars, as the other apps draw priority: one to three bars filled, urgent a red tile with "!". */
@Composable
fun PriorityIcon(priority: Priority, modifier: Modifier = Modifier) {
    if (priority == Priority.Urgent) {
        Canvas(modifier.size(14.dp)) {
            drawRoundRect(Color(0xFFE81123), cornerRadius = CornerRadius(3.dp.toPx()))
            val bar = size.width * 0.16f
            drawRoundRect(Color.White, topLeft = Offset((size.width - bar) / 2, size.height * 0.2f), size = Size(bar, size.height * 0.4f), cornerRadius = CornerRadius(bar / 2))
            drawCircle(Color.White, radius = bar * 0.6f, center = Offset(size.width / 2, size.height * 0.76f))
        }
        return
    }
    val on = MaterialTheme.colorScheme.onSurface
    val off = on.copy(alpha = 0.22f)
    Canvas(modifier.size(14.dp)) {
        val bar = size.width / 5
        for (i in 0 until 3) {
            val height = size.height * (0.4f + 0.3f * i)
            drawRoundRect(
                color = if (i < priority.rank) on else off,
                topLeft = Offset(i * bar * 2, size.height - height),
                size = Size(bar, height),
                cornerRadius = CornerRadius(1.5f, 1.5f),
            )
        }
    }
}

/** A round avatar in the assignee's color: their emoji, or initials for a person and a robot for an agent.
 *  Agents get a thin ring in the theme's primary color, so people and agents tell apart at a glance. */
@Composable
fun Avatar(assignee: io.github.mikekmiller.openboard.Assignee, size: androidx.compose.ui.unit.Dp = 22.dp) {
    val agent = assignee.kind == io.github.mikekmiller.openboard.AssigneeKind.Agent
    val ring = if (agent) Modifier.border(1.5.dp, MaterialTheme.colorScheme.primary, CircleShape) else Modifier
    val fill = if (assignee.icon.isNotBlank()) MaterialTheme.colorScheme.surfaceVariant
        else paletteColor(assignee.color.ifBlank { "gray" })
    Box(
        Modifier.size(size).then(ring).padding(if (agent) 1.5.dp else 0.dp).background(fill, CircleShape)
            .semantics { contentDescription = if (agent) "${assignee.name} (agent)" else assignee.name },
        contentAlignment = Alignment.Center,
    ) {
        when {
            assignee.icon.isNotBlank() -> Text(assignee.icon, fontSize = (size.value * 0.55f).sp)
            agent -> Icon(Icons.Outlined.SmartToy, null, Modifier.size(size * 0.6f), tint = Color.White)
            else -> Text(assignee.initials, color = Color.White, fontSize = (size.value * 0.42f).sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
fun LabelChip(label: TaskLabel) {
    Surface(shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.surfaceVariant) {
        Row(Modifier.padding(horizontal = 8.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(7.dp).background(paletteColor(label.color), CircleShape))
            Spacer(Modifier.width(5.dp))
            Text(label.name, style = MaterialTheme.typography.labelSmall)
        }
    }
}

/** A project's icon: its emoji, or a folder for none (or a Mac symbol name, which Android can't draw). */
@Composable
fun ProjectIcon(project: Project, modifier: Modifier = Modifier) {
    val emoji = project.icon.takeIf { it.isNotBlank() && it.first().code > 0x7F }
    Box(modifier.size(28.dp), contentAlignment = Alignment.Center) {
        if (emoji != null) Text(emoji, fontSize = 20.sp)
        else Icon(Icons.Outlined.Folder, null, tint = if (project.color.isNotBlank()) paletteColor(project.color) else MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

fun formatDue(due: String?): String? = due?.let {
    runCatching { LocalDate.parse(it).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) }.getOrDefault(it)
}

fun isOverdue(due: String?, status: TaskStatus): Boolean =
    status != TaskStatus.Done && due != null && runCatching { LocalDate.parse(due).isBefore(LocalDate.now()) }.getOrDefault(false)

/** The bar under the title while the server can't be reached, or refuses the token. */
@Composable
fun ConnectionBar(state: ConnectionState, onChangeServer: () -> Unit) {
    if (state == ConnectionState.Connected || state == ConnectionState.Connecting) return
    val refused = state == ConnectionState.Refused
    Surface(color = MaterialTheme.colorScheme.errorContainer, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (refused) "The server refused this phone's token." else "Can't reach the server. Check that Pangolin is connected.",
                color = MaterialTheme.colorScheme.onErrorContainer,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.weight(1f),
            )
            if (refused) TextButton(onClick = onChangeServer) { Text("Change") }
        }
    }
}

/** A row in a list: an icon, a title over a detail line, and something at the end. */
@Composable
fun Item(
    headlineContent: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    leadingContent: @Composable () -> Unit = {},
    supportingContent: (@Composable () -> Unit)? = null,
    trailingContent: @Composable () -> Unit = {},
) {
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        leadingContent()
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            androidx.compose.runtime.CompositionLocalProvider(androidx.compose.material3.LocalTextStyle provides MaterialTheme.typography.bodyLarge) { headlineContent() }
            supportingContent?.let {
                androidx.compose.runtime.CompositionLocalProvider(
                    androidx.compose.material3.LocalTextStyle provides MaterialTheme.typography.bodyMedium,
                    androidx.compose.material3.LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant,
                ) { it() }
            }
        }
        trailingContent()
    }
}
