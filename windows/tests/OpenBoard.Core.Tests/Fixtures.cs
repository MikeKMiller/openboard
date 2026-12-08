using OpenBoard.Core;

namespace OpenBoard.Core.Tests;

/// <summary>A store for one test: a fresh <c>openboard-server</c> (<see cref="TempServer"/>) with its own
/// data folder, since the Windows app keeps no data of its own.</summary>
public sealed class TempStore : IDisposable
{
    public TempServer Server { get; } = new();
    public ProjectStore Store { get; }

    public TempStore(bool seeded = false)
    {
        Store = Server.Connect();
        if (seeded) SeedData.FillIfEmpty(Store);
    }

    public AppModel Model(AppSettings? settings = null) => Models.On(Store, settings);

    public void Dispose()
    {
        Store.Dispose();
        Server.Dispose();
    }
}

public static class Models
{
    /// <summary>A model whose results come back only when the test waits (<see cref="AppModel.WaitForStore"/>),
    /// on the test's thread, the way the window's thread gets them in the app.</summary>
    public static AppModel On(ProjectStore store, AppSettings? settings = null) =>
        new(store, settings ?? AppSettings.InMemory(), new QueuedContext());
}
