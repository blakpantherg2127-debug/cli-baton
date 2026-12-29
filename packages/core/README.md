# cli-baton

**Keep using Claude Code or Codex as you do now. When one hits its usage limit, cli-baton takes over.**

Your other coding agents finish the task, on a git branch of its own. "Done" is checked: your tests have to pass,
and a separate check has to find everything you asked for.

```bash
cli-baton watch --install --relay auto    # take over by itself at a limit
cli-baton relay --pickup                  # or finish the session that just hit its limit
cli-baton continue                        # or carry on yourself in the next agent
```

It runs on your computer, with your own agents and accounts, and you are responsible for using each provider within
its terms. [Install it, the quickstart and the guide](https://github.com/blakpantherg2127-debug/cli-baton#readme).

Building your own tool? The same parts are a
[library](https://github.com/blakpantherg2127-debug/cli-baton/blob/main/docs/LIBRARY.md).

MIT
