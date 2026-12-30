- **Keep it and Undo it, tried thousands of ways** (`keep.js`, `test/support/keep-fuzz.js`, `scripts/keep-fuzz.mjs`,
  D-367). A test builds random small repositories and random situations around finished work, then keeps it and
  takes it back out, sometimes stopping at a step as a crash would (with some of the files already written), then
  starting again. The situations include unsaved, staged, untracked and ignored files; names with spaces, accents
  and a different case; files that become folders and folders that become files; links; a submodule; a sparse
  checkout; a project in a subfolder; work done in place; CRLF line endings; commits before and after; and work
  that was pushed or not. After every action, every byte the person hadn't saved is still there, git isn't in the
  middle of anything, nothing new is left in the folder, a refusal changed nothing, and the record matches the
  branches. A failure prints the seed that repeats it. 36 cases run with the normal tests; CI runs as many as fit
  in 4 minutes on Linux, Windows and macOS. What it found, each fixed with a small test of its own:
  - A stop while a file became a folder: the next start left the old file's place as "the person's" and didn't
    put it back. What the step wrote now goes first, and empty folders it made are taken out.
  - After a stop, a file the person wrote where a folder of the work would come back was replaced by that folder.
    It is now never replaced, and is named as theirs.
  - A stop after Undo wrote the files but before it moved the branch left a file staged as deleted.
  - A file put back where git changes line endings stayed shown as changed. It is now put back with its index entry.
  - A folder that was still as it was was named as the person's.
  - The index entry of a name that is both a file and, in the other commit, a folder was read wrongly, which left
    a sparse checkout half put back.
  - On Windows and macOS, a file that changed both the case of its name and its content was named as the person's
    after a stop, and a renamed file outside a sparse checkout stayed listed as new. Both are put back.
  - There too, a folder that was a file before under a name in the other case was named as the person's after a stop.
  - An Undo it that the next start finished kept an old note about files from the stop before it.

## Decision
- **D-367 Keep it and Undo it are tried against random repositories, with a stop at every step.** Each rule (never
  lose an unsaved byte, never leave git in the middle of something, a refusal changes nothing) is checked after
  every action, rather than in a list of cases someone thought of, since what it found was in none of them. Cases
  are fixed by a seed, so each one can be repeated, and the ones that found something stay in the normal tests.
