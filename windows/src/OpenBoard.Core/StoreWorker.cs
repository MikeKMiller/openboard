using System.Collections.Concurrent;

namespace OpenBoard.Core;

/// <summary>Runs the store's work for an OpenBoard server on one background thread, in the order it was
/// asked for, so the window never waits on the network and writes reach the server in order.</summary>
internal sealed class StoreWorker
{
    private readonly BlockingCollection<Action> queue = new();
    private readonly object gate = new();
    private readonly Thread thread;
    private int outstanding;
    private int queued;

    public StoreWorker()
    {
        thread = new Thread(Loop) { IsBackground = true, Name = "OpenBoard store" };
        thread.Start();
    }

    public bool IsCurrentThread => Thread.CurrentThread == thread;

    public void Enqueue(Action work)
    {
        lock (gate) queued++;
        Hold();
        queue.Add(work);
    }

    /// <summary>Waits until every queued item has run, without waiting for results handed back to the
    /// window's thread, so the window's thread can call it (when closing) without waiting on itself.</summary>
    public bool WaitQueueEmpty(TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        lock (gate)
        {
            while (queued > 0)
            {
                var left = deadline - DateTime.UtcNow;
                if (left <= TimeSpan.Zero || !Monitor.Wait(gate, left)) return queued == 0;
            }
            return true;
        }
    }

    /// <summary>Counts work that runs elsewhere (a result handed back to the window's thread) as
    /// outstanding until <see cref="Release"/>, so <see cref="WaitIdle"/> waits for it too.</summary>
    public void Hold()
    {
        lock (gate) outstanding++;
    }

    public void Release()
    {
        lock (gate)
        {
            outstanding--;
            Monitor.PulseAll(gate);
        }
    }

    /// <summary>Runs <paramref name="work"/> after everything already queued and waits for it. For the
    /// few calls whose answer the caller needs at once (creating a project, opening a dialog's list).</summary>
    public T RunAndWait<T>(Func<T> work)
    {
        if (IsCurrentThread) return work();
        T result = default!;
        Exception? failure = null;
        using var done = new ManualResetEventSlim();
        Enqueue(() =>
        {
            try { result = work(); }
            catch (Exception error) { failure = error; }
            finally { done.Set(); }
        });
        done.Wait();
        if (failure is not null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(failure).Throw();
        return result;
    }

    /// <summary>Waits until nothing is queued, running, or being handed back. For tests.</summary>
    public bool WaitIdle(TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        lock (gate)
        {
            while (outstanding > 0)
            {
                var left = deadline - DateTime.UtcNow;
                if (left <= TimeSpan.Zero || !Monitor.Wait(gate, left)) return outstanding == 0;
            }
            return true;
        }
    }

    private void Loop()
    {
        foreach (var work in queue.GetConsumingEnumerable())
        {
            try
            {
                work();
            }
            catch (Exception)
            {
                // Work items report their own failures; one that slips through must not stop the thread.
            }
            finally
            {
                lock (gate) queued--;
                Release();
            }
        }
    }
}
