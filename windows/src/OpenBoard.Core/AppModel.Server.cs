namespace OpenBoard.Core;

/// <summary>How the model works when its store is an OpenBoard server, so the window never waits on the
/// network:
/// <list type="bullet">
/// <item>Store work runs on one background thread (<see cref="StoreWorker"/>), in order.</item>
/// <item>A refresh loads every project's lanes, labels, modules, work items, and pins in one batch and
/// keeps them (<see cref="cache"/>), so switching pages, pins, and Home need no round trip.</item>
/// <item>Everyday edits change what the window shows first and send the change after
/// (<see cref="Write"/>); a refresh follows each, and a failure shows its message and puts the
/// server's state back.</item>
/// <item>Refreshes asked for while one runs fold into one more, and a refresh that finishes while edits
/// are still on their way is dropped, so it can't undo what the window already shows.</item>
/// </list>
/// The Windows app keeps no data of its own: the server is the only store.</summary>
public sealed partial class AppModel
{
    private readonly StoreWorker worker;
    private readonly SynchronizationContext? ui;
    private Dictionary<string, ProjectData> cache = new();
    private readonly Dictionary<string, List<TaskChange>> historyCache = new();
    private readonly HashSet<string> historyLoading = new();
    private readonly Dictionary<string, string> keyCache = new();
    private int pendingWrites;
    private bool refreshing;
    private bool refreshAgain;
    private bool applyingSnapshot;

    private sealed record ProjectData(List<Lane> Lanes, List<TaskLabel> Labels, List<Module> Modules, List<TaskItem> Tasks);

    /// <summary>What a refresh loaded, and the server's revision from just before it started: changes up
    /// to that revision are in it, later ones may not be.</summary>
    private sealed record Snapshot(long Revision, List<Project> Projects, Dictionary<string, List<Pin>> Pins, Dictionary<string, ProjectData> Data, List<Assignee> Assignees,
        List<NextUpLane> NextUp, NextUpSettings NextUpSettings);

    /// <summary>Waits until background store work is done. Tests call it after an action on a server;
    /// the app never does.</summary>
    public bool WaitForStore(int seconds = 10)
    {
        if (ui is not QueuedContext queued) return worker.WaitIdle(TimeSpan.FromSeconds(seconds));
        // Run the handed-back results on this thread as they arrive, until nothing is left anywhere.
        var deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            queued.RunPending();
            if (worker.WaitIdle(TimeSpan.FromMilliseconds(10)) && !queued.RunPending()) return true;
        }
        return false;
    }

    /// <summary>Waits for edits still on their way to the server, so closing or reconnecting doesn't lose
    /// them. Safe on the window's thread: it doesn't wait for results handed back to it.</summary>
    public bool FinishWrites(int seconds = 10) => worker.WaitQueueEmpty(TimeSpan.FromSeconds(seconds));

    /// <summary>For tests: holds the store thread until the result is disposed, so work queues up behind it.</summary>
    internal IDisposable HoldStore()
    {
        var gate = new ManualResetEventSlim();
        worker.Enqueue(() => gate.Wait());
        return new Release(gate);
    }

    private sealed class Release(ManualResetEventSlim gate) : IDisposable
    {
        public void Dispose() => gate.Set();
    }

    /// <summary>Runs <paramref name="work"/> on the store thread, then <paramref name="done"/> or
    /// <paramref name="failed"/> back on the window's thread.</summary>
    private void Background<T>(Func<ProjectStore, T> work, Action<T> done, Action<CoreException> failed)
    {
        worker.Enqueue(() =>
        {
            T result = default!;
            CoreException? error = null;
            try { result = work(Store); }
            catch (CoreException failure) { error = failure; }
            catch (Exception failure) { error = new CoreException(CoreErrorKind.Storage, failure.Message); }
            Post(() =>
            {
                if (error is null) done(result);
                else failed(error);
            });
        });
    }

    private void Post(Action action)
    {
        if (ui is null)
        {
            action();
            return;
        }
        worker.Hold();
        ui.Post(_ =>
        {
            try { action(); }
            finally { worker.Release(); }
        }, null);
    }

    /// <summary>Sends a change to the server in the background; a refresh follows, so callers change what
    /// the window shows first.</summary>
    private bool Write(Action<ProjectStore> write)
    {
        pendingWrites++;
        Background<bool>(store => { write(store); return true; },
            _ =>
            {
                pendingWrites--;
                RequestRefresh();
            },
            error =>
            {
                pendingWrites--;
                ErrorMessage = error.UserMessage;
                RequestRefresh();
            });
        return true;
    }

    /// <summary>Everything the window shows, from the server: the projects, then all their contents in
    /// one batch.</summary>
    private static Snapshot LoadEverything(ProjectStore store)
    {
        // Read first: a change that lands while loading has a later revision, so the next poll fetches it.
        var revision = store.DataVersion();
        var projects = store.Projects(false);
        var batch = store.Batch();
        var assignees = batch.Assignees(true);
        var nextUp = batch.NextUp();
        var nextUpSettings = batch.NextUpSettings();
        var loads = projects.Select(project => (
            project.Id,
            Pins: batch.Pins(project.Id),
            Lanes: batch.Lanes(project.Id),
            Labels: batch.Labels(project.Id),
            Modules: batch.Modules(project.Id),
            Tasks: batch.Tasks(project.Id))).ToList();
        batch.Run();
        static List<T> Value<T>(Pending<List<T>> pending)
        {
            try { return pending.Value; }
            catch (CoreException) { return new List<T>(); }
        }
        var pins = new Dictionary<string, List<Pin>>();
        var data = new Dictionary<string, ProjectData>();
        foreach (var load in loads)
        {
            if (Value(load.Pins) is { Count: > 0 } list) pins[load.Id] = list;
            data[load.Id] = new ProjectData(Value(load.Lanes), Value(load.Labels), Value(load.Modules), Value(load.Tasks));
        }
        NextUpSettings settings;
        try { settings = nextUpSettings.Value; }
        catch (CoreException) { settings = new NextUpSettings(); }
        return new Snapshot(revision, projects, pins, data, Value(assignees), Value(nextUp), settings);
    }

    /// <summary>Starts a refresh from the server, or asks the running one to go again when it ends.</summary>
    private void RequestRefresh()
    {
        if (refreshing)
        {
            refreshAgain = true;
            return;
        }
        refreshing = true;
        refreshAgain = false;
        Background(LoadEverything,
            snapshot =>
            {
                refreshing = false;
                if (pendingWrites == 0 && !refreshAgain) ApplySnapshot(snapshot);
                if (refreshAgain) RequestRefresh();
            },
            error =>
            {
                refreshing = false;
                // While the server is out of reach the window's connection bar says so; one message is enough.
                if (error.Kind != CoreErrorKind.Connection) ErrorMessage = error.UserMessage;
                if (refreshAgain) RequestRefresh();
            });
    }

    private void ApplySnapshot(Snapshot snapshot)
    {
        Projects = snapshot.Projects;
        Changed(nameof(Projects));
        pinsByProject = snapshot.Pins;
        cache = snapshot.Data;
        AllAssignees = snapshot.Assignees;
        Changed(nameof(AllAssignees));
        NextUp = snapshot.NextUp;
        NextUpSettings = snapshot.NextUpSettings;
        Changed(nameof(NextUp));
        historyCache.Clear();
        if (destination.ProjectId is { } id && Projects.All(project => project.Id != id))
        {
            applyingSnapshot = true;
            try { Destination = Destination.Home; }
            finally { applyingSnapshot = false; }
        }
        ShowPageFromCache();
        // Only what the snapshot covers counts as seen; anything newer is fetched on the next poll.
        seenDataVersion = snapshot.Revision;
    }

    /// <summary>The page's lanes, labels, modules, and work items from what the last refresh loaded.</summary>
    private void ShowPageFromCache()
    {
        if (destination.ProjectId is { } id)
        {
            var data = cache.GetValueOrDefault(id);
            Lanes = data?.Lanes ?? new List<Lane>();
            Labels = data?.Labels ?? new List<TaskLabel>();
            Modules = data?.Modules ?? new List<Module>();
            Tasks = data?.Tasks.ToList() ?? new List<TaskItem>();
        }
        else
        {
            Lanes = Array.Empty<Lane>();
            Labels = Array.Empty<TaskLabel>();
            Modules = Array.Empty<Module>();
            Tasks = Projects.SelectMany(project => cache.TryGetValue(project.Id, out var data) ? data.Tasks : new List<TaskItem>()).ToList();
        }
        PublishPage();
    }

    /// <summary>After the window changed work items ahead of the server, keeps the cache in step, so
    /// another page shows the change too.</summary>
    private void KeepPageInCache()
    {
        var byProject = Tasks.GroupBy(task => task.ProjectId).ToDictionary(group => group.Key, group => group.ToList());
        foreach (var (projectId, data) in cache.ToList())
        {
            if (byProject.TryGetValue(projectId, out var tasks)) cache[projectId] = data with { Tasks = tasks };
            else if (destination.ProjectId == projectId || destination.ProjectId is null) cache[projectId] = data with { Tasks = new List<TaskItem>() };
        }
    }

    private ProjectData? Cached(string projectId) => cache.GetValueOrDefault(projectId);

    /// <summary>Puts a label change the server has accepted into what the window shows, before the refresh
    /// that follows brings the same.</summary>
    private void ChangeLabelsLocally(string projectId, Func<IEnumerable<TaskLabel>, IEnumerable<TaskLabel>> change)
    {
        if (cache.TryGetValue(projectId, out var data)) cache[projectId] = data with { Labels = change(data.Labels).ToList() };
        if (destination.ProjectId == projectId) Labels = change(Labels).ToList();
    }

    /// <summary>Open work items assigned to <paramref name="assignee"/>, across every project.</summary>
    public int OpenCountFor(Assignee assignee) =>
        cache.Values.Sum(data => data.Tasks.Count(task => task.AssigneeId == assignee.Id && task.Status != TaskStatus.Done));

    /// <summary>Puts a people change the server has accepted into what the window shows.</summary>
    private void ChangeAssigneesLocally(Func<IEnumerable<Assignee>, IEnumerable<Assignee>> change)
    {
        AllAssignees = change(AllAssignees).OrderBy(item => item.SortOrder).ToList();
        Changed(nameof(AllAssignees));
    }

    /// <summary>Shows a work item in its new lane and place before the server has it.</summary>
    private void MoveLocally(string taskId, Lane lane, int index)
    {
        var list = Tasks.ToList();
        var at = list.FindIndex(item => item.Id == taskId);
        if (at < 0) return;
        var moved = list[at] with { LaneId = lane.Id, Status = lane.Status };
        list.RemoveAt(at);
        var inLane = list.Where(item => item.LaneId == lane.Id).ToList();
        var before = Math.Clamp(index, 0, inLane.Count) < inLane.Count ? inLane[Math.Clamp(index, 0, inLane.Count)] : null;
        var position = before is null
            ? (inLane.Count > 0 ? list.IndexOf(inLane[^1]) + 1 : list.Count)
            : list.IndexOf(before);
        list.Insert(position, moved);
        Tasks = list;
        KeepPageInCache();
        PublishPage();
    }

    private void RemoveLocally(string taskId)
    {
        if (SelectedTaskId == taskId) SelectedTaskId = null;
        Tasks = Tasks.Where(item => item.Id != taskId).ToList();
        KeepPageInCache();
        PublishPage();
    }

    private void MovePinLocally(string pinId, int index)
    {
        foreach (var (projectId, pins) in pinsByProject)
        {
            var at = pins.FindIndex(pin => pin.Id == pinId);
            if (at < 0) continue;
            var list = pins.ToList();
            var pin = list[at];
            list.RemoveAt(at);
            list.Insert(Math.Clamp(index, 0, list.Count), pin);
            pinsByProject[projectId] = list;
            Reloaded?.Invoke();
            return;
        }
    }

    /// <summary>A work item's history: what was fetched in the background, with a redraw when it arrives.</summary>
    private List<TaskChange> RemoteHistory(TaskItem task)
    {
        if (historyCache.TryGetValue(task.Id, out var known)) return known;
        if (historyLoading.Add(task.Id))
        {
            Background(store => store.TaskHistory(task.Id),
                changes =>
                {
                    historyLoading.Remove(task.Id);
                    historyCache[task.Id] = changes;
                    Reloaded?.Invoke();
                },
                _ => historyLoading.Remove(task.Id));
        }
        return new List<TaskChange>();
    }

    /// <summary>The key the server would give a project of this name, fetched in the background as the
    /// name is typed; empty until it arrives.</summary>
    private string RemoteKey(string name)
    {
        if (keyCache.TryGetValue(name, out var key)) return key;
        keyCache[name] = "";
        Background(store => store.SuggestProjectKey(name),
            suggested =>
            {
                keyCache[name] = suggested;
                Changed(nameof(ProjectDraft));
            },
            _ => keyCache.Remove(name));
        return "";
    }

    /// <summary>Searches every project and hands the results to <paramref name="found"/> when the server
    /// answers. When it can't, <paramref name="found"/> still gets an answer, with nothing found, so the
    /// palette can show the commands that need no server.</summary>
    public void Search(string query, Action<SearchResults> found)
    {
        Background(store => store.Search(query, 40), found,
            error =>
            {
                if (error.Kind != CoreErrorKind.Connection) ErrorMessage = error.UserMessage;
                found(new SearchResults());
            });
    }
}
