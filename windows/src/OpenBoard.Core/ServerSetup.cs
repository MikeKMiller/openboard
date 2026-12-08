namespace OpenBoard.Core;

/// <summary>Setting up the connection to the OpenBoard server.</summary>
public static class ServerSetup
{
    /// <summary>Connects once, without following events, to check the address and token. Throws a
    /// <see cref="CoreException"/> that says what's wrong.</summary>
    public static ServerInfo Check(ServerConnection connection)
    {
        using var store = ProjectStore.Connect(connection, listen: false);
        return store.ServerInfo();
    }
}
