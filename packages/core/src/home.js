// Your home folder, as the agents have it.
import { homedir } from "node:os";

/**
 * On Windows that is USERPROFILE: the agents take no notice of HOME there (tried with OpenCode, Pi and Gemini CLI), which
 * Git Bash sets and a company may point at a network drive.
 */
export const homeOf = (env = process.env, platform = process.platform) => (platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || homedir();
