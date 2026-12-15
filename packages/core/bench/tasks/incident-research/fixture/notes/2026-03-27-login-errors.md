# Incident: login errors (2026-03-27)

Duration: 18 minutes. Severity: SEV-2.
Customer impact: 12% of logins returned HTTP 502.
Root cause: a bad deploy of the session service (missing environment variable).
Detection: error-rate alert, 2 minutes after onset.
Follow-ups: add a startup check for required environment variables (owner: Joon).
