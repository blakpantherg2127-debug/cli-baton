- **A benchmark against the free prompt** (docs/bench/FREE-PROMPT.md): from the same interrupted work, "read
  the git diff and carry on" finished the job 2 of 6 times, pasting the first and latest messages 0 of 6,
  "read the previous agent's log" 5 of 6, and `cli-baton continue` 6 of 6. Small, with its limits listed.
  On a 49 MB log, reading the log and `continue` both finished 4 of 4; `continue` was about 20% faster.
