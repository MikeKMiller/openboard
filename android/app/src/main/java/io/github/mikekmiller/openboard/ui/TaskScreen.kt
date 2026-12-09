package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.Priority
import io.github.mikekmiller.openboard.Session
import io.github.mikekmiller.openboard.TaskChange
import io.github.mikekmiller.openboard.TaskKind
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.delay

/** One work item: title and notes save after a 2 s pause and when leaving; everything else saves at once. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskScreen(model: AppViewModel, session: Session, taskId: String) {
    val state by session.board.state.collectAsStateWithLifecycle()
    val board = session.board
    val task = state.task(taskId)

    var title by rememberSaveable(taskId) { mutableStateOf(task?.title.orEmpty()) }
    var notes by rememberSaveable(taskId) { mutableStateOf(task?.notes.orEmpty()) }
    var editedTitle by rememberSaveable(taskId) { mutableStateOf(false) }
    var editedNotes by rememberSaveable(taskId) { mutableStateOf(false) }
    // Another device's change shows here unless this phone is in the middle of changing the same field.
    LaunchedEffect(task?.title) { if (!editedTitle) title = task?.title.orEmpty() }
    LaunchedEffect(task?.notes) { if (!editedNotes) notes = task?.notes.orEmpty() }

    fun saveText() {
        val newTitle = title.trim()
        if (editedTitle && newTitle.isNotEmpty()) board.edit(taskId) { it.copy(title = newTitle) }
        if (editedNotes) board.edit(taskId) { it.copy(notes = notes) }
        editedTitle = false
        editedNotes = false
    }
    val save by rememberUpdatedState(::saveText)
    LaunchedEffect(title, notes, editedTitle, editedNotes) {
        if (editedTitle || editedNotes) {
            delay(2_000)
            save()
        }
    }
    DisposableEffect(taskId) { onDispose { save() } }

    var deleting by rememberSaveable { mutableStateOf(false) }
    if (deleting && task != null) {
        ConfirmDialog("Delete ${state.identifier(task)}?", "It's deleted for good, with its history. Archive keeps it instead.", "Delete", { deleting = false }) {
            deleting = false
            save() // typing first, so nothing is sent for the item after it's gone
            board.change({ deleteTask(task.id) })
            model.back()
        }
    }
    Screen(
        session,
        title = { Text(task?.let { state.identifier(it) } ?: "Work item") },
        navigationIcon = { IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        actions = {
            if (task != null) {
                IconButton(onClick = { save(); board.archive(task); model.back() }) { Icon(Icons.Outlined.Archive, "Archive") }
                RowMenu("More", listOf("Delete…" to { deleting = true }))
            }
        },
        onChangeServer = model::disconnect,
    ) {
        if (task == null) {
            if (state.loaded) Empty("This work item is gone", "It was archived or deleted on another device.")
            return@Screen
        }
        val data = state.dataOf(task.projectId)
        Column(
            Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            OutlinedTextField(title, { title = it; editedTitle = true }, label = { Text("Title") }, modifier = Modifier.fillMaxWidth(),
                isError = title.isBlank())

            Properties {
                Picker("Status", data.lanes.firstOrNull { it.id == task.laneId }?.name ?: task.status.title, data.lanes.map { it.name }) { index ->
                    val lane = data.lanes[index]
                    if (lane.id != task.laneId) board.move(task, lane)
                }
                // People first, then agents; an archived assignee shows only on the items they already have.
                val current = state.assigneeOf(task)
                val people = state.assignees + listOfNotNull(current?.takeIf { it.archived })
                Picker("Assignee", current?.name ?: "Unassigned", listOf("Unassigned") + people.map { it.name }) { index ->
                    board.state.value.task(taskId)?.let { latest -> board.setAssignee(latest, people.getOrNull(index - 1)?.id) }
                }
                Picker("Priority", task.priority.title, Priority.entries.map { it.title }) { index ->
                    board.edit(taskId) { it.copy(priority = Priority.entries[index]) }
                }
                Picker("Type", task.kind.title, TaskKind.entries.map { it.title }) { index ->
                    board.edit(taskId) { it.copy(kind = TaskKind.entries[index]) }
                }
                if (data.modules.isNotEmpty()) {
                    val names = listOf("No module") + data.modules.map { it.name }
                    Picker("Module", data.modules.firstOrNull { it.id == task.moduleId }?.name ?: "No module", names) { index ->
                        board.edit(taskId) { it.copy(moduleId = data.modules.getOrNull(index - 1)?.id) }
                    }
                }
                DueDate(task.dueDate) { due -> board.edit(taskId) { it.copy(dueDate = due) } }
            }

            if (data.labels.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Labels", style = MaterialTheme.typography.titleSmall)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        data.labels.forEach { label ->
                            val on = label.id in task.labelIds
                            FilterChip(
                                selected = on,
                                onClick = {
                                    val ids = if (on) task.labelIds - label.id else task.labelIds + label.id
                                    board.setLabels(task, data.labels.map { it.id }.filter { it in ids })
                                },
                                label = { Text(label.name) },
                                leadingIcon = { Box(Modifier.size(8.dp).padding(0.dp)) { androidx.compose.foundation.Canvas(Modifier.size(8.dp)) { drawCircle(paletteColor(label.color)) } } },
                            )
                        }
                    }
                }
            }

            OutlinedTextField(notes, { notes = it; editedNotes = true }, label = { Text("Notes") },
                supportingText = { Text("Markdown") }, minLines = 6, modifier = Modifier.fillMaxWidth())

            History(session, taskId, task)
        }
    }
}

private val ValuePadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp)

@Composable
private fun Properties(content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) { content() }
}

/** A row with the property's name and its value; tapping the value lists the choices. */
@Composable
private fun Picker(name: String, value: String, choices: List<String>, onPick: (Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.width(96.dp))
        Box {
            TextButton(onClick = { open = true }, contentPadding = ValuePadding, modifier = Modifier.defaultMinSize(minWidth = 1.dp)) { Text(value) }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                choices.forEachIndexed { index, choice ->
                    DropdownMenuItem(text = { Text(choice) }, onClick = { open = false; onPick(index) })
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DueDate(due: String?, onChange: (String?) -> Unit) {
    var picking by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("Due", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.width(96.dp))
        TextButton(onClick = { picking = true }, contentPadding = ValuePadding, modifier = Modifier.defaultMinSize(minWidth = 1.dp)) { Text(formatDue(due) ?: "No due date") }
        if (due != null) TextButton(onClick = { onChange(null) }) { Text("Clear") }
    }
    if (picking) {
        val initial = due?.let { runCatching { LocalDate.parse(it).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }.getOrNull() }
        val picker = rememberDatePickerState(initialSelectedDateMillis = initial)
        DatePickerDialog(
            onDismissRequest = { picking = false },
            confirmButton = {
                TextButton(onClick = {
                    picking = false
                    picker.selectedDateMillis?.let { onChange(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()) }
                }) { Text("OK") }
            },
            dismissButton = { TextButton(onClick = { picking = false }) { Text("Cancel") } },
        ) { DatePicker(picker) }
    }
}

/** The item's change history, newest first, with who made each change. */
@Composable
private fun History(session: Session, taskId: String, task: io.github.mikekmiller.openboard.TaskItem) {
    var changes by remember(taskId) { mutableStateOf<List<TaskChange>?>(null) }
    // Reload when the item changes, so this phone's own edits show too.
    LaunchedEffect(taskId, task) {
        session.board.ask({ history(taskId) }) { result -> result.onSuccess { changes = it.sortedByDescending { change -> change.at } } }
    }
    val list = changes ?: return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalDivider()
        Text("History", style = MaterialTheme.typography.titleSmall)
        if (list.isEmpty()) Text("No changes yet.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val format = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault())
        list.take(50).forEach { change ->
            Column {
                Text(describe(change), style = MaterialTheme.typography.bodyMedium)
                val time = format.format(Instant.ofEpochMilli(change.at))
                Text(if (change.source.isBlank()) time else "$time · ${change.source}",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Spacer(Modifier.size(24.dp))
    }
}

private fun describe(change: TaskChange): String {
    val field = change.field.replace('_', ' ').replaceFirstChar { it.uppercase() }
    return when {
        change.field == "created" -> "Created"
        change.field == "notes" -> "Changed the notes"
        change.oldValue.isBlank() -> "$field set to ${change.newValue}"
        change.newValue.isBlank() -> "$field cleared (was ${change.oldValue})"
        else -> "$field: ${change.oldValue} → ${change.newValue}"
    }
}
