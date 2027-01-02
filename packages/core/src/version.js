// The version cli-baton gives for itself in reports, in sessions and to programs that ask: the one in
// package.json, so a release changes it in one place.
import { readFileSync } from "node:fs";

export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
