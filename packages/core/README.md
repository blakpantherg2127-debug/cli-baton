# cli-baton

One call surface for the AI CLIs and APIs you already have (claude, codex, agy, gemini, Gemini API,
DeepSeek, OpenAI-compatible, Ollama): failover that understands quota walls, portable sessions
that survive backend switches, a context compiler, correct process-tree handling on every OS.

```js
import { createGateway } from "cli-baton";
const gw = await createGateway();                                   // auto-detects your CLIs and keys
const r = await gw.run("best", "Plan the migration", { sessionId: "migration" });
```

You bring your own CLIs, logins and keys, and you are responsible for using each provider within
its terms. Full docs, the quickstart and examples are in the repository README.

MIT
