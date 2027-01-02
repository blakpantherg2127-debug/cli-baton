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

/**
 * The agents to list one by one: the four a relay works with, and whatever else was found. The rest go in
 * one line: ten rows of "not installed" told a new user nothing about which one to get (D-281).
 */
export function worthListing(detected = [], keep = () => false) {
  const rows = detected.filter((d) => d.found || AGENT_CLIS[d.adapter] || keep(d)), rest = detected.filter((d) => !rows.includes(d)).map((d) => d.adapter);
  return { rows, rest: rest.length ? [`· also looked for: ${rest.join(", ")}`] : [] };
}

/** The next steps for none or one agent, as lines; [] with two or more. */
export function firstRunLines(agents, { platform = process.platform } = {}) {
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
    const one = AGENT_CLIS[agents[0]].name;
    const others = Object.entries(AGENT_CLIS).filter(([k]) => k !== agents[0] && k !== "agy").map(([, a]) => `${a.name} (${a.install})`);
    return [
      `One coding agent found: ${one}. relay still works: at a usage limit it waits for the reset and carries on with ${one}.`,
      `A second agent lets it switch at a limit instead: ${others.join(" or ")}.`
    ];
  }
  return [];
}
