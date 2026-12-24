import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildWindowsCmdSpawn,
  deleteEnvKeyCaseAware,
  fetchJson,
  getEnvValue,
  isExecutableFile,
  isWindowsBatchFile,
  isZdrHeaderValueTruthy,
  parseCustomHeaderLines,
  redactUrlCredentials,
  resolveExecutable,
  setEnvCaseAware,
  shellQuote,
  stripControlChars,
  validateBaseUrl,
} from "./env";
import {
  type ProviderModel,
  buildModelsUrl,
  filterModels,
  formatContextLength,
  isModelPickerDisabled,
} from "./models";
import { TOKEN_ENV_VARS } from "./secrets";

export const CODEX_PROVIDER_ID = "ccmd";
export const TESTED_MIN_CODEX_VERSION = "0.179.0";
export const CODEX_API_KEY_ENV = "CCMD_CODEX_API_KEY";
export const CODEX_HEADER_ENV_PREFIX = "CCMD_CODEX_SECRET_HEADER_";
export const LEGACY_CODEX_HEADER_ENV_PREFIX = "CCMD_CODEX_HEADER_";
export const CODEX_DEAD_CHATGPT_BASE_URL = "http://127.0.0.1:9/backend-api/";
export const CODEX_MODEL_CATALOG_TIMEOUT_MS = 1_500;
export const CODEX_BUNDLED_MODELS_TIMEOUT_MS = 3_000;
export const CODEX_MODEL_CATALOG_MAX_MODELS = 200;
export const CODEX_MODEL_CATALOG_MAX_BYTES = 8 * 1024 * 1024;
const CODEX_MAX_VALID_CONTEXT_TOKENS = 100_000_000;

const CODEX_VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "-m",
  "--model",
  "-p",
  "--profile",
  "-s",
  "--sandbox",
  "-a",
  "--ask-for-approval",
  "-C",
  "--cd",
  "-i",
  "--image",
  "--add-dir",
  "--enable",
  "--disable",
  "--env",
  "--local-provider",
  "--remote",
  "--remote-auth-token-env",
]);

const CODEX_NON_INTERACTIVE_SUBCOMMANDS = new Set([
  "exec",
  "e",
  "review",
  "login",
  "logout",
  "mcp",
  "plugin",
  "app-server",
  "remote-control",
  "app",
  "completion",
  "update",
  "doctor",
  "sandbox",
  "debug",
  "queue",
  "archive",
  "delete",
  "migrate-rollouts",
  "migrate-nfs-db",
  "unarchive",
  "exec-server",
  "features",
  "help",
]);

const DEFAULT_CODEX_REASONING_LEVELS = [
  { effort: "low", description: "Fast responses with lighter reasoning" },
  { effort: "medium", description: "Balanced speed and reasoning depth" },
  { effort: "high", description: "Greater reasoning depth for complex problems" },
  { effort: "xhigh", description: "Extra high reasoning depth for hard problems" },
] as const;

export const CODEX_EFFORT_LEVELS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
] as const;
export type CodexEffortLevel = (typeof CODEX_EFFORT_LEVELS)[number];

export const UNSET_CODEX_CHILD_ENV_VARS = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_ORGANIZATION",
  "OPENAI_PROJECT",
  "OPENAI_IDENTITY_TOKEN_FILE",
  "OPENAI_IDENTITY_TOKEN_SOURCE",
  "OPENAI_FEDERATION_RULE_ID",
  "OPENAI_SPIFFE_AUDIENCE",
  "OPENAI_WORKLOAD_IDENTITY_CONTEXT",
  "CODEX_API_KEY",
  "CODEX_ACCESS_TOKEN",
  "CODEX_GUARDIAN_DECISIONS_API_KEY",
  "CODEX_EXEC_SERVER_URL",
  "CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
] as const;

export interface CodexHeaderBinding {
  name: string;
  envVar: string;
  value: string;
}

export interface ResolvedCodexHeaders {
  sendZdrHeader: boolean;
  envHeaders: CodexHeaderBinding[];
}

export function parseCodexEffortLevel(raw: string): CodexEffortLevel | null {
  const normalized = raw.trim().toLowerCase();
  if ((CODEX_EFFORT_LEVELS as readonly string[]).includes(normalized)) {
    return normalized as CodexEffortLevel;
  }
  return null;
}

export function buildCodexBaseUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    parsed.pathname = cleanPath.endsWith("/v1") ? cleanPath : `${cleanPath}/v1`;
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      const user =
        parsed.username.toLowerCase() === "%3credacted%3e"
          ? "<redacted>"
          : parsed.username;
      const auth =
        parsed.password.length > 0 ? `${user}:${parsed.password}` : user;
      return `${parsed.protocol}//${auth}@${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    return parsed.toString();
  } catch {
    const trimmed = baseUrl.replace(/\/+$/, "");
    if (trimmed.endsWith("/v1")) {
      return trimmed;
    }
    return `${trimmed}/v1`;
  }
}

export function hasCodexProfileFlag(codexArgs: readonly string[]): boolean {
  for (let i = 0; i < codexArgs.length; i++) {
    const arg = codexArgs[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      break;
    }
    if (
      arg === "-p" ||
      arg === "--profile" ||
      arg.startsWith("--profile=") ||
      (arg.startsWith("-p") && arg.length > 2)
    ) {
      return true;
    }
    if (CODEX_VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
  }
  return false;
}

export function tomlBasicString(value: string): string {
  if (value.includes("\0")) {
    throw new Error("cannot encode NUL byte in TOML string");
  }
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] ?? "";
    const code = value.charCodeAt(i);
    if (ch === "\\") {
      out += "\\\\";
    } else if (ch === '"') {
      out += '\\"';
    } else if (ch === "\b") {
      out += "\\b";
    } else if (ch === "\f") {
      out += "\\f";
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else if (code < 0x20 || code === 0x7f) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      out += ch;
    }
  }
  out += '"';
  return out;
}

export function tomlKeySegment(key: string): string {
  if (key.length === 0 || /[\s\x00-\x1f\x7f]/.test(key)) {
    throw new Error(`invalid TOML key segment '${key}'`);
  }
  if (/^[A-Za-z0-9_-]+$/.test(key)) {
    return key;
  }
  return tomlBasicString(key);
}

export function resolveCodexCustomHeaders(
  parentEnv: NodeJS.ProcessEnv,
  zdr: boolean,
  platform: NodeJS.Platform = process.platform,
): ResolvedCodexHeaders {
  const raw = getEnvValue(parentEnv, "COMMAND_CODE_CUSTOM_HEADERS", platform);
  const parsed = parseCustomHeaderLines(raw);
  let sendZdrHeader = zdr;
  const envHeaders: CodexHeaderBinding[] = [];

  for (const entry of parsed) {
    if (!/^[A-Za-z0-9-]+$/.test(entry.name)) {
      throw new Error(
        `invalid header name '${stripControlChars(entry.name)}' in COMMAND_CODE_CUSTOM_HEADERS`,
      );
    }
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(entry.value)) {
      throw new Error(
        `header value for '${stripControlChars(entry.name)}' in COMMAND_CODE_CUSTOM_HEADERS contains control characters`,
      );
    }
    if (entry.name.toLowerCase() === "x-cmd-zdr") {
      if (isZdrHeaderValueTruthy(entry.value)) {
        sendZdrHeader = true;
      }
      continue;
    }
    const envVar = `${CODEX_HEADER_ENV_PREFIX}${envHeaders.length}`;
    envHeaders.push({ name: entry.name, envVar, value: entry.value });
  }

  return { sendZdrHeader, envHeaders };
}

export interface CodexConfigArgsOptions {
  baseUrl: string;
  model: string | null;
  subagentModel?: string | null;
  reviewModel?: string | null;
  pinTiers?: boolean;
  effort?: CodexEffortLevel | null;
  maxContextTokens?: number | null;
  modelCatalogPath?: string | null;
  headers: ResolvedCodexHeaders;
}

export function buildCodexConfigArgs(options: CodexConfigArgsOptions): string[] {
  const v1BaseUrl = buildCodexBaseUrl(options.baseUrl);
  const prefix = `model_providers.${CODEX_PROVIDER_ID}`;
  const args: string[] = [
    "-c",
    `model_provider=${tomlBasicString(CODEX_PROVIDER_ID)}`,
    "-c",
    `${prefix}.name="Command Code"`,
    "-c",
    `${prefix}.base_url=${tomlBasicString(v1BaseUrl)}`,
    "-c",
    `${prefix}.wire_api="responses"`,
    "-c",
    `${prefix}.env_key=${tomlBasicString(CODEX_API_KEY_ENV)}`,
    "-c",
    `${prefix}.supports_websockets=false`,
    "-c",
    `${prefix}.requires_openai_auth=false`,
    "-c",
    'cli_auth_credentials_store="ephemeral"',
    "-c",
    "analytics.enabled=false",
    "-c",
    "feedback.enabled=false",
    "-c",
    "check_for_update_on_startup=false",
    "-c",
    `chatgpt_base_url=${tomlBasicString(CODEX_DEAD_CHATGPT_BASE_URL)}`,
    "-c",
    'otel.exporter="none"',
    "-c",
    'otel.trace_exporter="none"',
    "-c",
    'otel.metrics_exporter="none"',
    "-c",
    "features.apps=false",
    "-c",
    "features.remote_plugin=false",
    "-c",
    "features.plugin_sharing=false",
    "-c",
    "features.recommended_plugins=false",
    "-c",
    "features.tool_suggest=false",
    "-c",
    "features.in_app_updates=false",
    "-c",
    "features.daemon_updates=false",
    "-c",
    "features.daemon_auto_start=false",
  ];

  if (options.headers.sendZdrHeader) {
    args.push("-c", `${prefix}.http_headers.x-cmd-zdr="1"`);
  }
  for (const hdr of options.headers.envHeaders) {
    args.push(
      "-c",
      `${prefix}.env_http_headers.${tomlKeySegment(hdr.name)}=${tomlBasicString(hdr.envVar)}`,
    );
  }

  // Codex passes its whole environment to shell tools, so blank ccmd's secrets there.
  // `set` keys merge with the user's policy; `exclude`/`filters` would replace theirs.
  for (const envVar of [
    CODEX_API_KEY_ENV,
    ...options.headers.envHeaders.map((hdr) => hdr.envVar),
  ]) {
    args.push("-c", `shell_environment_policy.set.${envVar}=""`);
  }

  if (options.model !== null) {
    args.push("-c", `model=${tomlBasicString(options.model)}`);
  }
  if (options.effort !== undefined && options.effort !== null) {
    args.push("-c", `model_reasoning_effort=${tomlBasicString(options.effort)}`);
  }
  if (options.maxContextTokens !== undefined && options.maxContextTokens !== null) {
    args.push("-c", `model_context_window=${options.maxContextTokens}`);
  }

  const effectiveReview =
    options.reviewModel ?? (options.pinTiers && options.model !== null ? options.model : null);
  const effectiveSubagent =
    options.subagentModel ?? (options.pinTiers && options.model !== null ? options.model : null);

  if (effectiveReview !== null) {
    args.push("-c", `review_model=${tomlBasicString(effectiveReview)}`);
  }
  if (effectiveSubagent !== null) {
    args.push(
      "-c",
      `agents.default_subagent_model=${tomlBasicString(effectiveSubagent)}`,
    );
  }
  if (options.modelCatalogPath) {
    args.push(
      "-c",
      `model_catalog_json=${tomlBasicString(options.modelCatalogPath)}`,
    );
  }

  return args;
}

export interface BuildCodexChildEnvOptions {
  token: string;
  headers: ResolvedCodexHeaders;
  platform?: NodeJS.Platform;
}

export function buildCodexChildEnv(
  parentEnv: NodeJS.ProcessEnv,
  options: BuildCodexChildEnvOptions,
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const childEnv: NodeJS.ProcessEnv = { ...parentEnv };

  for (const key of UNSET_CODEX_CHILD_ENV_VARS) {
    deleteEnvKeyCaseAware(childEnv, key, platform);
  }
  for (const key of TOKEN_ENV_VARS) {
    deleteEnvKeyCaseAware(childEnv, key, platform);
  }
  deleteEnvKeyCaseAware(childEnv, "COMMAND_CODE_CUSTOM_HEADERS", platform);
  deleteEnvKeyCaseAware(childEnv, CODEX_API_KEY_ENV, platform);

  const prefixes = [CODEX_HEADER_ENV_PREFIX, LEGACY_CODEX_HEADER_ENV_PREFIX];
  for (const existingKey of Object.keys(childEnv)) {
    const shouldDrop = prefixes.some((prefix) =>
      platform === "win32"
        ? existingKey.toLowerCase().startsWith(prefix.toLowerCase())
        : existingKey.startsWith(prefix),
    );
    if (shouldDrop) {
      delete childEnv[existingKey];
    }
  }

  setEnvCaseAware(childEnv, CODEX_API_KEY_ENV, options.token, platform);
  for (const hdr of options.headers.envHeaders) {
    setEnvCaseAware(childEnv, hdr.envVar, hdr.value, platform);
  }

  return childEnv;
}

export interface FormatCodexDryRunOptions {
  program?: "ccmd" | "cxmd";
  tokenSource: string;
  baseUrl: string;
  model: string | null;
  subagentModel?: string | null;
  reviewModel?: string | null;
  pinTiers?: boolean;
  effort?: CodexEffortLevel | null;
  maxContextTokens?: number | null;
  modelCatalogNote?: boolean;
  headers: ResolvedCodexHeaders;
  codexArgs: readonly string[];
}

export function formatCodexDryRun(options: FormatCodexDryRunOptions): string {
  const headerLine =
    options.program === "cxmd"
      ? "# cxmd dry-run (no command executed)"
      : "# ccmd codex dry-run (no command executed)";
  const lines: string[] = [
    headerLine,
    `# token source: ${stripControlChars(options.tokenSource)}`,
    `${CODEX_API_KEY_ENV}='<redacted>'`,
    `unset ${[...UNSET_CODEX_CHILD_ENV_VARS, ...TOKEN_ENV_VARS, "COMMAND_CODE_CUSTOM_HEADERS"].join(" ")}`,
  ];
  if (options.modelCatalogNote) {
    lines.push(
      "# interactive /model picker: fetches /v1/models and passes temp model_catalog_json on TTY launch (disable with CCMD_NO_MODEL_PICKER=1)",
    );
  }

  for (const hdr of options.headers.envHeaders) {
    lines.push(`${hdr.envVar}='<redacted>'  # (${hdr.name})`);
  }

  const configArgs = buildCodexConfigArgs({
    baseUrl: redactUrlCredentials(options.baseUrl),
    model: options.model,
    subagentModel: options.subagentModel,
    reviewModel: options.reviewModel,
    pinTiers: options.pinTiers,
    effort: options.effort,
    maxContextTokens: options.maxContextTokens,
    headers: options.headers,
  });

  let execLine = "exec codex";
  for (const arg of [...configArgs, ...options.codexArgs]) {
    execLine += ` ${shellQuote(arg)}`;
  }
  lines.push(execLine);

  return lines.join("\n") + "\n";
}

export function resolveCodexExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir?: string,
): string | null {
  const onPath = resolveExecutable("codex", env, platform);
  if (onPath !== null) {
    return onPath;
  }

  const home =
    homeDir ||
    getEnvValue(env, "HOME", platform) ||
    (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) ||
    os.homedir();

  const fallbacks: string[] = [];
  if (platform === "win32") {
    if (home) {
      fallbacks.push(
        path.join(home, ".local", "bin", "codex.exe"),
        path.join(home, ".local", "bin", "codex.cmd"),
      );
    }
    const appData = getEnvValue(env, "APPDATA", platform);
    if (appData) {
      fallbacks.push(path.join(appData, "npm", "codex.cmd"));
    }
  } else {
    if (home) {
      fallbacks.push(path.join(home, ".local", "bin", "codex"));
    }
    fallbacks.push("/opt/homebrew/bin/codex", "/usr/local/bin/codex");
  }

  for (const candidate of fallbacks) {
    if (isExecutableFile(candidate, platform)) {
      return candidate;
    }
  }

  return null;
}

function collectCodexConfigCandidates(
  homeDir: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  const candidates: string[] = [];
  const codexHome =
    getEnvValue(env, "CODEX_HOME", platform) || path.join(homeDir, ".codex");
  candidates.push(path.join(codexHome, "config.toml"));
  candidates.push(path.join(codexHome, "managed_config.toml"));

  if (platform !== "win32") {
    candidates.push("/etc/codex/config.toml");
    candidates.push("/etc/codex/managed_config.toml");
  }

  let dir = path.resolve(cwd);
  for (;;) {
    candidates.push(path.join(dir, ".codex", "config.toml"));
    if (fs.existsSync(path.join(dir, ".git"))) {
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return candidates;
}

function parseTomlKeySegments(raw: string): string[] | null {
  const segments: string[] = [];
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && (raw[i] === " " || raw[i] === "\t")) {
      i += 1;
    }
    if (i >= len) {
      break;
    }
    const ch = raw[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let seg = "";
      let closed = false;
      while (i < len) {
        const c = raw[i];
        if (quote === '"' && c === "\\" && i + 1 < len) {
          seg += raw[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          closed = true;
          break;
        }
        seg += c ?? "";
        i += 1;
      }
      if (!closed) {
        return null;
      }
      segments.push(seg);
    } else {
      const start = i;
      while (i < len && /[A-Za-z0-9_-]/.test(raw[i] ?? "")) {
        i += 1;
      }
      if (i === start) {
        return null;
      }
      segments.push(raw.slice(start, i));
    }
    while (i < len && (raw[i] === " " || raw[i] === "\t")) {
      i += 1;
    }
    if (i < len) {
      if (raw[i] !== ".") {
        return null;
      }
      i += 1;
    }
  }
  return segments.length > 0 ? segments : null;
}

function splitTomlKv(line: string): { keyPath: string; value: string } | null {
  let i = 0;
  let inQuote: '"' | "'" | null = null;
  while (i < line.length) {
    const ch = line[i];
    if (inQuote !== null) {
      if (inQuote === '"' && ch === "\\" && i + 1 < line.length) {
        i += 2;
        continue;
      }
      if (ch === inQuote) {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === "=") {
      const segments = parseTomlKeySegments(line.slice(0, i).trim());
      if (segments === null) {
        return null;
      }
      return { keyPath: segments.join("."), value: line.slice(i + 1).trim() };
    } else if (ch === "#") {
      return null;
    }
    i += 1;
  }
  return null;
}

function scanCodexTomlFiles(
  candidates: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string[] {
  const seen = new Set<string>();
  const findings: string[] = [];

  for (const filePath of candidates) {
    const resolved = path.resolve(filePath);
    const dedupKey = platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);

    let raw: string;
    try {
      raw = fs.readFileSync(resolved, "utf8");
    } catch {
      continue;
    }

    const hits = new Set<string>();
    let section = "";
    let multilineDelim: '"""' | "'''" | null = null;

    for (const rawLine of raw.split(/\r?\n/)) {
      if (multilineDelim !== null) {
        const closeIdx = rawLine.indexOf(multilineDelim);
        if (closeIdx !== -1) {
          multilineDelim = null;
        }
        continue;
      }
      const trimmed = rawLine.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) {
        continue;
      }
      const headerMatch = /^\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/.exec(trimmed);
      if (headerMatch && headerMatch[1] !== undefined) {
        const segments = parseTomlKeySegments(headerMatch[1]);
        if (segments === null) {
          continue;
        }
        section = segments.join(".");
        if (
          section === `model_providers.${CODEX_PROVIDER_ID}` ||
          section.startsWith(`model_providers.${CODEX_PROVIDER_ID}.`) ||
          section === "model_providers.command_code" ||
          section.startsWith("model_providers.command_code.")
        ) {
          hits.add(`[${stripControlChars(section)}]`);
        }
        continue;
      }

      const kv = splitTomlKv(trimmed);
      if (kv === null) {
        continue;
      }
      const key = kv.keyPath;
      const safeKey = stripControlChars(key);

      if (kv.value.startsWith('"""') && kv.value.indexOf('"""', 3) === -1) {
        multilineDelim = '"""';
      } else if (kv.value.startsWith("'''") && kv.value.indexOf("'''", 3) === -1) {
        multilineDelim = "'''";
      }

      if (section === "") {
        if (
          key === "openai_base_url" ||
          key === "model_provider" ||
          key === "profile" ||
          key === "chatgpt_base_url" ||
          key === "model_catalog_json" ||
          key === "model_providers" ||
          key === "profiles" ||
          key === `model_providers.${CODEX_PROVIDER_ID}` ||
          key.startsWith(`model_providers.${CODEX_PROVIDER_ID}.`) ||
          key === "model_providers.command_code" ||
          key.startsWith("model_providers.command_code.") ||
          key.startsWith("profiles.")
        ) {
          hits.add(safeKey);
        }
      } else if (section === "model_providers") {
        if (
          key === CODEX_PROVIDER_ID ||
          key.startsWith(`${CODEX_PROVIDER_ID}.`) ||
          key === "command_code" ||
          key.startsWith("command_code.")
        ) {
          hits.add(`model_providers.${safeKey}`);
        }
      } else if (section === "profiles") {
        hits.add(`profiles.${safeKey}`);
      } else if (section.startsWith("profiles.")) {
        if (
          key === "model_provider" ||
          key === "model" ||
          key === "chatgpt_base_url" ||
          key === "model_reasoning_effort"
        ) {
          hits.add(`${stripControlChars(section)}.${safeKey}`);
        }
      } else if (
        section === `model_providers.${CODEX_PROVIDER_ID}` ||
        section.startsWith(`model_providers.${CODEX_PROVIDER_ID}.`) ||
        section === "model_providers.command_code" ||
        section.startsWith("model_providers.command_code.")
      ) {
        hits.add(`${stripControlChars(section)}.${safeKey}`);
      }
    }
    if (hits.size > 0) {
      findings.push(`${stripControlChars(filePath)} (${Array.from(hits).join(", ")})`);
    }
  }

  return findings;
}

export function scanCodexConfigConflicts(
  homeDir: string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  return scanCodexTomlFiles(
    collectCodexConfigCandidates(homeDir, cwd, env, platform),
    platform,
  );
}

export function scanCodexNamedProfileFiles(
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const codexHome =
    getEnvValue(env, "CODEX_HOME", platform) || path.join(homeDir, ".codex");
  const candidates: string[] = [];
  try {
    const entries = fs.readdirSync(codexHome).sort();
    for (const entry of entries) {
      if (
        entry.length > ".config.toml".length &&
        entry.toLowerCase().endsWith(".config.toml")
      ) {
        candidates.push(path.join(codexHome, entry));
      }
    }
  } catch {
    return [];
  }
  return scanCodexTomlFiles(candidates, platform);
}

function unquoteTomlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function extractCodexRequestedModels(codexArgs: readonly string[]): string[] {
  const models: string[] = [];
  const push = (val: string | undefined): void => {
    const clean = val ? stripControlChars(val).trim() : "";
    if (clean.length > 0 && !models.includes(clean)) {
      models.push(clean);
    }
  };
  const extractFromConfigExpr = (expr: string): void => {
    const m = /^\s*(?:"model"|'model'|model)\s*=\s*(.+)$/.exec(expr);
    if (m && m[1] !== undefined) {
      push(unquoteTomlScalar(m[1]));
    }
  };

  for (let i = 0; i < codexArgs.length; i++) {
    const arg = codexArgs[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      break;
    }
    if (arg === "-m" || arg === "--model") {
      push(codexArgs[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith("--model=")) {
      push(arg.slice("--model=".length));
      continue;
    }
    if (arg.startsWith("-m=")) {
      push(arg.slice("-m=".length));
      continue;
    }
    if (arg.startsWith("-m") && arg.length > 2) {
      push(arg.slice(2));
      continue;
    }
    if (arg === "-c" || arg === "--config") {
      const next = codexArgs[i + 1];
      if (next !== undefined) {
        extractFromConfigExpr(next);
      }
      i += 1;
      continue;
    }
    if (arg.startsWith("--config=")) {
      extractFromConfigExpr(arg.slice("--config=".length));
      continue;
    }
    if (arg.startsWith("-c") && arg.length > 2) {
      extractFromConfigExpr(arg.slice(2).replace(/^=/, ""));
      continue;
    }
    if (CODEX_VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
  }
  return models;
}

export function shouldInjectCodexModelCatalog(
  codexArgs: readonly string[],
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
  const setsCatalog = (expr: string): boolean =>
    /^\s*(?:"model_catalog_json"|'model_catalog_json'|model_catalog_json)\s*=/.test(
      expr,
    );
  let checkedFirstPositional = false;
  for (let i = 0; i < codexArgs.length; i++) {
    const arg = codexArgs[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      break;
    }
    if (
      arg === "-h" ||
      arg === "--help" ||
      arg === "-V" ||
      arg === "--version" ||
      arg === "--oss" ||
      arg === "--local-provider" ||
      arg.startsWith("--local-provider=") ||
      arg === "--remote" ||
      arg.startsWith("--remote=") ||
      arg === "--cloud" ||
      arg.startsWith("--cloud=")
    ) {
      return false;
    }
    if (arg === "-c" || arg === "--config") {
      const next = codexArgs[i + 1];
      if (next !== undefined && setsCatalog(next)) {
        return false;
      }
      i += 1;
      continue;
    }
    if (arg.startsWith("--config=") && setsCatalog(arg.slice("--config=".length))) {
      return false;
    }
    if (
      arg.startsWith("-c") &&
      arg.length > 2 &&
      setsCatalog(arg.slice(2).replace(/^=/, ""))
    ) {
      return false;
    }
    if (CODEX_VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    if (!checkedFirstPositional) {
      checkedFirstPositional = true;
      if (CODEX_NON_INTERACTIVE_SUBCOMMANDS.has(arg)) {
        return false;
      }
    }
  }
  return true;
}

function parseBundledModelsJson(raw: string): Record<string, unknown>[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Array.isArray((parsed as { models?: unknown }).models)
  ) {
    return null;
  }
  const entries = (parsed as { models: unknown[] }).models.filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === "object" && entry !== null && !Array.isArray(entry),
  );
  return entries.length > 0 ? entries : null;
}

export function readBundledCodexModels(
  codexPath: string,
  options?: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform },
): Record<string, unknown>[] | null {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  let command = codexPath;
  let args = ["debug", "models", "--bundled"];
  let windowsVerbatimArguments = false;
  if (isWindowsBatchFile(codexPath, platform)) {
    try {
      const cmdSpawn = buildWindowsCmdSpawn(codexPath, args, env);
      command = cmdSpawn.command;
      args = cmdSpawn.args;
      windowsVerbatimArguments = true;
    } catch {
      return null;
    }
  }
  const res = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    shell: false,
    windowsVerbatimArguments,
    timeout: CODEX_BUNDLED_MODELS_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
    env,
  });
  if (res.error !== undefined || res.status !== 0 || !res.stdout) {
    return null;
  }
  return parseBundledModelsJson(res.stdout);
}

export function readBundledCodexModelsAsync(
  codexPath: string,
  options?: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    signal?: AbortSignal;
  },
): Promise<Record<string, unknown>[] | null> {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  let command = codexPath;
  let args = ["debug", "models", "--bundled"];
  let windowsVerbatimArguments = false;
  if (isWindowsBatchFile(codexPath, platform)) {
    try {
      const cmdSpawn = buildWindowsCmdSpawn(codexPath, args, env);
      command = cmdSpawn.command;
      args = cmdSpawn.args;
      windowsVerbatimArguments = true;
    } catch {
      return Promise.resolve(null);
    }
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: Record<string, unknown>[] | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
      resolve(val);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "ignore"],
        shell: false,
        windowsVerbatimArguments,
        windowsHide: true,
        env,
      });
    } catch {
      resolve(null);
      return;
    }

    const killChild = (): void => {
      try {
        child.kill();
      } catch {}
    };
    const onAbort = (): void => {
      killChild();
      finish(null);
    };
    const timer = setTimeout(() => {
      killChild();
      finish(null);
    }, CODEX_BUNDLED_MODELS_TIMEOUT_MS);

    if (options?.signal?.aborted) {
      onAbort();
      return;
    }
    options?.signal?.addEventListener("abort", onAbort, { once: true });

    const maxBytes = 10 * 1024 * 1024;
    let totalBytes = 0;
    const chunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        killChild();
        finish(null);
        return;
      }
      chunks.push(buf);
    });
    child.once("error", () => finish(null));
    child.once("close", (code) => {
      if (code !== 0) {
        finish(null);
        return;
      }
      finish(parseBundledModelsJson(Buffer.concat(chunks).toString("utf8")));
    });
  });
}

function getBundledPriority(entry: Record<string, unknown>): number {
  return typeof entry.priority === "number" && Number.isFinite(entry.priority)
    ? entry.priority
    : Number.POSITIVE_INFINITY;
}

export function buildCodexModelCatalogJson(
  providerModels: readonly ProviderModel[],
  bundledModels: readonly Record<string, unknown>[],
  options?: { selectedModel?: string | null; selectedModels?: readonly (string | null | undefined)[] },
): string | null {
  const bundledBySlug = new Map<string, Record<string, unknown>>();
  for (const entry of bundledModels) {
    if (typeof entry.slug === "string" && entry.slug.trim().length > 0) {
      bundledBySlug.set(entry.slug.trim(), entry);
    }
  }

  const withInstructions = bundledModels.filter(
    (entry) =>
      typeof entry.base_instructions === "string" &&
      entry.base_instructions.length > 0,
  );
  const listedWithInstructions = withInstructions
    .filter((entry) => entry.visibility === "list")
    .sort((a, b) => getBundledPriority(a) - getBundledPriority(b));
  const defaultInstructionsSource =
    listedWithInstructions[0] ??
    withInstructions.sort((a, b) => getBundledPriority(a) - getBundledPriority(b))[0];
  const defaultInstructions =
    typeof defaultInstructionsSource?.base_instructions === "string"
      ? defaultInstructionsSource.base_instructions
      : null;
  if (defaultInstructions === null) {
    return null;
  }

  const findBundled = (id: string): Record<string, unknown> | undefined => {
    const exact = bundledBySlug.get(id);
    if (exact !== undefined) {
      return exact;
    }
    const slashIdx = id.indexOf("/");
    if (slashIdx !== -1) {
      return bundledBySlug.get(id.slice(slashIdx + 1));
    }
    return undefined;
  };

  const toCatalogEntry = (
    id: string,
    name: string | undefined,
    contextLength: number | undefined,
    priority: number,
    visibility: "list" | "hide",
  ): Record<string, unknown> => {
    const bundled = findBundled(id);
    const rawLabel = stripControlChars(typeof name === "string" ? name : "").trim();
    const displayName = (rawLabel.length > 0 ? rawLabel : id).slice(0, 80);
    const flooredCtx =
      typeof contextLength === "number" &&
      Number.isFinite(contextLength) &&
      contextLength > 0
        ? Math.floor(contextLength)
        : undefined;
    const validContextLen =
      flooredCtx !== undefined &&
      Number.isSafeInteger(flooredCtx) &&
      flooredCtx <= CODEX_MAX_VALID_CONTEXT_TOKENS
        ? flooredCtx
        : undefined;
    const ctx = formatContextLength(validContextLen);
    const description = (
      `Command Code · ${id}` + (ctx !== "-" ? ` · ${ctx} ctx` : "")
    ).slice(0, 120);

    if (bundled !== undefined) {
      const baseInstructions =
        typeof bundled.base_instructions === "string" &&
        bundled.base_instructions.length > 0
          ? bundled.base_instructions
          : defaultInstructions;
      const shouldBumpMaxCtx =
        validContextLen !== undefined &&
        typeof bundled.max_context_window === "number" &&
        bundled.max_context_window < validContextLen;
      return {
        ...bundled,
        slug: id,
        display_name: displayName,
        description,
        visibility,
        priority,
        base_instructions: baseInstructions,
        upgrade: null,
        availability_nux: null,
        ...(validContextLen !== undefined ? { context_window: validContextLen } : {}),
        ...(shouldBumpMaxCtx ? { max_context_window: validContextLen } : {}),
      };
    }

    return {
      slug: id,
      display_name: displayName,
      description,
      default_reasoning_level: "medium",
      supported_reasoning_levels: DEFAULT_CODEX_REASONING_LEVELS.map((r) => ({ ...r })),
      shell_type: "shell_command",
      visibility,
      supported_in_api: true,
      priority,
      base_instructions: defaultInstructions,
      supports_reasoning_summaries: false,
      support_verbosity: false,
      truncation_policy: { mode: "bytes", limit: 10_000 },
      supports_parallel_tool_calls: true,
      experimental_supported_tools: [],
      supports_search_tool: false,
      context_window: validContextLen ?? 272_000,
      effective_context_window_percent: 95,
    };
  };

  const filtered = filterModels(providerModels, "codex");
  const seen = new Set<string>();
  const ranked: Array<{
    model: ProviderModel;
    id: string;
    group: number;
    order: number;
    index: number;
  }> = [];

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
    const bundled = findBundled(id);
    ranked.push({
      model: m,
      id,
      group: bundled !== undefined ? 0 : 1,
      order: bundled !== undefined ? getBundledPriority(bundled) : i,
      index: i,
    });
  }

  ranked.sort((a, b) => a.group - b.group || a.order - b.order || a.index - b.index);

  const visibleEntries: Record<string, unknown>[] = ranked
    .slice(0, CODEX_MODEL_CATALOG_MAX_MODELS)
    .map((entry, idx) =>
      toCatalogEntry(
        entry.id,
        entry.model.name,
        entry.model.context_length,
        idx,
        "list",
      ),
    );

  const listedSlugs = new Set(visibleEntries.map((e) => String(e.slug)));
  const hiddenEntries: Record<string, unknown>[] = [];
  const requestedList = [
    ...(options?.selectedModel ? [options.selectedModel] : []),
    ...(options?.selectedModels ?? []),
  ];
  for (const rawModel of requestedList) {
    const selected = rawModel ? stripControlChars(rawModel).trim() : "";
    if (selected.length === 0 || listedSlugs.has(selected)) {
      continue;
    }
    listedSlugs.add(selected);
    hiddenEntries.push(
      toCatalogEntry(
        selected,
        undefined,
        undefined,
        visibleEntries.length + hiddenEntries.length,
        "hide",
      ),
    );
  }

  let json = JSON.stringify({ models: [...visibleEntries, ...hiddenEntries] });
  while (
    Buffer.byteLength(json, "utf8") > CODEX_MODEL_CATALOG_MAX_BYTES &&
    visibleEntries.length > 0
  ) {
    visibleEntries.pop();
    json = JSON.stringify({ models: [...visibleEntries, ...hiddenEntries] });
  }

  return visibleEntries.length + hiddenEntries.length > 0 ? json : null;
}

export async function prepareCodexModelCatalogFile(options: {
  baseUrl: string;
  token?: string | null;
  codexPath: string;
  selectedModel?: string | null;
  selectedModels?: readonly (string | null | undefined)[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchFn?: typeof fetch;
  readBundledFn?: (codexPath: string) => Record<string, unknown>[] | null;
  timeoutMs?: number;
}): Promise<{ filePath: string; cleanup: () => void } | null> {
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

  const bundledAbort = new AbortController();
  const bundledPromise = options.readBundledFn
    ? Promise.resolve(options.readBundledFn(options.codexPath))
    : readBundledCodexModelsAsync(options.codexPath, {
        env,
        platform,
        signal: bundledAbort.signal,
      });

  const result = await fetchJson({
    url,
    headers,
    timeoutMs: options.timeoutMs ?? CODEX_MODEL_CATALOG_TIMEOUT_MS,
    fetchFn,
  });
  const payload = result.kind === "ok" ? result.payload : null;
  const data =
    typeof payload === "object" &&
    payload !== null &&
    Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: ProviderModel[] }).data)
      : null;
  if (data === null) {
    bundledAbort.abort();
    await bundledPromise;
    return null;
  }
  const bundled = await bundledPromise;
  if (bundled === null) {
    return null;
  }

  const catalogJson = buildCodexModelCatalogJson(data, bundled, {
    selectedModel: options.selectedModel,
    selectedModels: options.selectedModels,
  });
  if (catalogJson === null) {
    return null;
  }

  let tmpDir: string | null = null;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-codex-catalog-"));
    const filePath = path.join(tmpDir, "catalog.json");
    fs.writeFileSync(filePath, catalogJson, {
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

export function formatCodexUsage(
  version: string,
  program: "ccmd" | "cxmd" = "ccmd",
): string {
  const isCxmd = program === "cxmd";
  const header = isCxmd
    ? `cxmd ${version} - Route OpenAI Codex CLI through a Command Code subscription

Usage:
  cxmd [options] [--] [codex-args...]
  cxmd auth <set|import|status|clear|help>
  cxmd models [--codex|--claude|--all] [--json]
  cxmd doctor [--codex|--claude] [--offline] [--json]
  cxmd completions <bash|zsh|fish|powershell|pwsh>

Launch OpenAI Codex CLI routed through Command Code's /v1/responses endpoint
purely via in-memory \`-c\` overrides. cxmd itself does not edit ~/.codex/config.toml
or ~/.codex/auth.json. Equivalent to \`ccmd codex\`.

Note: cxmd stops parsing its own flags at the first Codex argument, so place
cxmd options before Codex subcommands or flags. A leading \`--\` is stripped;
mid-command \`--\` (e.g., \`cxmd mcp add foo -- npx server\`) passes through.
Use \`cxmd -- doctor\` to run Codex's own doctor command.

Subcommands:
  auth set [--open]        Store your Command Code token in the OS secret store
                           (--open opens https://commandcode.ai/studio).
  auth import              Copy apiKey from ~/.commandcode/auth.json into OS store.
  auth status              Show whether a token is configured (never prints it).
  auth clear               Remove ccmd's stored token from the OS secret store.
  models                   List /responses models (default), --claude, or --all.
  doctor                   Diagnose Codex setup, config.toml, and API (default:
                           --codex). Pass --claude to diagnose Claude Code.
  completions              Print shell completions for both ccmd and cxmd.`
    : `ccmd ${version} codex - Route OpenAI Codex CLI through a Command Code subscription

Usage:
  ccmd codex [codex-launcher-options] [--] [codex-args...]
  cxmd [codex-launcher-options] [--] [codex-args...]

Launch Codex CLI routed through Command Code's /v1/responses endpoint purely via
in-memory \`-c\` overrides. ccmd itself does not edit ~/.codex/config.toml or
~/.codex/auth.json.
\`cxmd\` is the direct shorthand for \`ccmd codex\`.

Note: ccmd stops parsing its own flags at the first Codex argument, so place
ccmd options before Codex subcommands or flags. A leading \`--\` is stripped;
mid-command \`--\` (e.g., \`ccmd codex mcp add foo -- npx server\`) passes through.`;

  const examples = isCxmd
    ? `Examples:
  cxmd models
  cxmd doctor
  cxmd --model gpt-5.3-codex --effort high
  cxmd --model gpt-5.3-codex exec "Explain the current changes"
  cxmd -- doctor
  cxmd -- --help`
    : `Examples:
  ccmd models --codex
  ccmd doctor --codex
  ccmd codex --model gpt-5.3-codex --effort high
  ccmd codex --model gpt-5.3-codex exec "Explain the current changes"
  ccmd codex -- --help`;

  return `${header}

Options:
  --model <id>             Set Codex \`model\` (e.g., gpt-5.3-codex).
  --model=<id>             Same as --model <id>.
  --subagent <id>          Set \`agents.default_subagent_model\`.
  --subagent=<id>          Same as --subagent <id>.
  --review-model <id>      Set \`review_model\`.
  --review-model=<id>      Same as --review-model <id>.
  --pin-tiers              Pin \`review_model\` and \`agents.default_subagent_model\`
                           to --model (unless explicitly overridden).
  --context-window <size>  Explicitly set \`model_context_window\` (e.g., 200k, 1m).
                           Also via COMMAND_CODE_MAX_CONTEXT_TOKENS.
  --context-window=<size>  Same as --context-window <size>.
  --effort <level>         Set \`model_reasoning_effort\` (${CODEX_EFFORT_LEVELS.join(", ")}).
  --effort=<level>         Same as --effort <level>.
  --reasoning-effort <lvl> Alias for --effort (also --reasoning-effort=<level>).
  --zdr                    Request Zero Data Retention (x-cmd-zdr: 1 header).
                           Also via CMD_ZDR=1.
  --dry-run                Print redacted env vars and exact \`exec codex ...\`
                           command without executing Codex.
  -V, --version            Show version number and exit.
  -h, --help               Show this help message and exit.
  --                       Stop parsing launcher options and forward remaining
                           args verbatim to \`codex\`.

Environment & Isolation:
  Provider endpoint        \`<COMMAND_CODE_BASE_URL>/v1\` (default:
                           https://api.commandcode.ai/provider/v1, wire_api="responses",
                           supports_websockets=false, requires_openai_auth=false).
  Secret env var           Sets ${CODEX_API_KEY_ENV} (never passed in argv) and
                           unsets ${UNSET_CODEX_CHILD_ENV_VARS.length} competing vars:
                           ${UNSET_CODEX_CHILD_ENV_VARS.join(", ")}.
  Opt-in custom headers    COMMAND_CODE_CUSTOM_HEADERS entries are injected via
                           env_http_headers (${CODEX_HEADER_ENV_PREFIX}*) so values stay
                           out of argv.
  Interactive /model       In TTY sessions (unless -c / --config model_catalog_json,
                           non-interactive subcommands, or CCMD_NO_MODEL_PICKER=1
                           is set), fetches Command Code's /responses models and
                           passes a temporary model_catalog_json via -c (cleaned
                           up on exit). Enter in /model makes Codex save the
                           choice to ~/.codex/config.toml, where plain \`codex\`
                           uses it too; press \`s\` on the reasoning screen to
                           switch for this session only.
  Shell commands           Blanks ${CODEX_API_KEY_ENV} and ${CODEX_HEADER_ENV_PREFIX}*
                           in commands Codex runs (shell_environment_policy.set.*).
                           Hooks and notify programs still receive them. Your own
                           -c shell_environment_policy={...} or .set={...} removes
                           this; use -c shell_environment_policy.set.NAME=...
  Privacy & auth isolation Sets cli_auth_credentials_store="ephemeral",
                           analytics.enabled=false, feedback.enabled=false,
                           check_for_update_on_startup=false,
                           chatgpt_base_url=${CODEX_DEAD_CHATGPT_BASE_URL},
                           otel exporters to "none", and disables first-party
                           features (apps, remote_plugin, plugin_sharing,
                           recommended_plugins, tool_suggest, in_app_updates,
                           daemon_updates, daemon_auto_start).

${examples}
`;
}
