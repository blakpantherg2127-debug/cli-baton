# Incident: delayed notification emails (2026-04-30)

Duration: 5 hours 40 minutes. Severity: SEV-3.
Customer impact: order confirmation emails arrived up to 5 hours late.
Root cause: the email provider throttled us after a bounce-rate spike from one bulk import.
Detection: a customer support ticket.
Follow-ups: validate addresses on bulk import (owner: Rasmus); alert on queue age over 15 minutes.
