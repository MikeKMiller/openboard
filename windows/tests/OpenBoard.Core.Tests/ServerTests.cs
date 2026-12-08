using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using OpenBoard.Core;
using Xunit;

namespace OpenBoard.Core.Tests;

/// <summary>A real <c>openboard-server</c> on a free local port with its own data folder, for one test.
/// Build it first (<c>cd server &amp;&amp; cargo build --release</c>) or set <c>OPENBOARD_SERVER_BIN</c>;
/// without it the server tests are skipped.</summary>
public sealed class TempServer : IDisposable
{
    public string Folder { get; } = Path.Combine(Path.GetTempPath(), "openboard-server-tests-" + Guid.NewGuid().ToString("N"));
    public string Url { get; }
    public string AppToken { get; }
    public string AgentToken { get; }
    private readonly Process process;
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
        binary = Binary() ?? throw new SkipException("openboard-server isn't built; run cargo build --release in server/.");
        Directory.CreateDirectory(Folder);
        AppToken = Admin("token", "create", "Test PC");
        AgentToken = Admin("token", "create", "Claude", "--scope", "agent");
        var port = FreePort();
        Url = $"http://127.0.0.1:{port}";
        process = Process.Start(new ProcessStartInfo(binary)
        {
            ArgumentList = { "--data", Folder, "--api", $"127.0.0.1:{port}", "--mcp", "off", "--backups", "0", "serve" },
            RedirectStandardError = true,
            UseShellExecute = false,
        })!;
        process.ErrorDataReceived += (_, _) => { };
        process.BeginErrorReadLine();
        using var http = new HttpClient();
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (true)
        {
            try
            {
                if (http.GetAsync($"{Url}/health").Result.IsSuccessStatusCode) break;
            }
            catch (AggregateException) { }
            if (DateTime.UtcNow > deadline) throw new InvalidOperationException("openboard-server didn't start.");
            Thread.Sleep(50);
        }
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
        try
        {
            process.Kill();
            process.WaitForExit(5000);
        }
        catch (InvalidOperationException) { }
        process.Dispose();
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

    [SkippableFact]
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

    [SkippableFact]
    public void TheModelLoadsAPageThroughTheServer()
    {
        using var server = new TempServer();
        using var store = server.Connect();
        SeedData.FillIfEmpty(store);
        var model = new AppModel(store, Path.Combine(server.Folder, "unused.sqlite"), AppSettings.InMemory());
        Assert.NotEmpty(model.Projects);
        Assert.NotEmpty(model.Tasks);
        var project = model.Projects[0];
        model.Destination = Destination.Project(project.Id);
        Assert.NotEmpty(model.Lanes);
        Assert.All(model.Tasks, task => Assert.Equal(project.Id, task.ProjectId));
    }

    [SkippableFact]
    public void ChangesFromAnotherDeviceReachTheModel()
    {
        using var server = new TempServer();
        using var mine = server.Connect();
        using var other = server.Connect(listen: false);
        mine.CreateProject("Website");
        var model = new AppModel(mine, Path.Combine(server.Folder, "unused.sqlite"), AppSettings.InMemory());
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
        var model = new AppModel(store, Path.Combine(server.Folder, "unused.sqlite"), AppSettings.InMemory());
        model.Destination = Destination.Project(project.Id);
        Assert.True(model.WaitForStore());
        return (server, store, model, todo, lanes.First(lane => lane.Status == TaskStatus.Done));
    }

    [SkippableFact]
    public void EditsShowBeforeTheServerAnswersAndThenReachIt()
    {
        var (server, store, model, todo, done) = BoardOnServer();
        using (server)
        using (store)
        {
            Assert.True(model.IsRemote);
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

    [SkippableFact]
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

    [SkippableFact]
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

    [SkippableFact]
    public void PagesOpenFromWhatTheLastRefreshLoaded()
    {
        using var server = new TempServer();
        using var store = server.Connect(listen: false);
        var first = store.CreateProject("Website");
        var second = store.CreateProject("Groceries");
        store.CreateTask(store.Lanes(second.Id).First(lane => lane.Status == TaskStatus.Todo).Id, "Milk", false);
        var model = new AppModel(store, Path.Combine(server.Folder, "unused.sqlite"), AppSettings.InMemory());
        model.Destination = Destination.Project(first.Id);
        Assert.True(model.WaitForStore());

        // No waiting: the other project's lanes and work items are already here.
        model.Destination = Destination.Project(second.Id);
        Assert.Equal("Milk", model.Tasks.Single().Title);
        Assert.NotEmpty(model.Lanes);
        Assert.NotEmpty(model.LanesFor(first.Id));
        Assert.True(model.WaitForStore());
    }

    [SkippableFact]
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

    [SkippableFact]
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

    [SkippableFact]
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

    [SkippableFact]
    public void CopiesThisPCsDataToTheServer()
    {
        using var server = new TempServer();
        using var local = new TempStore(seeded: true);
        using var remote = server.Connect(listen: false);
        var summary = ServerSetup.CopyData(local.Store, remote, ImportMode.Replace);
        Assert.Equal(local.Store.Projects(false).Count, (int)summary.Projects);
        Assert.Equal(local.Store.Projects(false).Select(project => project.Key), remote.Projects(false).Select(project => project.Key));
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
