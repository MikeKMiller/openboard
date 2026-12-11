package io.github.mikekmiller.openboard

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNamingStrategy

/** The server's JSON: snake_case names, unknown fields ignored, every field sent back on updates. */
@OptIn(ExperimentalSerializationApi::class)
val ServerJson = Json {
    namingStrategy = JsonNamingStrategy.SnakeCase
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = true
}

@Serializable
enum class TaskStatus(val title: String, val wire: String) {
    @SerialName("backlog") Backlog("Backlog", "backlog"),
    @SerialName("todo") Todo("To Do", "todo"),
    @SerialName("doing") Doing("In Progress", "doing"),
    @SerialName("done") Done("Done", "done"),
}

@Serializable
enum class Priority(val title: String, val rank: Int) {
    @SerialName("none") None("No priority", 0),
    @SerialName("low") Low("Low", 1),
    @SerialName("medium") Medium("Medium", 2),
    @SerialName("high") High("High", 3),
    @SerialName("urgent") Urgent("Urgent", 4),
}

@Serializable
enum class TaskKind(val title: String) {
    @SerialName("task") Task("Task"),
    @SerialName("bug") Bug("Bug"),
    @SerialName("feature") Feature("Feature"),
    @SerialName("improvement") Improvement("Improvement"),
}

@Serializable
enum class AssigneeKind(val title: String, val wire: String) {
    @SerialName("person") Person("Person", "person"),
    @SerialName("agent") Agent("Agent", "agent"),
}

/** What Next Up shows, kept on the server so every device shows the same page. */
@Serializable
data class NextUpSettings(
    /** Projects shown, in project order; empty shows every project. */
    val projectIds: List<String> = emptyList(),
    /** Kinds of lane shown. */
    val statuses: List<TaskStatus> = listOf(TaskStatus.Doing, TaskStatus.Todo),
    /** Lanes left out even when their kind is shown. */
    val hiddenLaneIds: List<String> = emptyList(),
    /** Work items from the top of each lane, 1 to 50. */
    val perLane: Int = 3,
    /** Only items given to these people or agents ("" for unassigned); empty shows everyone's. */
    val assigneeIds: List<String> = emptyList(),
)

/** One lane on Next Up, as the server works it out: its first work items, and how many in all. */
@Serializable
data class NextUpLane(val projectId: String, val laneId: String, val tasks: List<TaskItem> = emptyList(), val total: Int = 0)

/** A person or agent work items are assigned to. A name, not an account; shared by every project. */
@Serializable
data class Assignee(
    val id: String,
    val name: String,
    val kind: AssigneeKind = AssigneeKind.Person,
    val color: String = "",
    val icon: String = "",
    val archived: Boolean = false,
    val sortOrder: Long = 0,
) {
    /** One or two letters for an avatar without an emoji. */
    val initials: String
        get() {
            val words = name.split(' ').filter { it.isNotBlank() }
            return when (words.size) {
                0 -> "?"
                1 -> words[0].take(1).uppercase()
                else -> (words.first().take(1) + words.last().take(1)).uppercase()
            }
        }
}

@Serializable
data class Project(
    val id: String,
    val name: String,
    val notes: String = "",
    val archived: Boolean = false,
    val sortOrder: Long = 0,
    val createdAt: Long = 0,
    val key: String = "",
    val icon: String = "",
    val color: String = "",
    val themeColors: List<String> = emptyList(),
    val themeMode: String = "auto",
    val themeIntensity: Long = 50,
    val themeGrain: Long = 0,
)

@Serializable
data class Lane(
    val id: String,
    val projectId: String,
    val name: String,
    val status: TaskStatus,
    val sortOrder: Long = 0,
)

@Serializable
data class TaskLabel(
    val id: String,
    val projectId: String,
    val name: String,
    val color: String,
    val sortOrder: Long = 0,
)

@Serializable
data class Module(
    val id: String,
    val projectId: String,
    val name: String,
    val description: String = "",
    val sortOrder: Long = 0,
)

@Serializable
data class TaskItem(
    val id: String,
    val projectId: String,
    val laneId: String = "",
    val number: Long = 0,
    val title: String,
    val notes: String = "",
    val status: TaskStatus,
    val priority: Priority,
    val dueDate: String? = null,
    val sortOrder: Long = 0,
    val createdAt: Long = 0,
    val completedAt: Long? = null,
    val labelIds: List<String> = emptyList(),
    val kind: TaskKind = TaskKind.Task,
    val cycleId: String? = null,
    val moduleId: String? = null,
    val archivedAt: Long? = null,
    /** Who is doing it. Changes only through set_task_assignee; update_task keeps it. */
    val assigneeId: String? = null,
)

@Serializable
data class TaskChange(
    val taskId: String,
    val at: Long,
    val field: String,
    val oldValue: String = "",
    val newValue: String = "",
    val source: String = "",
)

@Serializable
data class SearchResults(
    val projects: List<Project> = emptyList(),
    val tasks: List<TaskItem> = emptyList(),
    val modules: List<Module> = emptyList(),
)

/** A project's lanes, labels, modules, and open work items, as the last refresh loaded them. */
data class ProjectData(
    val lanes: List<Lane> = emptyList(),
    val labels: List<TaskLabel> = emptyList(),
    val modules: List<Module> = emptyList(),
    val tasks: List<TaskItem> = emptyList(),
)

/** The ten label and project colors, as the other apps draw them. */
object Palette {
    val tokens = listOf("indigo", "blue", "teal", "green", "yellow", "orange", "red", "pink", "purple", "gray")

    fun argb(token: String): Long = when (token) {
        "indigo" -> 0xFF5856D6
        "blue" -> 0xFF0078D4
        "teal" -> 0xFF00B7C3
        "green" -> 0xFF10893E
        "yellow" -> 0xFFFFB900
        "orange" -> 0xFFF7630C
        "red" -> 0xFFE81123
        "pink" -> 0xFFE3008C
        "purple" -> 0xFF8764B8
        else -> 0xFF7A7574
    }
}
