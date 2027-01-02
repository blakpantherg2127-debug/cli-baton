- **Two tests that measure time hold on a slow or busy computer** (`test/refresh-cost.test.js`,
  `test/sleep-and-clock.test.js`). How long a refresh holds up other requests is compared with the first look on the
  same computer, and the quickest of eleven counts; a refresh that read everything again would still fail. The relay
  that wakes from sleep is timed until its next turn starts, not until the whole task is done.
