// What OpenCode writes into its own log when a company refuses a request (D-412). When the answer says to come back
// later, OpenCode waits that long by itself, hours at a limit: its session then shows only an answer that hasn't
// come, and this line is the one place that names the reason. Seen with OpenCode 1.18.18.

/** One line of that log: { ts, sessionId, model: "provider/model", text }, or null when it isn't a refused request. */
export function refusalLine(line) {
  const l = String(line ?? "");
  if (!l.includes('message="stream error"')) return null;
  const field = (name) => {
    const v = new RegExp(`\\s${name.replace(".", "\\.")}=("(?:[^"\\\\]|\\\\.)*"|\\S+)`).exec(l)?.[1] ?? null;
    if (!v?.startsWith('"')) return v;
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  };
  const sessionId = field("session.id"), said = field("error.error");
  // The small model that only names sessions isn't the work.
  if (!sessionId || !said || field("small") === "true") return null;
  return { ts: Date.parse(/^timestamp=(\S+)/.exec(l)?.[1] ?? "") || null, sessionId, model: field("providerID") && field("modelID") ? `${field("providerID")}/${field("modelID")}` : null, text: said.replace(/^AI_\w+: /, "") };
}
