# Beta checkpoint (2026-12-22)

Where cli-baton stands before outside testers: what is shown to work, what is still rough, and what
has never been tried. Features are frozen; from here, changes come from real use.

## Shown to work, on real projects

All on Windows 11 with the owner's own Claude Code, Codex, Antigravity and Gemini subscriptions,
acting as a user who doesn't know where the cut-off session stood. Every project was restored
afterwards; finished relay branches were left for review.

- **Finishing a cut-off session** (`relay --pickup`): about fifteen pickups on five projects (a C++
  porting tool, a TypeScript/vitest app, a Python data tool, a music-registry tool, a drone harness).
  Each ended done and checked, with results compared to real data and real dates where the task had
  any (for example 124 → 129 passing tests on one, 440 on another). A session that had already
  finished is closed with no agent turn at all.
- **Starting a long task** (`relay "<goal>"`): runs in its own worktree, so your checkout and
  uncommitted work stay untouched; two at once on one project both finished; a relay cut off mid-turn
  carried on with `relay --resume-all` and kept its partial work.
- **Handing over by hand** (`continue`): imports Claude Code, Codex and Antigravity sessions; a
  380-turn session gave a short, correct handoff after repeated status lines were collapsed.
- **RelayBench** (docs/bench/RELAY.md): three tasks, each cut off mid-turn by a simulated limit, all
  solved (11/11 hidden tests).
- **Cost**: a pickup typically spends 10–100K tokens; the requirement check catches half-done work.
- **Tests**: 889 automated tests pass on Windows; CI runs them on Linux and macOS with scripted agents.

## Still rough

- Each new kind of session or project tends to turn up one or two problems: about thirty were found
  and fixed on 2026-12-22 alone (#215 and the D-217 follow-up). Expect testers to find more.
- Handoffs are built from rules about what sessions contain, refined case by case; an unusual
  session can still produce an odd line.
- Antigravity marks no session as a program's; cli-baton recognises a tool calling agy on a schedule
  by its repeated opening, which is a rule of thumb.
- `doctor` and the help text show more than a first-time user needs.

## Never tried for real

- Any agent on macOS or Linux (only scripted agents run there, in CI).
- A real usage limit reset observed end to end (limits are simulated; the limit messages were real).
- `--pr` against a real GitHub repository.
- OpenCode and Pi as agents (built from their docs; not installed on the test machine).
- Anyone other than the owner. This is what the beta is for.

Tested agent versions and their quirks: [AGENT-VERSIONS.md](AGENT-VERSIONS.md).

## For a tester: the first hour

[BETA.md](BETA.md) has the install and a 15-minute walk-through. The most useful things to try:

1. On a real project, work with Claude Code or Codex until it hits its limit (or stop it mid-task),
   then run `cli-baton relay --pickup` in that folder. Did it finish what you were doing?
2. `cli-baton continue --show` right after: does the handoff say what you'd tell a colleague?
3. Start one longer task with `cli-baton relay "<goal>"` and leave it; check `cli-baton dashboard`.
4. Report with `cli-baton doctor` output and the relay's last lines (BETA.md, "Reporting").

What matters most: anything cli-baton did to your code or checkout that you didn't expect, any
"Done" that wasn't, and any handoff line that's wrong.
