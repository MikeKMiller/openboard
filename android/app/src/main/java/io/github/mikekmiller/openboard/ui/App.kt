package io.github.mikekmiller.openboard.ui

import androidx.compose.runtime.Composable
import io.github.mikekmiller.openboard.AppViewModel
import io.github.mikekmiller.openboard.Route

@Composable
fun App(model: AppViewModel) {
    val session = model.session
    if (session == null) {
        ConnectScreen(model)
        return
    }
    when (val route = model.routes.last()) {
        Route.Projects -> ProjectsScreen(model, session)
        is Route.Board -> BoardScreen(model, session, route.projectId)
        is Route.Task -> TaskScreen(model, session, route.taskId)
        Route.Search -> SearchScreen(model, session)
    }
}
