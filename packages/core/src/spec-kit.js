// cli-baton/spec: the open session format for other tools. Schema, validator, upgrade, export
// and converters, plus the paths of the conformance examples.
import { fileURLToPath } from "node:url";
export { SPEC_ID, SCHEMA, RECORD_TYPES, validateSession, parseSessionText, upgradeRecord, exportSession, fromClaudeCode, fromCodexRollout } from "./spec.js";
export const EXAMPLES_DIR = fileURLToPath(new URL("../spec/examples/", import.meta.url));
