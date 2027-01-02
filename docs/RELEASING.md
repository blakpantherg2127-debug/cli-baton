# Releasing cli-baton

The steps to a release, for one person, from a green `main` to an installer that installed apps offer as an
update. Nothing here is automatic: every step that publishes something is done by hand.

## What a release is

- A **git tag** `vX.Y.Z` on `main` (exactly that form: the app's update check reads the version from it), with
  the version in `packages/core/package.json` and `package-lock.json`, in the `AssemblyVersion` and
  `AssemblyFileVersion` of `windows/app/CliBatonApp.cs` and `windows/setup/Setup.cs`, and in the two
  `.manifest` files beside them. A test names any that is left behind
  (`packages/core/test/app-release.test.js`); everything else reads `package.json`.
- A **GitHub release** for that tag with the Windows installer, `cli-baton-setup.exe` and
  `cli-baton-setup.exe.sha256`, and the Mac app, `cli-baton-mac-arm64.zip`, `cli-baton-mac-arm64.dmg`,
  `cli-baton-mac-x64.zip` and `cli-baton-mac-x64.dmg`, each with its `.sha256`. The apps' update checks read
  `https://api.github.com/repos/blakpantherg2127-debug/cli-baton/releases/latest` and look for those names, and
  the Mac install line downloads `releases/latest/download/cli-baton-mac-<arch>.zip`. "Latest" leaves out drafts and pre-releases, so installed apps see a release only once it is
  published as a normal release.
- Optionally, the **npm package** `cli-baton`. The install scripts (`scripts/install.sh`, `scripts/install.ps1`)
  don't need it: they clone the repository (`CLI_BATON_REF`, `main` by default).

## Before: check

1. `main` is green, including both Windows jobs (`windows-app.yml`), both Mac jobs (`mac-app.yml`, `mac.yml`)
   and the clean-room quickstart.
2. Put a heading for the version and its date at the top of `CHANGELOG.md`, with `### cli-baton` under it, then
   fold the change notes into it: `node scripts/fold-changes.mjs`. The changelog is written for people who work
   on cli-baton, so it is not the release's notes.
3. Write the release's notes for someone who has never seen cli-baton, in at most one screen: what it is, what
   is new for them, how to install it, then the known limits (what Windows will say about an unsigned
   installer, see Signing; what isn't there or hasn't been tried by hand). End with a link to `CHANGELOG.md`
   for the rest. Keep them in `docs/releases/X.Y.Z.md`. The newest release is the page people land on, so it says
   what cli-baton is and how to start, even when little is new. Give pictures their full address at the tag
   (`https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/vX.Y.Z/docs/assets/…`): one relative to
   the file doesn't show on the release's page.
4. Change the version in the places above. Then run, from the
   repository root: `npm test`, `npm run typecheck`, `npm run pack:check` and
   `npm run scan-secrets -- --all` (without `--all` it looks only at staged changes, which are none here).
5. On a real Windows PC, with the installer from the step below (before it is published):
   install, first start, every page, the panel by the clock, pause and resume, a second start, close and
   reopen, and uninstall. Also install it over the previous release with the window open, and check that
   settings, "Start with Windows" and history are still there. Note what SmartScreen says when you open the
   downloaded file (see Signing).
6. On a real Mac, with the .dmg from the step below: the ten-minute list in
   [MAC-TEN-MINUTES.md](MAC-TEN-MINUTES.md). GitHub's Mac machines already do each step, but none of them is a
   person looking at a new Mac.
7. If an agent's CLI changed since the last release, run `scripts/real-agent-run.ps1` once with real sign-ins
   (see `docs/internal/REAL-AGENT-RUN.md`).

## The release

1. Land the folded changes (and the version, if it changed) on `main` through a pull request, then tag
   that commit:
   `git tag -a vX.Y.Z -m "cli-baton X.Y.Z"` and `git push origin vX.Y.Z`.
2. In GitHub: **Actions → release → Run workflow**, choose the tag under "Use workflow from", and give the
   version `X.Y.Z`. From that one tag it builds the Windows installer and the Mac app for Apple silicon and for
   Intel, installs each, starts it and uninstalls it on a clean runner, and keeps three artifacts:
   `cli-baton-setup-X.Y.Z`, `cli-baton-mac-arm64-X.Y.Z` and `cli-baton-mac-x64-X.Y.Z`. It can't write to the
   repository and publishes nothing. To try it before tagging, run it from the branch with **try** ticked: it skips
   the tag check and names its artifacts `-try`, so they are never taken for the release's.
3. Download the artifacts, unzip them, and check each file against its checksum. PowerShell:
   `(Get-FileHash cli-baton-setup.exe -Algorithm SHA256).Hash` must equal the first word of
   `cli-baton-setup.exe.sha256`. On a Mac: `shasum -a 256 -c cli-baton-mac-arm64.zip.sha256` (and the same for
   the .dmg and for x64) must say OK.
4. If you sign (below), sign now, then write the checksum again, since signing changes the file:
   `"$((Get-FileHash cli-baton-setup.exe -Algorithm SHA256).Hash.ToLower())  cli-baton-setup.exe" | Set-Content cli-baton-setup.exe.sha256`.
5. **Releases → Draft a new release**, choose the tag, paste the notes from step 3 of "Before", attach the files
   under their exact names (`cli-baton-setup.exe`, `cli-baton-mac-arm64.zip`, `cli-baton-mac-arm64.dmg`,
   `cli-baton-mac-x64.zip`, `cli-baton-mac-x64.dmg`, and the `.sha256` of each), and save it as a **draft**. The
   Mac install line and the Mac app's update look for these names in the latest release.
6. Download the installer and a Mac .dmg from the draft and run step 5 of "Before" with them.
7. **Publish release** (not as a pre-release). From then on, installed apps that check for updates offer it.
8. Optionally, publish to npm: `npm publish -w cli-baton` (needs an npm account with two-factor sign-in).
9. Check that the download links in the README get the new installer and the new Mac app, and that the Mac install
   line installs it.

## Signing the installer

Without a signature, Windows shows "Windows protected your PC" when the downloaded installer is opened, and
the user has to choose **More info → Run anyway**. Some company PCs don't allow that, and Windows 11's
Smart App Control blocks unsigned files that have no reputation. A signature alone doesn't remove the warning
at first either: SmartScreen builds reputation for a publisher and a file over weeks of clean installs
("several weeks and hundreds of clean installs from a wide audience"), and an EV certificate no longer skips
that ([Microsoft: SmartScreen reputation](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)).
What a signature does give: the warning names the publisher, reputation carries over to the next version
signed by the same publisher, and the file can't be changed without breaking the signature.

Sign both `cli-baton.exe` (inside the installer, after `windows/build.ps1`) and `cli-baton-setup.exe` (after
`windows/package.ps1`), with a timestamp, so that signatures stay valid after the certificate expires.

The choices, as their own pages described them on 2026-12-29:

| Choice | Cost | Who can get it | What it needs |
| --- | --- | --- | --- |
| No signature | Free | Anyone | Users click through the warning; Smart App Control and some company PCs block it. |
| [Azure Artifact Signing](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options) (was Trusted Signing) | About $9.99 a month | Individuals in the USA and Canada; organizations there, in the EU and the UK | An Azure subscription and an identity check (a few business days). No hardware key; signs from GitHub Actions. |
| [SignPath Foundation](https://signpath.org/terms) | Free | Open-source projects that qualify | An OSI licence for every part (cli-baton is MIT), an existing release, a "Code signing policy" on the project's page, named authors, reviewers and approvers, two-factor sign-in for everyone, and a manual approval for each signing. |
| [Certum Open Source Code Signing](https://shop.certum.eu/open-source-code-signing-on-simplysign.html) | €49 (cloud) or [€69 with a card and reader](https://shop.certum.eu/open-source-code-signing.html) | Individual open-source developers | An identity check; the cloud version needs Certum's SimplySign app on a phone and on the PC that signs. The pages don't state the term. |
| OV certificate from a company such as DigiCert, Sectigo or SSL.com | About $150–300 a year ([Microsoft's figure](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options)) | Anyone, worldwide | An identity check (several business days), and the key on a hardware token or in the company's cloud signing service ([SSL.com's tokens are $249–279](https://www.ssl.com/?p=34967); its cloud service is a monthly fee). |
| EV certificate | $400 or more a year | Anyone, worldwide (Microsoft's table) | A stricter identity check. Since 2024 it gets the same SmartScreen treatment as OV, so it isn't worth the price for this. |

Since March 2026 a code signing certificate lasts at most 460 days
([DigiCert](https://knowledge.digicert.com/alerts/code-signing-certificates-459-day-validity)), so a bought
certificate is renewed (and re-checked) every year or so.

For one person: in the USA or Canada, Azure Artifact Signing is the cheapest paid choice and the only one that
signs from the release workflow without a key on your PC. Elsewhere, SignPath (free, but with a review for
each release) or Certum's open-source certificate. Whatever is chosen, the signing secret never goes into the
repository; a signing step in `release.yml` would need its own reviewed pull request and secrets set
by the repository's owner.

## The Mac app: signed ad hoc, and what changes with an Apple Developer ID

Today `mac/build.sh` signs the app ad hoc (`codesign --sign -`): macOS can check that no file changed since the
build, but the signature names no developer. What a person sees depends on how the app reached them:

- **The install line** (`scripts/install-app.sh`, with curl): curl marks nothing as downloaded, so macOS opens
  the app without a warning. `scripts/mac-install-check.sh` checks on GitHub's Mac machines that no file in the
  installed app carries the quarantine mark, and that the app opens the way a double-click opens it.
- **The `.dmg` from a browser**: the browser marks the file, and the app copied out of it keeps the mark, so
  macOS refuses to open it. Since macOS 15 the person then opens **System Settings → Privacy & Security**,
  finds the line about cli-baton near the bottom and chooses **Open Anyway**, then gives their password
  ([Apple](https://developer.apple.com/news/?id=saqachfa): "users will no longer be able to Control-click to
  override Gatekeeper"). On macOS 13 and 14, Control-click the app and choose **Open** also works. The same
  check takes a picture of what macOS shows (`gatekeeper-<arch>.png` in the run's pictures).

With an Apple Developer ID (the [Apple Developer Program](https://developer.apple.com/programs/), "$99 annual
membership" on its page on 2027-01-02), the `.dmg` opens with Apple's usual first-launch question instead. Only
these change, and the app's code doesn't:

1. **Secrets**, set by the repository's owner in its settings, never in the repository: the Developer ID
   Application certificate with its key as a base64 `.p12` and its password, and an App Store Connect API key
   (the `.p8`, its key ID and the issuer ID) for the notary service.
2. **Signing in `mac/build.sh`**: in place of `codesign --force --sign - --timestamp=none "$APP"`, sign the
   inside first and the app last, each with the Developer ID, the hardened runtime and a secure timestamp:
   - `Contents/Resources/node/bin/node`, with the entitlements Node's own signature already has (read them with
     `codesign -d --entitlements :- node` before re-signing, into `mac/app/node.entitlements`): V8 needs them
     under the hardened runtime;
   - then `cli-baton.app` itself: `codesign --force --options runtime --timestamp --sign "Developer ID
     Application: <name> (<team id>)" cli-baton.app`.
3. **Notarizing**, after `mac/package.sh`: `xcrun notarytool submit cli-baton-mac-<arch>.zip --key <p8> --key-id
   <id> --issuer <issuer> --wait`, then `xcrun stapler staple cli-baton.app` and zip it again; the same for
   the `.dmg` (sign it with `codesign --sign "Developer ID Application: …" --timestamp`, submit it, staple it).
   Apple's steps: [Notarizing macOS software before distribution](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
4. **The checksums** are written after stapling, since stapling changes the files.
5. **What the check expects**: `spctl --assess --type execute -vv cli-baton.app` says `accepted` with
   `source=Notarized Developer ID`, and in `scripts/mac-install-check.sh` the app from a browser's `.dmg` opens.
   Until then the check expects macOS to stop it.

A signing step in a workflow needs its own reviewed pull request and the owner's secrets, as on Windows.
