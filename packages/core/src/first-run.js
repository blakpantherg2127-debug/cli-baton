// What a new user's first commands say when no coding agent is installed, or only one (D-200):
// `cli-baton` with no arguments, `setup` and `doctor` end with the next step, not a failure.

/** The agent CLIs relay can hand work between, by the adapter name detection gives them. */
export const AGENT_CLIS = {
  claude: { name: "Claude Code", install: "npm i -g @anthropic-ai/claude-code" },
  codex: { name: "Codex", install: "npm i -g @openai/codex" },
  "gemini-cli": { name: "Gemini CLI", install: "npm i -g @google/gemini-cli" },
  agy: { name: "Antigravity", install: "install agy, or set AGY_BIN to it" }
};

/** The agent CLIs among detected backends (gateway.detected). */
export function agentsFound(detected = []) {
  return detected.filter((d) => d.found && AGENT_CLIS[d.adapter]).map((d) => d.adapter);
}

// OpenCode and Pi get tasks once they are added to the order (`cli-baton models`, or the app's Agents page, D-399).
const ADDED_FIRST = { opencode: "OpenCode", pi: "Pi" };

/**
 * The agents here: `agents`, those that finish tasks (OpenCode and Pi once they are in the order), and `waiting`,
 * OpenCode and Pi installed but not added yet. `order` is the saved order, with its OpenCode names.
 */
export function agentsHere(detected = [], order = null, targets = {}) {
  const inOrder = (adapter) => (order?.order ?? []).some((id) => (targets[id]?.adapter ?? (order?.opencode?.[id] ? "opencode" : null)) === adapter);
  const found = detected.filter((d) => d.found && ADDED_FIRST[d.adapter]).map((d) => d.adapter);
  return { agents: [...agentsFound(detected), ...found.filter(inOrder)], waiting: found.filter((a) => !inOrder(a)) };
}

const nameOf = (a) => AGENT_CLIS[a]?.name ?? ADDED_FIRST[a] ?? a;

/**
 * The agents to list one by one: the four a relay works with, and whatever else was found. The rest go in
 * one line: ten rows of "not installed" told a new user nothing about which one to get (D-281).
 */
export function worthListing(detected = [], keep = () => false) {
  const rows = detected.filter((d) => d.found || AGENT_CLIS[d.adapter] || keep(d)), rest = detected.filter((d) => !rows.includes(d)).map((d) => d.adapter);
  return { rows, rest: rest.length ? [`· also looked for: ${rest.join(", ")}`] : [] };
}

/** The next steps for none or one agent, as lines; [] with two or more. */
export function firstRunLines(agents, { platform = process.platform, waiting = [] } = {}) {
  if (!agents.length && waiting.length) {
    const names = waiting.map(nameOf), one = names.length === 1;
    return [
      `${names.join(" and ")} ${one ? "is" : "are"} installed, and ${one ? "gets" : "get"} tasks once you add ${one ? "it" : "them"}: \`cli-baton models\` (or the Agents page in the app).`,
      `Claude Code or Codex can work too: ${AGENT_CLIS.claude.install}    ${AGENT_CLIS.codex.install}`
    ];
  }
  if (!agents.length) {
    return [
      "No coding agent found. Install one and sign in to it, then run `cli-baton doctor` again:",
      // The programs inside the apps are enough (D-262), and a person who isn't a programmer can get those.
      ...(platform === "win32" ? ["  Easiest: the Claude app (https://claude.com/download, sign in and open Code once) or the Codex app (https://developers.openai.com/codex/app). Or in a terminal:"] : []),
      `  Claude Code: ${AGENT_CLIS.claude.install}    Codex: ${AGENT_CLIS.codex.install}`,
      `  Gemini CLI: ${AGENT_CLIS["gemini-cli"].install}    Antigravity: ${AGENT_CLIS.agy.install}`,
      "  It also works with OpenCode and Pi.",
      "  (npm comes with Node: paste one line. The agent uses your own account with its company; cli-baton is free.)"
    ];
  }
  if (agents.length === 1) {
    const one = nameOf(agents[0]);
    const others = Object.entries(AGENT_CLIS).filter(([k]) => k !== agents[0] && k !== "agy").map(([, a]) => `${a.name} (${a.install})`);
    return [
      `${waiting.length ? "One coding agent gets tasks" : "One coding agent found"}: ${one}. relay still works: at a usage limit it waits for the reset and carries on with ${one}.`,
      waiting.length ? `${waiting.map(nameOf).join(" and ")} ${waiting.length > 1 ? "are" : "is"} installed too: add ${waiting.length > 1 ? "them" : "it"} with \`cli-baton models\`, and ${waiting.length > 1 ? "one of them" : "it"} carries on at a limit instead.` : `A second agent lets it switch at a limit instead: ${others.join(" or ")}.`
    ];
  }
  return [];
}
