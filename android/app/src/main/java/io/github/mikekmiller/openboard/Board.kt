package io.github.mikekmiller.openboard

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.combine
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.KSerializer
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/** One lane on Next Up, ready to show. */
data class NextUpShown(val project: Project, val lane: Lane, val tasks: List<TaskItem>, val total: Int)

/** What the screens show: every project and its contents as the last refresh loaded them, changed at once
 *  by this phone's edits ahead of the server. */
data class BoardState(
    val projects: List<Project> = emptyList(),
    val data: Map<String, ProjectData> = emptyMap(),
    val connection: ConnectionState = ConnectionState.Connecting,
    val loaded: Boolean = false,
    /** A message to show once, then clear with [Board.clearError]. */
    val error: String? = null,
    /** Every person and agent, archived ones too, so old items still show who did them. */
    val allAssignees: List<Assignee> = emptyList(),
    /** Counts the refreshes applied, so screens that load more (archived lists) load again after each. */
    val loads: Int = 0,
    /** Next Up as the server worked it out, and the settings it was worked out with. */
    val nextUp: List<NextUpLane> = emptyList(),
    val nextUpSettings: NextUpSettings = NextUpSettings(),
) {
    /** Next Up's lanes with their work items as this phone has them now, so an edit shows before
     *  the server's next answer. Lanes left with nothing are skipped. */
    fun nextUpLanes(): List<NextUpShown> = nextUp.mapNotNull { entry ->
        val project = project(entry.projectId) ?: return@mapNotNull null
        val data = dataOf(entry.projectId)
        val lane = data.lanes.firstOrNull { it.id == entry.laneId } ?: return@mapNotNull null
        val tasks = entry.tasks.mapNotNull { task -> data.tasks.firstOrNull { it.id == task.id } }.filter { it.laneId == lane.id }
        if (tasks.isEmpty()) null else NextUpShown(project, lane, tasks, entry.total)
    }

    /** The people and agents work can be assigned to now: people first, then agents. */
    val assignees: List<Assignee> get() = allAssignees.filter { !it.archived }.sortedBy { it.kind }
    fun assigneeOf(task: TaskItem) = task.assigneeId?.let { id -> allAssignees.firstOrNull { it.id == id } }
    fun project(id: String) = projects.firstOrNull { it.id == id }
    fun dataOf(projectId: String) = data[projectId] ?: ProjectData()
    fun task(id: String) = data.values.firstNotNullOfOrNull { project -> project.tasks.firstOrNull { it.id == id } }
    fun identifier(task: TaskItem) = "${project(task.projectId)?.key.orEmpty()}-${task.number}"
}

/**
 * The phone's model of the server, with the same rules as the Windows app (`AppModel.Server.cs`):
 * - Store work runs in order, one whole operation at a time (a FIFO queue with one worker), so edits reach the server in the order they were made.
 * - A refresh loads every project's lanes, labels, modules, and work items in one batch, so opening a
 *   project needs no round trip.
 * - Edits change [state] first and are sent after; a failure shows its message and a refresh puts the
 *   server's state back.
 * - A refresh that started before an edit, or finishes while edits are still on their way, is dropped,
 *   so it can't undo what the screen already shows.
 * - Each refresh remembers the server's revision from before it loaded; a newer revision (another device,
 *   an agent) brings another refresh.
 */
class Board(private val client: ServerClient, private val scope: CoroutineScope) {
    private val api = Api(client)
    /** Store work, run one whole operation at a time in the order it was queued. A dispatcher limited to one
     *  thread wouldn't do: it lets the next operation start while one waits on the network. */
    private val queue = Channel<suspend () -> Unit>(Channel.UNLIMITED)
    private val queued = AtomicInteger(0)
    private val refreshQueued = java.util.concurrent.atomic.AtomicBoolean(false)
    private val worker = scope.launch(Dispatchers.IO) {
        for (operation in queue) {
            try {
                operation()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // Each operation reports its own failures; one that slips through mustn't stop the queue.
            } finally {
                queued.decrementAndGet()
            }
        }
    }
    private val _state = MutableStateFlow(BoardState())
    val state: StateFlow<BoardState> = _state

    private val pending = AtomicInteger(0)
    private val edits = AtomicLong(0)
    @Volatile private var seenRevision = -1L
    private var follow: Job? = null
    private var events: AutoCloseable? = null

    /** Starts following the server's events: a newer revision or a reconnect brings a refresh. */
    fun start() {
        events = client.listen()
        follow = scope.launch(Dispatchers.Default) {
            combine(client.revision, client.state) { revision, connection -> revision to connection }.collect { (revision, connection) ->
                val previous = _state.value.connection
                _state.update { it.copy(connection = connection) }
                val reconnected = connection == ConnectionState.Connected && previous != ConnectionState.Connected
                if (reconnected || (revision > 0 && revision != seenRevision)) refresh()
            }
        }
        refresh()
    }

    /** Stops following the server. Edits already queued still go out: the worker finishes the queue and
     *  then ends. Nothing new is queued after this. */
    fun stop() {
        events?.close()
        follow?.cancel()
        queue.close()
    }

    fun clearError() = _state.update { it.copy(error = null) }

    /** Loads everything again, in the background. */
    fun refresh() {
        // At most one refresh waits in the queue: a burst of events or edits loads once, plus once more
        // for changes that arrive while that load runs (the flag clears when it starts).
        if (!refreshQueued.compareAndSet(false, true)) return
        enqueue {
            refreshQueued.set(false)
            // Counted when the load starts: edits queued before it have been sent by now.
            val startedAt = edits.get()
            val revision = client.revision.value
            val loaded = runCatching { loadEverything() }
            loaded.onSuccess { (projects, data, assignees, nextUp) ->
                // Edits made since this refresh began, or still on their way, would be undone by it.
                // Checked inside the update: an edit lands by counting itself first and then changing
                // the state, so either this sees its count or the update retries after its change.
                var applied = false
                _state.update {
                    applied = pending.get() == 0 && edits.get() == startedAt
                    if (applied) it.copy(projects = projects, data = data, allAssignees = assignees, loaded = true, loads = it.loads + 1,
                        nextUp = nextUp.first, nextUpSettings = nextUp.second) else it
                }
                if (applied) seenRevision = revision
            }.onFailure { failure ->
                val message = failure.message ?: "Couldn't load from the server."
                val quiet = failure is ServerException && failure.kind == ServerException.Kind.Connection
                _state.update { it.copy(loaded = true, error = if (quiet) it.error else message) }
            }
        }
    }

    private data class Loaded(
        val projects: List<Project>,
        val data: Map<String, ProjectData>,
        val assignees: List<Assignee>,
        val nextUp: Pair<List<NextUpLane>, NextUpSettings>,
    )

    private suspend fun loadEverything(): Loaded {
        val projects = api.projects()
        // Next Up and the people and agents first, then each project's lanes, labels, modules, and work items.
        val calls = listOf(
            "next_up" to Api.args(),
            "next_up_settings" to Api.args(),
            "assignees" to Api.args("include_archived" to true),
        ) + projects.flatMap { project ->
            val args = Api.args("project_id" to project.id)
            listOf("lanes" to args, "labels" to args, "modules" to args, "tasks" to args)
        }
        val answers = client.batch(calls)
        fun <T> list(index: Int, serializer: KSerializer<T>): List<T> =
            answers[index].map { decode(it, serializer) }.getOrDefault(emptyList())
        val first = 3
        val data = projects.mapIndexed { i, project ->
            project.id to ProjectData(
                lanes = list(first + i * 4, Lane.serializer()),
                labels = list(first + i * 4 + 1, TaskLabel.serializer()),
                modules = list(first + i * 4 + 2, Module.serializer()),
                tasks = list(first + i * 4 + 3, TaskItem.serializer()),
            )
        }.toMap()
        val settings = answers[1].map { ServerJson.decodeFromJsonElement(NextUpSettings.serializer(), it) }.getOrDefault(NextUpSettings())
        return Loaded(projects, data, list(2, Assignee.serializer()), list(0, NextUpLane.serializer()) to settings)
    }

    private fun <T> decode(element: JsonElement, serializer: KSerializer<T>): List<T> =
        ServerJson.decodeFromJsonElement(ListSerializer(serializer), element)

    /** Changes the screen at once, then sends the change; a refresh follows either way. */
    private fun write(change: (BoardState) -> BoardState, send: suspend Api.() -> Unit) {
        edits.incrementAndGet()
        pending.incrementAndGet()
        _state.update(change)
        enqueue {
            try {
                api.send()
            } catch (failure: Exception) {
                _state.update { it.copy(error = failure.message ?: "The server refused the change.") }
            } finally {
                pending.decrementAndGet()
            }
            refresh()
        }
    }

    private fun changeTasks(state: BoardState, projectId: String, change: (List<TaskItem>) -> List<TaskItem>): BoardState {
        val data = state.dataOf(projectId)
        return state.copy(data = state.data + (projectId to data.copy(tasks = change(data.tasks))))
    }

    /** Saves a work item's fields (title, notes, priority, type, due date, module). */
    fun save(task: TaskItem) {
        if (task.title.isBlank()) return
        write({ state -> changeTasks(state, task.projectId) { tasks -> tasks.map { if (it.id == task.id) task else it } } }) {
            updateTask(task)
        }
    }

    /** Changes a work item as it is now (not as some screen last saw it) and saves it if anything changed. */
    fun edit(taskId: String, change: (TaskItem) -> TaskItem) {
        val task = _state.value.task(taskId) ?: return
        val changed = change(task)
        if (changed != task) save(changed)
    }

    /** Moves a work item to a lane, at [index] among that lane's items. */
    fun move(task: TaskItem, lane: Lane, index: Int = 0) {
        write({ state ->
            changeTasks(state, task.projectId) { tasks ->
                val moved = task.copy(laneId = lane.id, status = lane.status)
                val rest = tasks.filter { it.id != task.id }
                val inLane = rest.filter { it.laneId == lane.id }
                val before = inLane.getOrNull(index)
                val at = when {
                    before != null -> rest.indexOf(before)
                    inLane.isNotEmpty() -> rest.indexOf(inLane.last()) + 1
                    else -> rest.size
                }
                rest.toMutableList().apply { add(at, moved) }
            }
        }) { moveTask(task.id, lane.id, index) }
    }

    fun setLabels(task: TaskItem, labelIds: List<String>) {
        write({ state -> changeTasks(state, task.projectId) { tasks -> tasks.map { if (it.id == task.id) it.copy(labelIds = labelIds) else it } } }) {
            setTaskLabels(task.id, labelIds)
        }
    }

    /** Assigns the work item to someone, or no one with null; shows at once and sends after. */
    fun setAssignee(task: TaskItem, assigneeId: String?) {
        if (task.assigneeId == assigneeId) return
        write({ state -> changeTasks(state, task.projectId) { tasks -> tasks.map { if (it.id == task.id) it.copy(assigneeId = assigneeId) else it } } }) {
            setTaskAssignee(task.id, assigneeId)
        }
    }

    fun archive(task: TaskItem) {
        write({ state -> changeTasks(state, task.projectId) { tasks -> tasks.filter { it.id != task.id } } }) { archiveTask(task.id) }
    }

    /** Creates a work item in [lane]; it shows when the server answers, a moment later. */
    fun add(lane: Lane, title: String, atTop: Boolean = false) {
        if (title.isBlank()) return
        write({ it }) { createTask(lane.id, title.trim(), atTop) }
    }

    /** A setup change (projects, lanes, labels, modules, people, deleting): sent in order with the rest,
     *  then everything reloads, so the screens show the server's answer. A refusal shows its message;
     *  [done] runs only after the server took it. */
    fun change(work: suspend Api.() -> Unit, done: () -> Unit = {}) {
        enqueue {
            try {
                api.work()
                done()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                _state.update { it.copy(error = failure.message ?: "The server refused the change.") }
            }
            refresh()
        }
    }

    /** Work that needs the server's answer: runs in order with the rest, then hands the result back. */
    fun <T> ask(work: suspend Api.() -> T, done: (Result<T>) -> Unit) {
        enqueue { done(runCatching { api.work() }) }
    }

    /** Store operations queued or running. For tests. */
    internal val queuedOperations: Int get() = queued.get()

    /** Waits until no store work is queued or running. For tests. */
    suspend fun settle() {
        while (queued.get() > 0) delay(10)
    }

    private fun enqueue(operation: suspend () -> Unit) {
        queued.incrementAndGet()
        if (queue.trySend(operation).isFailure) queued.decrementAndGet()
    }
}
