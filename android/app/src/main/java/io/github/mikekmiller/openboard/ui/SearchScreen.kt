package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.Route
import io.github.mikekmiller.openboard.SearchResults
import io.github.mikekmiller.openboard.Session
import kotlinx.coroutines.delay

/** Search across every project, as ⌘K does on the Mac: projects and work items. */
@Composable
fun SearchScreen(model: AppViewModel, session: Session) {
    val state by session.board.state.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    var results by remember { mutableStateOf(SearchResults()) }
    val current = rememberUpdatedState(query)
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(query) {
        if (query.isBlank()) { results = SearchResults(); return@LaunchedEffect }
        delay(200)
        val asked = query
        // The answer may come after the query changed; only the answer to the current query shows.
        session.board.ask({ search(asked) }) { result -> result.onSuccess { if (current.value == asked) results = it } }
    }
    Screen(
        session,
        title = { Text("Search") },
        navigationIcon = { IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        onChangeServer = model::disconnect,
    ) {
        Column(Modifier.fillMaxSize()) {
            OutlinedTextField(query, { query = it }, placeholder = { Text("Search work items and projects") }, singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).focusRequester(focus))
            LazyColumn(Modifier.fillMaxSize()) {
                items(results.projects, key = { "p" + it.id }) { project ->
                    Item(leadingContent = { ProjectIcon(project) }, headlineContent = { Text(project.name) }, supportingContent = { Text("Project") },
                        modifier = Modifier.clickable { model.go(Route.Board(project.id)) })
                }
                items(results.tasks, key = { "t" + it.id }) { task ->
                    Item(
                        leadingContent = { Icon(task.kind.icon, task.kind.title, tint = task.status.color) },
                        headlineContent = { Text(task.title) },
                        supportingContent = { Text("${state.identifier(task)} · ${task.status.title}") },
                        modifier = Modifier.clickable { model.go(Route.Task(task.id)) },
                    )
                }
            }
        }
    }
}
