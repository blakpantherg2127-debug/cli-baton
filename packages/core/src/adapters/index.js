import claude from "./claude.js";
import codex from "./codex.js";
import agy from "./agy.js";
import geminiCli from "./gemini-cli.js";
import geminiApi from "./gemini-api.js";
import deepseek from "./deepseek.js";
import openaiCompatible from "./openai-compatible.js";
import ollama from "./ollama.js";
import acp from "./acp.js";

export const builtinAdapters = [claude, codex, agy, geminiCli, geminiApi, deepseek, openaiCompatible, ollama, acp];
export { claude, codex, agy, geminiCli, geminiApi, deepseek, openaiCompatible, ollama, acp };
