import type { Adapter, TargetConfig } from "./index.js";

export const FAKE_CLI_PATH: string;
export type FakeMode = "ok" | "quota" | "transient" | "auth" | "garbage" | "empty" | "crash" | "hang" | "slow" | "warn";
export interface FakeStep { mode: FakeMode; text?: string; delayMs?: number; resetText?: string }
export type FakeScenario = Partial<Record<"claude" | "codex" | "agy" | "gemini", { sequence?: Array<FakeMode | FakeStep>; default?: FakeMode | FakeStep }>>;

/** Scripted fake of the claude/codex/agy/gemini CLIs (for CI machines without logins). */
export function createFakeCli(opts?: { scenario?: FakeScenario; dir?: string }): {
  bin: string; dir: string; env: Record<string, string>;
  setScenario(s: FakeScenario): void;
  calls(): Array<{ kind: string; n: number; mode: string; args: string[]; prompt: string; pid: number; ts: number }>;
  pids(): Array<{ parent: number; child: number }>;
};

/** In-process adapter; `respond` returns text, an InvokeResult, or throws. */
export function fakeAdapter(opts?: { id?: string; kind?: "cli" | "http"; capabilities?: object; respond?: (req: unknown, n: number, ctx: unknown) => unknown }): Adapter & { requests: unknown[] };

/** Registers node:test conformance cases for an adapter. `setMode` makes the next call behave as ok | quota | auth | transient | garbage | hang. */
export function runAdapterConformance(opts: { adapter: Adapter; target: Partial<TargetConfig>; setMode(mode: "ok" | "quota" | "auth" | "transient" | "garbage" | "hang"): void; env?: Record<string, string>; pids?: () => Array<{ parent: number; child: number }>; name?: string; skip?: string[] }): void;

export function testGatewayOptions(opts?: object): object;
export function createFakeHttp(opts?: { mode?: string }): Promise<{ url: string; state: { mode: string; requests: unknown[] }; setMode(mode: string): void; close(): Promise<void> }>;
