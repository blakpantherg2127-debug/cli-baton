# Contributing

Thanks for helping. A few things keep this project useful:

## Setup

```bash
npm install
```

```bash
npm test
```

Node 22.13 or newer. Tests use scripted fakes (`cli-baton/testing`), so they need no CLI logins or API keys
and run the same on Windows, macOS and Linux.

`npm test` runs through `packages/core/scripts/run-tests.mjs`, which gives the suite a state
folder of its own in your temp folder, so the tests never touch your own cli-baton state. Running
`node --test` directly skips that: use `npm test` or the runner.

## Before a pull request

- `npm test`, `npm run test:coverage` (core ≥ 90% lines), `npm run typecheck`, `npm run eval`
  (handoff retention ≥ 95%), `npm run docs:check -w cli-baton`.
- New adapters must pass `runAdapterConformance` ([docs/ADAPTERS.md](docs/ADAPTERS.md)) and spawn
  through `ctx.spawn` / fetch through `ctx.fetch`.
- New error situations get a code with a fix hint in `src/errors.js`.
- If you can, verify against the real CLI and mention its version in the PR. `npm run smoke -w cli-baton`
  makes one tiny real call per detected backend.

## Ground rules

- No account rotation, no quota evasion, no features that help get around a provider's limits or
  terms. The gateway respects every wall it sees.
- An adapter turns a CLI's own checks off only when the user chose `--permissions full`; the default is the CLI's own
  automatic review.
- No secrets in code, fixtures, logs or test output. A secret scan runs on commit
  (`node scripts/scan-secrets.mjs`); assemble fake key shapes at runtime in tests.
- Keep the core small. Things that need a database or a daemon belong in a separate package.

## Releases

Semver. The steps, the checks and the choices for signing the Windows installer are in
[docs/RELEASING.md](docs/RELEASING.md).
