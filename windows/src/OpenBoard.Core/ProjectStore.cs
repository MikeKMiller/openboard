using System.Text.Json;
using System.Text.Json.Nodes;

namespace OpenBoard.Core;

public enum CoreErrorKind
{
    Storage, NotFound, InvalidInput, Import, BadCall,
    /// <summary>The OpenBoard server couldn't be reached, or broke off.</summary>
    Connection,
    /// <summary>The OpenBoard server refused the token.</summary>
    Refused,
}

public sealed class CoreException : Exception
{
    public CoreException(CoreErrorKind kind, string message) : base(message) => Kind = kind;

    public CoreErrorKind Kind { get; }

    public string UserMessage => Kind == CoreErrorKind.NotFound ? "That item no longer exists." : Message;
}

public sealed class ProjectStore : IDisposable
{
    public const string InMemory = ":memory:";

    private readonly IStoreTransport transport;

    private ProjectStore(IStoreTransport transport, string location)
    {
        this.transport = transport;
        Location = location;
    }

    /// <summary>Opens the store file at <paramref name="path"/> on this PC.</summary>
    public static ProjectStore Open(string path) => new(new LocalTransport(path), path);

    /// <summary>Uses the store on an OpenBoard server. Nothing is sent yet: <see cref="ServerInfo"/>
    /// checks the address and token. <paramref name="listen"/> follows the server's change events,
    /// which <see cref="DataVersion"/> reports.</summary>
    public static ProjectStore Connect(ServerConnection connection, bool listen = true)
    {
        var remote = new RemoteTransport(connection, listen);
        return new ProjectStore(remote, remote.BaseUri.ToString());
    }

    /// <summary>The store file's path, or the server's address.</summary>
    public string Location { get; }

    public bool IsRemote => transport is RemoteTransport;

    public ConnectionState ConnectionState => transport is RemoteTransport remote ? remote.State : ConnectionState.Local;

    /// <summary>Asks the server who it is and whom this token belongs to, and checks the token can run
    /// the app.</summary>
    public ServerInfo ServerInfo()
    {
        if (transport is not RemoteTransport remote) throw new CoreException(CoreErrorKind.BadCall, "This store is a file on this PC, not a server.");
        var info = remote.Info();
        if (info.ApiVersion != RemoteTransport.ApiVersion)
        {
            throw new CoreException(CoreErrorKind.Connection, info.ApiVersion > RemoteTransport.ApiVersion
                ? "The OpenBoard server is newer than this app. Update OpenBoard on this PC."
                : "The OpenBoard server is older than this app. Update the server's container.");
        }
        if (info.TokenScope != "app")
        {
            throw new CoreException(CoreErrorKind.Refused,
                $"The token '{info.TokenName}' is for agents ({info.TokenScope}). Make one for this PC with: openboard-server token create \"This PC\"");
        }
        return info;
    }

    public static string DefaultPath() => Native.DefaultStorePath();

    public static bool AdoptPreviousData(string path) => Native.AdoptPreviousData(path);

    public static string AgentGuide() => Native.Guide();

    public void Dispose() => transport.Dispose();


    public List<Project> Projects(bool includeArchived) => Call<List<Project>>("projects", new { include_archived = includeArchived });
    public Project CreateProject(string name) => Call<Project>("create_project", new { name });
    public Project CreateProjectFrom(NewProject draft) => Call<Project>("create_project_from", new { draft });
    public string SuggestProjectKey(string name) => Call<string>("suggest_project_key", new { name });
    public Project RenameProject(string id, string name) => Call<Project>("rename_project", new { id, name });
    public Project UpdateProject(Project project) => Call<Project>("update_project", new { project });
    public List<Project> MoveProject(string id, int index) => Call<List<Project>>("move_project", new { id, index = Index(index) });
    public Project SetProjectArchived(string id, bool archived) => Call<Project>("set_project_archived", new { id, archived });
    public void DeleteProject(string id) => Run("delete_project", new { id });


    public List<TaskLabel> Labels(string projectId) => Call<List<TaskLabel>>("labels", new { project_id = projectId });
    public TaskLabel CreateLabel(string projectId, string name, string color) => Call<TaskLabel>("create_label", new { project_id = projectId, name, color });
    public TaskLabel UpdateLabel(TaskLabel label) => Call<TaskLabel>("update_label", new { label });
    public void DeleteLabel(string id) => Run("delete_label", new { id });
    public TaskItem SetTaskLabels(string taskId, IEnumerable<string> labelIds) => Call<TaskItem>("set_task_labels", new { task_id = taskId, label_ids = labelIds.ToList() });

    public List<Assignee> Assignees(bool includeArchived) => Call<List<Assignee>>("assignees", new { include_archived = includeArchived });
    public Assignee CreateAssignee(string name, AssigneeKind kind, string color) =>
        Call<Assignee>("create_assignee", new { name, kind = kind == AssigneeKind.Agent ? "agent" : "person", color });
    public Assignee UpdateAssignee(Assignee assignee) => Call<Assignee>("update_assignee", new { assignee });
    public void DeleteAssignee(string id) => Run("delete_assignee", new { id });
    public void SetAssigneeOrder(IEnumerable<string> orderedIds) => Run("set_assignee_order", new { ordered_ids = orderedIds.ToList() });
    public TaskItem SetTaskAssignee(string taskId, string? assigneeId) => Call<TaskItem>("set_task_assignee", new { task_id = taskId, assignee_id = assigneeId });


    public List<NextUpLane> NextUp() => Call<List<NextUpLane>>("next_up", new { });
    public NextUpSettings NextUpSettings() => Call<NextUpSettings>("next_up_settings", new { });
    public NextUpSettings SetNextUpSettings(NextUpSettings settings) => Call<NextUpSettings>("set_next_up_settings", new { settings });

    public List<Lane> Lanes(string projectId) => Call<List<Lane>>("lanes", new { project_id = projectId });
    public Lane CreateLane(string projectId, string name, TaskStatus status) => Call<Lane>("create_lane", new { project_id = projectId, name, status });
    public Lane RenameLane(string id, string name) => Call<Lane>("rename_lane", new { id, name });
    public Lane SetLaneStatus(string id, TaskStatus status) => Call<Lane>("set_lane_status", new { id, status });
    public List<Lane> MoveLane(string id, int index) => Call<List<Lane>>("move_lane", new { id, index = Index(index) });
    public void DeleteLane(string id, string moveTasksTo) => Run("delete_lane", new { id, move_tasks_to = moveTasksTo });


    public List<TaskItem> Tasks(string projectId) => Call<List<TaskItem>>("tasks", new { project_id = projectId });
    public TaskItem CreateTask(string laneId, string title, bool atTop) => Call<TaskItem>("create_task", new { lane_id = laneId, title, at_top = atTop });
    public TaskItem UpdateTask(TaskItem task) => Call<TaskItem>("update_task", new { task });
    public TaskItem MoveTask(string id, string laneId, int index) => Call<TaskItem>("move_task", new { id, lane_id = laneId, index = Index(index) });
    public TaskItem SetTaskStatus(string id, TaskStatus status) => Call<TaskItem>("set_task_status", new { id, status });
    public void DeleteTask(string id) => Run("delete_task", new { id });
    public TaskItem ArchiveTask(string id) => Call<TaskItem>("archive_task", new { id });
    public TaskItem RestoreTask(string id) => Call<TaskItem>("restore_task", new { id });
    public List<TaskItem> ArchivedTasks(string projectId) => Call<List<TaskItem>>("archived_tasks", new { project_id = projectId });
    public List<TaskChange> TaskHistory(string taskId) => Call<List<TaskChange>>("task_history", new { task_id = taskId });


    public SearchResults Search(string query, int limit) => Call<SearchResults>("search", new { query, limit = Index(limit) });
    public List<TaskItem> SearchTasks(string query, int limit) => Call<List<TaskItem>>("search_tasks", new { query, limit = Index(limit) });


    public List<Cycle> Cycles(string projectId) => Call<List<Cycle>>("cycles", new { project_id = projectId });
    public Cycle CreateCycle(string projectId, string name, string startDate, string endDate) =>
        Call<Cycle>("create_cycle", new { project_id = projectId, name, start_date = startDate, end_date = endDate });
    public Cycle UpdateCycle(Cycle cycle) => Call<Cycle>("update_cycle", new { cycle });
    public void DeleteCycle(string id) => Run("delete_cycle", new { id });


    public List<Module> Modules(string projectId) => Call<List<Module>>("modules", new { project_id = projectId });
    public Module CreateModule(string projectId, string name, string description) => Call<Module>("create_module", new { project_id = projectId, name, description });
    public Module UpdateModule(Module module) => Call<Module>("update_module", new { module });
    public void DeleteModule(string id) => Run("delete_module", new { id });


    public List<Pin> Pins(string projectId) => Call<List<Pin>>("pins", new { project_id = projectId });
    public Pin PinItem(PinKind kind, string itemId) => Call<Pin>("pin_item", new { kind, item_id = itemId });
    public void UnpinItem(PinKind kind, string itemId) => Run("unpin_item", new { kind, item_id = itemId });
    public List<Pin> MovePin(string id, int index) => Call<List<Pin>>("move_pin", new { id, index = Index(index) });


    /// <summary>Changes when someone else changed the store: another program on the file, or, on a
    /// server, anyone (this app included). It costs no round trip on a server.</summary>
    public long DataVersion() => transport is RemoteTransport remote ? remote.Revision : Call<long>("data_version", null);
    public string ExportJson() => Call<string>("export_json", null);
    public string ExportProjectJson(string projectId) => Call<string>("export_project_json", new { project_id = projectId });
    public ImportSummary ImportJson(string json, ImportMode mode) => Call<ImportSummary>("import_json", new { json, mode });


    private static uint Index(int value) => (uint)Math.Max(0, value);

    private void Run(string method, object? arguments) => Answer(method, arguments);

    private T Call<T>(string method, object? arguments)
    {
        var ok = Answer(method, arguments);
        return (ok is null ? default : ok.Deserialize<T>(Json.Options)) ?? throw new CoreException(CoreErrorKind.Storage, $"The store answered {method} with nothing.");
    }

    private JsonNode? Answer(string method, object? arguments) =>
        Unwrap(method, transport.Call(method, arguments is null ? null : JsonSerializer.Serialize(arguments, Json.Options)));

    /// <summary>Starts a set of calls that go to the store together: one round trip on a server.</summary>
    public StoreBatch Batch() => new(this);

    internal IReadOnlyList<string> CallMany(IReadOnlyList<(string Method, string? Arguments)> calls) => transport.CallMany(calls);

    internal static string? Serialize(object? arguments) => arguments is null ? null : JsonSerializer.Serialize(arguments, Json.Options);

    internal static JsonNode? Unwrap(string method, string text)
    {
        JsonObject answer;
        try
        {
            answer = JsonNode.Parse(text) as JsonObject
                ?? throw new CoreException(CoreErrorKind.Storage, $"The store answered {method} with something other than an object.");
        }
        catch (JsonException)
        {
            throw new CoreException(CoreErrorKind.Storage, $"The store's answer to {method} is not JSON.");
        }
        if (answer["error"] is JsonObject error)
        {
            var kind = (string?)error["kind"] switch
            {
                "not_found" => CoreErrorKind.NotFound,
                "invalid_input" => CoreErrorKind.InvalidInput,
                "import" => CoreErrorKind.Import,
                "bad_call" => CoreErrorKind.BadCall,
                "unauthorized" => CoreErrorKind.Refused,
                _ => CoreErrorKind.Storage,
            };
            throw new CoreException(kind, (string?)error["message"] ?? "The store reported an error.");
        }
        return answer["ok"];
    }
}

/// <summary>Calls collected to send together. Add them, <see cref="Run"/>, then read each
/// <see cref="Pending{T}.Value"/>, which throws that call's own error.</summary>
public sealed class StoreBatch
{
    private readonly ProjectStore store;
    private readonly List<(string Method, string? Arguments)> calls = new();
    private readonly List<Action<string>> answers = new();

    internal StoreBatch(ProjectStore store) => this.store = store;

    public int Count => calls.Count;

    public Pending<T> Add<T>(string method, object? arguments)
    {
        var pending = new Pending<T>();
        calls.Add((method, ProjectStore.Serialize(arguments)));
        answers.Add(text =>
        {
            try
            {
                var ok = ProjectStore.Unwrap(method, text);
                pending.Resolve((ok is null ? default : ok.Deserialize<T>(Json.Options))
                    ?? throw new CoreException(CoreErrorKind.Storage, $"The store answered {method} with nothing."));
            }
            catch (CoreException error)
            {
                pending.Fail(error);
            }
        });
        return pending;
    }

    public Pending<List<Project>> Projects(bool includeArchived) => Add<List<Project>>("projects", new { include_archived = includeArchived });
    public Pending<List<Pin>> Pins(string projectId) => Add<List<Pin>>("pins", new { project_id = projectId });
    public Pending<List<Lane>> Lanes(string projectId) => Add<List<Lane>>("lanes", new { project_id = projectId });
    public Pending<List<Assignee>> Assignees(bool includeArchived) => Add<List<Assignee>>("assignees", new { include_archived = includeArchived });
    public Pending<List<TaskLabel>> Labels(string projectId) => Add<List<TaskLabel>>("labels", new { project_id = projectId });
    public Pending<List<Module>> Modules(string projectId) => Add<List<Module>>("modules", new { project_id = projectId });
    public Pending<List<TaskItem>> Tasks(string projectId) => Add<List<TaskItem>>("tasks", new { project_id = projectId });
    public Pending<List<NextUpLane>> NextUp() => Add<List<NextUpLane>>("next_up", new { });
    public Pending<NextUpSettings> NextUpSettings() => Add<NextUpSettings>("next_up_settings", new { });

    /// <summary>Sends the calls. Throws only when none could be answered (the server is out of reach);
    /// a call that failed on its own keeps its error for its <see cref="Pending{T}"/>.</summary>
    public void Run()
    {
        if (calls.Count == 0) return;
        var texts = store.CallMany(calls);
        for (var index = 0; index < answers.Count; index++) answers[index](texts[index]);
    }
}

public sealed class Pending<T>
{
    private T? value;
    private CoreException? error;
    private bool done;

    internal void Resolve(T result) { value = result; done = true; }
    internal void Fail(CoreException failure) { error = failure; done = true; }

    public T Value => error is not null ? throw error
        : done ? value! : throw new CoreException(CoreErrorKind.BadCall, "The batch hasn't run yet.");
}
