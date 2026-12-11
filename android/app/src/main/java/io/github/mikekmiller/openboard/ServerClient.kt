package io.github.mikekmiller.openboard

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources

enum class ConnectionState { Connecting, Connected, Unreachable, Refused }

class ServerException(val kind: Kind, message: String) : Exception(message) {
    enum class Kind { Connection, Refused, NotFound, InvalidInput, Storage, BadCall }
}

data class ServerInfo(val serverVersion: String, val api: Int, val tokenName: String, val tokenScope: String)

/** One OpenBoard server (`server/README.md`), reached inside Pangolin with this phone's token: store
 *  methods by name with JSON arguments (`POST /api/v1/call/{method}`), batches, and the change events the
 *  app reloads on. The same API the Windows app uses. */
class ServerClient(address: String, private val token: String, private val http: OkHttpClient = defaultHttp) {
    val baseUrl: HttpUrl

    init {
        val text = address.trim().trimEnd('/')
        if (text.isEmpty()) throw ServerException(ServerException.Kind.InvalidInput, "Enter the server's address, like http://openboard.internal:8410.")
        if (token.isBlank()) throw ServerException(ServerException.Kind.InvalidInput, "Enter this phone's token. Make one on the server: openboard-server token create \"Phone\"")
        baseUrl = (if ("://" in text) text else "http://$text").toHttpUrlOrNull()
            ?: throw ServerException(ServerException.Kind.InvalidInput, "'$address' is not a server address.")
    }

    private val _state = MutableStateFlow(ConnectionState.Connecting)
    val state: StateFlow<ConnectionState> = _state

    private val _revision = MutableStateFlow(0L)
    /** Goes up after every change on the server, as its event stream reports. 0 until the first event. */
    val revision: StateFlow<Long> = _revision

    /** Who the server says this token belongs to, after checking the API version and that it's an app token. */
    suspend fun info(): ServerInfo {
        val answer = send(Request.Builder().url(url("api/v1/info")).get()).jsonObject
        val token = answer["token"]?.jsonObject
        val info = ServerInfo(
            serverVersion = answer["server"]?.jsonPrimitive?.content.orEmpty(),
            api = answer["api"]?.jsonPrimitive?.longOrNull?.toInt() ?: 0,
            tokenName = token?.get("name")?.jsonPrimitive?.content.orEmpty(),
            tokenScope = token?.get("scope")?.jsonPrimitive?.content.orEmpty(),
        )
        if (info.api != API_VERSION) {
            throw ServerException(ServerException.Kind.Connection,
                if (info.api > API_VERSION) "The server is newer than this app. Update OpenBoard on this phone." else "The server is older than this app. Update the server's container.")
        }
        if (info.tokenScope != "app") {
            throw ServerException(ServerException.Kind.Refused, "The token '${info.tokenName}' is for agents (${info.tokenScope}). Make one for this phone: openboard-server token create \"Phone\"")
        }
        return info
    }

    /** One store method; the answer's `ok` value, or its error thrown. */
    suspend fun <T> call(method: String, args: JsonObject, serializer: KSerializer<T>): T =
        ServerJson.decodeFromJsonElement(serializer, unwrap(method, post("api/v1/call/$method", args)))

    suspend fun run(method: String, args: JsonObject) {
        unwrap(method, post("api/v1/call/$method", args))
    }

    /** Several store methods in one round trip; each answer is unwrapped (or fails) on its own. */
    suspend fun batch(calls: List<Pair<String, JsonObject>>): List<Result<JsonElement>> {
        val answers = mutableListOf<Result<JsonElement>>()
        for (chunk in calls.chunked(MAX_BATCH)) {
            val body = buildJsonObject {
                put("calls", buildJsonArray {
                    chunk.forEach { (method, args) -> add(buildJsonObject { put("method", method); put("args", args) }) }
                })
            }
            val results = post("api/v1/batch", body).jsonObject["results"]
            val list = (results as? kotlinx.serialization.json.JsonArray)
                ?: throw ServerException(ServerException.Kind.Connection, "The server's answer to a batch didn't match the calls.")
            if (list.size != chunk.size) throw ServerException(ServerException.Kind.Connection, "The server's answer to a batch didn't match the calls.")
            chunk.zip(list).forEach { (call, answer) -> answers += runCatching { unwrap(call.first, answer) } }
        }
        return answers
    }

    /** Follows the server's change events until closed, reconnecting with a growing pause. */
    fun listen(): AutoCloseable {
        val request = Request.Builder().url(url("api/v1/events")).header("Authorization", "Bearer $token")
            .header("Accept", "text/event-stream").build()
        val streaming = http.newBuilder().readTimeout(45, TimeUnit.SECONDS).build()
        var source: EventSource? = null
        var closed = false
        var pause = 1_000L
        lateinit var connect: () -> Unit
        val listener = object : EventSourceListener() {
            override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                val value = runCatching { ServerJson.parseToJsonElement(data).jsonObject["revision"]?.jsonPrimitive?.longOrNull }.getOrNull()
                if (value != null) {
                    _revision.value = value
                    _state.value = ConnectionState.Connected
                    pause = 1_000L
                }
            }

            override fun onClosed(eventSource: EventSource) = retry(null)

            override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) = retry(response)

            private fun retry(response: Response?) {
                if (closed) return
                val refused = response?.code == 401 || response?.code == 403
                _state.value = if (refused) ConnectionState.Refused else ConnectionState.Unreachable
                val wait = if (refused) 30_000L else pause
                pause = (pause * 2).coerceAtMost(10_000L)
                Thread { Thread.sleep(wait); if (!closed) connect() }.apply { isDaemon = true }.start()
            }
        }
        connect = { source = EventSources.createFactory(streaming).newEventSource(request, listener) }
        connect()
        return AutoCloseable { closed = true; source?.cancel() }
    }

    private suspend fun post(path: String, body: JsonElement): JsonElement =
        send(Request.Builder().url(url(path)).post(body.toString().toRequestBody(JSON)))

    private suspend fun send(builder: Request.Builder): JsonElement = withContext(Dispatchers.IO) {
        val request = builder.header("Authorization", "Bearer $token").build()
        val response = try {
            http.newCall(request).execute()
        } catch (error: IOException) {
            _state.value = ConnectionState.Unreachable
            throw ServerException(ServerException.Kind.Connection, "Can't reach the OpenBoard server at $baseUrl: ${error.message}. Check that Pangolin is connected.")
        }
        response.use {
            val text = it.body.string()
            val message = runCatching { ServerJson.parseToJsonElement(text).jsonObject["error"]?.jsonObject?.get("message")?.jsonPrimitive?.content }.getOrNull()
            if (it.code == 401 || it.code == 403) {
                _state.value = ConnectionState.Refused
                throw ServerException(ServerException.Kind.Refused, message ?: "The OpenBoard server refused this phone's token.")
            }
            if (!it.isSuccessful) throw ServerException(ServerException.Kind.Connection, message ?: "The OpenBoard server answered ${it.code}.")
            if (_state.value != ConnectionState.Connected && _revision.value > 0) _state.value = ConnectionState.Connected
            ServerJson.parseToJsonElement(text)
        }
    }

    private fun url(path: String): HttpUrl = baseUrl.newBuilder().addPathSegments(path).build()

    companion object {
        const val API_VERSION = 1
        private const val MAX_BATCH = 50
        private val JSON = "application/json".toMediaType()
        val defaultHttp: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()

        /** The `ok` value of an answer, or its error as a [ServerException]. */
        fun unwrap(method: String, answer: JsonElement): JsonElement {
            val obj = answer as? JsonObject ?: throw ServerException(ServerException.Kind.Storage, "The store answered $method with something other than an object.")
            obj["error"]?.jsonObject?.let { error ->
                val kind = when (error["kind"]?.jsonPrimitive?.content) {
                    "not_found" -> ServerException.Kind.NotFound
                    "invalid_input" -> ServerException.Kind.InvalidInput
                    "bad_call" -> ServerException.Kind.BadCall
                    "unauthorized" -> ServerException.Kind.Refused
                    else -> ServerException.Kind.Storage
                }
                throw ServerException(kind, error["message"]?.jsonPrimitive?.content ?: "The store reported an error.")
            }
            return obj["ok"] ?: JsonPrimitive(null as String?)
        }
    }
}

/** The store methods the app uses, typed. */
class Api(val client: ServerClient) {
    suspend fun projects() = client.call("projects", args("include_archived" to false), ListSerializer(Project.serializer()))
    suspend fun createProject(name: String) = client.call("create_project", args("name" to name), Project.serializer())
    suspend fun createTask(laneId: String, title: String, atTop: Boolean) =
        client.call("create_task", args("lane_id" to laneId, "title" to title, "at_top" to atTop), TaskItem.serializer())
    suspend fun updateTask(task: TaskItem) =
        client.call("update_task", buildJsonObject { put("task", ServerJson.encodeToJsonElement(TaskItem.serializer(), task)) }, TaskItem.serializer())
    suspend fun moveTask(id: String, laneId: String, index: Int) =
        client.call("move_task", args("id" to id, "lane_id" to laneId, "index" to index.coerceAtLeast(0)), TaskItem.serializer())
    suspend fun setTaskLabels(id: String, labelIds: List<String>) = client.call("set_task_labels",
        buildJsonObject { put("task_id", id); put("label_ids", buildJsonArray { labelIds.forEach { add(JsonPrimitive(it)) } }) }, TaskItem.serializer())
    suspend fun archiveTask(id: String) = client.call("archive_task", args("id" to id), TaskItem.serializer())
    suspend fun restoreTask(id: String) = client.call("restore_task", args("id" to id), TaskItem.serializer())
    suspend fun archivedTasks(projectId: String) = client.call("archived_tasks", args("project_id" to projectId), ListSerializer(TaskItem.serializer()))
    suspend fun history(taskId: String) = client.call("task_history", args("task_id" to taskId), ListSerializer(TaskChange.serializer()))
    // Projects, lanes, labels, modules, and people: what Project Settings and People change.
    suspend fun allProjects() = client.call("projects", args("include_archived" to true), ListSerializer(Project.serializer()))
    suspend fun createProject(name: String, key: String, icon: String, color: String) = client.call("create_project_from",
        buildJsonObject {
            put("draft", buildJsonObject {
                put("name", name); put("key", key); put("icon", icon); put("color", color)
                put("theme_colors", buildJsonArray {}); put("theme_mode", "auto"); put("theme_intensity", 50); put("theme_grain", 0)
            })
        }, Project.serializer())
    suspend fun updateProject(project: Project) =
        client.call("update_project", buildJsonObject { put("project", ServerJson.encodeToJsonElement(Project.serializer(), project)) }, Project.serializer())
    suspend fun moveProject(id: String, index: Int) = client.run("move_project", args("id" to id, "index" to index.coerceAtLeast(0)))
    suspend fun setProjectArchived(id: String, archived: Boolean) = client.run("set_project_archived", args("id" to id, "archived" to archived))
    suspend fun deleteProject(id: String) = client.run("delete_project", args("id" to id))
    suspend fun createLane(projectId: String, name: String, status: TaskStatus) =
        client.run("create_lane", args("project_id" to projectId, "name" to name, "status" to status.wire))
    suspend fun renameLane(id: String, name: String) = client.run("rename_lane", args("id" to id, "name" to name))
    suspend fun setLaneStatus(id: String, status: TaskStatus) = client.run("set_lane_status", args("id" to id, "status" to status.wire))
    suspend fun moveLane(id: String, index: Int) = client.run("move_lane", args("id" to id, "index" to index.coerceAtLeast(0)))
    suspend fun deleteLane(id: String, moveTo: String) = client.run("delete_lane", args("id" to id, "move_tasks_to" to moveTo))
    suspend fun createLabel(projectId: String, name: String, color: String) =
        client.run("create_label", args("project_id" to projectId, "name" to name, "color" to color))
    suspend fun updateLabel(label: TaskLabel) =
        client.run("update_label", buildJsonObject { put("label", ServerJson.encodeToJsonElement(TaskLabel.serializer(), label)) })
    suspend fun deleteLabel(id: String) = client.run("delete_label", args("id" to id))
    suspend fun createModule(projectId: String, name: String, description: String) =
        client.run("create_module", args("project_id" to projectId, "name" to name, "description" to description))
    suspend fun updateModule(module: Module) =
        client.run("update_module", buildJsonObject { put("module", ServerJson.encodeToJsonElement(Module.serializer(), module)) })
    suspend fun deleteModule(id: String) = client.run("delete_module", args("id" to id))
    suspend fun createAssignee(name: String, kind: AssigneeKind, color: String) =
        client.call("create_assignee", args("name" to name, "kind" to kind.wire, "color" to color), Assignee.serializer())
    suspend fun updateAssignee(assignee: Assignee) =
        client.run("update_assignee", buildJsonObject { put("assignee", ServerJson.encodeToJsonElement(Assignee.serializer(), assignee)) })
    suspend fun deleteAssignee(id: String) = client.run("delete_assignee", args("id" to id))
    suspend fun setAssigneeOrder(ids: List<String>) = client.run("set_assignee_order",
        buildJsonObject { put("ordered_ids", buildJsonArray { ids.forEach { add(JsonPrimitive(it)) } }) })
    suspend fun deleteTask(id: String) = client.run("delete_task", args("id" to id))

    suspend fun assignees() = client.call("assignees", args("include_archived" to true), ListSerializer(Assignee.serializer()))
    suspend fun setNextUpSettings(settings: NextUpSettings) = client.call("set_next_up_settings",
        buildJsonObject { put("settings", ServerJson.encodeToJsonElement(NextUpSettings.serializer(), settings)) }, NextUpSettings.serializer())
    suspend fun setTaskAssignee(id: String, assigneeId: String?) =
        client.call("set_task_assignee", args("task_id" to id, "assignee_id" to assigneeId), TaskItem.serializer())
    suspend fun search(query: String) = client.call("search", args("query" to query, "limit" to 40), SearchResults.serializer())

    companion object {
        fun args(vararg pairs: Pair<String, Any?>): JsonObject = buildJsonObject {
            for ((key, value) in pairs) when (value) {
                null -> put(key, JsonPrimitive(null as String?))
                is String -> put(key, value)
                is Boolean -> put(key, value)
                is Int -> put(key, value)
                is Long -> put(key, value)
                else -> error("Unsupported argument $key")
            }
        }
    }
}
