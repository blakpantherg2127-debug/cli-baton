# Incident: checkout outage (2026-01-08)

Duration: 47 minutes (09:12 to 09:59 UTC). Severity: SEV-1.
Customer impact: card payments failed for about 31% of checkout attempts.
Root cause: an expired TLS certificate on the payments gateway's internal load balancer.
Detection: a customer support spike; no alert fired.
Follow-ups: automate certificate renewal (owner: Rasmus); alert on certificate expiry under 14 days.
