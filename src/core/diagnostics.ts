import { randomUUID } from "node:crypto";
import { appendFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { LogEntry } from "../shared/types";
import { UpstreamError } from "./copilot";
import { debug } from "./logger";

export function writeAntigravityCapture(file: string, payload: string): boolean {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, payload, { encoding: "utf8", flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
    return true;
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* Preserve the upstream error. */ }
    debug("Could not save Antigravity request", error);
    return false;
  }
}

export function writeVoiceProbeEvent(file: string, event: "models" | "transcriptions") {
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= 1024 * 1024) return;
    appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), event }) + "\n", { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    debug("Could not write voice probe event", error);
  }
}

// Routine diagnostics describe request structure without recording bodies or headers.
export function writeChatDiagnostic(file: string, entry: LogEntry, body: any, failure: unknown, apiKey: string) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const allowedRoles = ["system", "developer", "user", "assistant", "tool", "function"];
  const roles: Record<string, number> = {};
  for (const message of messages) {
    const role = allowedRoles.includes(message?.role) ? message.role : "other";
    roles[role] = (roles[role] ?? 0) + 1;
  }
  let upstream: any;
  if (failure instanceof UpstreamError && failure.body.length <= 64 * 1024) {
    try { upstream = JSON.parse(failure.body)?.error; } catch { /* Upstream returned a non-JSON error. */ }
  }
  const redact = (value: string) => {
    let safe = apiKey ? value.replaceAll(apiKey, "[redacted]") : value;
    for (const message of messages) {
      const parts = Array.isArray(message?.content) ? message.content.map((part: any) => part?.text) : [message?.content];
      for (const text of parts) {
        if (typeof text === "string" && text.trim()) safe = safe.replaceAll(text, "[content]");
      }
    }
    return safe
      .replace(/\bBearer\s+\S+|\b(?:gh[pousr]_[\w]+|github_pat_[\w]+|sk-[\w-]+)/gi, "[redacted]")
      .replace(/(['"`])[^\r\n]*?\1/g, "[quoted value]")
      .replace(/[\r\n]+/g, " ")
      .slice(0, 1000);
  };
  const identifier = (value: unknown) => typeof value === "string" && /^[\w.\[\]/:-]{1,120}$/.test(value) ? redact(value) : undefined;
  const record = {
    timestamp: new Date(entry.time).toISOString(), path: entry.path, status: entry.status,
    requestedModel: identifier(entry.requestedModel), model: identifier(entry.model), route: entry.route,
    initiator: entry.initiator, durationMs: Date.now() - entry.time,
    request: {
      fields: Object.keys(body ?? {}).slice(0, 40).map(identifier).filter(Boolean), roles,
      toolCount: Array.isArray(body?.tools) ? body.tools.length : 0,
      maxTokens: typeof body?.max_tokens === "number" ? body.max_tokens : undefined,
      maxCompletionTokens: typeof body?.max_completion_tokens === "number" ? body.max_completion_tokens : undefined,
    },
    upstreamStatus: failure instanceof UpstreamError ? failure.status : undefined,
    code: identifier(upstream?.code), type: identifier(upstream?.type), param: identifier(upstream?.param),
    error: redact(failure instanceof UpstreamError ? typeof upstream?.message === "string" ? upstream.message : `Copilot HTTP ${failure.status}` : entry.error ?? "Unknown error"),
  };
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= 1024 * 1024) renameSync(file, file + ".previous");
    appendFileSync(file, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    debug("Could not write proxy diagnostics", error);
  }
}
