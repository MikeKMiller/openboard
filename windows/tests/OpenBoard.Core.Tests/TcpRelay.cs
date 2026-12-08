using System.Net;
using System.Net.Sockets;

namespace OpenBoard.Core.Tests;

/// <summary>Passes connections from a local port to a server, and can cut them all and refuse new ones,
/// like a VPN dropping while the server keeps running.</summary>
public sealed class TcpRelay : IDisposable
{
    private readonly IPEndPoint target;
    private readonly int port;
    private readonly object gate = new();
    private readonly List<TcpClient> open = new();
    private TcpListener? listener;

    public TcpRelay(Uri server)
    {
        target = new IPEndPoint(IPAddress.Loopback, server.Port);
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        Resume();
    }

    public string Url => $"http://127.0.0.1:{port}";

    /// <summary>Cuts every connection and stops accepting new ones.</summary>
    public void Cut()
    {
        lock (gate)
        {
            listener?.Stop();
            listener = null;
            foreach (var client in open) client.Dispose();
            open.Clear();
        }
    }

    public void Resume()
    {
        var started = new TcpListener(IPAddress.Loopback, port);
        started.Start();
        lock (gate) listener = started;
        _ = Task.Run(() => Accept(started));
    }

    private async Task Accept(TcpListener from)
    {
        while (true)
        {
            TcpClient inbound;
            try { inbound = await from.AcceptTcpClientAsync(); }
            catch (Exception error) when (error is SocketException or ObjectDisposedException or InvalidOperationException) { return; }
            var outbound = new TcpClient();
            try { await outbound.ConnectAsync(target); }
            catch (SocketException)
            {
                inbound.Dispose();
                outbound.Dispose();
                continue;
            }
            lock (gate)
            {
                if (listener != from)
                {
                    inbound.Dispose();
                    outbound.Dispose();
                    return;
                }
                open.Add(inbound);
                open.Add(outbound);
            }
            _ = Pipe(inbound, outbound);
            _ = Pipe(outbound, inbound);
        }
    }

    private static async Task Pipe(TcpClient from, TcpClient to)
    {
        try { await from.GetStream().CopyToAsync(to.GetStream()); }
        catch (Exception error) when (error is IOException or ObjectDisposedException or InvalidOperationException) { }
        from.Dispose();
        to.Dispose();
    }

    public void Dispose() => Cut();
}
