- **A changed snapshot reads as the words it shows, with the part that differs marked** (`question.js`,
  `dashboard.js`, `app.js`). Found by trying the question (D-355) on a real change: a snapshot line showed as
  markup, `…nowrap"><span>+$0.00</span></div>`, and its name as "step 1 1". A line of markup now shows its
  visible words ("Refund +$0.00"), unless only the markup changed; the snapshot's number is left off its name;
  and in every change, old and new, the part that differs is marked, in bold and underlined, so it doesn't
  depend on colour.
