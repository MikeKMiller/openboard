using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using OpenBoard.Core;
using Xunit;

namespace OpenBoard.Core.Tests;

/// <summary>A real <c>openboard-server</c> on a free local port with its own data folder, for one test.
/// Every test needs one, since the Windows app keeps no data of its own: build it first
/// (<c>cd server &amp;&amp; cargo build --release</c>) or set <c>OPENBOARD_SERVER_BIN</c>.</summary>
public sealed class TempServer : IDisposable
{
    public string Folder { get; } = Path.Combine(Path.GetTempPath(), "openboard-server-tests-" + Guid.NewGuid().ToString("N"));
    public string Url { get; }
    public string AppToken { get; }
    public string AgentToken { get; }
    private Process process;
    private readonly string binary;

    public static string? Binary()
    {
        var configured = Environment.GetEnvironmentVariable("OPENBOARD_SERVER_BIN");
        if (!string.IsNullOrEmpty(configured)) return File.Exists(configured) ? configured : null;
        var name = OperatingSystem.IsWindows() ? "openboard-server.exe" : "openboard-server";
        for (var folder = new DirectoryInfo(AppContext.BaseDirectory); folder is not null; folder = folder.Parent)
        {
            var candidate = Path.Combine(folder.FullName, "server", "target", "release", name);
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    public TempServer()
    {
        binary = Binary() ?? throw new InvalidOperationException("The tests need openboard-server: run cargo build --release in server/, or set OPENBOARD_SERVER_BIN.");
        Directory.CreateDirectory(Folder);
        AppToken = Admin("token", "create", "Test PC");
        AgentToken = Admin("token", "create", "Claude", "--scope", "agent");
        Url = $"http://{Start("127.0.0.1:0")}";
    }

    /// <summary>Starts the server on <paramref name="address"/> and returns the address it got.</summary>
    [System.Diagnostics.CodeAnalysis.MemberNotNull(nameof(process))]
    private string Start(string address)
    {
        // Port 0: the system picks a free port and the server prints it. Picking one here first could hand
        // the same port to two tests running at once.
        var bound = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        process = Process.Start(new ProcessStartInfo(binary)
        {
            ArgumentList = { "--data", Folder, "--api", address, "--mcp", "off", "--backups", "0", "serve" },
            RedirectStandardError = true,
            UseShellExecute = false,
        })!;
        process.ErrorDataReceived += (_, line) =>
        {
            const string marker = "app API on ";
            if (line.Data is { } text && text.IndexOf(marker, StringComparison.Ordinal) is var at and >= 0)
            {
                bound.TrySetResult(text[(at + marker.Length)..].Trim());
            }
        };
        process.BeginErrorReadLine();
        if (!bound.Task.Wait(TimeSpan.FromSeconds(15))) throw new InvalidOperationException("openboard-server didn't start.");
        return bound.Task.Result;
    }

    private void Stop()
    {
        try
        {
            process.Kill();
            process.WaitForExit(5000);
        }
        catch (InvalidOperationException) { }
        process.Dispose();
    }

    public ServerConnection Connection(string? token = null) => new(Url, token ?? AppToken);

    public ProjectStore Connect(bool listen = true) => ProjectStore.Connect(Connection(), listen);

    /// <summary>Runs an admin command and returns the token it printed, if any.</summary>
    private string Admin(params string[] arguments)
    {
        var info = new ProcessStartInfo(binary) { RedirectStandardOutput = true, UseShellExecute = false };
        info.ArgumentList.Add("--data");
        info.ArgumentList.Add(Folder);
        foreach (var argument in arguments) info.ArgumentList.Add(argument);
        using var admin = Process.Start(info)!;
        var output = admin.StandardOutput.ReadToEnd();
        admin.WaitForExit();
        return output.Split('\n').Select(line => line.Trim()).FirstOrDefault(line => line.StartsWith("obt_", StringComparison.Ordinal)) ?? "";
    }

    public static int FreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    public void Dispose()
    {
        Stop();
        try { Directory.Delete(Folder, recursive: true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}

public class ServerTests
{
    private static bool WaitFor(Func<bool> condition, int seconds = 10)
    {
        var deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            if (condition()) return true;
            Thread.Sleep(50);
        }
        return condition();
    }

    [Fact]
    public void RemoteStoreAnswersLikeTheLocalOne()
    {
        using var server = new TempServer();
        using var store = server.Connect(listen: false);
        Assert.True(store.IsRemote);
        var info = store.ServerInfo();
        Assert.Equal("Test PC", info.TokenName);

        var project = store.CreateProject("Personal Website");
        Assert.Equal("PW", project.Key);
        var lane = store.Lanes(project.Id).First(lane => lane.Status == TaskStatus.Todo);
        var task = store.CreateTask(lane.Id, "Fix it", false);
        var edited = store.UpdateTask(task with { Priority = Priority.Urgent, DueDate = "2026-12-01" });
        Assert.Equal(Priority.Urgent, edited.Priority);
        Assert.True(store.Tasks(project.Id).Single().Same(edited));

        var history = store.TaskHistory(task.Id);
        Assert.All(history, change => Assert.Equal("Test PC", change.Source));

        var missing = Assert.Throws<CoreException>(() => store.DeleteTask("missing"));
        Assert.Equal(CoreErrorKind.NotFound, missing.Kind);
        var invalid = Assert.Throws<CoreException>(() => store.CreateProject("  "));
        Assert.Equal(CoreErrorKind.InvalidInput, invalid.Kind);
    }

    [Fact]
    public void TheModelLoadsAPageThroughTheServer()
    {
        using var server = new TempServer();
        using var store = server.Connect();
        SeedData.FillIfEmpty(store);
        var model = Models.On(store);
        Assert.NotEmpty(model.Projects);
        Assert.NotEmpty(model.Tasks);
        var project = model.Projects[0];
        model.Destination = Destination.Project(project.Id);
        Assert.NotEmpty(model.Lanes);
        Assert.All(model.Tasks, task => Assert.Equal(project.Id, task.ProjectId));
    }

    [Fact]
    public void ChangesFromAnotherDeviceReachTheModel()
    {
        using var server = new TempServer();
        using var mine = server.Connect();
        using var other = server.Connect(listen: false);
        mine.CreateProject("Website");
        var model = Models.On(mine);
        Assert.True(WaitFor(() => mine.ConnectionState == ConnectionState.Connected), "the event stream connects");
        model.PollOutsideChanges();

        other.CreateProject("Groceries");
        Assert.True(WaitFor(() => model.PollOutsideChanges()), "the other device's change arrives as an event");
        Assert.True(model.WaitForStore());
        Assert.Contains(model.Projects, project => project.Name == "Groceries");
        Assert.Equal(ConnectionState.Connected, model.ConnectionState);
    }

    /// <summary>A model on a server with one project, its page open, and two work items in To Do.</summary>
    private static (TempServer Server, ProjectStore Store, AppModel Model, Lane Todo, Lane Done) BoardOnServer()
    {
        var server = new TempServer();
        var store = server.Connect(listen: false);
        var project = store.CreateProject("Website");
        var lanes = store.Lanes(project.Id);
        var todo = lanes.First(lane => lane.Status == TaskStatus.Todo);
        store.CreateTask(todo.Id, "Header", false);
        store.CreateTask(todo.Id, "Footer", false);
        var model = Models.On(store);
        model.Destination = Destination.Project(project.Id);
        Assert.True(model.WaitForStore());
        return (server, store, model, todo, lanes.First(lane => lane.Status == TaskStatus.Done));
    }

    [Fact]
    public void EditsShowBeforeTheServerAnswersAndThenReachIt()
    {
        var (server, store, model, todo, done) = BoardOnServer();
        using (server)
        using (store)
        {
            var header = model.Tasks.Single(task => task.Title == "Header");

            model.Save(header with { Priority = Priority.High });
            model.MoveTask(header.Id, done, 0);
            // The window shows both at once, before the server has answered.
            Assert.Equal(Priority.High, model.Tasks.Single(task => task.Id == header.Id).Priority);
            Assert.Equal(header.Id, model.TasksIn(done).Single().Id);
            Assert.DoesNotContain(model.TasksIn(todo), task => task.Id == header.Id);

            Assert.True(model.WaitForStore());
            var onServer = store.Tasks(header.ProjectId).Single(task => task.Id == header.Id);
            Assert.Equal(Priority.High, onServer.Priority);
            Assert.Equal(done.Id, onServer.LaneId);
            Assert.Equal(TaskStatus.Done, model.Tasks.Single(task => task.Id == header.Id).Status);
            Assert.Null(model.ErrorMessage);
        }
    }

    [Fact]
    public void AFailedEditShowsWhyAndPutsTheServersStateBack()
    {
        var (server, store, model, _, _) = BoardOnServer();
        using (server)
        using (store)
        {
            var footer = model.Tasks.Single(task => task.Title == "Footer");
            using var other = server.Connect(listen: false);
            other.DeleteTask(footer.Id);

            model.Save(footer with { Title = "Footer links" });
            Assert.Contains(model.Tasks, task => task.Title == "Footer links");
            Assert.True(model.WaitForStore());
            Assert.NotNull(model.ErrorMessage);
            Assert.DoesNotContain(model.Tasks, task => task.Id == footer.Id);
        }
    }

    [Fact]
    public void ArchivingLeavesTheBoardAtOnce()
    {
        var (server, store, model, todo, _) = BoardOnServer();
        using (server)
        using (store)
        {
            var header = model.TasksIn(todo).First();
            model.SelectedTaskId = header.Id;
            model.ArchiveTask(header);
            Assert.DoesNotContain(model.Tasks, task => task.Id == header.Id);
            Assert.Null(model.SelectedTaskId);
            Assert.True(model.WaitForStore());
            Assert.Single(store.ArchivedTasks(header.ProjectId));
            Assert.DoesNotContain(model.Tasks, task => task.Id == header.Id);
        }
    }

    [Fact]
    public void PagesOpenFromWhatTheLastRefreshLoaded()
    {
        using var server = new TempServer();
        using var store = server.Connect(listen: false);
        var first = store.CreateProject("Website");
        var second = store.CreateProject("Groceries");
        store.CreateTask(store.Lanes(second.Id).First(lane => lane.Status == TaskStatus.Todo).Id, "Milk", false);
        var model = Models.On(store);
        model.Destination = Destination.Project(first.Id);
        Assert.True(model.WaitForStore());

        // No waiting: the other project's lanes and work items are already here.
        model.Destination = Destination.Project(second.Id);
        Assert.Equal("Milk", model.Tasks.Single().Title);
        Assert.NotEmpty(model.Lanes);
        Assert.NotEmpty(model.LanesFor(first.Id));
        Assert.True(model.WaitForStore());
    }

    [Fact]
    public void SearchAndHistoryArriveInTheBackground()
    {
        var (server, store, model, _, _) = BoardOnServer();
        using (server)
        using (store)
        {
            SearchResults? found = null;
            model.Search("footer", results => found = results);
            Assert.True(model.WaitForStore());
            Assert.Equal("Footer", found?.Tasks.Single().Title);

            var footer = model.Tasks.Single(task => task.Title == "Footer");
            Assert.Empty(model.History(footer));
            Assert.True(model.WaitForStore());
            Assert.Contains(model.History(footer), change => change.Field == "created");
        }
    }

    [Fact]
    public void TheSheetCanReuseItsDraftAtOnce()
    {
        var (server, store, model, todo, _) = BoardOnServer();
        using (server)
        using (store)
        {
            var draft = new TaskDraft { ProjectId = todo.ProjectId, LaneId = todo.Id, Title = "Sitemap", Notes = "xml" };
            using (model.HoldStore())
            {
                Assert.True(model.Create(draft));
                // Create More clears the sheet while the work is still queued.
                draft.Title = "";
                draft.Notes = "";
            }
            Assert.True(model.WaitForStore());
            Assert.Null(model.ErrorMessage);
            Assert.Equal("xml", store.Tasks(todo.ProjectId).Single(task => task.Title == "Sitemap").Notes);
        }
    }

    [Fact]
    public void ClosingFinishesEditsStillOnTheirWay()
    {
        var (server, store, model, _, _) = BoardOnServer();
        using (server)
        using (store)
        {
            var header = model.Tasks.Single(task => task.Title == "Header");
            var hold = model.HoldStore();
            model.Save(header with { Title = "Header v2" });
            _ = Task.Run(() =>
            {
                Thread.Sleep(300);
                hold.Dispose();
            });
            Assert.True(model.FinishWrites());
            Assert.Equal("Header v2", store.Tasks(header.ProjectId).Single(task => task.Id == header.Id).Title);
            Assert.True(model.WaitForStore());
        }
    }

    [Fact]
    public void AnEditThatFailedDuringAnOutageIsReplacedAfterReconnecting()
    {
        using var server = new TempServer();
        using var relay = new TcpRelay(new Uri(server.Url));
        using var store = ProjectStore.Connect(new ServerConnection(relay.Url, server.AppToken));
        var project = store.CreateProject("Website");
        var todo = store.Lanes(project.Id).First(lane => lane.Status == TaskStatus.Todo);
        store.CreateTask(todo.Id, "Header", false);
        var model = Models.On(store);
        model.Destination = Destination.Project(project.Id);
        Assert.True(WaitFor(() => store.ConnectionState == ConnectionState.Connected));
        model.PollOutsideChanges();
        Assert.True(model.WaitForStore());
        var header = model.Tasks.Single();

        // The network drops; the server keeps running, so its revision stays the same throughout.
        relay.Cut();
        model.Save(header with { Title = "Lost in the outage" });
        Assert.True(model.WaitForStore());
        Assert.NotNull(model.ErrorMessage);
        Assert.Equal("Lost in the outage", model.Tasks.Single().Title);
        Assert.True(WaitFor(() =>
        {
            model.PollOutsideChanges();
            return model.ConnectionState == ConnectionState.Unreachable;
        }));

        relay.Resume();
        Assert.True(WaitFor(() =>
        {
            model.PollOutsideChanges();
            return model.ConnectionState == ConnectionState.Connected;
        }, 20));
        Assert.True(model.WaitForStore());
        Assert.Equal("Header", model.Tasks.Single().Title);
    }

    [Fact]
    public void SearchAnswersEvenWhenTheServerCant()
    {
        using var server = new TempServer();
        using var relay = new TcpRelay(new Uri(server.Url));
        using var store = ProjectStore.Connect(new ServerConnection(relay.Url, server.AppToken), listen: false);
        store.CreateProject("Website");
        var model = Models.On(store);
        relay.Cut();
        SearchResults? found = null;
        model.Search("website", results => found = results);
        Assert.True(model.WaitForStore());
        Assert.NotNull(found);
        Assert.Empty(found.Projects);
        Assert.Null(model.ErrorMessage);
    }

    [Fact]
    public void LabelChangesShowAtOnce()
    {
        var (server, store, model, todo, _) = BoardOnServer();
        using (server)
        using (store)
        {
            var project = model.Projects.Single(item => item.Id == todo.ProjectId);
            // No waiting between: Project Settings renders its list right after each call.
            model.CreateLabel("Bug", "red", project);
            var bug = Assert.Single(model.LabelsFor(project.Id), label => label.Name == "Bug");
            Assert.Contains(model.Labels, label => label.Id == bug.Id);
            model.UpdateLabel(bug with { Name = "Defect" });
            Assert.Equal("Defect", model.LabelsFor(project.Id).Single(label => label.Id == bug.Id).Name);
            model.DeleteLabel(bug with { Name = "Defect" });
            Assert.DoesNotContain(model.LabelsFor(project.Id), label => label.Id == bug.Id);

            // From Home, where the project's labels come from the cache, too.
            model.Destination = Destination.Home;
            model.CreateLabel("Design", "blue", project);
            Assert.Contains(model.LabelsFor(project.Id), label => label.Name == "Design");

            Assert.True(model.WaitForStore());
            Assert.Equal(new[] { "Design" }, store.Labels(project.Id).Select(label => label.Name));
            Assert.Equal(new[] { "Design" }, model.LabelsFor(project.Id).Select(label => label.Name));
        }
    }

    [Fact]
    public void NextUpComesFromTheServerAndCustomizeSavesItForEveryDevice()
    {
        var (server, store, model, todo, _) = BoardOnServer();
        using (server)
        using (store)
        {
            model.Destination = Destination.NextUp;
            Assert.True(model.WaitForStore());
            Assert.False(model.Destination.IsHome);
            var lane = Assert.Single(model.NextUpLanes());
            Assert.Equal(todo.Id, lane.Lane.Id);
            Assert.Equal(new[] { "Header", "Footer" }, lane.Tasks.Select(task => task.Title));

            // An edit shows on Next Up before the server's next answer.
            var header = lane.Tasks[0];
            model.Save(header with { Title = "Header bar" });
            Assert.Equal("Header bar", model.NextUpLanes().Single().Tasks[0].Title);
            Assert.True(model.WaitForStore());

            Assert.True(model.SaveNextUpSettings(new NextUpSettings { PerLane = 1 }));
            Assert.True(model.WaitForStore());
            Assert.Equal(1u, store.NextUpSettings().PerLane);
            var shown = model.NextUpLanes().Single();
            Assert.Single(shown.Tasks);
            Assert.Equal(2u, shown.Total);

            Assert.False(model.SaveNextUpSettings(new NextUpSettings { Statuses = new() }));
            Assert.NotNull(model.ErrorMessage);
        }
    }

    [Fact]
    public void AssigningShowsAtOnceAndSavingKeepsTheAssignee()
    {
        var (server, store, model, _, _) = BoardOnServer();
        using (server)
        using (store)
        {
            var dana = model.CreateAssignee("Dana", AssigneeKind.Person);
            var claude = model.CreateAssignee("Claude", AssigneeKind.Agent);
            Assert.NotNull(dana);
            Assert.NotNull(claude);
            Assert.Equal(new[] { "Dana", "Claude" }, model.Assignees.Select(item => item.Name));
            Assert.Equal("D", dana!.Initials);

            var header = model.Tasks.Single(task => task.Title == "Header");
            model.SetAssignee(header, dana.Id);
            Assert.Equal(dana.Id, model.Tasks.Single(task => task.Id == header.Id).AssigneeId);
            Assert.Equal("Dana", model.AssigneeOf(model.Tasks.Single(task => task.Id == header.Id))?.Name);

            // Saving other fields sends the whole item; the assignee stays.
            model.Save(model.Tasks.Single(task => task.Id == header.Id) with { Priority = Priority.High });
            Assert.True(model.WaitForStore());
            var saved = store.Tasks(header.ProjectId).Single(task => task.Id == header.Id);
            Assert.Equal(dana.Id, saved.AssigneeId);
            Assert.Equal(Priority.High, saved.Priority);
            Assert.Contains(store.TaskHistory(header.Id), change => change.Field == "assignee" && change.NewValue == "Dana");

            model.AssigneeFilter = new HashSet<string> { AppModel.Unassigned };
            Assert.DoesNotContain(model.Tasks.Where(model.MatchesFilters), task => task.Id == header.Id);
            model.AssigneeFilter = new HashSet<string> { dana.Id };
            Assert.Single(model.Tasks, model.MatchesFilters);
            model.ClearFilters();

            model.MoveAssignee(claude!, -1);
            Assert.Equal(new[] { "Claude", "Dana" }, model.Assignees.Select(item => item.Name));
            model.UpdateAssignee(dana with { Archived = true });
            Assert.Equal(new[] { "Claude" }, model.Assignees.Select(item => item.Name));
            Assert.Equal("Dana", model.AssigneeOf(model.Tasks.Single(task => task.Id == header.Id))?.Name);

            model.DeleteAssignee(dana);
            Assert.Null(model.Tasks.Single(task => task.Id == header.Id).AssigneeId);
            Assert.True(model.WaitForStore());
            Assert.Null(store.Tasks(header.ProjectId).Single(task => task.Id == header.Id).AssigneeId);
            Assert.Equal(new[] { "Claude" }, store.Assignees(true).Select(item => item.Name));
        }
    }

    [Fact]
    public void BatchesKeepEachCallsOwnError()
    {
        using var server = new TempServer();
        using var store = server.Connect(listen: false);
        store.CreateProject("Website");
        var batch = store.Batch();
        var projects = batch.Projects(false);
        var nonsense = batch.Add<string>("drop_everything", null);
        batch.Run();
        Assert.Single(projects.Value);
        Assert.Equal(CoreErrorKind.BadCall, Assert.Throws<CoreException>(() => nonsense.Value).Kind);
    }

    [Fact]
    public void TokensAreChecked()
    {
        using var server = new TempServer();
        var wrong = Assert.Throws<CoreException>(() => ServerSetup.Check(server.Connection("obt_wrong")));
        Assert.Equal(CoreErrorKind.Refused, wrong.Kind);
        var agent = Assert.Throws<CoreException>(() => ServerSetup.Check(server.Connection(server.AgentToken)));
        Assert.Equal(CoreErrorKind.Refused, agent.Kind);
        Assert.Contains("agents", agent.Message);
        Assert.Equal("Test PC", ServerSetup.Check(server.Connection()).TokenName);
    }

    [Fact]
    public void TheModelRefusesAFileOnThisPC()
    {
        var folder = Path.Combine(Path.GetTempPath(), "openboard-local-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            using var local = ProjectStore.Open(Path.Combine(folder, "OpenBoard.sqlite"));
            Assert.Throws<ArgumentException>(() => new AppModel(local, AppSettings.InMemory()));
        }
        finally
        {
            Directory.Delete(folder, recursive: true);
        }
    }

    [Fact]
    public void AnUnreachableServerSaysSo()
    {
        using var store = ProjectStore.Connect(new ServerConnection($"127.0.0.1:{TempServer.FreePort()}", "obt_x"), listen: false);
        var error = Assert.Throws<CoreException>(() => store.Projects(false));
        Assert.Equal(CoreErrorKind.Connection, error.Kind);
        Assert.Contains("Pangolin", error.Message);
        Assert.Equal(ConnectionState.Unreachable, store.ConnectionState);
    }

    [Fact]
    public void ServerAddressesAreTidied()
    {
        Assert.Equal("http://openboard.internal:8410/", new ServerConnection(" openboard.internal:8410 ", "t").BaseUri?.ToString());
        Assert.Equal("https://board.example.com/", new ServerConnection("https://board.example.com", "t").BaseUri?.ToString());
        Assert.Null(new ServerConnection("", "t").BaseUri);
        Assert.Null(new ServerConnection("ftp://x", "t").BaseUri);
        Assert.Throws<CoreException>(() => ProjectStore.Connect(new ServerConnection("openboard:8410", " "), listen: false));
    }

    [Fact]
    public void EventLinesCarryTheRevision()
    {
        Assert.Equal(7, RemoteTransport.ReadRevision("data: {\"revision\":7}"));
        Assert.Null(RemoteTransport.ReadRevision("event: changed"));
        Assert.Null(RemoteTransport.ReadRevision("data: not json"));
    }
}
