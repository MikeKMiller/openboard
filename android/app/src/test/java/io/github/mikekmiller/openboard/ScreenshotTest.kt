package io.github.mikekmiller.openboard

import android.app.Application
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import io.github.mikekmiller.openboard.ui.App
import io.github.mikekmiller.openboard.ui.OpenBoardTheme
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Every screen against a seeded server, light and dark, saved to build/screenshots to look at. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class ScreenshotTest {
    @get:Rule val compose = createComposeRule()
    private val server = TempServer()

    @After
    fun stop() = server.close()

    private fun seed(): Pair<Project, TaskItem> = runBlocking {
        val api = Api(server.client())
        val project = api.createProject("Website")
        api.createProject("Garden")
        api.createProject("Home Office")
        val lanes = server.client().call("lanes", Api.args("project_id" to project.id), kotlinx.serialization.builtins.ListSerializer(Lane.serializer()))
        val todo = lanes.first { it.status == TaskStatus.Todo }
        val doing = lanes.first { it.status == TaskStatus.Doing }
        val bug = server.client().call("create_label", Api.args("project_id" to project.id, "name" to "Bug", "color" to "red"), TaskLabel.serializer())
        val design = server.client().call("create_label", Api.args("project_id" to project.id, "name" to "Design", "color" to "purple"), TaskLabel.serializer())
        val dana = server.client().call("create_assignee", Api.args("name" to "Dana Kim", "kind" to "person", "color" to "teal"), Assignee.serializer())
        val claude = server.client().call("create_assignee", Api.args("name" to "Claude", "kind" to "agent", "color" to "orange"), Assignee.serializer())
        val header = api.createTask(todo.id, "Fix the header on small screens", false)
        api.updateTask(header.copy(priority = Priority.High, kind = TaskKind.Bug, dueDate = "2026-12-01", notes = "The menu overlaps the logo below 400 px.\n\n- [ ] check Safari"))
        api.setTaskLabels(header.id, listOf(bug.id, design.id))
        api.setTaskAssignee(header.id, dana.id)
        val pricing = api.createTask(todo.id, "Write the pricing page", false)
        api.updateTask(pricing.copy(priority = Priority.Medium, kind = TaskKind.Feature, dueDate = "2027-01-15"))
        api.setTaskLabels(pricing.id, listOf(design.id))
        api.createTask(todo.id, "Compress the hero images", false)
        val urgent = api.createTask(todo.id, "Renew the TLS certificate", true)
        api.updateTask(urgent.copy(priority = Priority.Urgent))
        val moved = api.createTask(todo.id, "Set up analytics", false)
        api.moveTask(moved.id, doing.id, 0)
        api.setTaskAssignee(moved.id, claude.id)
        api.setTaskAssignee(urgent.id, claude.id)
        project to header
    }

    private fun shoot(name: String, route: Route?, dark: Boolean, seeded: Boolean = true) {
        if (dark) RuntimeEnvironment.setQualifiers("+night")
        val model = AppViewModel(ApplicationProvider.getApplicationContext<Application>())
        if (seeded) {
            model.open(server.client())
            route?.let(model::go)
        }
        compose.setContent { OpenBoardTheme { App(model) } }
        if (seeded) {
            compose.waitUntil(15_000) {
                val state = model.session!!.board.state.value
                state.loaded && state.projects.isNotEmpty() && state.connection == ConnectionState.Connected
            }
        }
        compose.waitForIdle()
        Thread.sleep(300)
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/screenshots/$name-${if (dark) "dark" else "light"}.png")
        model.session?.board?.stop()
    }

    @Test fun connectLight() = shoot("connect", null, dark = false, seeded = false)
    @Test fun connectDark() = shoot("connect", null, dark = true, seeded = false)
    @Test fun projectsLight() { seed(); shoot("projects", null, dark = false) }
    @Test fun projectsDark() { seed(); shoot("projects", null, dark = true) }
    @Test fun boardLight() { val (project, _) = seed(); shoot("board", Route.Board(project.id), dark = false) }
    @Test fun boardDark() { val (project, _) = seed(); shoot("board", Route.Board(project.id), dark = true) }
    @Test fun taskLight() { val (_, task) = seed(); shoot("task", Route.Task(task.id), dark = false) }
    @Test fun taskDark() { val (_, task) = seed(); shoot("task", Route.Task(task.id), dark = true) }
    @Test fun settingsLight() { val (project, _) = seed(); shoot("project-settings", Route.ProjectSettings(project.id), dark = false) }
    @Test fun settingsDark() { val (project, _) = seed(); shoot("project-settings", Route.ProjectSettings(project.id), dark = true) }
    @Test fun peopleLight() { seed(); shoot("people", Route.People, dark = false) }
    @Test fun peopleDark() { seed(); shoot("people", Route.People, dark = true) }
    @Test fun nextUpLight() { seed(); shoot("next-up", Route.NextUp, dark = false) }
    @Test fun nextUpDark() { seed(); shoot("next-up", Route.NextUp, dark = true) }
}
