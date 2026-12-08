using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;

namespace OpenBoard.Core;

/// <summary>Where a <see cref="ProjectStore"/> sends its calls: the Rust library in this process, or an
/// OpenBoard server. Both take a method name and JSON arguments and answer the same JSON
/// (<c>{"ok": …}</c> or <c>{"error": {kind, message}}</c>), so the typed methods don't care which.</summary>
internal interface IStoreTransport : IDisposable
{
    string Call(string method, string? arguments);

    /// <summary>Several calls in order, in one round trip where the transport can.</summary>
    IReadOnlyList<string> CallMany(IReadOnlyList<(string Method, string? Arguments)> calls);
}

internal sealed class LocalTransport : IStoreTransport
{
    private readonly Native.StoreHandle handle;

    public LocalTransport(string path) => handle = Native.Open(path);

    public string Call(string method, string? arguments) => Native.Call(handle, method, arguments);

    public IReadOnlyList<string> CallMany(IReadOnlyList<(string Method, string? Arguments)> calls) =>
        calls.Select(call => Call(call.Method, call.Arguments)).ToList();

    public void Dispose() => handle.Dispose();
}

/// <summary>How to reach an OpenBoard server: its address inside Pangolin and this device's token.</summary>
public sealed record ServerConnection(string Url, string Token)
{
    /// <summary>The address with a scheme and a trailing slash, or null when it isn't one.</summary>
    public Uri? BaseUri
    {
        get
        {
            var text = Url.Trim();
            if (text.Length == 0) return null;
            if (!text.Contains("://", StringComparison.Ordinal)) text = "http://" + text;
            if (!text.EndsWith('/')) text += "/";
            return Uri.TryCreate(text, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https" ? uri : null;
        }
    }
}

/// <summary>What the server says about itself and the token in use.</summary>
public sealed record ServerInfo(string ServerVersion, int ApiVersion, string TokenName, string TokenScope);

public enum ConnectionState
{
    /// <summary>Data in a file on this PC.</summary>
    Local,
    Connecting,
    Connected,
    /// <summary>The server didn't answer: Pangolin is off, the server is down, or the address is wrong.</summary>
    Unreachable,
    /// <summary>The server refused the token.</summary>
    Refused,
}

/// <summary>Calls an OpenBoard server over HTTP (<c>server/README.md</c>), and keeps listening to its
/// change events so the app knows when to reload.</summary>
internal sealed class RemoteTransport : IStoreTransport
{
    /// <summary>The API version this app speaks; the server's <c>/api/v1/info</c> must match.</summary>
    public const int ApiVersion = 1;
    private const int MaxBatch = 50;
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan TransferTimeout = TimeSpan.FromMinutes(2);
    /// <summary>The server sends a keep-alive every 15 s; this long without one means the stream died.</summary>
    private static readonly TimeSpan SilenceLimit = TimeSpan.FromSeconds(45);

    private readonly HttpClient http;
    private readonly string token;
    private readonly CancellationTokenSource stopping = new();
    private long revision;
    private int state = (int)ConnectionState.Connecting;

    public RemoteTransport(ServerConnection connection, bool listen = true)
    {
        BaseUri = connection.BaseUri ?? throw new CoreException(CoreErrorKind.InvalidInput,
            $"'{connection.Url}' is not a server address. Use one like http://openboard.internal:8410.");
        token = connection.Token.Trim();
        if (token.Length == 0)
        {
            throw new CoreException(CoreErrorKind.InvalidInput, "A token is needed. Make one on the server with: openboard-server token create \"This PC\"");
        }
        http = new HttpClient(new SocketsHttpHandler { ConnectTimeout = TimeSpan.FromSeconds(8) })
        {
            BaseAddress = BaseUri,
            // Each call sets its own limit; the event stream stays open.
            Timeout = Timeout.InfiniteTimeSpan,
        };
        http.DefaultRequestHeaders.UserAgent.ParseAdd($"OpenBoard-Windows/{typeof(RemoteTransport).Assembly.GetName().Version?.ToString(3) ?? "0"}");
        if (listen) _ = Task.Run(ListenAsync);
    }

    public Uri BaseUri { get; }

    /// <summary>Goes up after every change on the server, as its event stream reports.</summary>
    public long Revision => Interlocked.Read(ref revision);

    public ConnectionState State => (ConnectionState)Volatile.Read(ref state);

    private void SetState(ConnectionState value) => Volatile.Write(ref state, (int)value);

    public string Call(string method, string? arguments)
    {
        var timeout = method is "import_json" or "export_json" or "export_project_json" ? TransferTimeout : CallTimeout;
        return Post($"api/v1/call/{Uri.EscapeDataString(method)}", arguments ?? "", timeout);
    }

    public IReadOnlyList<string> CallMany(IReadOnlyList<(string Method, string? Arguments)> calls)
    {
        var answers = new List<string>(calls.Count);
        foreach (var chunk in calls.Chunk(MaxBatch))
        {
            var body = new JsonObject
            {
                ["calls"] = new JsonArray(chunk.Select(call => (JsonNode)new JsonObject
                {
                    ["method"] = call.Method,
                    ["args"] = call.Arguments is null ? null : JsonNode.Parse(call.Arguments),
                }).ToArray()),
            };
            var answer = JsonNode.Parse(Post("api/v1/batch", body.ToJsonString(), CallTimeout));
            var results = answer?["results"] as JsonArray;
            if (results is null || results.Count != chunk.Length)
            {
                throw new CoreException(CoreErrorKind.Connection, "The server's answer to a batch didn't match the calls.");
            }
            answers.AddRange(results.Select(result => result?.ToJsonString() ?? "null"));
        }
        return answers;
    }

    public ServerInfo Info()
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "api/v1/info");
        var answer = JsonNode.Parse(Send(request, CallTimeout)) ?? new JsonObject();
        return new ServerInfo(
            (string?)answer["server"] ?? "",
            (int?)answer["api"] ?? 0,
            (string?)answer["token"]?["name"] ?? "",
            (string?)answer["token"]?["scope"] ?? "");
    }

    private string Post(string path, string body, TimeSpan timeout)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        return Send(request, timeout);
    }

    private string Send(HttpRequestMessage request, TimeSpan timeout)
    {
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token);
        limit.CancelAfter(timeout);
        HttpResponseMessage response;
        try
        {
            response = http.Send(request, limit.Token);
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException or IOException)
        {
            SetState(ConnectionState.Unreachable);
            var why = error is OperationCanceledException ? "it didn't answer in time" : error.Message;
            throw new CoreException(CoreErrorKind.Connection, $"Can't reach the OpenBoard server at {BaseUri}: {why}. Check that Pangolin is connected.");
        }
        using (response)
        {
            string text;
            try
            {
                using var reader = new StreamReader(response.Content.ReadAsStream(limit.Token), Encoding.UTF8);
                text = reader.ReadToEnd();
            }
            catch (Exception error) when (error is IOException or OperationCanceledException or HttpRequestException)
            {
                SetState(ConnectionState.Unreachable);
                throw new CoreException(CoreErrorKind.Connection, $"The connection to the OpenBoard server broke: {error.Message}");
            }
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            {
                SetState(ConnectionState.Refused);
                throw new CoreException(CoreErrorKind.Refused, ServerMessage(text) ?? "The OpenBoard server refused this PC's token.");
            }
            if (!response.IsSuccessStatusCode)
            {
                throw new CoreException(CoreErrorKind.Connection,
                    ServerMessage(text) ?? $"The OpenBoard server answered {(int)response.StatusCode} {response.ReasonPhrase}.");
            }
            if (State != ConnectionState.Connected && Revision > 0) SetState(ConnectionState.Connected);
            return text;
        }
    }

    private static string? ServerMessage(string text)
    {
        try { return (string?)JsonNode.Parse(text)?["error"]?["message"]; }
        catch (System.Text.Json.JsonException) { return null; }
    }

    /// <summary>Reads the server's change events for as long as the store is open, reconnecting with a
    /// growing pause when the stream drops.</summary>
    private async Task ListenAsync()
    {
        var pause = TimeSpan.FromSeconds(1);
        while (!stopping.IsCancellationRequested)
        {
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, "api/v1/events");
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
                using var connect = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token);
                connect.CancelAfter(CallTimeout);
                using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, connect.Token);
                if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
                {
                    SetState(ConnectionState.Refused);
                    pause = TimeSpan.FromSeconds(30);
                }
                else if (response.IsSuccessStatusCode)
                {
                    using var stream = await response.Content.ReadAsStreamAsync(stopping.Token);
                    using var reader = new StreamReader(stream, Encoding.UTF8);
                    while (true)
                    {
                        using var silence = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token);
                        silence.CancelAfter(SilenceLimit);
                        var line = await reader.ReadLineAsync(silence.Token);
                        if (line is null) break;
                        if (ReadRevision(line) is { } value)
                        {
                            Interlocked.Exchange(ref revision, value);
                            SetState(ConnectionState.Connected);
                            pause = TimeSpan.FromSeconds(1);
                        }
                    }
                    SetState(ConnectionState.Unreachable);
                }
                else
                {
                    SetState(ConnectionState.Unreachable);
                }
            }
            catch (Exception) when (stopping.IsCancellationRequested)
            {
                return;
            }
            catch (Exception error) when (error is HttpRequestException or OperationCanceledException or IOException)
            {
                SetState(ConnectionState.Unreachable);
            }
            try { await Task.Delay(pause, stopping.Token); }
            catch (OperationCanceledException) { return; }
            pause = TimeSpan.FromSeconds(Math.Min(pause.TotalSeconds * 2, 10));
        }
    }

    /// <summary>The revision in an event line: <c>data: {"revision": 7}</c>.</summary>
    internal static long? ReadRevision(string line)
    {
        if (!line.StartsWith("data:", StringComparison.Ordinal)) return null;
        try { return (long?)JsonNode.Parse(line[5..])?["revision"]; }
        catch (System.Text.Json.JsonException) { return null; }
    }

    public void Dispose()
    {
        // The listener may still be finishing; it checks this token, so the source stays undisposed.
        stopping.Cancel();
        http.Dispose();
    }
}
