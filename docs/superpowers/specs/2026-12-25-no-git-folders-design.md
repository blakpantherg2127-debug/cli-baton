# Finish the job in a folder without git

Status: approved 2026-12-26. Being built: see the plan of the same date.

## Why

A relay refuses a folder that isn't a git repository. People who use Claude Code or Codex from the desktop
app often just open a folder, so cli-baton can't help them at the moment it exists for: the limit hits and
they walk away. They shouldn't have to learn git for that.

**Success:** in a plain folder, the limit hits, another agent finishes, and the finished work is in the folder
when the person comes back, with one way to undo all of it. They never read "branch", "commit" or "merge".

## What the person sees

    Claude hit its limit in "recipes". Codex is finishing the job.

    ✓ Codex finished in recipes. 6 files changed.
      See what changed:  cli-baton changes      Undo everything:  cli-baton undo

The dashboard has the same two as buttons. If the job wasn't finished, it says so in the same place, says what
is missing, and offers the same undo.

## Rules

1. **Folders that use git work exactly as today.**
2. **Hidden history.** At the limit, cli-baton saves a snapshot of the folder in its own state folder. No
   `.git` and no other new file appears in the project.
3. **The next agent works in the real folder,** so installed packages and keys are there and tests can run.
4. **Undo** goes back to the moment of the limit: it restores what the next agent changed or deleted, removes
   what it added, and keeps what the first agent had done. A file edited since then is left alone and named;
   undo asks before replacing it. The state before an undo is saved too, so an undo can be taken back.
5. **Not in the snapshot:** keys (`.env*`, `*.pem`, `*.key`, credential files), installed packages, build
   output, and files over 50 MB. cli-baton keeps only a fingerprint of the keys and large files. If one
   changes, it says so, and says undo can't restore it.
6. **Which project.** If everything the session edited is inside one git project within the folder, the relay
   runs there, as today. If the session edited several projects, or the folder is a drive, the home folder,
   Desktop, Documents or Downloads, it doesn't start and says why. Git projects inside a plain folder are never
   put in the snapshot. If the next agent changes one, cli-baton says so, and says undo doesn't cover it.
7. **Too big** (over 50,000 files or 2 GB to save): it doesn't start and says why.
8. **Private.** The snapshot stays on the computer and is deleted 30 days after the job ends.
9. **No git installed:** the installer offers to install git (and Node.js) with winget on Windows, only on a yes.
   *Changed 2026-12-26:* the plan was a slim git downloaded by cli-baton itself. But the installer needs git, so
   nobody without it could have reached that offer, and winget already checks what it downloads (D-261).

## Approaches

- **A. Write our own small git.** Small, but cli-baton uses about 34 git commands in about 175 places,
  including comparing and merging. A mistake there loses someone's work. Not chosen.
- **B. The git already installed, with a hidden history.** Nearly everything stays as it is. Needs git.
- **C. B, plus a slim git when there is none.** Chosen at first; replaced by the installer's offer (point 9).
- **Work in a copy of the folder.** Leaves the folder alone until "keep", but copies everything, and tests fail
  without the keys and packages. Not chosen: finished work should already be there.

## How it fits today's code

- Nearly every git call goes through `runProcess` with `bin: "git"`. For a folder with a hidden history, that
  one place adds `--git-dir` and `--work-tree`. About nine direct calls need the same.
- These are **never** set as environment variables: the agent, or a test that runs git, would then write into
  the hidden history.
- The hidden history ignores the person's git settings: no line-ending changes, no hooks, no signing. Otherwise
  an undo wouldn't restore files exactly.
- **What the check sees.** The final check compares with the state before the job, which a plain folder doesn't
  have. So the history starts with two snapshots: one without the files the session edited, then the full one.
  The check then sees those files whole, with no change to the check itself. Undo goes back to the second.
- **What the next agent is told.** It can't run `git show` on a hidden history, so it gets the list of files and
  the changes as text.

## Not in this

- No change for folders with git, and no `git init` in anyone's folder.
- No keep or drop step, no choosing single files to undo, no syncing or uploading.
- No new options for `relay`. Only two new commands: `changes` and `undo`.

It has failed if someone loses a file, a key ends up in the history, or undo claims more than it did.

## Shown to work so far

A throwaway test on Windows, in a folder with a space in its name: files changed, added and deleted (Windows
line endings and a binary file among them) came back exactly after an undo, `.env` was untouched, and no `.git`
appeared. The same test showed that an inner git project breaks the snapshot unless it is left out: rule 6.

## Tests before it ships

Every rule above gets a failing test first. Then the cut-off rehearsals run again in plain folders: cut after an
edit, killed and resumed, two agents in a row, a correction halfway, and the watcher starting by itself. Also:
undo after the person edited a file, undo twice, a folder with inner projects, and a key file changed by the agent.

## Order

1. Hidden history, and a relay that runs on it.
2. `changes` and `undo`, and the plain words people see.
3. The dashboard buttons.
4. The installer's offer to install git and Node.js (was: a slim git download).

Calls made while writing this, easy to change: 50 MB, 50,000 files, 2 GB, 30 days, and the names `changes` and `undo`.
