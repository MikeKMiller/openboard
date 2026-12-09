package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.foundation.clickable
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.Lane
import io.github.mikekmiller.openboard.Module
import io.github.mikekmiller.openboard.Project
import io.github.mikekmiller.openboard.Route
import io.github.mikekmiller.openboard.Session
import io.github.mikekmiller.openboard.TaskLabel
import io.github.mikekmiller.openboard.TaskStatus

/** What a dialog on this screen is editing. */
private sealed interface Editing {
    data object Project : Editing
    data object NewLane : Editing
    data class RenameLane(val lane: Lane) : Editing
    data class DeleteLane(val lane: Lane) : Editing
    data object NewLabel : Editing
    data class Label(val label: TaskLabel) : Editing
    data class DeleteLabel(val label: TaskLabel) : Editing
    data object NewModule : Editing
    data class Module(val module: io.github.mikekmiller.openboard.Module) : Editing
    data class DeleteModule(val module: io.github.mikekmiller.openboard.Module) : Editing
    data object DeleteProject : Editing
}

/** [Editing] as a saveable string (what it is, and the id of what it's on), so an open dialog and its draft survive rotation. */
private fun Editing.key(): String = when (this) {
    Editing.Project -> "project"
    Editing.NewLane -> "newLane"
    is Editing.RenameLane -> "renameLane:${lane.id}"
    is Editing.DeleteLane -> "deleteLane:${lane.id}"
    Editing.NewLabel -> "newLabel"
    is Editing.Label -> "label:${label.id}"
    is Editing.DeleteLabel -> "deleteLabel:${label.id}"
    Editing.NewModule -> "newModule"
    is Editing.Module -> "module:${module.id}"
    is Editing.DeleteModule -> "deleteModule:${module.id}"
    Editing.DeleteProject -> "deleteProject"
}

/** The [Editing] a [key] names, found in the project as it is now; null once what it was on is gone. */
private fun editingOf(key: String, data: io.github.mikekmiller.openboard.ProjectData): Editing? {
    val kind = key.substringBefore(':')
    val id = key.substringAfter(':', "")
    return when (kind) {
        "project" -> Editing.Project
        "newLane" -> Editing.NewLane
        "renameLane" -> data.lanes.firstOrNull { it.id == id }?.let { Editing.RenameLane(it) }
        "deleteLane" -> data.lanes.firstOrNull { it.id == id }?.let { Editing.DeleteLane(it) }
        "newLabel" -> Editing.NewLabel
        "label" -> data.labels.firstOrNull { it.id == id }?.let { Editing.Label(it) }
        "deleteLabel" -> data.labels.firstOrNull { it.id == id }?.let { Editing.DeleteLabel(it) }
        "newModule" -> Editing.NewModule
        "module" -> data.modules.firstOrNull { it.id == id }?.let { Editing.Module(it) }
        "deleteModule" -> data.modules.firstOrNull { it.id == id }?.let { Editing.DeleteModule(it) }
        "deleteProject" -> Editing.DeleteProject
        else -> null
    }
}

/** Everything about one project, as the desktop's Project Settings has it: its details, lanes,
 *  labels, and modules, and archiving or deleting it. Changes go to the server and show when it answers. */
@Composable
fun ProjectSettingsScreen(model: AppViewModel, session: Session, projectId: String) {
    val state by session.board.state.collectAsStateWithLifecycle()
    val board = session.board
    val project = state.project(projectId)
    val data = state.dataOf(projectId)
    var editingKey by rememberSaveable(projectId) { mutableStateOf<String?>(null) }
    val editing = editingKey?.let { editingOf(it, data) }
    fun edit(what: Editing?) { editingKey = what?.key() }

    Screen(
        session,
        title = { Text(project?.let { "${it.name} settings" } ?: "Project settings", maxLines = 1, overflow = TextOverflow.Ellipsis) },
        navigationIcon = { IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        onChangeServer = model::disconnect,
    ) {
        if (project == null) {
            if (state.loaded) Empty("This project is gone", "It was archived or deleted.")
            return@Screen
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            SectionTitle("Project", "Edit") { edit(Editing.Project) }
            Item(
                leadingContent = { ProjectIcon(project) },
                headlineContent = { Text(project.name) },
                supportingContent = { Text(listOf(project.key, project.color).filter { it.isNotBlank() }.joinToString(" · ")) },
            )
            if (project.notes.isNotBlank()) {
                Text(project.notes, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 16.dp))
            }

            SectionTitle("Lanes", "Add") { edit(Editing.NewLane) }
            val board_ = data.lanes.filter { it.status != TaskStatus.Backlog }
            data.lanes.forEach { lane ->
                val count = data.tasks.count { it.laneId == lane.id }
                val place = board_.indexOf(lane)
                Item(
                    leadingContent = { Box(Modifier.size(10.dp).background(lane.status.color, CircleShape)) },
                    headlineContent = { Text(lane.name) },
                    supportingContent = {
                        val items = if (count == 1) "1 item" else "$count items"
                        Text(if (lane.name.equals(lane.status.title, ignoreCase = true)) items else "${lane.status.title} · $items")
                    },
                    trailingContent = {
                        val backlog = lane.status == TaskStatus.Backlog
                        RowMenu("Lane ${lane.name}", listOf(
                            "Rename" to { edit(Editing.RenameLane(lane)) },
                            "Status: To Do" to (if (!backlog && lane.status != TaskStatus.Todo) ({ board.change({ setLaneStatus(lane.id, TaskStatus.Todo) }) }) else null),
                            "Status: In Progress" to (if (!backlog && lane.status != TaskStatus.Doing) ({ board.change({ setLaneStatus(lane.id, TaskStatus.Doing) }) }) else null),
                            "Status: Done" to (if (!backlog && lane.status != TaskStatus.Done) ({ board.change({ setLaneStatus(lane.id, TaskStatus.Done) }) }) else null),
                            "Move left" to (if (!backlog && place > 0) ({ board.change({ moveLane(lane.id, place - 1) }) }) else null),
                            "Move right" to (if (!backlog && place < board_.lastIndex) ({ board.change({ moveLane(lane.id, place + 1) }) }) else null),
                            "Delete…" to (if (!backlog) ({ edit(Editing.DeleteLane(lane)) }) else null),
                        ))
                    },
                )
            }

            SectionTitle("Labels", "Add") { edit(Editing.NewLabel) }
            if (data.labels.isEmpty()) Hint("No labels yet.")
            data.labels.forEach { label ->
                Item(
                    leadingContent = { Box(Modifier.size(12.dp).background(paletteColor(label.color), CircleShape)) },
                    headlineContent = { Text(label.name) },
                    trailingContent = {
                        RowMenu("Label ${label.name}", listOf(
                            "Edit" to { edit(Editing.Label(label)) },
                            "Delete…" to { edit(Editing.DeleteLabel(label)) },
                        ))
                    },
                )
            }

            SectionTitle("Modules", "Add") { edit(Editing.NewModule) }
            if (data.modules.isEmpty()) Hint("No modules yet.")
            data.modules.forEach { module ->
                val count = data.tasks.count { it.moduleId == module.id }
                Item(
                    headlineContent = { Text(module.name) },
                    supportingContent = { Text(listOfNotNull(module.description.ifBlank { null }, if (count == 1) "1 item" else "$count items").joinToString(" · ")) },
                    trailingContent = {
                        RowMenu("Module ${module.name}", listOf(
                            "Edit" to { edit(Editing.Module(module)) },
                            "Delete…" to { edit(Editing.DeleteModule(module)) },
                        ))
                    },
                )
            }

            SectionTitle("Archive or delete")
            Row(Modifier.padding(horizontal = 16.dp)) {
                OutlinedButton(onClick = {
                    board.change({ setProjectArchived(project.id, true) }) { model.backTo(Route.Projects) }
                }) { Text("Archive project") }
                Spacer(Modifier.size(8.dp))
                OutlinedButton(onClick = { edit(Editing.DeleteProject) }) { Text("Delete…", color = MaterialTheme.colorScheme.error) }
            }
            Spacer(Modifier.height(32.dp))
        }
    }

    val close = { edit(null) }
    when (val now = editing) {
        null -> {}
        Editing.Project -> project?.let { ProjectDialog(it, onDismiss = close) { edited -> board.change({ updateProject(edited) }); close() } }
        Editing.NewLane -> LaneDialog(null, onDismiss = close) { name, status -> board.change({ createLane(projectId, name, status) }); close() }
        is Editing.RenameLane -> TextDialog("Rename lane", "Name", now.lane.name, onDismiss = close) { name ->
            board.change({ renameLane(now.lane.id, name) }); close()
        }
        is Editing.DeleteLane -> DeleteLaneDialog(now.lane, data.lanes, onDismiss = close) { target ->
            board.change({ deleteLane(now.lane.id, target.id) }); close()
        }
        Editing.NewLabel -> LabelDialog(null, onDismiss = close) { name, color -> board.change({ createLabel(projectId, name, color) }); close() }
        is Editing.Label -> LabelDialog(now.label, onDismiss = close) { name, color ->
            board.change({ updateLabel(now.label.copy(name = name, color = color)) }); close()
        }
        is Editing.DeleteLabel -> ConfirmDialog("Delete ${now.label.name}?", "Work items lose this label. This can't be undone.", "Delete", close) {
            board.change({ deleteLabel(now.label.id) }); close()
        }
        Editing.NewModule -> ModuleDialog(null, onDismiss = close) { name, description -> board.change({ createModule(projectId, name, description) }); close() }
        is Editing.Module -> ModuleDialog(now.module, onDismiss = close) { name, description ->
            board.change({ updateModule(now.module.copy(name = name, description = description)) }); close()
        }
        is Editing.DeleteModule -> ConfirmDialog("Delete ${now.module.name}?", "Its work items stay and leave the module. This can't be undone.", "Delete", close) {
            board.change({ deleteModule(now.module.id) }); close()
        }
        Editing.DeleteProject -> project?.let { ConfirmDialog("Delete ${it.name}?",
            "Every work item in it, with its history, is deleted for good. Archive keeps them instead.", "Delete", close) {
            board.change({ deleteProject(it.id) }) { model.backTo(Route.Projects) }; close()
        } }
    }
}

@Composable
private fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
}

/** Name, key, emoji, color, and notes of a project, new or existing. */
@Composable
fun ProjectDialog(project: Project?, onDismiss: () -> Unit, onSave: (Project) -> Unit) {
    var name by rememberSaveable { mutableStateOf(project?.name.orEmpty()) }
    var key by rememberSaveable { mutableStateOf(project?.key.orEmpty()) }
    var icon by rememberSaveable { mutableStateOf(project?.icon.orEmpty()) }
    var color by rememberSaveable { mutableStateOf(project?.color?.ifBlank { null } ?: "indigo") }
    var notes by rememberSaveable { mutableStateOf(project?.notes.orEmpty()) }
    FormDialog(if (project == null) "New project" else "Edit project", if (project == null) "Create" else "Save", name.isNotBlank(), onDismiss, {
        val base = project ?: Project(id = "", name = "")
        onSave(base.copy(name = name.trim(), key = key.trim().uppercase(), icon = icon.trim(), color = color, notes = notes))
    }) {
        OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(key, { key = it.uppercase() }, label = { Text("Key") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
            supportingText = { Text(if (project == null) "Like WEB in WEB-12. Empty picks one." else "Work item ids follow a new key.") })
        OutlinedTextField(icon, { icon = it }, label = { Text("Emoji") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        ColorChoice(color) { color = it }
        OutlinedTextField(notes, { notes = it }, label = { Text("Notes") }, minLines = 2, modifier = Modifier.fillMaxWidth())
    }
}

@Composable
private fun LaneDialog(lane: Lane?, onDismiss: () -> Unit, onSave: (String, TaskStatus) -> Unit) {
    var name by rememberSaveable { mutableStateOf(lane?.name.orEmpty()) }
    var status by rememberSaveable { mutableStateOf(lane?.status ?: TaskStatus.Todo) }
    FormDialog(if (lane == null) "New lane" else "Edit lane", if (lane == null) "Add" else "Save", name.isNotBlank(), onDismiss, { onSave(name.trim(), status) }) {
        OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        Choice("Status", status.title, listOf(TaskStatus.Todo, TaskStatus.Doing, TaskStatus.Done).map { it.title }) { index ->
            status = listOf(TaskStatus.Todo, TaskStatus.Doing, TaskStatus.Done)[index]
        }
    }
}

@Composable
private fun DeleteLaneDialog(lane: Lane, lanes: List<Lane>, onDismiss: () -> Unit, onDelete: (Lane) -> Unit) {
    val others = lanes.filter { it.id != lane.id }
    var targetId by rememberSaveable(lane.id) { mutableStateOf((others.firstOrNull { it.status == lane.status } ?: others.firstOrNull())?.id) }
    val target = others.firstOrNull { it.id == targetId }
    FormDialog("Delete ${lane.name}?", "Delete", target != null, onDismiss, { target?.let(onDelete) }) {
        Text("Its work items move to another lane.")
        Choice("Move them to", target?.name ?: "", others.map { it.name }) { targetId = others[it].id }
    }
}

@Composable
private fun LabelDialog(label: TaskLabel?, onDismiss: () -> Unit, onSave: (String, String) -> Unit) {
    var name by rememberSaveable { mutableStateOf(label?.name.orEmpty()) }
    var color by rememberSaveable { mutableStateOf(label?.color?.ifBlank { null } ?: "blue") }
    FormDialog(if (label == null) "New label" else "Edit label", if (label == null) "Add" else "Save", name.isNotBlank(), onDismiss, { onSave(name.trim(), color) }) {
        OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        ColorChoice(color) { color = it }
    }
}

@Composable
private fun ModuleDialog(module: Module?, onDismiss: () -> Unit, onSave: (String, String) -> Unit) {
    var name by rememberSaveable { mutableStateOf(module?.name.orEmpty()) }
    var description by rememberSaveable { mutableStateOf(module?.description.orEmpty()) }
    FormDialog(if (module == null) "New module" else "Edit module", if (module == null) "Add" else "Save", name.isNotBlank(), onDismiss, { onSave(name.trim(), description.trim()) }) {
        OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(description, { description = it }, label = { Text("Description") }, minLines = 2, modifier = Modifier.fillMaxWidth())
    }
}

/** A labeled drop-down of choices: a read-only field that opens a menu when tapped. */
@Composable
fun Choice(label: String, value: String, choices: List<String>, onPick: (Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedTextField(
            value = value, onValueChange = {}, readOnly = true, label = { Text(label) },
            trailingIcon = { Icon(Icons.Filled.ArrowDropDown, null) },
            modifier = Modifier.fillMaxWidth(),
        )
        // Over the field, so a tap anywhere on it opens the menu.
        Box(Modifier.matchParentSize().clickable { open = true })
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            choices.forEachIndexed { index, choice ->
                DropdownMenuItem(text = { Text(choice) }, onClick = { open = false; onPick(index) })
            }
        }
    }
}
