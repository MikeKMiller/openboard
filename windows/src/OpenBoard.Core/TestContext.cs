using System.Collections.Concurrent;

namespace OpenBoard.Core;

/// <summary>For tests: keeps results handed back from the store thread until the test's own thread runs
/// them (<see cref="AppModel.WaitForStore"/>), one at a time, as the window's thread does in the app.
/// Test frameworks' own contexts run them on pool threads, at the same time as the test's actions.</summary>
internal sealed class QueuedContext : SynchronizationContext
{
    private readonly ConcurrentQueue<(SendOrPostCallback Callback, object? State)> pending = new();

    public override void Post(SendOrPostCallback callback, object? state) => pending.Enqueue((callback, state));

    public override void Send(SendOrPostCallback callback, object? state) => callback(state);

    /// <summary>Runs what was handed back so far; true when there was anything.</summary>
    public bool RunPending()
    {
        var ran = false;
        while (pending.TryDequeue(out var item))
        {
            item.Callback(item.State);
            ran = true;
        }
        return ran;
    }
}
