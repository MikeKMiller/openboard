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

    public AppModel Model(AppSettings? settings = null) => new(Store, settings ?? AppSettings.InMemory());

    public void Dispose()
    {
        Store.Dispose();
        Server.Dispose();
    }
}
