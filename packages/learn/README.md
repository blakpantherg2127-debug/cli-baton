# cli-baton-learn

Routing that learns from your ratings. Attach it to a gateway, tag calls with a slice, rate answers.
Each alias and slice gets its own order: performance (your ratings, with shrinkage until there are
enough) against cost, with a little exploration. No evidence means no reorder.

```js
import { createGateway } from "cli-baton";
import { attachLearning } from "cli-baton-learn";

const gw = await createGateway();
const learn = attachLearning(gw);                     // .clibaton/learn/learn.db
const r = await gw.run("best", prompt, { tags: { slice: "fr" } });
learn.feedback(r.requestId, +2);                      // -2..+2, or 1..5 with { scale: "5" }
learn.digest();                                       // markdown report of routing changes
```

MIT
