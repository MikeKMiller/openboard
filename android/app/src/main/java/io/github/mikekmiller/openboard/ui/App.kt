package io.github.mikekmiller.openboard.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.Route

@Composable
fun App(model: AppViewModel) {
    val session = model.session
    if (session == null) {
        ConnectScreen(model)
        return
    }
    // Each screen keeps its saved state (the board's lane, the search query) while another screen is
    // over it, so Back returns to it as it was.
    val saved = rememberSaveableStateHolder()
    val keys = model.routes.mapIndexed { index, route -> "$index:$route" }
    val known = remember { mutableSetOf<String>() }
    SideEffect {
        // A screen taken off the stack forgets its state, so opening it again starts fresh.
        (known - keys.toSet()).forEach(saved::removeState)
        known.retainAll(keys.toSet())
        known += keys
    }
    val route = model.routes.last()
    saved.SaveableStateProvider(keys.last()) {
        when (route) {
            Route.Projects -> ProjectsScreen(model, session)
            is Route.Board -> BoardScreen(model, session, route.projectId)
            is Route.Task -> TaskScreen(model, session, route.taskId)
            Route.Search -> SearchScreen(model, session)
            is Route.ProjectSettings -> ProjectSettingsScreen(model, session, route.projectId)
            is Route.ArchivedItems -> ArchivedItemsScreen(model, session, route.projectId)
            Route.ArchivedProjects -> ArchivedProjectsScreen(model, session)
            Route.People -> PeopleScreen(model, session)
            Route.NextUp -> NextUpScreen(model, session)
        }
    }
}
