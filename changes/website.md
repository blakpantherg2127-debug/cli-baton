- **A one-page website in the app's look** (`docs/index.html`, D-392): what cli-baton does with each of the six agents
  it works with (it notices a limit in every one), how it goes, and a download for Windows, Mac and Linux, with the
  button set to the visitor's system. No outside requests: its own styles, a picture from `docs/assets`, and links to
  this repository. Not published; GitHub Pages can serve it from the `docs` folder of `main`.

## Decision
- **D-392 The website is one static page in `docs`.** Pages serves a branch's `docs` folder with no workflow, so
  publishing it needs no job that writes and no new account: a person turns it on in the repository's settings.
  It says nothing the README doesn't, so the two can't disagree for long.
