// Prompt helpers shared by adapters: flattening chat messages for CLIs, and the JSON contract
// for backends without native structured output.
import { exampleFor } from "./schema.js";

export function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("\n");
  return String(content ?? "");
}

// {system, messages} -> one prompt string for CLIs. A single user turn with no system text is
// sent verbatim; otherwise sections are labeled so every model reads the roles the same way.
export function toPrompt({ system = "", messages = [] }) {
  const msgs = messages.filter((m) => contentText(m.content).trim());
  if (!system.trim() && msgs.length === 1 && msgs[0].role === "user") return contentText(msgs[0].content);
  const parts = [];
  if (system.trim()) parts.push(`### System\n${system.trim()}`);
  for (const m of msgs) parts.push(`### ${m.role === "assistant" ? "Assistant" : m.role === "system" ? "System" : "User"}\n${contentText(m.content)}`);
  return parts.join("\n\n");
}

// {system, messages} -> OpenAI-style message list (system first).
export function toChatMessages({ system = "", messages = [] }) {
  const out = [];
  if (system.trim()) out.push({ role: "system", content: system });
  for (const m of messages) out.push({ role: m.role === "assistant" ? "assistant" : m.role === "system" ? "system" : "user", content: contentText(m.content) });
  return out;
}

export function schemaInstructions(schema, { example = true } = {}) {
  const lines = [
    "Reply with exactly one valid JSON object and nothing else: no markdown fences, commentary or progress text.",
    `The JSON must match this JSON Schema: ${JSON.stringify(schema)}`
  ];
  if (example) lines.push(`Example of the JSON shape (values are placeholders): ${JSON.stringify(exampleFor(schema))}`);
  return lines.join("\n");
}

export function lastLines(text, n = 8, max = 1500) {
  return String(text ?? "").trim().split(/\r?\n/).filter(Boolean).slice(-n).join("\n").slice(0, max);
}
