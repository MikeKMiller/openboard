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

    /// <summary>Opens the data, on this PC or on the OpenBoard server, and shows the window. When the
    /// server can't be used, says why and offers to try again or to use this PC's data.</summary>
    private void Start()
    {
        var launch = Program.Launch;
        var settings = launch.LoadSettings();
        Accent.Apply(Resources, settings);
        var server = launch.Server(settings);
        ProjectStore store;
        try
        {
            if (server is not null)
            {
                store = ProjectStore.Connect(server);
                try
                {
                    var info = store.ServerInfo();
                    Program.Log($"server {store.Location} as {info.TokenName}");
                }
                catch
                {
                    store.Dispose();
                    throw;
                }
            }
            else
            {
                if (!launch.IsTest) ProjectStore.AdoptPreviousData(launch.StorePath);
                store = ProjectStore.Open(launch.StorePath);
            }
            if (launch.Seed) SeedData.FillIfEmpty(store);
        }
        catch (Exception error) when (error is CoreException or DllNotFoundException or InvalidOperationException)
        {
            Program.Log($"store failed: {error}");
            var failed = new Window { Title = "OpenBoard" };
            if (server is null)
            {
                failed.Content = Ui.Unavailable("\uE783", "Your data could not be opened.", $"{error.Message}\n\n{launch.StorePath}");
            }
            else
            {
                var retry = Ui.Button("Try Again", () => { failed.Close(); Start(); }, accent: true).Id("server-retry");
                var local = Ui.Button("Use This PC\u2019s Data", () =>
                {
                    settings.Set(SettingKey.DataLocation, DataLocation.ThisPC);
                    failed.Close();
                    Start();
                }).Id("server-use-local");
                failed.Content = Ui.Unavailable("\uE774", "Can\u2019t use the OpenBoard server", error.Message, retry, local);
            }
            failed.Activate();
            return;
        }
        var model = new AppModel(store, launch.StorePath, settings);
        window = new MainWindow(model, launch);
        window.Activate();
        Program.Log("window shown");
    }
}
