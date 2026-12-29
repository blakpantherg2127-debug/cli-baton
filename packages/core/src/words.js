// Plain words for what people read (D-298).

/** "1 turn", "3 turns". */
export const many = (n, word, plural = `${word}s`) => `${n} ${Number(n) === 1 ? word : plural}`;

/** "once", "twice", "3 times". */
export const times = (n) => (Number(n) === 1 ? "once" : Number(n) === 2 ? "twice" : `${n} times`);

/** When a limit resets: a time today ("5:30 PM"), with its day when it is later. */
export function resetWords(at, now = Date.now()) {
  const d = new Date(at), time = { hour: "numeric", minute: "2-digit" };
  return d.toDateString() === new Date(now).toDateString() ? d.toLocaleTimeString([], time) : d.toLocaleString([], { month: "short", day: "numeric", ...time });
}

/** Why a relay needs you, in words; the event keeps its short code. */
export const NEEDS_YOU = {
  limit: "stopped at a usage limit", interrupted: "interrupted", stuck: "stuck", "done-not-merged": "finished, not merged yet",
  "needs-review": "it needs a review", "changes-requested": "the reviewer asked for changes",
  unverified: "not shown to do what was asked", unavailable: "it couldn't run"
};
export const needsYouWords = (reason) => NEEDS_YOU[reason] ?? String(reason ?? "");

/** A window's name as people say it: five_hour → "5-hour", seven_day → "7-day", 5h → "5-hour". */
export function windowLabel(name) {
  const s = String(name ?? "");
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, twelve: 12 };
  let m = s.match(/^(one|two|three|four|five|six|seven|eight|twelve)_(hour|day)/);
  if (m) return `${words[m[1]]}-${m[2]}`;
  m = s.match(/^(\d+)(h|d|m|w)$/);
  if (m) return `${m[1]}-${{ h: "hour", d: "day", m: "minute", w: "week" }[m[2]]}`;
  return s.replace(/_/g, " ") || "usage";
}

/** The same where several are listed: "7-day (opus)" beside "7-day". */
export function limitName(name) {
  const only = /_(?:hour|day)_(\w+)$/.exec(String(name ?? ""));
  return windowLabel(name) + (only ? " (" + only[1] + ")" : "");
}
