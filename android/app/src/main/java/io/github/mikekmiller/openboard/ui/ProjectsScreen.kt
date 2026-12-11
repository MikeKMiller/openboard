package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.PlaylistPlay
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.Route
import io.github.mikekmiller.openboard.Session
import io.github.mikekmiller.openboard.TaskStatus

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProjectsScreen(model: AppViewModel, session: Session) {
    val state by session.board.state.collectAsStateWithLifecycle()
    val board = session.board
    var menu by remember { mutableStateOf(false) }
    // Saveable, with ids for what's open, so a dialog and its draft survive rotation.
    var creating by rememberSaveable { mutableStateOf(false) }
    var editingId by rememberSaveable { mutableStateOf<String?>(null) }
    val editing = editingId?.let { state.project(it) }
    Screen(session, title = { Text("OpenBoard") }, actions = {
        IconButton(onClick = { model.go(Route.NextUp) }) { Icon(Icons.AutoMirrored.Filled.PlaylistPlay, "Next Up") }
        IconButton(onClick = { model.go(Route.Search) }) { Icon(Icons.Filled.Search, "Search") }
        Box {
            IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, "More") }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("Next Up") }, onClick = { menu = false; model.go(Route.NextUp) })
                DropdownMenuItem(text = { Text("People and Agents") }, onClick = { menu = false; model.go(Route.People) })
                DropdownMenuItem(text = { Text("Archived Projects") }, onClick = { menu = false; model.go(Route.ArchivedProjects) })
                DropdownMenuItem(text = { Text("Refresh") }, onClick = { menu = false; board.refresh() })
                DropdownMenuItem(text = { Text("Change Server…") }, onClick = { menu = false; model.disconnect() })
            }
        }
    }, onChangeServer = model::disconnect, floatingActionButton = {
        FloatingActionButton(onClick = { creating = true }) { Icon(Icons.Filled.Add, "New project") }
    }) {
        PullToRefreshBox(isRefreshing = false, onRefresh = { board.refresh() }, modifier = Modifier.fillMaxSize()) {
            if (state.loaded && state.projects.isEmpty()) {
                Empty("No projects yet", "Make one with +.")
            } else {
                LazyColumn(Modifier.fillMaxSize()) {
                    items(state.projects, key = { it.id }) { project ->
                        val open = state.dataOf(project.id).tasks.count { it.status != TaskStatus.Done }
                        val index = state.projects.indexOf(project)
                        Item(
                            leadingContent = { ProjectIcon(project) },
                            headlineContent = { Text(project.name) },
                            supportingContent = { Text(if (open == 1) "${project.key} · 1 open" else "${project.key} · $open open") },
                            trailingContent = {
                                RowMenu(project.name, listOf(
                                    "Edit" to { editingId = project.id },
                                    "Settings" to { model.go(Route.ProjectSettings(project.id)) },
                                    "Move up" to (if (index > 0) ({ board.change({ moveProject(project.id, index - 1) }) }) else null),
                                    "Move down" to (if (index < state.projects.lastIndex) ({ board.change({ moveProject(project.id, index + 1) }) }) else null),
                                    "Archive" to { board.change({ setProjectArchived(project.id, true) }) },
                                ))
                            },
                            modifier = Modifier.clickable { model.go(Route.Board(project.id)) },
                        )
                    }
                }
            }
        }
    }
    if (creating) ProjectDialog(null, onDismiss = { creating = false }) { draft ->
        board.change({ createProject(draft.name, draft.key, draft.icon, draft.color).let { made ->
            if (draft.notes.isNotBlank()) updateProject(made.copy(notes = draft.notes))
        } })
        creating = false
    }
    editing?.let { project ->
        ProjectDialog(project, onDismiss = { editingId = null }) { edited -> board.change({ updateProject(edited) }); editingId = null }
    }
}

/** A screen's frame: the top bar, the connection bar under it, and the board's error messages. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Screen(
    session: Session,
    title: @Composable () -> Unit,
    navigationIcon: @Composable () -> Unit = {},
    actions: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {},
    onChangeServer: () -> Unit,
    floatingActionButton: @Composable () -> Unit = {},
    content: @Composable () -> Unit,
) {
    val state by session.board.state.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    // One long-lived collector: clearing the error doesn't cancel the snackbar showing it, and errors
    // that come in while one shows wait their turn.
    LaunchedEffect(session) {
        session.board.state.map { it.error }.distinctUntilChanged().filterNotNull().collect { message ->
            session.board.clearError()
            snackbar.showSnackbar(message)
        }
    }
    Scaffold(
        topBar = {
            Column {
                TopAppBar(title = title, navigationIcon = navigationIcon, actions = actions)
                ConnectionBar(state.connection, onChangeServer)
            }
        },
        snackbarHost = { SnackbarHost(snackbar) },
        floatingActionButton = floatingActionButton,
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) { content() }
    }
}

@Composable
fun Empty(title: String, detail: String) {
    Column(Modifier.fillMaxSize().padding(androidx.compose.ui.unit.Dp(32f)), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
