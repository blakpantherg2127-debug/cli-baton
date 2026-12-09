import type { Server } from "node:http";
import type { Gateway } from "./index.js";

/** Start the OpenAI-compatible server. Loopback only; a bearer token is required. */
export function serve(opts: { gateway: Gateway; token: string; host?: "127.0.0.1" | "::1" | "localhost"; port?: number; allowAgent?: boolean }): Promise<{ server: Server; url: string; close(): Promise<void> }>;
/** Token from opts, CLI_BATON_TOKEN, or generated once into the shared state dir. */
export function resolveToken(opts?: { token?: string; env?: Record<string, string | undefined>; dir?: string }): { token: string; source: string; generated?: boolean };
export function tokenMatches(header: string | undefined, token: string): boolean;
export function httpStatusFor(error: unknown): number;
