using System.ComponentModel;
using System.Runtime.CompilerServices;

namespace OpenBoard.Core;


public sealed record Destination(string? ProjectId, bool IsNextUp = false)
{
    public static readonly Destination Home = new((string?)null);
    /// <summary>Next Up: the next work items across projects, as the server works them out.</summary>
    public static readonly Destination NextUp = new((string?)null, true);
    public static Destination Project(string id) => new(id);
    public bool IsHome => ProjectId is null && !IsNextUp;
}

public enum ProjectTab { Overview, WorkItems, Modules, Labels }

public static class ProjectTabs
{
    public static readonly ProjectTab[] All = { ProjectTab.Overview, ProjectTab.WorkItems, ProjectTab.Modules, ProjectTab.Labels };

    public static string Title(this ProjectTab tab) => tab switch
    {
        ProjectTab.Overview => "Overview",
        ProjectTab.WorkItems => "Board",
        ProjectTab.Modules => "Modules",
        _ => "Labels",
    };

    public static string Glyph(this ProjectTab tab) => tab switch
    {
        ProjectTab.Overview => "",
        ProjectTab.WorkItems => "",
        ProjectTab.Modules => "",
        _ => "",
    };
}

public sealed record TaskDraft
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public string ProjectId { get; set; } = "";
    public string LaneId { get; set; } = "";
    public string Title { get; set; } = "";
    public string Notes { get; set; } = "";
    public TaskKind Kind { get; set; } = TaskKind.Task;
    public Priority Priority { get; set; } = Priority.None;
    public HashSet<string> LabelIds { get; set; } = new();
    public string? DueDate { get; set; }
    public string? ModuleId { get; set; }
    public string? EditingTaskId { get; set; }

    public static TaskDraft Editing(TaskItem task) => new()
    {
        ProjectId = task.ProjectId, LaneId = task.LaneId, Title = task.Title, Notes = task.Notes, Kind = task.Kind,
        Priority = task.Priority, LabelIds = task.LabelIds.ToHashSet(), DueDate = task.DueDate, ModuleId = task.ModuleId,
        EditingTaskId = task.Id,
    };
}

public sealed record PinnedItem(Pin Pin, TaskItem? Task, Module? Module);

public enum Presentation
{
    Search, NewTask, ThemeEditor, IconEditor, ManageProjects, Archive, ProjectSettings,
    ProjectDeletion, LaneRename, LaneDeletion, TaskDeletion, ModuleEditor, NewModule, ProjectList,
}

public interface IPager
{
    void Show(string id, AppModel model);
    void FinishPending(AppModel model);
    void Hold(string? id);
    string? CurrentId(AppModel model);
}

public sealed class InstantPager : IPager
{
    private string? anchor;
    public void Show(string id, AppModel model)
    {
        anchor = null;
        model.LandPager(id);
    }
    public void FinishPending(AppModel model) { }
    public void Hold(string? id) => anchor = id;
    public string? CurrentId(AppModel model) => anchor ?? (model.ProjectDraft is not null ? AppModel.DraftId : model.SpaceId);
}

public sealed partial class AppModel : INotifyPropertyChanged
{
    public const string DraftId = "new-project";

    public ProjectStore Store { get; }
    public AppSettings Settings { get; }
    public IPager Pager { get; set; } = new InstantPager();

    public event PropertyChangedEventHandler? PropertyChanged;
    public event Action? Reloaded;

    public IReadOnlyList<Project> Projects { get; private set; } = Array.Empty<Project>();
    public IReadOnlyList<Lane> Lanes { get; private set; } = Array.Empty<Lane>();
    public IReadOnlyList<TaskLabel> Labels { get; private set; } = Array.Empty<TaskLabel>();
    public IReadOnlyList<Module> Modules { get; private set; } = Array.Empty<Module>();
    public IReadOnlyList<TaskItem> Tasks { get; private set; } = Array.Empty<TaskItem>();
    /// <summary>Every person and agent, archived ones too, so old items still show who did them.</summary>
    public IReadOnlyList<Assignee> AllAssignees { get; private set; } = Array.Empty<Assignee>();
    /// <summary>The people and agents work can be assigned to now, in menu order.</summary>
    public IEnumerable<Assignee> Assignees => AllAssignees.Where(assignee => !assignee.Archived);
    public Assignee? AssigneeOf(TaskItem task) =>
        task.AssigneeId is { } id ? AllAssignees.FirstOrDefault(assignee => assignee.Id == id) : null;
    /// <summary>Next Up as the last refresh brought it, and the settings it was worked out with.</summary>
    public IReadOnlyList<NextUpLane> NextUp { get; private set; } = Array.Empty<NextUpLane>();
    public NextUpSettings NextUpSettings { get; private set; } = new();

    /// <summary>Next Up's lanes with their work items as the window has them now, so an edit shows
    /// before the server's next answer. Lanes left with nothing are skipped.</summary>
    public IEnumerable<(Project Project, Lane Lane, List<TaskItem> Tasks, uint Total)> NextUpLanes()
    {
        foreach (var entry in NextUp)
        {
            if (ProjectWithId(entry.ProjectId) is not { } project || Cached(entry.ProjectId) is not { } data) continue;
            if (data.Lanes.FirstOrDefault(lane => lane.Id == entry.LaneId) is not { } lane) continue;
            var tasks = entry.Tasks
                .Select(task => data.Tasks.FirstOrDefault(item => item.Id == task.Id))
                .OfType<TaskItem>()
                .Where(task => task.LaneId == lane.Id)
                .ToList();
            if (tasks.Count > 0) yield return (project, lane, tasks, entry.Total);
        }
    }

    /// <summary>A project's lanes as the last refresh loaded them, whichever page is showing.</summary>
    public IReadOnlyList<Lane> LanesOf(string projectId) => Cached(projectId)?.Lanes ?? new List<Lane>();

    /// <summary>Saves Next Up's settings on the server, for every device; the refresh that follows
    /// brings the new page.</summary>
    public bool SaveNextUpSettings(NextUpSettings settings)
    {
        if (Attempt(() => Store.SetNextUpSettings(settings)) is not { } saved) return false;
        NextUpSettings = saved;
        Changed(nameof(NextUp));
        RequestRefresh();
        return true;
    }

    private Dictionary<string, List<TaskItem>> tasksByLane = new();
    private Dictionary<string, List<Pin>> pinsByProject = new();
    private string? lastSpaceId;
    private long seenDataVersion;

    /// <summary>A model on <paramref name="store"/>, which must be an OpenBoard server: the app keeps no
    /// data of its own. The first load waits, so the window opens with its data.</summary>
    public AppModel(ProjectStore store, AppSettings settings) : this(store, settings, SynchronizationContext.Current)
    {
    }

    /// <summary>Hands results back through <paramref name="context"/>: the window's thread in the app, a
    /// <see cref="QueuedContext"/> in tests.</summary>
    internal AppModel(ProjectStore store, AppSettings settings, SynchronizationContext? context)
    {
        if (!store.IsRemote) throw new ArgumentException("OpenBoard for Windows works only with an OpenBoard server.", nameof(store));
        Store = store;
        Settings = settings;
        worker = new StoreWorker();
        ui = context;
        var initial = Attempt(() => LoadEverything(store));
        Projects = initial?.Projects ?? new List<Project>();
        var last = settings.String(SettingKey.LastProjectId);
        lastSpaceId = last.Length > 0 ? last : null;
        if (settings.Choice(SettingKey.LaunchPage, LaunchPage.LastProject) == LaunchPage.LastProject
            && lastSpaceId is { } id && Projects.Any(project => project.Id == id))
        {
            destination = Destination.Project(id);
        }
        ConnectionState = store.ConnectionState;
        if (initial is not null) ApplySnapshot(initial);
    }

    private bool Set<T>(ref T field, T value, [CallerMemberName] string name = "")
    {
        if (EqualityComparer<T>.Default.Equals(field, value)) return false;
        field = value;
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        return true;
    }

    private void Changed(string name) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));


    private Destination destination = Destination.Home;
    public Destination Destination
    {
        get => destination;
        set
        {
            if (!Set(ref destination, value)) return;
            SelectedTaskId = null;
            AddingTaskInLaneId = null;
            ClearFilters();
            if (value.ProjectId is { } id)
            {
                Settings.Set(SettingKey.LastProjectId, id);
                lastSpaceId = id;
            }
            ReloadTasks();
        }
    }

    private ProjectTab projectTab = ProjectTab.WorkItems;
    public ProjectTab ProjectTab
    {
        get => projectTab;
        set
        {
            if (!Set(ref projectTab, value)) return;
            SelectedTaskId = null;
            AddingTaskInLaneId = null;
        }
    }

    private string? selectedTaskId;
    public string? SelectedTaskId
    {
        get => selectedTaskId;
        set
        {
            if (!Set(ref selectedTaskId, value)) return;
            if (RenamingTaskId is not null && RenamingTaskId != value) RenamingTaskId = null;
            Changed(nameof(SelectedTask));
            Changed(nameof(ShowsInspector));
        }
    }

    private string? renamingTaskId;
    public string? RenamingTaskId { get => renamingTaskId; set => Set(ref renamingTaskId, value); }

    private string? addingTaskInLaneId;
    public string? AddingTaskInLaneId { get => addingTaskInLaneId; set => Set(ref addingTaskInLaneId, value); }

    private bool isDragging;
    public bool IsDragging { get => isDragging; set => Set(ref isDragging, value); }

    private bool isSidebarVisible = true;
    public bool IsSidebarVisible { get => isSidebarVisible; set => Set(ref isSidebarVisible, value); }

    public void ToggleSidebar() => IsSidebarVisible = !IsSidebarVisible;

    public bool ShowsPageFrame
    {
        get => Settings.Bool(SettingKey.PageFrame);
        set
        {
            Settings.Set(SettingKey.PageFrame, value);
            Changed(nameof(ShowsPageFrame));
        }
    }

    public Project? SelectedProject => destination.ProjectId is { } id ? Projects.FirstOrDefault(project => project.Id == id) : null;

    public string? SpaceId
    {
        get
        {
            if (destination.ProjectId is { } id) return id;
            if (lastSpaceId is { } last && Projects.Any(project => project.Id == last)) return last;
            return Projects.FirstOrDefault()?.Id;
        }
    }

    public Project? SpaceProject => SpaceId is { } id ? ProjectWithId(id) : null;

    public bool ShowsInspector => !destination.IsHome && projectTab == ProjectTab.WorkItems && SelectedTask is not null;

    public TaskItem? SelectedTask => selectedTaskId is null ? null : Tasks.FirstOrDefault(task => task.Id == selectedTaskId);

    public Lane? BacklogLane => Lanes.FirstOrDefault(lane => lane.Status == TaskStatus.Backlog);

    public List<Lane> BoardLanes => Lanes.Where(lane => lane.Status != TaskStatus.Backlog).ToList();

    public IReadOnlyList<TaskItem> TasksIn(Lane lane) =>
        tasksByLane.TryGetValue(lane.Id, out var tasks) ? tasks : Array.Empty<TaskItem>();

    public List<TaskItem> VisibleTasks(Lane lane, long? doneCutoff = null) =>
        TasksIn(lane).Where(task =>
        {
            if (!MatchesFilters(task)) return false;
            if (lane.Status != TaskStatus.Done || doneCutoff is not { } cutoff || task.CompletedAt is not { } completed) return true;
            return completed >= cutoff;
        }).ToList();

    public Project? ProjectOf(TaskItem task) => Projects.FirstOrDefault(project => project.Id == task.ProjectId);

    public Project? ProjectWithId(string id) => id == DraftId ? ProjectDraft : Projects.FirstOrDefault(project => project.Id == id);

    public string Identifier(TaskItem task) => $"{ProjectOf(task)?.Key ?? ""}-{task.Number}";

    public IReadOnlyList<Lane> LanesFor(string projectId) =>
        projectId == SelectedProject?.Id ? Lanes : Cached(projectId)?.Lanes ?? new List<Lane>();

    public IReadOnlyList<TaskLabel> LabelsFor(string projectId) =>
        projectId == SelectedProject?.Id ? Labels : Cached(projectId)?.Labels ?? new List<TaskLabel>();

    public IReadOnlyList<TaskItem> TasksFor(string projectId) =>
        projectId == SelectedProject?.Id ? Tasks : Cached(projectId)?.Tasks ?? new List<TaskItem>();

    public IReadOnlyList<Module> ModulesFor(string projectId) =>
        projectId == SelectedProject?.Id ? Modules : Cached(projectId)?.Modules ?? new List<Module>();

    public List<TaskLabel> LabelsOf(TaskItem task)
    {
        var available = LabelsFor(task.ProjectId);
        return task.LabelIds.Select(id => available.FirstOrDefault(label => label.Id == id)).OfType<TaskLabel>().ToList();
    }

    public Module? ModuleOf(TaskItem task) =>
        task.ModuleId is { } id ? ModulesFor(task.ProjectId).FirstOrDefault(module => module.Id == id) : null;

    public List<TaskItem> TasksWithLabel(TaskLabel label) => Tasks.Where(task => task.LabelIds.Contains(label.Id)).ToList();

    public List<TaskItem> TasksInModule(Module module) => Tasks.Where(task => task.ModuleId == module.Id).ToList();

    public List<TaskChange> History(TaskItem task) => RemoteHistory(task);


    public IReadOnlyList<Pin> PinsFor(string projectId) =>
        pinsByProject.TryGetValue(projectId, out var pins) ? pins : Array.Empty<Pin>();

    public void PinItem(PinKind kind, string itemId)
    {
        Write(store => store.PinItem(kind, itemId));
        ReloadPins();
    }

    public void Unpin(PinKind kind, string itemId)
    {
        Write(store => store.UnpinItem(kind, itemId));
        ReloadPins();
    }

    public void MovePin(string pinId, int index)
    {
        MovePinLocally(pinId, index);
        Write(store => store.MovePin(pinId, Math.Max(0, index)));
        ReloadPins();
    }

    public bool IsPinned(PinKind kind, string itemId, string projectId) =>
        PinsFor(projectId).Any(pin => pin.Kind == kind && pin.ItemId == itemId);

    public List<PinnedItem> PinnedItems(string projectId)
    {
        var pins = PinsFor(projectId);
        if (pins.Count == 0) return new List<PinnedItem>();
        var tasks = pins.Any(pin => pin.Kind == PinKind.Task) ? TasksFor(projectId) : Array.Empty<TaskItem>();
        var modules = ModulesFor(projectId);
        var items = new List<PinnedItem>();
        foreach (var pin in pins)
        {
            if (pin.Kind == PinKind.Task && tasks.FirstOrDefault(task => task.Id == pin.ItemId) is { } task) items.Add(new PinnedItem(pin, task, null));
            if (pin.Kind == PinKind.Module && modules.FirstOrDefault(module => module.Id == pin.ItemId) is { } module) items.Add(new PinnedItem(pin, null, module));
        }
        return items;
    }

    public void ReloadPins() => RequestRefresh();

    /// <summary>Loads everything the window shows again, in the background (<see cref="RequestRefresh"/>).</summary>
    public void Reload() => RequestRefresh();

    /// <summary>Shows the page from what the last refresh loaded, and refreshes in the background.</summary>
    public void ReloadTasks()
    {
        ShowPageFromCache();
        if (!applyingSnapshot) RequestRefresh();
    }

    /// <summary>Tells the window the page's work items changed, after dropping filters and a selection
    /// that no longer apply.</summary>
    private void PublishPage()
    {
        LabelFilter = LabelFilter.Where(id => Labels.Any(label => label.Id == id)).ToHashSet();
        if (ModuleFilter is { } module && Modules.All(item => item.Id != module)) ModuleFilter = null;
        tasksByLane = Tasks.GroupBy(task => task.LaneId).ToDictionary(group => group.Key, group => group.ToList());
        if (selectedTaskId is { } selected && Tasks.All(task => task.Id != selected)) SelectedTaskId = null;
        Changed(nameof(Tasks));
        Changed(nameof(SelectedTask));
        Changed(nameof(ShowsInspector));
        Reloaded?.Invoke();
    }

    /// <summary>Whether the data is on this PC, or how the connection to the server is.</summary>
    public ConnectionState ConnectionState { get; private set; } = ConnectionState.Local;

    /// <summary>Called once a second: reloads when someone else changed the store, and notes changes in
    /// the connection to the server.</summary>
    public bool PollOutsideChanges()
    {
        var state = Store.ConnectionState;
        if (state != ConnectionState)
        {
            var reconnected = state == ConnectionState.Connected;
            ConnectionState = state;
            Changed(nameof(ConnectionState));
            // Edits that failed while the server was out of reach still show; the server's state replaces
            // them even if nothing changed there meanwhile (its revision would be the same).
            if (reconnected) RequestRefresh();
        }
        long version;
        try { version = Store.DataVersion(); }
        catch (CoreException) { return false; }
        if (version == seenDataVersion) return false;
        if (IsDragging || RenamingTaskId is not null || ProjectDraft is not null) return false;
        seenDataVersion = version;
        Reload();
        return true;
    }

    public void Open(TaskItem task)
    {
        Destination = Destination.Project(task.ProjectId);
        ProjectTab = ProjectTab.WorkItems;
        ClearFilters();
        SelectedTaskId = task.Id;
    }


    private HashSet<Priority> priorityFilter = new();
    public HashSet<Priority> PriorityFilter { get => priorityFilter; set { priorityFilter = value; FiltersChanged(); } }
    private HashSet<string> labelFilter = new();
    public HashSet<string> LabelFilter { get => labelFilter; set { labelFilter = value; FiltersChanged(); } }
    private HashSet<TaskKind> kindFilter = new();
    public HashSet<TaskKind> KindFilter { get => kindFilter; set { kindFilter = value; FiltersChanged(); } }
    private string? moduleFilter;
    public string? ModuleFilter { get => moduleFilter; set { moduleFilter = value; FiltersChanged(); } }
    /// <summary>Assignee ids to show; <see cref="Unassigned"/> stands for items without one.</summary>
    private HashSet<string> assigneeFilter = new();
    public HashSet<string> AssigneeFilter { get => assigneeFilter; set { assigneeFilter = value; FiltersChanged(); } }
    public const string Unassigned = "";

    private void FiltersChanged()
    {
        Changed(nameof(HasActiveFilters));
        Changed("Filters");
    }

    public bool HasActiveFilters => PriorityFilter.Count > 0 || LabelFilter.Count > 0 || KindFilter.Count > 0 || ModuleFilter is not null || AssigneeFilter.Count > 0;

    public void ClearFilters()
    {
        priorityFilter = new();
        labelFilter = new();
        kindFilter = new();
        moduleFilter = null;
        assigneeFilter = new();
        FiltersChanged();
    }

    public bool MatchesFilters(TaskItem task)
    {
        if (PriorityFilter.Count > 0 && !PriorityFilter.Contains(task.Priority)) return false;
        if (LabelFilter.Count > 0 && !task.LabelIds.Any(LabelFilter.Contains)) return false;
        if (KindFilter.Count > 0 && !KindFilter.Contains(task.Kind)) return false;
        if (ModuleFilter is { } module && task.ModuleId != module) return false;
        if (AssigneeFilter.Count > 0 && !AssigneeFilter.Contains(task.AssigneeId ?? Unassigned)) return false;
        return true;
    }

    public void ShowWorkItems(Module? module = null, TaskLabel? label = null)
    {
        ClearFilters();
        ModuleFilter = module?.Id;
        if (label is not null) LabelFilter = new HashSet<string> { label.Id };
        ProjectTab = ProjectTab.WorkItems;
    }




    private void ReplaceLocally(TaskItem task, int index)
    {
        var list = Tasks.ToList();
        list[index] = task;
        Tasks = list;
        KeepPageInCache();
        tasksByLane = Tasks.GroupBy(item => item.LaneId).ToDictionary(group => group.Key, group => group.ToList());
        Changed(nameof(Tasks));
        Changed(nameof(SelectedTask));
        Reloaded?.Invoke();
    }


    private bool isSearching;
    public bool IsSearching
    {
        get => isSearching;
        set
        {
            if (!Set(ref isSearching, value)) return;
            if (value) Opened(Presentation.Search); else SearchQuery = "";
        }
    }

    private string searchQuery = "";
    public string SearchQuery { get => searchQuery; set => Set(ref searchQuery, value); }

    private TaskDraft? taskDraft;
    public TaskDraft? TaskDraft
    {
        get => taskDraft;
        set { if (Set(ref taskDraft, value) && value is not null) Opened(Presentation.NewTask); }
    }

    private Project? projectDraft;
    public Project? ProjectDraft { get => projectDraft; set => Set(ref projectDraft, value); }

    public bool DraftKeyEdited { get; set; }

    private string? themeEditorProjectId;
    public string? ThemeEditorProjectId
    {
        get => themeEditorProjectId;
        set { if (Set(ref themeEditorProjectId, value) && value is not null) Opened(Presentation.ThemeEditor); }
    }

    private string? renamingProjectId;
    public string? RenamingProjectId { get => renamingProjectId; set => Set(ref renamingProjectId, value); }

    private string? iconEditorProjectId;
    public string? IconEditorProjectId
    {
        get => iconEditorProjectId;
        set { if (Set(ref iconEditorProjectId, value) && value is not null) Opened(Presentation.IconEditor); }
    }

    private bool isManagingProjects;
    public bool IsManagingProjects
    {
        get => isManagingProjects;
        set { if (Set(ref isManagingProjects, value) && value) Opened(Presentation.ManageProjects); }
    }

    private bool isShowingProjectList;
    public bool IsShowingProjectList
    {
        get => isShowingProjectList;
        set { if (Set(ref isShowingProjectList, value) && value) Opened(Presentation.ProjectList); }
    }

    private string? archiveProjectId;
    public string? ArchiveProjectId
    {
        get => archiveProjectId;
        set { if (Set(ref archiveProjectId, value) && value is not null) Opened(Presentation.Archive); }
    }

    private Project? projectBeingEdited;
    public Project? ProjectBeingEdited
    {
        get => projectBeingEdited;
        set { if (Set(ref projectBeingEdited, value) && value is not null) Opened(Presentation.ProjectSettings); }
    }

    private Project? projectPendingDeletion;
    public Project? ProjectPendingDeletion
    {
        get => projectPendingDeletion;
        set { if (Set(ref projectPendingDeletion, value) && value is not null) Opened(Presentation.ProjectDeletion); }
    }

    private Lane? laneBeingRenamed;
    public Lane? LaneBeingRenamed
    {
        get => laneBeingRenamed;
        set { if (Set(ref laneBeingRenamed, value) && value is not null) Opened(Presentation.LaneRename); }
    }

    private Lane? lanePendingDeletion;
    public Lane? LanePendingDeletion
    {
        get => lanePendingDeletion;
        set { if (Set(ref lanePendingDeletion, value) && value is not null) Opened(Presentation.LaneDeletion); }
    }

    private TaskItem? taskPendingDeletion;
    public TaskItem? TaskPendingDeletion
    {
        get => taskPendingDeletion;
        set { if (Set(ref taskPendingDeletion, value) && value is not null) Opened(Presentation.TaskDeletion); }
    }

    private Module? moduleBeingEdited;
    public Module? ModuleBeingEdited
    {
        get => moduleBeingEdited;
        set { if (Set(ref moduleBeingEdited, value) && value is not null) Opened(Presentation.ModuleEditor); }
    }

    private bool isCreatingModule;
    public bool IsCreatingModule
    {
        get => isCreatingModule;
        set { if (Set(ref isCreatingModule, value) && value) Opened(Presentation.NewModule); }
    }

    private string? errorMessage;
    public string? ErrorMessage { get => errorMessage; set => Set(ref errorMessage, value); }

    public Presentation? OpenPresentation =>
        IsSearching ? Presentation.Search
        : TaskDraft is not null ? Presentation.NewTask
        : ThemeEditorProjectId is not null ? Presentation.ThemeEditor
        : IconEditorProjectId is not null ? Presentation.IconEditor
        : IsManagingProjects ? Presentation.ManageProjects
        : ArchiveProjectId is not null ? Presentation.Archive
        : ProjectBeingEdited is not null ? Presentation.ProjectSettings
        : ProjectPendingDeletion is not null ? Presentation.ProjectDeletion
        : LaneBeingRenamed is not null ? Presentation.LaneRename
        : LanePendingDeletion is not null ? Presentation.LaneDeletion
        : TaskPendingDeletion is not null ? Presentation.TaskDeletion
        : ModuleBeingEdited is not null ? Presentation.ModuleEditor
        : IsCreatingModule ? Presentation.NewModule
        : IsShowingProjectList ? Presentation.ProjectList
        : null;

    private bool isClosingPresentations;

    private void Opened(Presentation kept)
    {
        if (isClosingPresentations) return;
        isClosingPresentations = true;
        try
        {
            if (kept != Presentation.Search) IsSearching = false;
            if (kept != Presentation.NewTask) TaskDraft = null;
            if (kept != Presentation.ThemeEditor) ThemeEditorProjectId = null;
            if (kept != Presentation.IconEditor) IconEditorProjectId = null;
            if (kept != Presentation.ManageProjects) IsManagingProjects = false;
            if (kept != Presentation.Archive) ArchiveProjectId = null;
            if (kept != Presentation.ProjectSettings) ProjectBeingEdited = null;
            if (kept != Presentation.ProjectDeletion) ProjectPendingDeletion = null;
            if (kept != Presentation.LaneRename) LaneBeingRenamed = null;
            if (kept != Presentation.LaneDeletion) LanePendingDeletion = null;
            if (kept != Presentation.TaskDeletion) TaskPendingDeletion = null;
            if (kept != Presentation.ModuleEditor) ModuleBeingEdited = null;
            if (kept != Presentation.NewModule) IsCreatingModule = false;
            if (kept != Presentation.ProjectList) IsShowingProjectList = false;
        }
        finally
        {
            isClosingPresentations = false;
        }
        Changed(nameof(OpenPresentation));
    }

    public void CloseAll()
    {
        IsSearching = false;
        TaskDraft = null;
        ThemeEditorProjectId = null;
        IconEditorProjectId = null;
        IsManagingProjects = false;
        ArchiveProjectId = null;
        ProjectBeingEdited = null;
        ProjectPendingDeletion = null;
        LaneBeingRenamed = null;
        LanePendingDeletion = null;
        TaskPendingDeletion = null;
        ModuleBeingEdited = null;
        IsCreatingModule = false;
        IsShowingProjectList = false;
        Changed(nameof(OpenPresentation));
    }

    /// <summary>Runs a store call and shows its error, if any, as <see cref="ErrorMessage"/>. On a server
    /// the call waits its turn behind the background work, so it sees every change sent before it.</summary>
    public T? Attempt<T>(Func<T> operation)
    {
        try
        {
            return worker.RunAndWait(operation);
        }
        catch (CoreException error)
        {
            ErrorMessage = error.UserMessage;
            return default;
        }
    }

    public bool Attempt(Action operation)
    {
        try
        {
            worker.RunAndWait(() => { operation(); return true; });
            return true;
        }
        catch (CoreException error)
        {
            ErrorMessage = error.UserMessage;
            return false;
        }
    }


    public void BeginNewProject()
    {
        IsSidebarVisible = true;
        if (ProjectDraft is not null)
        {
            Pager.Show(DraftId, this);
            return;
        }
        Pager.FinishPending(this);
        Pager.Hold(Pager.CurrentId(this));
        StartProjectDraft();
        Pager.Show(DraftId, this);
    }

    private void StartProjectDraft()
    {
        ProjectDraft = new Project
        {
            Id = DraftId, Icon = "folder", Color = Palette.Tokens[Projects.Count % Palette.Tokens.Length],
            ThemeMode = ThemeMode.Auto, ThemeIntensity = 50,
        };
        DraftKeyEdited = false;
    }

    public void LandPager(string id)
    {
        if (id == DraftId)
        {
            if (ProjectDraft is null) StartProjectDraft();
            return;
        }
        if (ProjectDraft is not null)
        {
            ProjectDraft = null;
            if (ThemeEditorProjectId == DraftId) ThemeEditorProjectId = null;
        }
        if (destination.ProjectId != id) Destination = Destination.Project(id);
    }

    public void EditDraft(Func<Project, Project> change)
    {
        if (ProjectDraft is { } draft) ProjectDraft = change(draft);
    }

    public string DraftKey
    {
        get
        {
            if (ProjectDraft is not { } draft) return "";
            if (DraftKeyEdited) return draft.Key.ToUpperInvariant();
            return RemoteKey(draft.Name);
        }
    }

    public bool CreateDraftProject()
    {
        if (ProjectDraft is not { } draft) return false;
        var draftProject = new NewProject
        {
            Name = draft.Name, Key = DraftKeyEdited ? draft.Key : "", Icon = draft.Icon, Color = draft.Color,
            ThemeColors = draft.ThemeColors.ToList(), ThemeMode = draft.ThemeMode,
            ThemeIntensity = draft.ThemeIntensity, ThemeGrain = draft.ThemeGrain,
        };
        if (Attempt(() => Store.CreateProjectFrom(draftProject)) is not { } project) return false;
        ThemeEditorProjectId = null;
        Pager.FinishPending(this);
        Pager.Hold(null);
        ProjectDraft = null;
        Reload();
        Destination = Destination.Project(project.Id);
        ProjectTab = ProjectTab.Overview;
        return true;
    }

    public void CancelNewProject()
    {
        if (ProjectDraft is null) return;
        ThemeEditorProjectId = null;
        if (SpaceId is { } back) Pager.Show(back, this);
        else ProjectDraft = null;
    }

    public void RenameProject(Project project, string name)
    {
        Attempt(() => Store.RenameProject(project.Id, name));
        RenamingProjectId = null;
        Reload();
    }

    public bool UpdateProject(Project project)
    {
        var saved = Attempt(() => Store.UpdateProject(project)) is not null;
        Reload();
        return saved;
    }

    public void EditTheme(Project project)
    {
        BringForward(project);
        ThemeEditorProjectId = project.Id;
    }

    public void PreviewTheme(Project project)
    {
        if (project.Id == DraftId && ProjectDraft is { } draft)
        {
            var themed = draft with
            {
                ThemeColors = project.ThemeColors.ToList(), ThemeMode = project.ThemeMode,
                ThemeIntensity = project.ThemeIntensity, ThemeGrain = project.ThemeGrain,
            };
            if (!themed.Same(draft)) ProjectDraft = themed;
            return;
        }
        var updated = Projects.ToList();
        var index = updated.FindIndex(item => item.Id == project.Id);
        if (index < 0) return;
        updated[index] = project;
        Projects = updated;
        Changed(nameof(PreviewTheme));
    }

    public void SaveTheme(string projectId)
    {
        if (projectId == DraftId || ProjectWithId(projectId) is not { } project) return;
        UpdateProject(project);
    }

    public void MoveProject(string projectId, int index)
    {
        if (Attempt(() => Store.MoveProject(projectId, Math.Max(0, index))) is not { } moved) return;
        Projects = moved;
        Changed(nameof(Projects));
        Reloaded?.Invoke();
    }

    public List<Project> AllProjects() => Attempt(() => Store.Projects(true)) ?? new List<Project>();

    public void RestoreProject(Project project)
    {
        Attempt(() => Store.SetProjectArchived(project.Id, false));
        Reload();
    }

    public void BringForward(Project project)
    {
        IsSidebarVisible = true;
        if (ProjectDraft is not null || SpaceId != project.Id || destination.ProjectId != project.Id)
        {
            Pager.Show(project.Id, this);
        }
    }

    public void BeginRename(Project project)
    {
        BringForward(project);
        RenamingProjectId = project.Id;
    }

    public void ChangeIcon(Project project)
    {
        BringForward(project);
        IconEditorProjectId = project.Id;
    }

    public void NewModule(Project project)
    {
        BringForward(project);
        Destination = Destination.Project(project.Id);
        IsCreatingModule = true;
    }

    public void ShowProjectList()
    {
        IsSidebarVisible = true;
        IsShowingProjectList = true;
    }

    public string? ExportProjectJson(Project project) => Attempt(() => Store.ExportProjectJson(project.Id));

    public void ArchiveProject(Project project)
    {
        Attempt(() => Store.SetProjectArchived(project.Id, true));
        Reload();
    }

    public void DeleteProject(Project project)
    {
        Attempt(() => Store.DeleteProject(project.Id));
        Reload();
    }


    // Label changes wait for the server's answer, then show at once (ChangeLabelsLocally) instead of waiting
    // for the refresh, so the Project Settings list shows them as soon as it renders again.
    public void CreateLabel(string name, string color, Project project)
    {
        if (Attempt(() => Store.CreateLabel(project.Id, name, color)) is { } created)
        {
            ChangeLabelsLocally(project.Id, labels => labels.Append(created));
        }
        ReloadTasks();
    }

    public void UpdateLabel(TaskLabel label)
    {
        if (Attempt(() => Store.UpdateLabel(label)) is { } saved)
        {
            ChangeLabelsLocally(saved.ProjectId, labels => labels.Select(item => item.Id == saved.Id ? saved : item));
        }
        ReloadTasks();
    }

    public void DeleteLabel(TaskLabel label)
    {
        if (Attempt(() => Store.DeleteLabel(label.Id)))
        {
            ChangeLabelsLocally(label.ProjectId, labels => labels.Where(item => item.Id != label.Id));
        }
        ReloadTasks();
    }

    /// <summary>Assigns the work item to someone, or no one with null; shows at once and sends after.</summary>
    public void SetAssignee(TaskItem task, string? assigneeId)
    {
        if (task.AssigneeId == assigneeId) return;
        if (Tasks.ToList().FindIndex(item => item.Id == task.Id) is var at and >= 0)
        {
            ReplaceLocally(Tasks[at] with { AssigneeId = assigneeId }, at);
        }
        Write(store => store.SetTaskAssignee(task.Id, assigneeId));
        ReloadTasks();
    }

    // People changes wait for the server's answer, then show at once, like labels.
    public Assignee? CreateAssignee(string name, AssigneeKind kind, string color = "")
    {
        var created = Attempt(() => Store.CreateAssignee(name, kind, color));
        if (created is not null) ChangeAssigneesLocally(list => list.Append(created));
        return created;
    }

    public void UpdateAssignee(Assignee assignee)
    {
        if (Attempt(() => Store.UpdateAssignee(assignee)) is { } saved)
        {
            ChangeAssigneesLocally(list => list.Select(item => item.Id == saved.Id ? saved : item));
        }
        ReloadTasks();
    }

    /// <summary>Deletes a person or agent; their items become unassigned.</summary>
    public void DeleteAssignee(Assignee assignee)
    {
        if (Attempt(() => Store.DeleteAssignee(assignee.Id)))
        {
            ChangeAssigneesLocally(list => list.Where(item => item.Id != assignee.Id));
            var tasks = Tasks.Select(task => task.AssigneeId == assignee.Id ? task with { AssigneeId = null } : task).ToList();
            Tasks = tasks;
            KeepPageInCache();
            assigneeFilter.Remove(assignee.Id);
        }
        RequestRefresh();
        ReloadTasks();
    }

    public void MoveAssignee(Assignee assignee, int offset)
    {
        var list = AllAssignees.ToList();
        var at = list.FindIndex(item => item.Id == assignee.Id);
        var to = at + offset;
        if (at < 0 || to < 0 || to >= list.Count) return;
        (list[at], list[to]) = (list[to], list[at]);
        var ordered = list.Select((item, index) => item with { SortOrder = index }).ToList();
        if (Attempt(() => Store.SetAssigneeOrder(ordered.Select(item => item.Id))))
        {
            ChangeAssigneesLocally(_ => ordered);
        }
    }

    public void ToggleLabel(TaskLabel label, TaskItem task)
    {
        var ids = task.LabelIds.ToHashSet();
        if (!ids.Remove(label.Id)) ids.Add(label.Id);
        if (Tasks.ToList().FindIndex(item => item.Id == task.Id) is var at and >= 0)
        {
            ReplaceLocally(Tasks[at] with { LabelIds = ids.ToList() }, at);
        }
        Write(store => store.SetTaskLabels(task.Id, ids));
        ReloadTasks();
    }


    public bool SaveModule(Module module, bool isNew)
    {
        var saved = isNew
            ? Attempt(() => Store.CreateModule(module.ProjectId, module.Name, module.Description)) is not null
            : Attempt(() => Store.UpdateModule(module)) is not null;
        ReloadTasks();
        return saved;
    }

    public void DeleteModule(Module module)
    {
        Attempt(() => Store.DeleteModule(module.Id));
        ReloadTasks();
        ReloadPins();
    }


    public void CreateLane(string name)
    {
        if (SelectedProject is not { } project) return;
        if (Attempt(() => Store.CreateLane(project.Id, name, TaskStatus.Doing)) is null) return;
        ReloadTasks();
    }

    public void RenameLane(Lane lane, string name)
    {
        Attempt(() => Store.RenameLane(lane.Id, name));
        ReloadTasks();
    }

    public void SetLaneStatus(TaskStatus status, Lane lane)
    {
        Attempt(() => Store.SetLaneStatus(lane.Id, status));
        ReloadTasks();
    }

    public bool CanMoveLane(Lane lane, int offset)
    {
        var board = BoardLanes;
        var index = board.FindIndex(item => item.Id == lane.Id);
        return index >= 0 && index + offset >= 0 && index + offset < board.Count;
    }

    public void MoveLane(Lane lane, int offset)
    {
        if (!CanMoveLane(lane, offset)) return;
        var index = BoardLanes.FindIndex(item => item.Id == lane.Id);
        Attempt(() => Store.MoveLane(lane.Id, index + offset));
        ReloadTasks();
    }

    public Lane? LaneReceivingTasks(Lane lane)
    {
        var board = BoardLanes;
        var index = board.FindIndex(item => item.Id == lane.Id);
        if (index < 0) return null;
        if (index > 0) return board[index - 1];
        if (index + 1 < board.Count) return board[index + 1];
        return BacklogLane;
    }

    public void DeleteLane(Lane lane)
    {
        if (LaneReceivingTasks(lane) is not { } target) return;
        Attempt(() => Store.DeleteLane(lane.Id, target.Id));
        ReloadTasks();
    }


    public bool NewTasksGoOnTop => Settings.Choice(SettingKey.NewTaskPosition, NewTaskPosition.Bottom) == NewTaskPosition.Top;

    public void BeginNewTask(Lane? lane = null)
    {
        var projectId = lane?.ProjectId ?? SelectedProject?.Id ?? SpaceProject?.Id ?? Projects.FirstOrDefault()?.Id;
        if (projectId is null)
        {
            BeginNewProject();
            return;
        }
        var projectLanes = LanesFor(projectId);
        var target = lane ?? projectLanes.FirstOrDefault(item => item.Status == TaskStatus.Todo) ?? projectLanes.FirstOrDefault();
        if (target is null) return;
        var draft = new TaskDraft { ProjectId = projectId, LaneId = target.Id };
        if (projectId == SelectedProject?.Id) draft.ModuleId = ModuleFilter;
        TaskDraft = draft;
    }

    /// <summary>Creates the sheet's work item in the background. Returns false only when the title is
    /// empty, so the sheet stays open; a failure on the server shows as <see cref="ErrorMessage"/>.</summary>
    public bool Create(TaskDraft draft)
    {
        if (draft.Title.Trim().Length == 0) return false;
        // The sheet reuses its draft right away (Create More clears it), so the work takes a copy.
        var top = NewTasksGoOnTop;
        var (laneId, title, notes, kind, priority, due, module) =
            (draft.LaneId, draft.Title, draft.Notes, draft.Kind, draft.Priority, draft.DueDate, draft.ModuleId);
        var labels = draft.LabelIds.ToList();
        return Write(store =>
        {
            var created = store.CreateTask(laneId, title, top);
            store.UpdateTask(created with { Notes = notes, Kind = kind, Priority = priority, DueDate = due, ModuleId = module });
            if (labels.Count > 0) store.SetTaskLabels(created.Id, labels);
        });
    }

    public void OpenInSheet(TaskItem task) => TaskDraft = TaskDraft.Editing(task);

    public bool Apply(TaskDraft draft)
    {
        if (draft.EditingTaskId is not { } id || Tasks.FirstOrDefault(item => item.Id == id) is not { } task) return false;
        var title = draft.Title.Trim();
        if (title.Length == 0) return false;
        Save(task with
        {
            Title = title, Notes = draft.Notes, Kind = draft.Kind, Priority = draft.Priority, DueDate = draft.DueDate,
            ModuleId = draft.ModuleId,
        });
        if (!task.LabelIds.ToHashSet().SetEquals(draft.LabelIds))
        {
            var labels = draft.LabelIds.ToList();
            if (Tasks.ToList().FindIndex(item => item.Id == id) is var at and >= 0)
            {
                ReplaceLocally(Tasks[at] with { LabelIds = labels }, at);
            }
            Write(store => store.SetTaskLabels(id, labels));
        }
        if (draft.LaneId != task.LaneId && LanesFor(task.ProjectId).FirstOrDefault(lane => lane.Id == draft.LaneId) is { } target)
        {
            MoveTask(id, target, 0);
        }
        ReloadTasks();
        return true;
    }

    public bool AddTask(string title, Lane lane)
    {
        if (title.Trim().Length == 0) return false;
        var top = NewTasksGoOnTop;
        var filtered = ModuleFilter;
        return Write(store =>
        {
            var created = store.CreateTask(lane.Id, title, top);
            if (filtered is not null) store.UpdateTask(created with { ModuleId = filtered });
        });
    }

    public void MoveTask(string taskId, Lane lane, int index)
    {
        MoveLocally(taskId, lane, Math.Max(index, 0));
        Write(store => store.MoveTask(taskId, lane.Id, Math.Max(index, 0)));
        ReloadTasks();
    }

    public bool CanMoveTask(TaskItem task, int offset)
    {
        var order = LanesFor(task.ProjectId).ToList();
        var index = order.FindIndex(lane => lane.Id == task.LaneId);
        return index >= 0 && index + offset >= 0 && index + offset < order.Count;
    }

    public void MoveTaskByLanes(TaskItem task, int offset)
    {
        var order = LanesFor(task.ProjectId).ToList();
        var index = order.FindIndex(lane => lane.Id == task.LaneId);
        if (index < 0 || index + offset < 0 || index + offset >= order.Count) return;
        MoveTask(task.Id, order[index + offset], 0);
    }

    public void SetTaskStatus(TaskStatus status, TaskItem task)
    {
        Write(store => store.SetTaskStatus(task.Id, status));
        ReloadTasks();
    }

    public void SetPriority(Priority priority, TaskItem task) => Save(task with { Priority = priority });

    public void RenameTask(TaskItem task, string title)
    {
        RenamingTaskId = null;
        var trimmed = title.Trim();
        if (trimmed.Length == 0 || trimmed == task.Title) return;
        Save(task with { Title = trimmed });
    }

    public void ClickTitle(TaskItem task)
    {
        if (SelectedTaskId == task.Id) RenamingTaskId = task.Id;
        else SelectedTaskId = task.Id;
    }

    public void Save(TaskItem task)
    {
        var list = Tasks.ToList();
        var index = list.FindIndex(item => item.Id == task.Id);
        if (index < 0 || list[index].Same(task) || task.Title.Trim().Length == 0) return;
        ReplaceLocally(task, index);
        Write(store => store.UpdateTask(task));
    }

    public void RequestDelete(TaskItem task)
    {
        if (Settings.Bool(SettingKey.ConfirmDeletes)) TaskPendingDeletion = task;
        else DeleteTask(task);
    }

    public void ArchiveTask(TaskItem task)
    {
        if (SelectedTaskId == task.Id) SelectedTaskId = null;
        RemoveLocally(task.Id);
        Write(store => store.ArchiveTask(task.Id));
        ReloadTasks();
        ReloadPins();
    }

    public void RestoreTask(TaskItem task)
    {
        Write(store => store.RestoreTask(task.Id));
        ReloadTasks();
    }

    public List<TaskItem> ArchivedTasks(string projectId) => Attempt(() => Store.ArchivedTasks(projectId)) ?? new List<TaskItem>();

    public void DeleteTask(TaskItem task)
    {
        RemoveLocally(task.Id);
        Write(store => store.DeleteTask(task.Id));
        TaskPendingDeletion = null;
        ReloadTasks();
        ReloadPins();
    }


    public string? ExportJson() => Attempt(() => Store.ExportJson());

    public ImportSummary? ImportJson(string json, ImportMode mode)
    {
        var summary = Attempt(() => Store.ImportJson(json, mode));
        Reload();
        return summary;
    }
}
