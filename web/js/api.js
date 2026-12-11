// The OpenBoard server's app API, from the browser: store methods by name (the same JSON as the
// Windows and Android apps), batches, and the "changed" event stream. The page is served by the
// server itself, so every path is on this origin.

const MAX_BATCH = 50;

export class ApiError extends Error {
  /** kind: "connection", "refused", or the store's own (`invalid_input`, `not_found`, ...). */
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

export class Api {
  constructor(token) {
    this.token = token;
  }

  async request(path, body, method = "POST") {
    let response;
    const text = body === undefined ? undefined : JSON.stringify(body);
    try {
      response = await fetch(path, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: text,
        cache: "no-store",
        // Small requests finish even if the page closes meanwhile (the browser allows 64 KB in all).
        keepalive: text !== undefined && text.length < 16000,
      });
    } catch {
      throw new ApiError("connection", "Can't reach the server. Check that Pangolin is connected.");
    }
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      // Proxies answer errors in HTML.
    }
    if (response.status === 401 || response.status === 403) {
      throw new ApiError("refused", answer?.error?.message ?? "The server refused this token.");
    }
    if (!response.ok && !answer) {
      throw new ApiError("connection", `The server answered ${response.status}.`);
    }
    return answer;
  }

  /** Who this token is: `{server, api, revision, token: {name, scope}}`. */
  info() {
    return this.request("/api/v1/info", undefined, "GET");
  }

  /** One store method; its `ok` value, or throws its error. */
  async call(method, args = {}) {
    return unwrap(await this.request(`/api/v1/call/${method}`, args));
  }

  /** Several methods in order, in as few round trips as the server allows. Each answer is unwrapped. */
  async batch(calls) {
    const results = [];
    for (let start = 0; start < calls.length; start += MAX_BATCH) {
      const part = calls.slice(start, start + MAX_BATCH).map(([method, args]) => ({ method, args: args ?? {} }));
      const answer = await this.request("/api/v1/batch", { calls: part });
      if (answer?.error) throw new ApiError(answer.error.kind, answer.error.message);
      for (const result of answer.results) results.push(unwrap(result));
    }
    return results;
  }

  /**
   * Follows the server's events until `signal` aborts: `onRevision(n)` once on connecting and after
   * every change, `onState("connected" | "connection" | "refused")` as the stream comes and goes.
   * EventSource can't send a token, so this reads the stream with fetch.
   */
  async listen(onRevision, onState, signal) {
    let wait = 1000;
    while (!signal.aborted) {
      try {
        const response = await fetch("/api/v1/events", {
          headers: { Authorization: `Bearer ${this.token}`, Accept: "text/event-stream" },
          cache: "no-store",
          signal,
        });
        if (response.status === 401 || response.status === 403) {
          onState("refused");
          wait = 15000;
        } else if (!response.ok || !response.body) {
          onState("connection");
        } else {
          wait = 1000;
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            let end;
            while ((end = buffer.indexOf("\n\n")) >= 0) {
              const message = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const data = message.split("\n").find((line) => line.startsWith("data:"));
              if (!data) continue;
              try {
                const revision = JSON.parse(data.slice(5)).revision;
                onState("connected");
                if (typeof revision === "number") onRevision(revision);
              } catch {
                // Not ours.
              }
            }
          }
          onState("connection");
        }
      } catch {
        if (signal.aborted) return;
        onState("connection");
      }
      await sleep(wait, signal);
      wait = Math.min(wait * 2, 15000);
    }
  }
}

function unwrap(answer) {
  if (answer && "ok" in answer) return answer.ok;
  const error = answer?.error ?? { kind: "connection", message: "The server sent no answer." };
  throw new ApiError(error.kind, error.message);
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}
