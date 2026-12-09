using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using OpenBoard.Core;

namespace OpenBoard.App;

public static class Program
{
    public static Launch Launch { get; private set; } = null!;

    [STAThread]
    public static int Main(string[] args)
    {
        // First, before anything else: Velopack's install, update, and uninstall hooks run the app with
        // arguments of their own and exit here.
        Velopack.VelopackApp.Build().Run();
        Launch = Launch.FromEnvironment();
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Log($"fatal: {e.ExceptionObject}");
        Log("starting");
        try
        {
            WinRT.ComWrappersSupport.InitializeComWrappers();
            Application.Start(start =>
            {
                SynchronizationContext.SetSynchronizationContext(new DispatcherQueueSynchronizationContext(DispatcherQueue.GetForCurrentThread()));
                _ = new App();
            });
        }
        catch (Exception error)
        {
            Log($"fatal: {error}");
            throw;
        }
        return 0;
    }

    public static void Log(string line)
    {
        if (Launch is not { IsTest: true } launch) return;
        try
        {
            File.AppendAllText(Path.Combine(launch.Folder, "app.log"),
                $"{DateTime.Now:HH:mm:ss.fff} {line}{Environment.NewLine}");
        }
        catch (IOException)
        {
        }
    }
}

/// <summary>How the app was started. <see cref="Folder"/> holds its settings (and, in test runs, its log);
/// the projects themselves are only on the OpenBoard server.</summary>
public sealed record Launch(string Folder, bool IsTest, bool Seed, string? Assignments)
{
    public string SettingsPath => Path.Combine(Folder, "settings.json");

    /// <summary>A normal start uses %APPDATA%\OpenBoard. A test run sets <c>APP_STORE</c> to a path in the
    /// temp folder (its folder holds settings and the log) and names the server with
    /// <c>APP_SERVER_URL</c> and <c>APP_SERVER_TOKEN</c>.</summary>
    public static Launch FromEnvironment()
    {
        var testStore = Environment.GetEnvironmentVariable("APP_STORE");
        if (!string.IsNullOrEmpty(testStore))
        {
            var full = Path.GetFullPath(testStore);
            var temp = Path.GetFullPath(Path.GetTempPath());
            if (!full.StartsWith(temp, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException($"APP_STORE must be in the temp folder ({temp}); test runs never use real data.");
            }
            return new Launch(Path.GetDirectoryName(full)!, true,
                Environment.GetEnvironmentVariable("APP_SEED") == "1", Environment.GetEnvironmentVariable("APP_SET"));
        }
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "OpenBoard");
        Directory.CreateDirectory(folder);
        return new Launch(folder, false, false, null);
    }

    /// <summary>The OpenBoard server to use, or null until one is set up.</summary>
    public ServerConnection? Server(AppSettings settings)
    {
        if (IsTest)
        {
            var url = Environment.GetEnvironmentVariable("APP_SERVER_URL");
            var token = Environment.GetEnvironmentVariable("APP_SERVER_TOKEN");
            return string.IsNullOrEmpty(url) ? null : new ServerConnection(url, token ?? "");
        }
        var address = settings.String(SettingKey.ServerUrl);
        return address.Length > 0 && ServerCredentials.Read() is { Length: > 0 } secret ? new ServerConnection(address, secret) : null;
    }

    public AppSettings LoadSettings() => IsTest ? AppSettings.ForTest(SettingsPath, Assignments) : AppSettings.Load(SettingsPath);
}
