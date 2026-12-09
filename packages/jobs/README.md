# cli-baton-jobs

Long batch jobs over a running `cli-baton serve`: every item transition is checkpointed in SQLite,
a supervisor restarts crashed workers, jobs pause at quota walls until the gateway's retry time, and
playbooks map errors to retry-later / skip / pause / fail.

```bash
npx cli-baton serve &
CLI_BATON_TOKEN=$(npx cli-baton token) npx cli-baton-jobs create spec.yaml
npx cli-baton-jobs start <job-id>
npx cli-baton-jobs status <job-id>
```

```yaml
# spec.yaml
name: countries
alias: best
items: [{ id: 1, city: Paris }, { id: 2, city: Tokyo }]
steps:
  - name: ask
    type: call
    messages: [{ role: user, content: "Which country is {{item.city}} in?" }]
    response_format: { type: json_schema, json_schema: { name: c, schema: { type: object, required: [country], properties: { country: { type: string } } } } }
    save_as: result
```

State lives in `CLI_BATON_JOBS_DIR` (default `./.clibaton/jobs`). MIT.
