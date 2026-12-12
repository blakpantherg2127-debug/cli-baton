// cli-baton/spec: the open session format cli-baton/session/1 (docs/spec/session-v1.md).

export const SPEC_ID: "cli-baton/session/1";
export const RECORD_TYPES: Array<"session" | "turn" | "native" | "note" | "handoff" | "checkpoint" | "workspace" | "command" | "quota">;
/** The JSON Schema (draft-07) with one definition per record type. */
export const SCHEMA: Record<string, unknown>;
/** Directory holding examples/valid/*.jsonl and examples/invalid/*.jsonl for conformance tests. */
export const EXAMPLES_DIR: string;

export interface SessionHeader { type: "session"; spec: "cli-baton/session/1"; id: string; created: string; producer?: { name: string; version: string }; title?: string; mode?: "completion" | "agent"; cwd?: string; [k: string]: unknown }
export interface Actor { tool: string; target?: string; model?: string | null }
export interface TurnRecord { type: "turn"; ts: string; role: "user" | "assistant" | "system" | "tool"; text: string; actor?: Actor; tokens?: number; [k: string]: unknown }
export interface NativeRecord { type: "native"; ts: string; actor: Actor; id: string; kind: "session" | "thread" | "conversation" | "other"; [k: string]: unknown }
export interface NoteRecord { type: "note"; ts: string; kind: "goal" | "decision" | "fact" | "done" | "open" | "next" | "file"; text: string; pinned?: boolean; [k: string]: unknown }
export interface HandoffSections { goal?: string | null; decisions?: string[]; facts?: string[]; done?: string[]; open?: string[]; next?: string | null; files?: string[]; summary?: string }
export interface HandoffRecord { type: "handoff"; ts: string; from: string; to: string; source: "skeleton" | "model" | "checkpoint" | "import"; sections?: HandoffSections; tokens?: number; [k: string]: unknown }
export interface CheckpointRecord { type: "checkpoint"; ts: string; target: string; reason: string; sections: HandoffSections; turns?: number; [k: string]: unknown }
export interface WorkspaceRecord {
  type: "workspace"; ts: string; branch?: string | null; head?: string | null; root?: string | null; diffStat?: string;
  changedFiles?: Array<{ path: string; status?: string }>; diff?: string;
  tests?: { command?: string; passed?: number; failed?: number; summary?: string; failures?: Array<{ name?: string; message?: string }> };
  todos?: Array<{ text: string; status?: string }>; commands?: Array<{ command: string; exitCode?: number | null; durationMs?: number }>;
  [k: string]: unknown;
}
export interface CommandRecord { type: "command"; ts: string; command: string; exitCode?: number | null; durationMs?: number; output?: string; [k: string]: unknown }
export interface QuotaRecord { type: "quota"; ts: string; provider: string; source?: string; allowed: boolean | null; windows: Array<{ name: string; usedPercent?: number | null; resetsAt?: string | null }>; [k: string]: unknown }
export interface ExtensionRecord { type: `x-${string}`; [k: string]: unknown }
export type SessionRecord = SessionHeader | TurnRecord | NativeRecord | NoteRecord | HandoffRecord | CheckpointRecord | WorkspaceRecord | CommandRecord | QuotaRecord | ExtensionRecord;

export interface ValidationIssue { line: number; message: string }
export function validateSession(input: string | object[]): { ok: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[]; records: SessionRecord[] };
/** NDJSON -> records. A torn final line is ignored; a malformed line elsewhere throws SESSION_CORRUPT. */
export function parseSessionText(text: string): SessionRecord[];
/** Upgrades a cli-baton 0.1 record to v1 (v1 records pass through). */
export function upgradeRecord(record: object, opts?: { toolOf?: (target: string) => string | undefined }): SessionRecord;
/** A conforming file (header first). stripPaths drops absolute paths for sharing. */
export function exportSession(records: object[], opts?: { id?: string; producer?: { name: string; version: string }; stripPaths?: boolean; toolOf?: (target: string) => string | undefined; now?: number }): string;
/** Converts a Claude Code local session log. */
export function fromClaudeCode(text: string, opts?: { id?: string }): SessionRecord[];
/** Converts a Codex rollout file. */
export function fromCodexRollout(text: string, opts?: { id?: string }): SessionRecord[];
