# Security

cli-baton runs locally with your own CLI logins and API keys. Its guarantees:

- **Server:** binds to loopback only (refuses anything else), requires a bearer token
  (constant-time comparison), and refuses cross-origin browser requests. Agent mode over HTTP is
  off unless `--allow-agent` is given.
- **Redaction:** secrets from the environment (any variable named like KEY, TOKEN, SECRET,
  PASSWORD, CREDENTIAL or AUTH) and common key shapes are redacted from events, errors, session
  files, handoffs and the ledger. Tests seed fake keys and check every artifact.
- **Processes:** CLIs run without a shell, so arguments are never re-parsed. Whole process trees
  are killed on timeout, abort and close.
- **Never overwrites hand-written files:** memory rendering writes only generated files or a
  marked block.

Please report vulnerabilities privately through GitHub security advisories rather than in a
public issue.
