// D-394: macOS asks whether cli-baton may read a project in Documents, on the Desktop, in Downloads, on another drive
// or in iCloud Drive. Its question shows the app's own reason from Info.plist; without one it shows none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const plist = readFileSync(new URL("../../../mac/app/Info.plist", import.meta.url), "utf8");

test("the Mac app says why it asks for each folder macOS guards", () => {
  for (const key of ["NSDocumentsFolderUsageDescription", "NSDesktopFolderUsageDescription", "NSDownloadsFolderUsageDescription", "NSRemovableVolumesUsageDescription", "NSNetworkVolumesUsageDescription", "NSFileProviderDomainUsageDescription"]) {
    const m = plist.match(new RegExp(`<key>${key}</key><string>([^<]+)</string>`));
    assert.ok(m, `${key} is there`);
    assert.match(m[1], /projects .* coding agents work in/, `${key} says what it reads and why`);
  }
});
