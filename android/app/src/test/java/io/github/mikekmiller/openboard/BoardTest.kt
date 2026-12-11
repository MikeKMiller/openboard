package io.github.mikekmiller.openboard

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/** The phone's board against a real openboard-server: loading, every edit the screens make, other
 *  devices' changes arriving through the event stream, and the errors people see. */
class BoardTest {
    private lateinit var server: TempServer
    private lateinit var scope: CoroutineScope
    private val boards = mutableListOf<Board>()

    @Before
    fun start() {
        server = TempServer()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    }

    @After
    fun stop() {
        boards.forEach { it.stop() }
        scope.cancel()
        server.close()
    }

    private fun board(client: ServerClient = server.client()) = Board(client, scope).also { boards += it }

    /** A project made through another connection, as a computer would. */
    private fun project(name: String = "Website"): Project = runBlocking { Api(server.client()).createProject(name) }

    /** Waits for [condition] on the board's state, as the screens would see it. */
    private fun until(board: Board, what: String, condition: (BoardState) -> Boolean): BoardState = runBlocking {
        try {
            withTimeout(10_000) {
                while (!condition(board.state.value)) delay(25)
            }
        } catch (_: Exception) {
            fail("Timed out waiting for $what. State: ${board.state.value}")
        }
        board.state.value
    }

    @Test
    fun infoNamesTheTokenAndRefusesAgentTokens() = runBlocking<Unit> {
        val info = server.client().info()
        assertEquals("Test Phone", info.tokenName)
        assertEquals("app", info.tokenScope)
        val refused = runCatching { server.client(server.agentToken).info() }.exceptionOrNull()
        assertTrue(refused is ServerException && refused.kind == ServerException.Kind.Refused)
        val wrong = runCatching { server.client("obt_nope").info() }.exceptionOrNull()
        assertTrue(wrong is ServerException && wrong.kind == ServerException.Kind.Refused)
    }

    @Test
    fun anUnreachableServerSaysToCheckPangolin() = runBlocking<Unit> {
        val client = ServerClient("127.0.0.1:1", "obt_x")
        val error = runCatching { client.info() }.exceptionOrNull()
        assertTrue(error is ServerException && error.kind == ServerException.Kind.Connection)
        assertTrue(error!!.message!!.contains("Pangolin"))
        assertEquals(ConnectionState.Unreachable, client.state.value)
    }

    @Test
    fun addressesAndTokensAreChecked() {
        val noAddress = runCatching { ServerClient(" ", "obt_x") }.exceptionOrNull()
        assertTrue(noAddress is ServerException && noAddress.kind == ServerException.Kind.InvalidInput)
        val noToken = runCatching { ServerClient("server:8410", "") }.exceptionOrNull()
        assertTrue(noToken is ServerException && noToken.kind == ServerException.Kind.InvalidInput)
        assertEquals("http://server:8410/", ServerClient("server:8410/", "obt_x").baseUrl.toString())
        assertEquals("https://board.example.com/", ServerClient("https://board.example.com", "obt_x").baseUrl.toString())
    }

    @Test
    fun nextUpComesFromTheServerAndCustomizeSavesIt() {
        val made = project()
        val board = board().apply { start() }
        val todo = until(board, "the lanes") { it.dataOf(made.id).lanes.isNotEmpty() }.dataOf(made.id).lanes.first { it.status == TaskStatus.Todo }
        runBlocking {
            val api = Api(server.client())
            api.createTask(todo.id, "Header", false)
            api.createTask(todo.id, "Footer", false)
        }
        val state = until(board, "Next Up") { it.nextUpLanes().singleOrNull()?.tasks?.size == 2 }
        val lane = state.nextUpLanes().single()
        assertEquals(listOf("Header", "Footer"), lane.tasks.map { it.title })
        assertEquals(TaskStatus.Todo, lane.lane.status)

        var saved = false
        board.change({ setNextUpSettings(NextUpSettings(perLane = 1)) }) { saved = true }
        val after = until(board, "one per lane") { it.nextUpSettings.perLane == 1 && it.nextUpLanes().singleOrNull()?.tasks?.size == 1 }
        assertTrue(saved)
        assertEquals(2, after.nextUpLanes().single().total)

        board.change({ setNextUpSettings(NextUpSettings(statuses = emptyList())) })
        assertTrue(until(board, "the refusal") { it.error != null }.error!!.contains("lane"))
    }

    @Test
    fun loadsEveryProjectWithItsLanes() {
        val made = project()
        val board = board().apply { start() }
        val state = until(board, "the project") { it.loaded && it.projects.isNotEmpty() }
        assertEquals(listOf("Website"), state.projects.map { it.name })
        val lanes = state.dataOf(made.id).lanes
        assertEquals(TaskStatus.Backlog, lanes.first().status)
        assertTrue(lanes.any { it.status == TaskStatus.Done })
        assertEquals(ConnectionState.Connected, until(board, "the event stream") { it.connection == ConnectionState.Connected }.connection)
    }

    @Test
    fun everyEditReachesTheServerAndNamesThePhone() = runBlocking<Unit> {
        val made = project()
        val label = server.client().call("create_label", Api.args("project_id" to made.id, "name" to "Bug", "color" to "red"), TaskLabel.serializer())
        val board = board().apply { start() }
        var state = until(board, "the lanes") { it.dataOf(made.id).lanes.isNotEmpty() }
        val todo = state.dataOf(made.id).lanes.first { it.status == TaskStatus.Todo }
        val doing = state.dataOf(made.id).lanes.first { it.status == TaskStatus.Doing }

        board.add(todo, "  Fix the header  ")
        state = until(board, "the new item") { it.dataOf(made.id).tasks.isNotEmpty() }
        val task = state.dataOf(made.id).tasks.single()
        assertEquals("Fix the header", task.title)
        assertEquals("${made.key}-1", state.identifier(task))

        board.edit(task.id) { it.copy(title = "Fix the footer", priority = Priority.High, kind = TaskKind.Bug, dueDate = "2026-12-24", notes = "- [ ] check") }
        // The screen shows it at once, before the server answers.
        assertEquals("Fix the footer", board.state.value.task(task.id)!!.title)
        board.move(board.state.value.task(task.id)!!, doing)
        assertEquals(doing.id, board.state.value.task(task.id)!!.laneId)
        board.setLabels(board.state.value.task(task.id)!!, listOf(label.id))
        board.settle()

        val saved = server.client().call("tasks", Api.args("project_id" to made.id), kotlinx.serialization.builtins.ListSerializer(TaskItem.serializer())).single()
        assertEquals("Fix the footer", saved.title)
        assertEquals(Priority.High, saved.priority)
        assertEquals(TaskKind.Bug, saved.kind)
        assertEquals("2026-12-24", saved.dueDate)
        assertEquals("- [ ] check", saved.notes)
        assertEquals(doing.id, saved.laneId)
        assertEquals(TaskStatus.Doing, saved.status)
        assertEquals(listOf(label.id), saved.labelIds)

        val history = Api(server.client()).history(task.id)
        assertTrue(history.isNotEmpty())
        assertTrue(history.all { it.source == "Test Phone" })
        assertTrue(history.any { it.field == "status" })

        board.archive(board.state.value.task(task.id)!!)
        assertNull(board.state.value.task(task.id))
        board.settle()
        assertEquals(listOf(task.id), Api(server.client()).archivedTasks(made.id).map { it.id })
    }

    @Test
    fun anotherDevicesChangeShowsWithoutRefreshing() = runBlocking<Unit> {
        val made = project()
        val board = board().apply { start() }
        val state = until(board, "the lanes") { it.dataOf(made.id).lanes.isNotEmpty() && it.connection == ConnectionState.Connected }
        val lane = state.dataOf(made.id).lanes.first { it.status == TaskStatus.Todo }
        Api(server.client()).createTask(lane.id, "From the PC", false)
        until(board, "the PC's item") { it.dataOf(made.id).tasks.any { task -> task.title == "From the PC" } }
        Api(server.client()).createProject("Garden")
        until(board, "the PC's project") { it.projects.any { project -> project.name == "Garden" } }
    }

    @Test
    fun aRefusedEditShowsItsMessageAndTheServersStateComesBack() = runBlocking<Unit> {
        val made = project()
        val board = board().apply { start() }
        val state = until(board, "the lanes") { it.dataOf(made.id).lanes.isNotEmpty() }
        val lane = state.dataOf(made.id).lanes.first { it.status == TaskStatus.Todo }
        board.add(lane, "Real")
        val task = until(board, "the item") { it.dataOf(made.id).tasks.isNotEmpty() }.dataOf(made.id).tasks.single()
        // Another device deletes it; this phone's edit then fails.
        server.client().run("delete_task", Api.args("id" to task.id))
        board.save(task.copy(title = "Edited"))
        board.settle()
        val after = until(board, "the error and the refresh") { it.error != null && it.task(task.id) == null }
        assertNotNull(after.error)
        board.clearError()
        assertNull(board.state.value.error)
    }

    @Test
    fun editsReachTheServerInTheOrderTheyWereMade() = runBlocking<Unit> {
        val made = project()
        val board = board().apply { start() }
        val lane = until(board, "the lanes") { it.dataOf(made.id).lanes.isNotEmpty() }.dataOf(made.id).lanes.first()
        board.add(lane, "First")
        val task = until(board, "the item") { it.dataOf(made.id).tasks.isNotEmpty() }.dataOf(made.id).tasks.single()
        // Each save sends the whole item; any two out of order would leave an older title or notes behind.
        for (i in 1..30) {
            if (i % 2 == 0) board.edit(task.id) { it.copy(title = "Title $i") } else board.edit(task.id) { it.copy(notes = "Notes $i") }
        }
        board.settle()
        val saved = server.client().call("tasks", Api.args("project_id" to made.id), kotlinx.serialization.builtins.ListSerializer(TaskItem.serializer())).single()
        assertEquals("Title 30", saved.title)
        assertEquals("Notes 29", saved.notes)
    }

    @Test
    fun editsQueuedWhenTheBoardStopsStillReachTheServer() = runBlocking<Unit> {
        val made = project()
        val board = board().apply { start() }
        val lane = until(board, "the lanes") { it.dataOf(made.id).lanes.isNotEmpty() }.dataOf(made.id).lanes.first()
        board.add(lane, "Before")
        val task = until(board, "the item") { it.dataOf(made.id).tasks.isNotEmpty() }.dataOf(made.id).tasks.single()
        for (i in 1..10) board.edit(task.id) { it.copy(title = "Edit $i") }
        board.stop() // Change Server right after editing
        board.settle()
        val saved = server.client().call("tasks", Api.args("project_id" to made.id), kotlinx.serialization.builtins.ListSerializer(TaskItem.serializer())).single()
        assertEquals("Edit 10", saved.title)
    }

    @Test
    fun aBurstOfRefreshesLoadsOnce() = runBlocking<Unit> {
        project()
        val board = board().apply { start() }
        until(board, "the projects") { it.projects.isNotEmpty() }
        board.settle()
        repeat(50) { board.refresh() }
        // One waits in the queue (and at most one may be running).
        assertTrue("queued ${board.queuedOperations}", board.queuedOperations <= 2)
        board.settle()
        assertEquals(listOf("Website"), board.state.value.projects.map { it.name })
    }

    @Test
    fun assigningShowsAtOnceAndSavingKeepsTheAssignee() = runBlocking<Unit> {
        val made = project()
        val dana = server.client().call("create_assignee", Api.args("name" to "Dana", "kind" to "person", "color" to "teal"), Assignee.serializer())
        val claude = server.client().call("create_assignee", Api.args("name" to "Claude", "kind" to "agent", "color" to ""), Assignee.serializer())
        val board = board().apply { start() }
        val lane = until(board, "the lanes") { it.dataOf(made.id).lanes.isNotEmpty() && it.allAssignees.size == 2 }.dataOf(made.id).lanes.first()
        assertEquals(listOf("Dana", "Claude"), board.state.value.assignees.map { it.name })
        assertEquals("D", dana.initials)

        board.add(lane, "Fix")
        val task = until(board, "the item") { it.dataOf(made.id).tasks.isNotEmpty() }.dataOf(made.id).tasks.single()
        board.setAssignee(task, claude.id)
        assertEquals("Claude", board.state.value.assigneeOf(board.state.value.task(task.id)!!)?.name)
        // Saving other fields sends the whole item; the assignee stays.
        board.edit(task.id) { it.copy(title = "Fix it") }
        board.settle()
        val saved = server.client().call("tasks", Api.args("project_id" to made.id), kotlinx.serialization.builtins.ListSerializer(TaskItem.serializer())).single()
        assertEquals(claude.id, saved.assigneeId)
        assertEquals("Fix it", saved.title)
        assertTrue(Api(server.client()).history(task.id).any { it.field == "assignee" && it.newValue == "Claude" })

        board.setAssignee(board.state.value.task(task.id)!!, null)
        board.settle()
        assertNull(server.client().call("tasks", Api.args("project_id" to made.id), kotlinx.serialization.builtins.ListSerializer(TaskItem.serializer())).single().assigneeId)
    }

    @Test
    fun projectsLanesLabelsModulesAndPeopleAreManagedFromThePhone() = runBlocking<Unit> {
        val board = board().apply { start() }
        until(board, "the first load") { it.loaded }

        board.change({ createProject("Garden", "GDN", "🌱", "green") })
        var state = until(board, "the new project") { s -> s.projects.any { it.key == "GDN" } && s.dataOf(s.projects.first { it.key == "GDN" }.id).lanes.size == 4 }
        val garden = state.projects.first { it.key == "GDN" }
        assertEquals("🌱", garden.icon)
        board.change({ updateProject(garden.copy(name = "Allotment", notes = "Beds")) })
        until(board, "the rename") { s -> s.project(garden.id)?.name == "Allotment" }

        board.change({ createLane(garden.id, "Review", TaskStatus.Doing) })
        state = until(board, "the lane") { s -> s.dataOf(garden.id).lanes.any { it.name == "Review" } }
        val review = state.dataOf(garden.id).lanes.first { it.name == "Review" }
        board.change({ renameLane(review.id, "Checking") })
        board.change({ moveLane(review.id, 0) })
        state = until(board, "the moved lane") { s -> s.dataOf(garden.id).lanes.getOrNull(1)?.name == "Checking" }
        val done = state.dataOf(garden.id).lanes.first { it.status == TaskStatus.Done }
        board.change({ deleteLane(review.id, done.id) })
        until(board, "the deleted lane") { s -> s.dataOf(garden.id).lanes.none { it.id == review.id } }

        board.change({ createLabel(garden.id, "Weeds", "yellow") })
        state = until(board, "the label") { s -> s.dataOf(garden.id).labels.any { it.name == "Weeds" } }
        val weeds = state.dataOf(garden.id).labels.single()
        board.change({ updateLabel(weeds.copy(name = "Pests", color = "red")) })
        until(board, "the label edit") { s -> s.dataOf(garden.id).labels.single().let { it.name == "Pests" && it.color == "red" } }
        board.change({ deleteLabel(weeds.id) })
        until(board, "the label gone") { s -> s.dataOf(garden.id).labels.isEmpty() }

        board.change({ createModule(garden.id, "Spring", "Planting") })
        state = until(board, "the module") { s -> s.dataOf(garden.id).modules.any { it.name == "Spring" } }
        board.change({ deleteModule(state.dataOf(garden.id).modules.single().id) })
        until(board, "the module gone") { s -> s.dataOf(garden.id).modules.isEmpty() }

        board.change({ createAssignee("Codex", AssigneeKind.Agent, "orange") })
        state = until(board, "the agent") { s -> s.allAssignees.any { it.name == "Codex" } }
        val codex = state.allAssignees.single()
        board.change({ updateAssignee(codex.copy(archived = true)) })
        until(board, "the archived agent") { s -> s.assignees.isEmpty() && s.allAssignees.size == 1 }
        board.change({ deleteAssignee(codex.id) })
        until(board, "the agent gone") { s -> s.allAssignees.isEmpty() }

        board.change({ setProjectArchived(garden.id, true) })
        until(board, "the archived project") { s -> s.project(garden.id) == null }
        assertTrue(Api(server.client()).allProjects().any { it.id == garden.id && it.archived })
        board.change({ deleteProject(garden.id) })
        board.settle()
        assertTrue(Api(server.client()).allProjects().none { it.id == garden.id })
    }

    @Test
    fun aRefusedSetupChangeShowsItsMessage() = runBlocking<Unit> {
        val made = project()
        val board = board().apply { start() }
        until(board, "the project") { it.projects.isNotEmpty() }
        var afterwards = false
        board.change({ createLane(made.id, "Ideas", TaskStatus.Backlog) }) { afterwards = true }
        val error = until(board, "the refusal") { it.error != null }.error!!
        assertTrue(error, error.contains("backlog", ignoreCase = true))
        assertFalse("done runs only when the server took it", afterwards)
    }

    @Test
    fun blankTitlesAreNotSaved() = runBlocking<Unit> {
        val made = project()
        val board = board().apply { start() }
        val lane = until(board, "the lanes") { it.dataOf(made.id).lanes.isNotEmpty() }.dataOf(made.id).lanes.first()
        board.add(lane, "   ")
        board.add(lane, "Kept")
        val task = until(board, "the item") { it.dataOf(made.id).tasks.isNotEmpty() }.dataOf(made.id).tasks.single()
        board.save(task.copy(title = " "))
        board.settle()
        assertEquals("Kept", board.state.value.task(task.id)!!.title)
        assertFalse(board.state.value.dataOf(made.id).tasks.any { it.title.isBlank() })
    }

    @Test
    fun aBatchAnswersEachCallOnItsOwn() = runBlocking<Unit> {
        val made = project()
        val answers = server.client().batch(listOf(
            "lanes" to Api.args("project_id" to made.id),
            "lanes" to Api.args("project_id" to "missing"),
        ) + List(60) { "projects" to Api.args("include_archived" to false) })
        assertEquals(62, answers.size)
        assertTrue(answers[0].isSuccess)
        assertTrue(answers.drop(2).all { it.isSuccess })
    }
}
