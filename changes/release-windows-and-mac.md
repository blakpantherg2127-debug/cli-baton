- **One release run builds both apps from one tag** (`.github/workflows/release.yml`, was `windows-release.yml`,
  D-391): the Windows installer and the Mac app for Apple silicon and for Intel, each built, started, installed and
  uninstalled on a clean runner, kept as artifacts with their checksums. It can't write to the repository and
  publishes nothing; `docs/RELEASING.md` says which files go on the draft release, under which names.
- **The quickstart and troubleshooting say what is true on a Mac today, from the command line**: which agent
  programs cli-baton finds inside the Claude and Codex apps, and what a Mac does while you're away. The README's part
  on the Mac app waits for the release that carries it. With **try**, the release run builds from a branch before
  the tag and names its artifacts `-try`.
- **Ten minutes with cli-baton on a Mac** (`docs/MAC-TEN-MINUTES.md`): ten things for a person with a Mac to check
  that GitHub's Mac machines can't.

## Decision
- **D-391 A release is still made by hand, with both apps.** One workflow builds the three apps from the same tag
  so they can't come from different commits; making the draft release stays a person's step, since no job here
  may write to the repository, and the test that holds the Windows step to that now holds this one.
