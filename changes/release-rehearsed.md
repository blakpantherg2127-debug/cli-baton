- **The release guide, rehearsed** (`docs/RELEASING.md`, `test/app-release.test.js`): followed step by step
  without publishing, tagging or changing versions. It now says that the first release is 0.2.0 (already the
  version everywhere), that the folded changelog isn't the release's notes and how to write those (15 lines for
  someone new), to scan the whole history for secrets (`-- --all`; without it the scan looked at nothing), to land
  the folded changes through a pull request, and how to pick the tag when running the release workflow. The test
  that the versions agree now checks the file version Windows shows too.
