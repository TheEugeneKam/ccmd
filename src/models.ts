import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import type { CliProgram, ModelsTarget } from "./args";
import {
  fetchJson,
  getEnvValue,
  isClaudeModelId,
  redactUrlCredentials,
  stripControlChars,
  validateBaseUrl,
} from "./env";

export const CLAUDE_MODEL_PICKER_TIMEOUT_MS = 2_500;
export const CLAUDE_MODEL_PICKER_MAX_OPTIONS = 40;
export const CLAUDE_NON_CLAUDE_BEHAVES_AS = "claude-sonnet-4-6";

const CLAUDE_NON_INTERACTIVE_SUBCOMMANDS = new Set([
  "accept-program",
  "agents",
  "attach",
  "auth",
  "auto-mode",
  "bridge",
  "daemon",
  "doctor",
  "gateway",
  "import",
  "install",
  "kill",
  "logs",
  "mcp",
  "plugin",
  "plugins",
  "project",
  "purge",
  "rc",
  "remote",
  "remote-control",
  "respawn",
  "rm",
  "sandbox",
  "self-hosted-agent-proxy",
  "self-hosted-runner",
  "setup-token",
  "stop",
  "sync",
  "ultrareview",
  "update",
  "upgrade",
]);

// Claude Code assumes 1M tokens for a model it does not know; behavesAs gives 200k.
export const CLAUDE_BEHAVES_AS_CONTEXT_TOKENS = 200_000;

/**
 * `behavesAs` makes Claude Code treat a non-Claude ID as a model it knows. It then
 * ignores CLAUDE_CODE_MAX_CONTEXT_TOKENS and lowers xhigh effort to high, so leave
 * it out when either was requested. When only xhigh was, declare the window that
 * behavesAs would have implied. Claude models ignore that variable unless
 * DISABLE_COMPACT is set, so do not declare it then.
 */
export function resolvePickerCapabilities(options: {
  effort: string | null;
  hasContextWindow: boolean;
  compactDisabled: boolean;
}): { omitBehavesAs: boolean; contextTokens: number | null } {
  if (options.hasContextWindow) {
    return { omitBehavesAs: true, contextTokens: null };
  }
  const wantsXhigh = options.effort?.trim().toLowerCase() === "xhigh";
  return {
    omitBehavesAs: wantsXhigh,
    contextTokens:
      wantsXhigh && !options.compactDisabled ? CLAUDE_BEHAVES_AS_CONTEXT_TOKENS : null,
  };
}

export function isClaudeSubcommand(arg: string | undefined): boolean {
  return arg !== undefined && CLAUDE_NON_INTERACTIVE_SUBCOMMANDS.has(arg);
}

// Flags that always consume the next argument.
const CLAUDE_VALUE_FLAGS = new Set([
  "--agent",
  "--agents",
  "--append-system-prompt",
  "--append-system-prompt-file",
  "--autocompact",
  "--debug-file",
  "--effort",
  "--environment",
  "--fallback-model",
  "--input-format",
  "--json-schema",
  "--max-budget-usd",
  "--max-turns",
  "--model",
  "-n",
  "--name",
  "--output-format",
  "--permission-mode",
  "--permission-prompt-tool",
  "--permission-prompts",
  "--plugin-dir",
  "--plugin-url",
  "--remote-control-session-name-prefix",
  "--session-id",
  "--setting-sources",
  "--settings",
  "--system-prompt",
  "--system-prompt-file",
  "--system-prompt-snapshot",
]);

// Flags whose value is optional: a following flag is never their value.
const CLAUDE_OPTIONAL_VALUE_FLAGS = new Set([
  "-d",
  "--debug",
  "--from-pr",
  "--prompt-suggestions",
  "--remote-control",
  "-r",
  "--resume",
  "--teleport",
  "-w",
  "--worktree",
]);

// Flags that consume every following argument up to the next flag.
const CLAUDE_VARIADIC_FLAGS = new Set([
  "--add-dir",
  "--allowedTools",
  "--allowed-tools",
  "--betas",
  "--disallowedTools",
  "--disallowed-tools",
  "--file",
  "--mcp-config",
  "--tools",
]);

export interface ClaudeModelPickerOption {
  model: string;
  label: string;
  description: string;
  behavesAs?: string;
}

export interface ClaudeModelPickerData {
  settingsJson: string;
  defaultModel: string;
  hasClaudeModels: boolean;
}

export interface ProviderModel {
  id: string;
  name?: string;
  context_length?: number;
  supported_endpoints?: string[];
}

export function formatModelsUsage(program: CliProgram = "ccmd"): string {
  const isCxmd = program === "cxmd";
  const defaultDesc = isCxmd
    ? "By default, shows only models compatible with Codex CLI (/responses)."
    : "By default, shows only models compatible with Claude Code (/messages).";
  const claudeDesc = isCxmd
    ? "Show /messages-compatible models for Claude Code."
    : "Show /messages-compatible models (default).";
  const codexDesc = isCxmd
    ? "Show /responses-compatible models for Codex CLI (default)."
    : "Show /responses-compatible models for Codex CLI.";
  return `Usage: ${program} models [options]

List models available from the configured Command Code provider endpoint.
${defaultDesc}

Options:
  --claude     ${claudeDesc}
  --codex      ${codexDesc}
  --all        Show all models regardless of supported endpoints.
  --json       Output raw filtered JSON.
  -h, --help   Show this help message and exit.
`;
}

export function buildModelsUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    parsed.pathname = cleanPath.endsWith("/v1")
      ? `${cleanPath}/models`
      : `${cleanPath}/v1/models`;
    return parsed.toString();
  } catch {
    const trimmed = baseUrl.replace(/\/+$/, "");
    if (trimmed.endsWith("/v1")) {
      return `${trimmed}/models`;
    }
    return `${trimmed}/v1/models`;
  }
}

export function filterModels(
  models: readonly ProviderModel[],
  target: ModelsTarget,
): ProviderModel[] {
  const objects = models.filter(
    (m): m is ProviderModel => typeof m === "object" && m !== null,
  );
  if (target === "all") {
    return objects;
  }
  const hasEndpointMetadata = objects.some((m) =>
    Array.isArray(m.supported_endpoints),
  );
  if (!hasEndpointMetadata) {
    return objects;
  }
  const requiredEndpoint = target === "codex" ? "/responses" : "/messages";
  return objects.filter(
    (m) =>
      Array.isArray(m.supported_endpoints) &&
      m.supported_endpoints.includes(requiredEndpoint),
  );
}

export function formatContextLength(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n) || n <= 0) {
    return "-";
  }
  // 999_500+ rounds up to 1000k, so show it as 1M.
  if (n >= 999_500) {
    const millions = Math.round(n / 100_000) / 10;
    return Number.isInteger(millions) ? `${millions}M` : `${millions.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    return `${Math.round(n / 1_000)}k`;
  }
  return String(n);
}

export function formatModelsTable(
  models: readonly ProviderModel[],
  target: ModelsTarget,
  program: CliProgram = "ccmd",
): string {
  const filtered = filterModels(models, target);
  if (filtered.length === 0) {
    if (target === "all") {
      return "No models returned by provider.\n";
    }
    const endpoint = target === "codex" ? "/responses" : "/messages";
    return `No ${endpoint}-compatible models found (try \`${program} models --all\`).\n`;
  }

  const rows = filtered.map((m) => ({
    id: stripControlChars(typeof m.id === "string" ? m.id : String(m.id ?? "")),
    ctx: formatContextLength(m.context_length),
    name: stripControlChars(typeof m.name === "string" ? m.name : ""),
  }));

  const idWidth = Math.max("MODEL ID".length, ...rows.map((r) => r.id.length));
  const ctxWidth = Math.max("CONTEXT".length, ...rows.map((r) => r.ctx.length));

  const lines: string[] = [
    `${"MODEL ID".padEnd(idWidth)}  ${"CONTEXT".padEnd(ctxWidth)}  NAME`,
    `${"-".repeat(idWidth)}  ${"-".repeat(ctxWidth)}  ----`,
  ];
  for (const row of rows) {
    lines.push(
      `${row.id.padEnd(idWidth)}  ${row.ctx.padEnd(ctxWidth)}  ${row.name}`.trimEnd(),
    );
  }
  return lines.join("\n") + "\n";
}

export async function runModelsCommand(options: {
  program?: CliProgram;
  target: ModelsTarget;
  json: boolean;
  help: boolean;
  baseUrl: string;
  token?: string | null;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchFn?: typeof fetch;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}): Promise<number> {
  const stdout = options.stdout ?? ((t: string) => process.stdout.write(t));
  const stderr = options.stderr ?? ((t: string) => process.stderr.write(t));
  const program: CliProgram = options.program ?? "ccmd";

  if (options.help) {
    stdout(formatModelsUsage(program));
    return 0;
  }

  const urlCheck = validateBaseUrl(
    options.baseUrl,
    options.env ?? process.env,
    options.platform ?? process.platform,
  );
  if (!urlCheck.ok) {
    stderr(`${program}: ${stripControlChars(urlCheck.message)}\n`);
    return 1;
  }

  const url = buildModelsUrl(urlCheck.url);
  const safeUrl = stripControlChars(redactUrlCredentials(url));
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const result = await fetchJson({ url, headers, timeoutMs: 15_000, fetchFn });
  if (result.kind !== "ok") {
    const detail =
      result.kind === "http"
        ? `HTTP ${result.status} ${result.statusText}`
        : result.message;
    stderr(
      `${program}: ${result.kind === "body" ? "invalid JSON from" : "failed to fetch models from"} ${safeUrl}: ${stripControlChars(detail).trim()}\n`,
    );
    return 1;
  }
  const payload = result.payload;

  const data =
    typeof payload === "object" &&
    payload !== null &&
    Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: ProviderModel[] }).data)
      : null;

  if (data === null) {
    stderr(`${program}: unexpected response shape from ${safeUrl} (expected { data: [...] })\n`);
    return 1;
  }

  if (options.json) {
    const filtered = filterModels(data, options.target);
    stdout(JSON.stringify({ object: "list", data: filtered }, null, 2) + "\n");
    return 0;
  }

  stdout(formatModelsTable(data, options.target, program));
  return 0;
}

export function isModelPickerDisabled(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const raw = getEnvValue(env, "CCMD_NO_MODEL_PICKER", platform);
  if (raw === undefined) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function shouldInjectClaudeModelPicker(
  claudeArgs: readonly string[],
  options?: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    stdinIsTTY?: boolean;
    stdoutIsTTY?: boolean;
  },
): boolean {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  if (isModelPickerDisabled(env, platform)) {
    return false;
  }
  const stdinIsTTY = options?.stdinIsTTY ?? Boolean(process.stdin.isTTY);
  const stdoutIsTTY = options?.stdoutIsTTY ?? Boolean(process.stdout.isTTY);
  if (!stdinIsTTY || !stdoutIsTTY) {
    return false;
  }
  let checkedFirstPositional = false;
  for (let i = 0; i < claudeArgs.length; i++) {
    const arg = claudeArgs[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      break;
    }
    if (
      arg === "-p" ||
      arg === "--print" ||
      arg === "-h" ||
      arg === "--help" ||
      arg === "-v" ||
      arg === "-V" ||
      arg === "--version" ||
      arg === "--bare" ||
      arg === "--settings" ||
      arg.startsWith("--settings=") ||
      arg === "--desktop" ||
      arg === "--cloud" ||
      arg.startsWith("--cloud=") ||
      arg === "--bg" ||
      arg === "--background" ||
      /^-[cphv]*[phv][cphv]*$/.test(arg)
    ) {
      return false;
    }
    if (CLAUDE_VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
    if (CLAUDE_OPTIONAL_VALUE_FLAGS.has(arg)) {
      if (!(claudeArgs[i + 1] ?? "-").startsWith("-")) {
        i += 1;
      }
      continue;
    }
    if (CLAUDE_VARIADIC_FLAGS.has(arg)) {
      while (!(claudeArgs[i + 1] ?? "-").startsWith("-")) {
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    if (!checkedFirstPositional) {
      checkedFirstPositional = true;
      if (isClaudeSubcommand(arg)) {
        return false;
      }
    }
  }
  return true;
}

const CLAUDE_FAMILY_ORDER = ["opus", "fable", "sonnet", "haiku"] as const;

function getClaudeFamilyPriority(id: string): number {
  const normalized = id.trim().toLowerCase().replace(/^anthropic\//, "");
  for (let i = 0; i < CLAUDE_FAMILY_ORDER.length; i++) {
    if (normalized.startsWith(`claude-${CLAUDE_FAMILY_ORDER[i]}-`)) {
      return i;
    }
  }
  return CLAUDE_FAMILY_ORDER.length;
}

function parseClaudeVersion(id: string): { major: number; minor: number; date: number } {
  const normalized = id.trim().toLowerCase().replace(/^anthropic\//, "");
  const match = /^claude-(?:opus|fable|sonnet|haiku)-([0-9]+(?:[.-][0-9]+)*)/.exec(
    normalized,
  );
  if (!match || match[1] === undefined) {
    return { major: 0, minor: 0, date: 0 };
  }
  const parts = match[1].split(/[.-]/);
  const major = Number(parts[0] ?? "0");
  let minor = 0;
  let date = 0;
  if (parts.length >= 2) {
    const second = parts[1] ?? "";
    if (/^\d{8}$/.test(second)) {
      date = Number(second);
    } else {
      minor = Number(second);
      const third = parts[2] ?? "";
      if (/^\d{8}$/.test(third)) {
        date = Number(third);
      }
    }
  }
  return { major, minor, date };
}

function compareClaudeVersionsDesc(aId: string, bId: string): number {
  const aVer = parseClaudeVersion(aId);
  const bVer = parseClaudeVersion(bId);
  if (aVer.major !== bVer.major) {
    return bVer.major - aVer.major;
  }
  if (aVer.minor !== bVer.minor) {
    return bVer.minor - aVer.minor;
  }
  // Prefer rolling/undated ID (date === 0) over dated snapshot for the same major.minor.
  if (aVer.date === 0 && bVer.date !== 0) {
    return -1;
  }
  if (aVer.date !== 0 && bVer.date === 0) {
    return 1;
  }
  return bVer.date - aVer.date;
}

export function orderClaudePickerModels(
  models: readonly ProviderModel[],
  options?: { selectedModel?: string | null },
): ProviderModel[] {
  const filtered = filterModels(models, "claude");
  const seen = new Set<string>();
  const claudeModels: Array<{ id: string; model: ProviderModel; index: number }> = [];
  const nonClaudeModels: ProviderModel[] = [];

  for (let i = 0; i < filtered.length; i++) {
    const m = filtered[i];
    if (!m) {
      continue;
    }
    const id = stripControlChars(typeof m.id === "string" ? m.id : "").trim();
    if (id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    if (isClaudeModelId(id)) {
      claudeModels.push({ id, model: { ...m, id }, index: i });
    } else {
      nonClaudeModels.push({ ...m, id });
    }
  }

  const featured: ProviderModel[] = [];
  const featuredIds = new Set<string>();
  for (let famIdx = 0; famIdx < CLAUDE_FAMILY_ORDER.length; famIdx++) {
    const candidates = claudeModels
      .filter((entry) => getClaudeFamilyPriority(entry.id) === famIdx)
      .sort((a, b) => compareClaudeVersionsDesc(a.id, b.id) || a.index - b.index);
    const newest = candidates[0];
    if (newest !== undefined) {
      featured.push(newest.model);
      featuredIds.add(newest.id);
    }
  }

  const remainingClaude = claudeModels
    .filter((entry) => !featuredIds.has(entry.id))
    .sort(
      (a, b) =>
        getClaudeFamilyPriority(a.id) - getClaudeFamilyPriority(b.id) ||
        compareClaudeVersionsDesc(a.id, b.id) ||
        a.index - b.index,
    )
    .map((entry) => entry.model);

  const combined = [...featured, ...nonClaudeModels, ...remainingClaude];
  const selected = options?.selectedModel
    ? stripControlChars(options.selectedModel).trim()
    : "";
  if (selected.length > 0 && !featuredIds.has(selected)) {
    const existingIdx = combined.findIndex((m) => m.id === selected);
    if (existingIdx !== -1) {
      const [picked] = combined.splice(existingIdx, 1);
      if (picked) {
        combined.splice(featured.length, 0, picked);
      }
    } else {
      combined.splice(featured.length, 0, { id: selected, name: selected });
    }
  }

  return combined.slice(0, CLAUDE_MODEL_PICKER_MAX_OPTIONS);
}

export function buildClaudeModelPickerData(
  models: readonly ProviderModel[],
  options?: {
    platform?: NodeJS.Platform;
    selectedModel?: string | null;
    omitBehavesAs?: boolean;
  },
): ClaudeModelPickerData | null {
  const ordered = orderClaudePickerModels(models, {
    selectedModel: options?.selectedModel,
  });
  if (ordered.length === 0) {
    return null;
  }

  const hasClaudeModels = ordered.some((m) => isClaudeModelId(m.id));
  const rows: ClaudeModelPickerOption[] = ordered.map((m) => {
    const model = stripControlChars(m.id).trim();
    const rawLabel = stripControlChars(typeof m.name === "string" ? m.name : "").trim();
    const label = (rawLabel.length > 0 ? rawLabel : model).slice(0, 80);
    const ctx = formatContextLength(m.context_length);
    const description = (
      `Command Code · ${model}` + (ctx !== "-" ? ` · ${ctx} ctx` : "")
    ).slice(0, 120);
    const row: ClaudeModelPickerOption = { model, label, description };
    if (!options?.omitBehavesAs && !isClaudeModelId(model)) {
      row.behavesAs = CLAUDE_NON_CLAUDE_BEHAVES_AS;
    }
    return row;
  });

  const maxBytes = (options?.platform ?? process.platform) === "win32" ? 6_000 : 32_000;
  let json = JSON.stringify({
    modelPicker: { options: rows, replaceBuiltInOptions: true },
  });
  while (Buffer.byteLength(json, "utf8") > maxBytes && rows.length > 0) {
    rows.pop();
    json = JSON.stringify({
      modelPicker: { options: rows, replaceBuiltInOptions: true },
    });
  }
  if (rows.length === 0) {
    return null;
  }
  const cleanSelected = options?.selectedModel
    ? stripControlChars(options.selectedModel).trim()
    : "";
  const defaultModel = cleanSelected.length > 0 ? cleanSelected : rows[0]!.model;
  return { settingsJson: json, defaultModel, hasClaudeModels };
}

export function buildClaudeModelPickerSettingsJson(
  models: readonly ProviderModel[],
  options?: { platform?: NodeJS.Platform; selectedModel?: string | null },
): string | null {
  return buildClaudeModelPickerData(models, options)?.settingsJson ?? null;
}

export function prepareClaudeModelPickerTempFile(
  pickerJson: string,
): { filePath: string; cleanup: () => void } | null {
  let tmpDir: string | null = null;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-claude-picker-"));
    const filePath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(filePath, pickerJson, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    const dirToClean = tmpDir;
    return {
      filePath,
      cleanup: () => {
        try {
          fs.rmSync(dirToClean, { recursive: true, force: true });
        } catch {}
      },
    };
  } catch {
    if (tmpDir !== null) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
    return null;
  }
}

export async function fetchClaudeModelPickerData(options: {
  baseUrl: string;
  token?: string | null;
  selectedModel?: string | null;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  omitBehavesAs?: boolean;
}): Promise<ClaudeModelPickerData | null> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const urlCheck = validateBaseUrl(options.baseUrl, env, platform);
  if (!urlCheck.ok) {
    return null;
  }

  const url = buildModelsUrl(urlCheck.url);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const result = await fetchJson({
    url,
    headers,
    timeoutMs: options.timeoutMs ?? CLAUDE_MODEL_PICKER_TIMEOUT_MS,
    fetchFn,
  });
  if (result.kind !== "ok") {
    return null;
  }
  const payload = result.payload;

  const data =
    typeof payload === "object" &&
    payload !== null &&
    Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: ProviderModel[] }).data)
      : null;

  if (data === null) {
    return null;
  }

  return buildClaudeModelPickerData(data, {
    platform,
    selectedModel: options.selectedModel,
    omitBehavesAs: options.omitBehavesAs,
  });
}

export async function fetchClaudeModelPickerSettingsJson(options: {
  baseUrl: string;
  token?: string | null;
  selectedModel?: string | null;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<string | null> {
  const data = await fetchClaudeModelPickerData(options);
  return data?.settingsJson ?? null;
}
