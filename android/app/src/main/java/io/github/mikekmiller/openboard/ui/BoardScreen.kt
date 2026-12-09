package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.BoardState
import io.github.mikekmiller.openboard.Lane
import io.github.mikekmiller.openboard.Route
import io.github.mikekmiller.openboard.Session
import io.github.mikekmiller.openboard.TaskItem
import kotlinx.coroutines.launch

/** A project's board: one page per lane (Backlog first), swiped side to side, with its work items in order. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BoardScreen(model: AppViewModel, session: Session, projectId: String) {
    val state by session.board.state.collectAsStateWithLifecycle()
    val project = state.project(projectId)
    val data = state.dataOf(projectId)
    val lanes = data.lanes
    // Open on the first To Do lane: the board's work, with Backlog one swipe to the left.
    var page by rememberSaveable(projectId) { mutableStateOf(lanes.indexOfFirst { it.status == io.github.mikekmiller.openboard.TaskStatus.Todo }.coerceAtLeast(0)) }
    val pager = rememberPagerState(initialPage = page) { lanes.size }
    val scope = rememberCoroutineScope()
    var adding by rememberSaveable { mutableStateOf(false) }
    var filtering by rememberSaveable { mutableStateOf(false) }
    val saved = model.filters[projectId] ?: io.github.mikekmiller.openboard.Filters()
    // Drop what was deleted since it was picked, or the board would filter on something no item has.
    val filters = if (!state.loaded) saved else saved.within(
        data.labels.mapTo(mutableSetOf()) { it.id }, data.modules.mapTo(mutableSetOf()) { it.id }, state.allAssignees.mapTo(mutableSetOf()) { it.id })
    LaunchedEffect(filters) { if (filters != saved) { if (filters.count == 0) model.filters.remove(projectId) else model.filters[projectId] = filters } }
    LaunchedEffect(pager.currentPage) { page = pager.currentPage }

    Screen(
        session,
        title = { Text(project?.name ?: "Project", maxLines = 1, overflow = TextOverflow.Ellipsis) },
        navigationIcon = { IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        actions = {
            IconButton(onClick = { filtering = true }) {
                androidx.compose.material3.BadgedBox(badge = { if (filters.count > 0) androidx.compose.material3.Badge { Text("${filters.count}") } }) {
                    Icon(Icons.Filled.FilterList, "Filters")
                }
            }
            RowMenu("More", listOf(
                "Project Settings" to { model.go(Route.ProjectSettings(projectId)) },
                "Archived Items" to { model.go(Route.ArchivedItems(projectId)) },
                "Clear Filters" to (if (filters.count > 0) ({ model.filters.remove(projectId); Unit }) else null),
            ))
        },
        onChangeServer = model::disconnect,
        floatingActionButton = {
            if (lanes.isNotEmpty()) FloatingActionButton(onClick = { adding = true }) { Icon(Icons.Filled.Add, "New work item") }
        },
    ) {
        if (project == null) {
            if (state.loaded) Empty("This project is gone", "It was archived or deleted on another device.")
            return@Screen
        }
        Column(Modifier.fillMaxSize()) {
            if (lanes.isNotEmpty()) {
                PrimaryScrollableTabRow(selectedTabIndex = pager.currentPage.coerceIn(0, lanes.lastIndex), edgePadding = 8.dp) {
                    lanes.forEachIndexed { index, lane ->
                        val count = data.tasks.count { it.laneId == lane.id && filters.matches(it) }
                        Tab(
                            selected = pager.currentPage == index,
                            onClick = { scope.launch { pager.animateScrollToPage(index) } },
                            text = { Text(if (count > 0) "${lane.name}  $count" else lane.name) },
                        )
                    }
                }
            }
            HorizontalPager(state = pager, modifier = Modifier.fillMaxSize(), key = { lanes.getOrNull(it)?.id ?: it }) { index ->
                val lane = lanes.getOrNull(index) ?: return@HorizontalPager
                val tasks = data.tasks.filter { it.laneId == lane.id && filters.matches(it) }
                if (tasks.isEmpty()) {
                    Empty("Nothing in ${lane.name}", "Add a work item with +, or move one here.")
                } else {
                    LazyColumn(
                        Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(tasks, key = { it.id }) { task ->
                            TaskCard(state, task, lanes, onOpen = { model.go(Route.Task(task.id)) },
                                onMove = { target -> session.board.move(task, target) })
                        }
                    }
                }
            }
        }
    }

    if (filtering) FilterSheet(state, projectId, filters, onDismiss = { filtering = false }) { model.filters[projectId] = it }
    if (adding) {
        val lane = lanes.getOrNull(pager.currentPage)
        if (lane == null) adding = false
        else AddTaskDialog(lane, onDismiss = { adding = false }) { title ->
            session.board.add(lane, title)
            adding = false
        }
    }
}

/** A work item on the board. Tap opens it; a long press moves it to another lane. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun TaskCard(state: BoardState, task: TaskItem, lanes: List<Lane>, onOpen: () -> Unit, onMove: (Lane) -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val labels = state.dataOf(task.projectId).labels.filter { it.id in task.labelIds }
    val module = state.dataOf(task.projectId).modules.firstOrNull { it.id == task.moduleId }
    Box {
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
            modifier = Modifier.fillMaxWidth().combinedClickable(onClick = onOpen, onLongClick = { menu = true }),
        ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(task.kind.icon, task.kind.title, Modifier.size(16.dp), tint = task.status.color)
                    Spacer(Modifier.width(6.dp))
                    Text(state.identifier(task), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.weight(1f))
                    if (task.priority.rank > 0) PriorityIcon(task.priority)
                }
                Text(task.title, style = MaterialTheme.typography.bodyLarge, maxLines = 3, overflow = TextOverflow.Ellipsis)
                val due = formatDue(task.dueDate)
                val assignee = state.assigneeOf(task)
                if (labels.isNotEmpty() || due != null || module != null || assignee != null) {
                    Row(verticalAlignment = Alignment.Bottom) {
                    androidx.compose.foundation.layout.FlowRow(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        labels.forEach { LabelChip(it) }
                        module?.let { Text(it.name, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        due?.let {
                            Text(it, style = MaterialTheme.typography.labelSmall,
                                color = if (isOverdue(task.dueDate, task.status)) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    // Who is on it; larger while In Progress, so who is working on what reads at a glance.
                    assignee?.let { Avatar(it, if (task.status == io.github.mikekmiller.openboard.TaskStatus.Doing) 26.dp else 22.dp) }
                    }
                }
            }
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            Text("Move to", style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            HorizontalDivider()
            lanes.filter { it.id != task.laneId }.forEach { lane ->
                DropdownMenuItem(text = { Text(lane.name) }, onClick = { menu = false; onMove(lane) })
            }
        }
    }
}

@Composable
fun AddTaskDialog(lane: Lane, onDismiss: () -> Unit, onAdd: (String) -> Unit) {
    var title by rememberSaveable { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("New work item in ${lane.name}") },
        text = {
            OutlinedTextField(title, { title = it }, label = { Text("Title") }, singleLine = true,
                modifier = Modifier.fillMaxWidth().focusRequester(focus),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { if (title.isNotBlank()) onAdd(title) }),
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Done))
        },
        confirmButton = { TextButton(onClick = { onAdd(title) }, enabled = title.isNotBlank()) { Text("Add") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/** The board's Filters, as on the desktop: type, priority, labels, module, and assignee. Empty shows all. */
@OptIn(ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun FilterSheet(state: BoardState, projectId: String, filters: io.github.mikekmiller.openboard.Filters, onDismiss: () -> Unit, onChange: (io.github.mikekmiller.openboard.Filters) -> Unit) {
    val data = state.dataOf(projectId)
    androidx.compose.material3.ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 32.dp).verticalScroll(androidx.compose.foundation.rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Filters", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                if (filters.count > 0) TextButton(onClick = { onChange(io.github.mikekmiller.openboard.Filters()) }) { Text("Clear") }
            }
            FilterGroup("Type", io.github.mikekmiller.openboard.TaskKind.entries.map { it.title to (it in filters.kinds) }) { index ->
                val kind = io.github.mikekmiller.openboard.TaskKind.entries[index]
                onChange(filters.copy(kinds = filters.kinds.toggled(kind)))
            }
            FilterGroup("Priority", io.github.mikekmiller.openboard.Priority.entries.map { it.title to (it in filters.priorities) }) { index ->
                val priority = io.github.mikekmiller.openboard.Priority.entries[index]
                onChange(filters.copy(priorities = filters.priorities.toggled(priority)))
            }
            if (data.labels.isNotEmpty()) FilterGroup("Labels", data.labels.map { it.name to (it.id in filters.labels) }) { index ->
                onChange(filters.copy(labels = filters.labels.toggled(data.labels[index].id)))
            }
            if (data.modules.isNotEmpty()) FilterGroup("Module", data.modules.map { it.name to (it.id == filters.module) }) { index ->
                val id = data.modules[index].id
                onChange(filters.copy(module = if (filters.module == id) null else id))
            }
            if (state.allAssignees.isNotEmpty()) {
                val people = listOf("Unassigned" to io.github.mikekmiller.openboard.Filters.UNASSIGNED) + state.assignees.map { it.name to it.id }
                FilterGroup("Assignee", people.map { (name, id) -> name to (id in filters.assignees) }) { index ->
                    onChange(filters.copy(assignees = filters.assignees.toggled(people[index].second)))
                }
            }
        }
    }
}

private fun <T> Set<T>.toggled(value: T) = if (value in this) this - value else this + value

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun FilterGroup(title: String, choices: List<Pair<String, Boolean>>, onToggle: (Int) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            choices.forEachIndexed { index, (name, on) ->
                androidx.compose.material3.FilterChip(selected = on, onClick = { onToggle(index) }, label = { Text(name) })
            }
        }
    }
}
