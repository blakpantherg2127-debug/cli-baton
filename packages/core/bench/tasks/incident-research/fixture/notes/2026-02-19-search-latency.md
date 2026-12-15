# Incident: search latency (2026-02-19)

Duration: 2 hours 10 minutes. Severity: SEV-3.
Customer impact: search p95 latency rose from 300 ms to 4.2 s; no errors.
Root cause: a reindex job ran during business hours and saturated the cluster's disk I/O.
Detection: latency alert, 6 minutes after onset.
Follow-ups: move reindexing to the 02:00 UTC window (owner: Imani).
