package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.Assignee
import io.github.mikekmiller.openboard.AssigneeKind
import io.github.mikekmiller.openboard.Project
import io.github.mikekmiller.openboard.Route
import io.github.mikekmiller.openboard.Session
import io.github.mikekmiller.openboard.TaskItem
import io.github.mikekmiller.openboard.TaskStatus

/** People and agents work is assigned to, shared by every project: add, change, reorder, archive, delete. */
@Composable
fun PeopleScreen(model: AppViewModel, session: Session) {
    val state by session.board.state.collectAsStateWithLifecycle()
    val board = session.board
    // Saveable, with ids for what's open, so a dialog and its draft survive rotation.
    var editingId by rememberSaveable { mutableStateOf<String?>(null) }
    var adding by rememberSaveable { mutableStateOf(false) }
    var deletingId by rememberSaveable { mutableStateOf<String?>(null) }
    val all = state.allAssignees
    val editing = all.firstOrNull { it.id == editingId }
    val deleting = all.firstOrNull { it.id == deletingId }

    Screen(
        session,
        title = { Text("People and agents") },
        navigationIcon = { IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        onChangeServer = model::disconnect,
        floatingActionButton = { FloatingActionButton(onClick = { adding = true }) { Icon(Icons.Filled.Add, "Add someone") } },
    ) {
        if (state.loaded && all.isEmpty()) {
            Empty("No one yet", "Add the people and agents you give work to. Nobody signs in: they're names.")
            return@Screen
        }
        LazyColumn(Modifier.fillMaxSize()) {
            items(all, key = { it.id }) { person ->
                val index = all.indexOf(person)
                val open = state.data.values.sumOf { data -> data.tasks.count { it.assigneeId == person.id && it.status != TaskStatus.Done } }
                Item(
                    leadingContent = { Avatar(person, 32.dp) },
                    headlineContent = { Text(person.name) },
                    supportingContent = {
                        Text(listOfNotNull(person.kind.title, if (person.archived) "Archived" else null, if (open == 1) "1 open item" else "$open open items").joinToString(" · "))
                    },
                    trailingContent = {
                        RowMenu(person.name, listOf(
                            "Edit" to { editingId = person.id },
                            (if (person.archived) "Restore" else "Archive") to { board.change({ updateAssignee(person.copy(archived = !person.archived)) }) },
                            "Move up" to (if (index > 0) ({ board.change({ setAssigneeOrder(all.map { it.id }.toMutableList().apply { add(index - 1, removeAt(index)) }) }) }) else null),
                            "Move down" to (if (index < all.lastIndex) ({ board.change({ setAssigneeOrder(all.map { it.id }.toMutableList().apply { add(index + 1, removeAt(index)) }) }) }) else null),
                            "Delete…" to { deletingId = person.id },
                        ))
                    },
                )
            }
        }
    }

    if (adding) PersonDialog(null, onDismiss = { adding = false }) { name, kind, color, icon ->
        board.change({
            val made = createAssignee(name, kind, color)
            if (icon.isNotBlank()) updateAssignee(made.copy(icon = icon))
        })
        adding = false
    }
    editing?.let { person ->
        PersonDialog(person, onDismiss = { editingId = null }) { name, kind, color, icon ->
            board.change({ updateAssignee(person.copy(name = name, kind = kind, color = color, icon = icon)) })
            editingId = null
        }
    }
    deleting?.let { person ->
        ConfirmDialog("Delete ${person.name}?", "Their work items become unassigned. Archive keeps them assigned instead.", "Delete", { deletingId = null }) {
            board.change({ deleteAssignee(person.id) }); deletingId = null
        }
    }
}

@Composable
private fun PersonDialog(person: Assignee?, onDismiss: () -> Unit, onSave: (String, AssigneeKind, String, String) -> Unit) {
    var name by rememberSaveable { mutableStateOf(person?.name.orEmpty()) }
    var kind by rememberSaveable { mutableStateOf(person?.kind ?: AssigneeKind.Person) }
    var color by rememberSaveable { mutableStateOf(person?.color?.ifBlank { null } ?: "teal") }
    var icon by rememberSaveable { mutableStateOf(person?.icon.orEmpty()) }
    FormDialog(if (person == null) "Add someone" else "Edit ${person.name}", if (person == null) "Add" else "Save", name.isNotBlank(), onDismiss,
        { onSave(name.trim(), kind, color, icon.trim()) }) {
        OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        Choice("Kind", kind.title, AssigneeKind.entries.map { it.title }) { kind = AssigneeKind.entries[it] }
        OutlinedTextField(icon, { icon = it }, label = { Text("Emoji (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        ColorChoice(color) { color = it }
    }
}

/** Archived projects: restore one to the list, or delete it for good. */
@Composable
fun ArchivedProjectsScreen(model: AppViewModel, session: Session) {
    val state by session.board.state.collectAsStateWithLifecycle()
    val board = session.board
    var archived by remember { mutableStateOf<List<Project>?>(null) }
    var deletingId by rememberSaveable { mutableStateOf<String?>(null) }
    val deleting = archived?.firstOrNull { it.id == deletingId }
    // Reload after every refresh: a change here, or on another device, archived projects included.
    LaunchedEffect(state.loads) {
        board.ask({ allProjects().filter { it.archived } }) { result -> result.onSuccess { archived = it } }
    }
    Screen(
        session,
        title = { Text("Archived projects") },
        navigationIcon = { IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        onChangeServer = model::disconnect,
    ) {
        val list = archived ?: return@Screen
        if (list.isEmpty()) {
            Empty("No archived projects", "Archive a project from its settings; it comes back here.")
            return@Screen
        }
        LazyColumn(Modifier.fillMaxSize()) {
            items(list, key = { it.id }) { project ->
                Item(
                    leadingContent = { ProjectIcon(project) },
                    headlineContent = { Text(project.name) },
                    supportingContent = { Text(project.key) },
                    trailingContent = {
                        RowMenu(project.name, listOf(
                            "Restore" to { board.change({ setProjectArchived(project.id, false) }) },
                            "Delete…" to { deletingId = project.id },
                        ))
                    },
                )
            }
        }
    }
    deleting?.let { project ->
        ConfirmDialog("Delete ${project.name}?", "Every work item in it, with its history, is deleted for good.", "Delete", { deletingId = null }) {
            board.change({ deleteProject(project.id) }) { archived = archived?.filter { it.id != project.id } }; deletingId = null
        }
    }
}

/** A project's archived work items: restore one to its lane, or delete it for good. */
@Composable
fun ArchivedItemsScreen(model: AppViewModel, session: Session, projectId: String) {
    val state by session.board.state.collectAsStateWithLifecycle()
    val board = session.board
    var items by remember { mutableStateOf<List<TaskItem>?>(null) }
    var deletingId by rememberSaveable { mutableStateOf<String?>(null) }
    val deleting = items?.firstOrNull { it.id == deletingId }
    LaunchedEffect(state.loads) {
        board.ask({ archivedTasks(projectId) }) { result -> result.onSuccess { items = it } }
    }
    Screen(
        session,
        title = { Text("Archived items") },
        navigationIcon = { IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        onChangeServer = model::disconnect,
    ) {
        val list = items ?: return@Screen
        if (list.isEmpty()) {
            Empty("No archived items", "Archived work items leave the board and wait here.")
            return@Screen
        }
        LazyColumn(Modifier.fillMaxSize()) {
            items(list, key = { it.id }) { task ->
                Item(
                    leadingContent = { Icon(task.kind.icon, task.kind.title, tint = task.status.color) },
                    headlineContent = { Text(task.title) },
                    supportingContent = { Text("${state.identifier(task)} · ${task.status.title}") },
                    trailingContent = {
                        RowMenu(task.title, listOf(
                            "Restore" to { board.change({ restoreTask(task.id) }) },
                            "Delete…" to { deletingId = task.id },
                        ))
                    },
                )
            }
        }
    }
    deleting?.let { task ->
        ConfirmDialog("Delete ${state.identifier(task)}?", "It's deleted for good, with its history.", "Delete", { deletingId = null }) {
            board.change({ deleteTask(task.id) }) { items = items?.filter { it.id != task.id } }; deletingId = null
        }
    }
}
