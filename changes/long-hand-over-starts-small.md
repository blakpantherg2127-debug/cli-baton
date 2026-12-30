- **A long session is handed over without its whole transcript** (`gateway.js`, D-359). Measured on real
  sessions, the raw turns were nearly all of a long hand-over: 41,327 of 49,460 tokens in a real relay, and
  360,265 of 372,269 after 908 turns, while the structured part stays near 2,000 to 4,000 tokens and already
  says most of what they said. Now the newest turns go whole, up to about 12,000 tokens, always with the
  person's last request and every message of theirs after it (a correction), wherever they are. The older
  turns are written whole to `.clibaton/earlier/<session>.md`, and one line says where they are and what they
  hold, so the next agent can look something up; without a state folder, that line names `cli-baton hist`.
  In the test of a 400-turn session, what is sent goes from 254,574 tokens to 12,851, and the first request,
  a decision, a correction, an open test failure, the last request and the correction after it are each still
  in it. A hand-over that fits is sent as before.

## Decision
- **D-359 The raw turns of a hand-over get a budget of about 12,000 tokens; the rest goes to a file beside it.**
  The structured part says what the older turns decided; their full words stay readable, not sent.
- **Every request of the person reaches the next agent.** Measured on 11 real sessions after the budget: none
  was above 20,300 tokens, and 139 of the person's 142 requests were still in what is sent. The other 3 were in
  older turns that the structured part didn't hold. Each such request now goes in a list of its own, one line of
  at most 200 characters each, checked against the shortest form of the structured part, and the list is never
  cut.
