using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Markup;
using Microsoft.UI.Xaml.XamlTypeInfo;
using OpenBoard.Core;

namespace OpenBoard.App;

public sealed class App : Application, IXamlMetadataProvider
{
    private readonly XamlControlsXamlMetaDataProvider provider = new();
    private MainWindow? window;

    public App()
    {
        UnhandledException += (_, e) =>
        {
            Program.Log($"unhandled: {e.Exception}");
            if (window is not null)
            {
                e.Handled = true;
                window.ShowError(e.Exception.Message);
            }
        };
    }

    public IXamlType GetXamlType(Type type) => provider.GetXamlType(type);
    public IXamlType GetXamlType(string fullName) => provider.GetXamlType(fullName);
    public XmlnsDefinition[] GetXmlnsDefinitions() => provider.GetXmlnsDefinitions();

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        Resources.MergedDictionaries.Add(new XamlControlsResources());
        Start();
    }

    /// <summary>Connects to the OpenBoard server and shows the window. Without a server yet, asks for one;
    /// when it can't be used, says why and offers to try again or to change it.</summary>
    private void Start()
    {
        var launch = Program.Launch;
        var settings = launch.LoadSettings();
        Accent.Apply(Resources, settings);
        if (launch.Server(settings) is not { } server)
        {
            ShowConnect(settings, null);
            return;
        }
        ProjectStore store;
        AppModel model;
        try
        {
            store = ProjectStore.Connect(server);
            try
            {
                var info = store.ServerInfo();
                Program.Log($"server {store.Location} as {info.TokenName}");
                if (launch.Seed) SeedData.FillIfEmpty(store);
                model = new AppModel(store, settings);
            }
            catch
            {
                store.Dispose();
                throw;
            }
        }
        catch (CoreException error)
        {
            Program.Log($"server failed: {error}");
            var failed = new Window { Title = "OpenBoard" };
            var retry = Ui.Button("Try Again", () => { Start(); failed.Close(); }, accent: true).Id("server-retry");
            var change = Ui.Button("Change Server\u2026", () => { ShowConnect(settings, error.Message); failed.Close(); }).Id("server-change");
            failed.Content = Ui.Unavailable("\uE774", "Can\u2019t use the OpenBoard server", error.Message, retry, change);
            failed.Activate();
            return;
        }
        window = new MainWindow(model, launch);
        window.Activate();
        Program.Log("window shown");
    }

    /// <summary>Asks for the server's address and this PC's token, checks them, and starts.</summary>
    private void ShowConnect(AppSettings settings, string? problem)
    {
        var connect = new Window { Title = "Connect to OpenBoard" };
        var address = new TextBox
        {
            Header = "Server address",
            Text = settings.String(SettingKey.ServerUrl),
            PlaceholderText = "http://openboard.internal:8410",
        }.Id("connect-address");
        var saved = ServerCredentials.Has;
        var token = new PasswordBox
        {
            Header = "Token for this PC",
            PlaceholderText = saved ? "Saved; type a new one to replace it" : "obt_\u2026",
        }.Id("connect-token");
        var status = Ui.Text(problem ?? "", 13, null, Ui.TextSecondary, wrap: true).Id("connect-status");
        Button? go = null;
        go = Ui.Button("Connect", () =>
        {
            settings.Set(SettingKey.ServerUrl, address.Text.Trim());
            if (token.Password.Trim() is { Length: > 0 } secret) ServerCredentials.Write(secret);
            if (ServerCredentials.Read() is not { Length: > 0 } stored)
            {
                status.Text = "Enter this PC\u2019s token.";
                return;
            }
            var connection = new ServerConnection(address.Text, stored);
            go!.IsEnabled = false;
            status.Text = "Connecting\u2026";
            var queue = connect.DispatcherQueue;
            Task.Run(() =>
            {
                string? failure = null;
                try { ServerSetup.Check(connection); }
                catch (CoreException error) { failure = error.Message; }
                queue.TryEnqueue(() =>
                {
                    go.IsEnabled = true;
                    if (failure is not null)
                    {
                        status.Text = failure;
                        return;
                    }
                    // The next window opens before this one closes, or the app would quit with its last window.
                    Start();
                    connect.Close();
                });
            });
        }, accent: true).Id("connect-go");
        var form = Ui.Column(16,
            Ui.Title("Connect to your OpenBoard server"),
            Ui.Text("Your projects live on your OpenBoard server and are shared with your other devices and agents. " +
                "Connect Pangolin first, then enter the server\u2019s address and a token made for this PC " +
                "(openboard-server token create \"Desk PC\").", 13, null, Ui.TextSecondary, wrap: true),
            address, token, status, go);
        form.MaxWidth = 440;
        form.Margin = new Thickness(32);
        form.VerticalAlignment = VerticalAlignment.Center;
        form.HorizontalAlignment = HorizontalAlignment.Center;
        connect.Content = new Grid { Children = { form } };
        connect.AppWindow.Resize(new Windows.Graphics.SizeInt32(640, 520));
        connect.Activate();
    }

}
