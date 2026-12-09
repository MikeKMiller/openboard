using OpenBoard.Core;
using Velopack;
using Velopack.Sources;

namespace OpenBoard.App;

/// <summary>Updates through Velopack from this repository's GitHub releases. Only an installed copy updates
/// (from Setup.exe, into %LocalAppData%\OpenBoard); a copy run from a zip or a build folder, or a test run,
/// doesn't. The app checks at start and every six hours, downloads in the background, and offers to
/// restart; a downloaded update also applies when the app quits.</summary>
public sealed class Updates
{
    public const string Repository = "https://github.com/MikeKMiller/openboard";
    private static readonly TimeSpan Every = TimeSpan.FromHours(6);

    private readonly UpdateManager? manager;
    private readonly MainWindow shell;
    private readonly Microsoft.UI.Xaml.DispatcherTimer timer = new() { Interval = Every };
    private bool checking;

    public Updates(MainWindow shell)
    {
        this.shell = shell;
        if (shell.Launch.IsTest) return;
        try
        {
            var candidate = new UpdateManager(new GithubSource(Repository, null, false));
            if (candidate.IsInstalled) manager = candidate;
        }
        catch (Exception error)
        {
            Program.Log($"updates unavailable: {error.Message}");
        }
    }

    /// <summary>This copy was installed with Setup.exe, so it can update itself.</summary>
    public bool CanUpdate => manager is not null;

    /// <summary>The version that's ready to install on restart, if one has been downloaded.</summary>
    public UpdateInfo? Ready { get; private set; }

    /// <summary>What the last check found, for Settings.</summary>
    public string Status { get; private set; } = "";

    public event Action? Changed;

    public void Start()
    {
        if (manager is null) return;
        timer.Tick += (_, _) => _ = Check(automatic: true);
        timer.Start();
        _ = Check(automatic: true);
    }

    public async Task Check(bool automatic = false)
    {
        if (manager is null)
        {
            Status = "Updates come with the installed app: run the Setup.exe from the latest release.";
            Changed?.Invoke();
            return;
        }
        if (checking || Ready is not null) return;
        if (automatic && !shell.Settings.Bool(SettingKey.AutomaticUpdates)) return;
        checking = true;
        Status = "Checking for updates…";
        Changed?.Invoke();
        try
        {
            var update = await manager.CheckForUpdatesAsync();
            if (update is null)
            {
                Status = $"OpenBoard {Version} is up to date.";
            }
            else
            {
                Status = $"Downloading OpenBoard {update.TargetFullRelease.Version}…";
                Changed?.Invoke();
                await manager.DownloadUpdatesAsync(update);
                Ready = update;
                Status = $"OpenBoard {update.TargetFullRelease.Version} is ready. Restart to finish updating.";
            }
        }
        catch (Exception error)
        {
            // Offline or GitHub unreachable: try again at the next check.
            Program.Log($"update check failed: {error.Message}");
            Status = automatic ? Status : $"Couldn’t check for updates: {error.Message}";
        }
        finally
        {
            checking = false;
            Changed?.Invoke();
        }
    }

    /// <summary>Installs the downloaded update and starts the new version, after the edits still on their way
    /// reach the server.</summary>
    public void RestartNow(AppModel model)
    {
        if (manager is null || Ready is null) return;
        model.FinishWrites();
        manager.ApplyUpdatesAndRestart(Ready);
    }

    /// <summary>When the app quits with an update downloaded, installs it once the app has exited.</summary>
    public void ApplyOnExit()
    {
        timer.Stop();
        if (manager is null || Ready is null) return;
        try { manager.WaitExitThenApplyUpdates(Ready, silent: true, restart: false); }
        catch (Exception error) { Program.Log($"update on exit failed: {error.Message}"); }
    }

    public string Version => manager?.CurrentVersion?.ToString()
        ?? typeof(Updates).Assembly.GetName().Version?.ToString(3) ?? "";
}
