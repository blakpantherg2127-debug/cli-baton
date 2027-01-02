- **A Mac app dragged to the Trash leaves nothing that complains** (`src/wall.js`). The hooks cli-baton adds to Claude
  Code and Codex start its own files. In the Mac app they now look first whether the app is still there, and end
  quietly when it isn't, instead of showing an error at every prompt. No other install's hook changes, so Codex
  doesn't ask again whether you trust it.
