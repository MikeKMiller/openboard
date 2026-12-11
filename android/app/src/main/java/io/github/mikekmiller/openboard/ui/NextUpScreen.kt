package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Circle
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.BoardState
import io.github.mikekmiller.openboard.NextUpSettings
import io.github.mikekmiller.openboard.NextUpShown
import io.github.mikekmiller.openboard.Route
import io.github.mikekmiller.openboard.ServerJson
import io.github.mikekmiller.openboard.Session
import io.github.mikekmiller.openboard.TaskItem
import io.github.mikekmiller.openboard.TaskStatus

/** Next Up: the next work items of every chosen project, from the lanes chosen for it, on one screen.
 *  The server works it out from settings it keeps for every device; Customize changes them. */
@Composable
fun NextUpScreen(model: AppViewModel, session: Session) {
    val state by session.board.state.collectAsStateWithLifecycle()
    var customizing by rememberSaveable { mutableStateOf(false) }
    val lanes = state.nextUpLanes()

    Screen(
        session,
        title = { Text("Next Up") },
        navigationIcon = { IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        actions = { IconButton(onClick = { customizing = true }) { Icon(Icons.Filled.Tune, "Customize") } },
        onChangeServer = model::disconnect,
    ) {
        if (state.loaded && lanes.isEmpty()) {
            Empty("Nothing up next", "No work items in the chosen lanes. Customize picks the projects, lanes, and people shown.")
            return@Screen
        }
        LazyColumn(Modifier.fillMaxSize()) {
            item { Text(summary(state), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp, 8.dp)) }
            lanes.groupBy { it.project.id }.values.forEach { group ->
                val project = group.first().project
                item(key = "p" + project.id) {
                    HorizontalDivider()
                    Item(
                        leadingContent = { ProjectIcon(project) },
                        headlineContent = { Text(project.name, style = MaterialTheme.typography.titleMedium) },
                        trailingContent = { Text(project.key, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) },
                        modifier = Modifier.clickable { model.go(Route.Board(project.id)) },
                    )
                }
                group.forEach { lane -> laneItems(lane, state, model) }
            }
        }
    }
    if (customizing) CustomizeDialog(state, onDismiss = { customizing = false }) { settings ->
        session.board.change({ setNextUpSettings(settings) }) { customizing = false }
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.laneItems(lane: NextUpShown, state: BoardState, model: AppViewModel) {
    item(key = "l" + lane.lane.id) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Filled.Circle, null, tint = lane.lane.status.color, modifier = Modifier.size(10.dp))
            Spacer(Modifier.width(8.dp))
            Text(lane.lane.name, style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
            Text(if (lane.total > lane.tasks.size) "${lane.tasks.size} of ${lane.total}" else "${lane.total}",
                style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    items(lane.tasks, key = { "t" + it.id }) { task -> TaskLine(task, state, model) }
}

@Composable
private fun TaskLine(task: TaskItem, state: BoardState, model: AppViewModel) {
    val due = formatDue(task.dueDate)
    Item(
        leadingContent = { Icon(task.kind.icon, task.kind.title, tint = task.status.color) },
        headlineContent = { Text(task.title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        supportingContent = {
            Text(listOfNotNull(state.identifier(task), due?.let { if (isOverdue(task.dueDate, task.status)) "Overdue $it" else "Due $it" }).joinToString(" · "))
        },
        trailingContent = { Row(verticalAlignment = Alignment.CenterVertically) { PriorityIcon(task.priority); state.assigneeOf(task)?.let { Spacer(Modifier.width(8.dp)); Avatar(it) } } },
        modifier = Modifier.clickable { model.go(Route.Task(task.id)) },
    )
}

private fun summary(state: BoardState): String {
    val settings = state.nextUpSettings
    val kinds = settings.statuses.joinToString(" and ") { it.title }
    val chosen = settings.projectIds.count { state.project(it) != null }
    val projects = if (chosen == 0) "every project" else "$chosen chosen ${if (chosen == 1) "project" else "projects"}"
    val people = settings.assigneeIds.mapNotNull { id -> if (id.isEmpty()) "no one" else state.allAssignees.firstOrNull { it.id == id }?.name }
    return "The first ${settings.perLane} in $kinds lanes, from $projects" + (if (people.isEmpty()) "." else " · for ${people.joinToString(", ")}.")
}

/** Customize: projects, kinds of lane, lanes to leave out, items per lane, and whose work. Kept as
 *  JSON in saved state, so the draft survives rotation. */
@Composable
private fun CustomizeDialog(state: BoardState, onDismiss: () -> Unit, onSave: (NextUpSettings) -> Unit) {
    var saved by rememberSaveable {
        // Choices naming what's gone are dropped.
        val start = state.nextUpSettings.let { settings ->
            settings.copy(
                projectIds = settings.projectIds.filter { state.project(it) != null },
                assigneeIds = settings.assigneeIds.filter { id -> id.isEmpty() || state.allAssignees.any { it.id == id } },
            )
        }
        mutableStateOf(ServerJson.encodeToString(NextUpSettings.serializer(), start))
    }
    // An empty project list means every project, so the form keeps that apart and won't save a choice of none.
    var every by rememberSaveable { mutableStateOf(state.nextUpSettings.projectIds.none { state.project(it) != null }) }
    val draft = ServerJson.decodeFromString(NextUpSettings.serializer(), saved)
    fun update(change: (NextUpSettings) -> NextUpSettings) { saved = ServerJson.encodeToString(NextUpSettings.serializer(), change(draft)) }
    fun List<String>.toggled(value: String, on: Boolean) = if (on) (this - value) + value else this - value

    val valid = draft.statuses.isNotEmpty() && draft.perLane in 1..50 && (every || draft.projectIds.isNotEmpty())
    FormDialog("Customize Next Up", valid = valid, onDismiss = onDismiss, onConfirm = { onSave(if (every) draft.copy(projectIds = emptyList()) else draft) }) {
        Text("Saved on the server, so every device shows the same Next Up.", style = MaterialTheme.typography.bodySmall)

        SectionLabel("Projects")
        Check("Every project", every) { on ->
            every = on
            update { it.copy(projectIds = if (on) emptyList() else state.projects.map { project -> project.id }) }
        }
        state.projects.forEach { project ->
            Check(project.name, every || project.id in draft.projectIds, enabled = !every) { on -> update { it.copy(projectIds = it.projectIds.toggled(project.id, on)) } }
        }

        SectionLabel("Lanes")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            listOf(TaskStatus.Doing, TaskStatus.Todo, TaskStatus.Backlog, TaskStatus.Done).forEach { status ->
                Check(status.title, status in draft.statuses) { on -> update { it.copy(statuses = if (on) (it.statuses - status) + status else it.statuses - status) } }
            }
        }

        val shownProjects = if (every) state.projects else state.projects.filter { it.id in draft.projectIds }
        val laneChoices = shownProjects.mapNotNull { project ->
            state.dataOf(project.id).lanes.filter { it.status in draft.statuses }.takeIf { it.isNotEmpty() }?.let { project to it }
        }
        if (laneChoices.isNotEmpty()) SectionLabel("Leave out")
        laneChoices.forEach { (project, lanes) ->
            Text(project.name, style = MaterialTheme.typography.labelLarge)
            FlowRow {
                lanes.forEach { lane ->
                    Check(lane.name, lane.id !in draft.hiddenLaneIds) { on -> update { it.copy(hiddenLaneIds = it.hiddenLaneIds.toggled(lane.id, !on)) } }
                }
            }
        }

        SectionLabel("Work items per lane")
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedButton(onClick = { update { it.copy(perLane = (it.perLane - 1).coerceAtLeast(1)) } }, enabled = draft.perLane > 1) { Text("−") }
            Text("${draft.perLane}", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 16.dp))
            OutlinedButton(onClick = { update { it.copy(perLane = (it.perLane + 1).coerceAtMost(50)) } }, enabled = draft.perLane < 50) { Text("+") }
        }

        SectionLabel("Only for (none checked: everyone's)")
        Check("No one", "" in draft.assigneeIds) { on -> update { it.copy(assigneeIds = it.assigneeIds.toggled("", on)) } }
        // People who can take work, plus any archived one the filter still names, so it can be cleared.
        val people = state.assignees + state.allAssignees.filter { it.archived && it.id in draft.assigneeIds }
        people.forEach { person ->
            Check(if (person.archived) "${person.name} (archived)" else person.name, person.id in draft.assigneeIds) { on ->
                update { it.copy(assigneeIds = it.assigneeIds.toggled(person.id, on)) }
            }
        }
    }
}

@Composable
private fun SectionLabel(text: String) {
    Text(text, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 4.dp))
}

@Composable
private fun Check(label: String, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.clickable(enabled = enabled) { onChange(!checked) }.padding(end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = onChange, enabled = enabled)
        Text(label, color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
