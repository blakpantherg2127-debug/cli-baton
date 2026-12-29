# Folders without git: implementation plan

**Goal:** a relay works in a folder without git, and `cli-baton undo` puts the folder back as it was.
**Spec:** `docs/internal/superpowers/specs/2026-12-25-no-git-folders-design.md`.
**Architecture:** a git history in cli-baton's state folder, reached only through `--git-dir`/`--work-tree`
arguments. The relay's own code hardly changes: it sees a repository whose one uncommitted change is what the
session edited. What undo needs is kept apart from the relay's branch, as whole-folder snapshots.
**Order:** PR 1 = tasks 1 to 5 (a relay in a plain folder never ships without undo). PR 2 = dashboard buttons. PR 3 = slim git.

## Global constraints

- Folders inside a git repository work exactly as today.
- Never `GIT_DIR`/`GIT_WORK_TREE` in an environment. `GIT_INDEX_FILE` only for cli-baton's own git process.
- Nothing new in the project folder: not `.git`, not `.clibaton`.
- 50 MB a file, 50,000 files, 2 GB, 30 days. Never saved: keys (`.env*`, `*.pem`, `*.key`, credential files),
  installed packages, build output, inner git projects.
- People never read "branch", "commit" or "merge" about a plain folder.
- Tests only through `node scripts/run-tests.mjs`. No new dependency.

## Decisions the spec left open

- **Where:** `<shared state>/folders/<name>-<hash of the path>/` holds `git/`, `state/` (what `.clibaton/` holds
  elsewhere) and `folder.json` `{ root, running, job: { id, start, end, notSaved, undone, at } }`.
- **`projectStateDir(cwd)`** replaces every `join(cwd, ".clibaton")` that reads or writes state.
- **An agent may run `git init` in the folder.** The hidden history still wins while `running` is true. The new
  `.git` is named in `changes`: undo doesn't remove it.
- **`.gitignore` in a plain folder** doesn't decide what is saved: an ignored notes file is still someone's file.
  Snapshots add files by name (`add -f`), from cli-baton's own walk of the folder.
- **Names like `bin`, `out`, `dist`, `build`, `target`, `env`** count as build output only beside a project file
  that makes them so (`target` with `Cargo.toml`/`pom.xml`, `bin`/`obj` with `*.csproj`, `dist`/`build`/`out`/
  `coverage` with `package.json`, `pyproject.toml`, `setup.py`, `build.gradle*` or `CMakeLists.txt`, `env` with `pyvenv.cfg`).
- **Three snapshots per job:** `start` (the moment of the limit), `end` (when the relay stops, any status), and one
  before each undo. A file is "edited since" when it differs from `end`.
- `relay "<goal>"` in a plain folder works in the folder too (no worktree: it would lack keys and packages).
- `--queue` and `--pr` still need git, and say so.

## Review focus

1. The person edits a file after the relay finished, then undoes: that file is kept and named, unless they say yes.
2. The next agent changes `.env`: said, and undo doesn't claim to restore it.
3. The agent runs `git init`, or a test does: the hidden history isn't mixed up with it.
4. A killed relay is resumed in a new process, and undo still goes back to the moment of the limit.
5. Names with spaces, accents and `[brackets]`; CRLF files; a `.gitattributes` that would convert them.

## Tasks

1. **`src/plain-folder.js`** (test `plain-folder.test.js`). `inGit(cwd)`, `folderEntry(cwd, shared?)`,
   `hiddenHistory(cwd)` → `{ root, git, state } | null`, `gitArgs(cwd, args)`, `projectStateDir(cwd)`,
   `refusal(root)` → string or null, `scan(root)` → `{ files, notSaved: [{ path, why, print }], bytes, tooBig }`,
   `startJob(root, { edited })`, `endJob(root)`, `changesOf(root)`, `undoJob(root, { replace })`, `dropOld(shared, now)`.
   `runProcess` with `bin: "git"` and the direct `spawnSync("git")` calls go through `gitArgs`.
2. **The relay on it** (test `relay-plain.test.js`). `runRelay` opens the folder when it isn't in git; `startJob`
   after the pickup, with the files the session edited left out of the first commit; `endJob` in every ending.
   What the next agent is told holds the changes as text, not `git show`.
3. **The command line and the watcher** use `projectStateDir`; a session whose edits are all in one inner git
   project runs there; several projects, a drive, home, Desktop, Documents, Downloads, too big: refused, said why.
4. **`cli-baton changes` and `cli-baton undo [--yes]`**, and the plain words in the relay's report.
5. **Rehearsals in real processes** with stand-in agents: cut after an edit, killed and resumed, two agents in a row,
   undo after an edit, undo twice, inner projects, a key changed. Docs, change note D-260.
