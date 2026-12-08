namespace OpenBoard.Core;

/// <summary>Moving to an OpenBoard server: checking an address and token, and copying this PC's data up.</summary>
public static class ServerSetup
{
    /// <summary>Connects once, without following events, to check the address and token. Throws a
    /// <see cref="CoreException"/> that says what's wrong.</summary>
    public static ServerInfo Check(ServerConnection connection)
    {
        using var store = ProjectStore.Connect(connection, listen: false);
        return store.ServerInfo();
    }

    /// <summary>Copies everything in <paramref name="from"/> into <paramref name="to"/>: the export file
    /// format, imported whole. <see cref="ImportMode.Replace"/> first empties <paramref name="to"/>.</summary>
    public static ImportSummary CopyData(ProjectStore from, ProjectStore to, ImportMode mode) =>
        to.ImportJson(from.ExportJson(), mode);
}
