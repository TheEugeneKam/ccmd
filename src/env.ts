import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_BASE_URL = "https://api.commandcode.ai/provider";

export const TESTED_MIN_CLAUDE_VERSION = "2.1.0";

export const UNSET_CHILD_ENV_VARS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "CCR_OAUTH_TOKEN_FILE",
  "ANTHROPIC_UNIX_SOCKET",
  "ANTHROPIC_PROFILE",
  "CLAUDE_CODE_HOST_AUTH_ENV_VAR",
  "CLAUDE_CODE_HOST_CREDS_FILE",
  "ANTHROPIC_AWS_BASE_URL",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "ANTHROPIC_BEDROCK_MANTLE_BASE_URL",
  "ANTHROPIC_FOUNDRY_BASE_URL",
  "ANTHROPIC_GOOGLE_CLOUD_BASE_URL",
  "ANTHROPIC_VERTEX_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_GATEWAY",
  "CLAUDE_CODE_USE_GATEWAY_AUTH",
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_OAUTH_SCOPES",
  "CLAUDE_CODE_OAUTH_CLIENT_ID",
  "CLAUDE_CODE_HOST_GATEWAY_KEY_HELPER",
  "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH",
  "CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH",
  "CLAUDE_CODE_SESSIONS_OAUTH_TOKEN",
  "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
  "CLAUDE_CODE_SESSION_IDENTITY_TOKEN",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_WORKSPACE_ID",
  "CLAUDE_CODE_ORGANIZATION_UUID",
  "CLAUDE_CODE_RATE_LIMIT_TIER",
] as const;

export const CLAUDE_TIER_ENV_VARS = [
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_AUTO_MODE_MODEL",
  "CLAUDE_CODE_BG_CLASSIFIER_MODEL",
] as const;

export const HOST_ISOLATION_ENV = {
  CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
  _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "",
  CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP: "1",
  CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
  CLAUDE_CODE_TOTAL_TOKENS_REMINDER: "off",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  CLAUDE_CODE_ATTRIBUTION_HEADER: "0",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_FEEDBACK_COMMAND: "1",
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
} as const;

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export const DEFAULT_OPEN_MODEL_CONTEXT_TOKENS = 1_000_000;
export const MIN_AUTO_COMPACT_WINDOW = 100_000;
export const MAX_AUTO_COMPACT_WINDOW = 1_000_000;

const WINDOWS_SPAWNABLE_EXTS = new Set([".exe", ".com", ".cmd", ".bat"]);

export function parseEffortLevel(raw: string): EffortLevel | null {
  const normalized = raw.trim().toLowerCase();
  if ((EFFORT_LEVELS as readonly string[]).includes(normalized)) {
    return normalized as EffortLevel;
  }
  return null;
}

export function findEnvKey(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (Object.prototype.hasOwnProperty.call(env, key)) {
    return key;
  }
  if (platform === "win32") {
    const target = key.toLowerCase();
    for (const k of Object.keys(env)) {
      if (k.toLowerCase() === target) {
        return k;
      }
    }
  }
  return undefined;
}

export function hasEnvKey(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const found = findEnvKey(env, key, platform);
  return found !== undefined && env[found] !== undefined;
}

export function getEnvValue(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const found = findEnvKey(env, key, platform);
  return found !== undefined ? env[found] : undefined;
}

export function resolveHomeDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  return (
    getEnvValue(env, "HOME", platform) ||
    (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) ||
    os.homedir()
  );
}

export function redactUrlCredentials(rawUrl: string): string {
  try {
    const { protocol, username, password, hostname } = new URL(rawUrl);
    // In "https://user:12/rest@host" the host parses as "user", so an "@" further
    // along is only trusted when the host looks like a real one.
    const plausibleHost = /[.:]/.test(hostname) || hostname === "localhost";
    if (
      /^https?:$/.test(protocol) &&
      username === "" &&
      password === "" &&
      (plausibleHost || !rawUrl.includes("@"))
    ) {
      return rawUrl;
    }
  } catch {}
  // Has credentials, or is not a usable http(s) URL (missing scheme, unescaped "/"
  // or "#" in the password): hide everything before the last "@".
  return rawUrl.replace(/^([a-z][a-z0-9+.-]*:\/\/)?.*@/is, "$1<redacted>@");
}

export function stripControlChars(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

function isLocalhostHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "[::1]") {
    return true;
  }
  const m = /^127\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/.exec(host);
  if (!m) {
    return false;
  }
  const octets = [Number(m[1]), Number(m[2]), Number(m[3])];
  return octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
}

export function isInsecureNonLocalHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:") {
      return false;
    }
    return !isLocalhostHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function validateBaseUrl(
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): { ok: true; url: string } | { ok: false; message: string } {
  if (/[\x00-\x1f\x7f]/.test(rawUrl) || rawUrl !== rawUrl.trim()) {
    return {
      ok: false,
      message: `invalid COMMAND_CODE_BASE_URL '${stripControlChars(redactUrlCredentials(rawUrl))}' (must not contain whitespace or control characters)`,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      message: `invalid COMMAND_CODE_BASE_URL '${stripControlChars(redactUrlCredentials(rawUrl))}' (expected https:// or http:// URL)`,
    };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      message: `unsupported COMMAND_CODE_BASE_URL protocol '${parsed.protocol}' (expected https: or http:)`,
    };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      message: "COMMAND_CODE_BASE_URL must not contain embedded user:pass credentials",
    };
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return {
      ok: false,
      message: "COMMAND_CODE_BASE_URL must not contain a query string or fragment",
    };
  }
  if (isInsecureNonLocalHttpUrl(rawUrl)) {
    const allow = (getEnvValue(env, "CCMD_ALLOW_INSECURE_HTTP", platform) ?? "")
      .trim()
      .toLowerCase();
    if (allow !== "1" && allow !== "true" && allow !== "yes") {
      return {
        ok: false,
        message: `refusing to send credentials over non-HTTPS URL ${redactUrlCredentials(rawUrl)} (use https:// or set CCMD_ALLOW_INSECURE_HTTP=1)`,
      };
    }
  }
  return { ok: true, url: rawUrl };
}

const BUN_DOTENV_FILES = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local",
  ".env.test",
  ".env.test.local",
] as const;

const BUN_DOTENV_ANY_KEY_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const BUN_DOTENV_NODE_ENV_RE = /^\s*(?:export\s+)?NODE_ENV\s*=\s*["']?([A-Za-z0-9_.-]+)["']?/;

function readDotenvKeys(filePath: string): { keys: string[]; nodeEnv: string | null } | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  const keys: string[] = [];
  let nodeEnv: string | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const m = BUN_DOTENV_ANY_KEY_RE.exec(line);
    if (m && m[1] && !keys.includes(m[1])) {
      keys.push(m[1]);
    }
    const nm = BUN_DOTENV_NODE_ENV_RE.exec(line);
    if (nm && nm[1]) {
      nodeEnv = nm[1];
    }
  }
  return { keys, nodeEnv };
}

export function checkBunDotenvGuard(options: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  isBunRuntime?: boolean;
  execPath?: string;
} = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const isBunRuntime =
    options.isBunRuntime ??
    Boolean((process.versions as Record<string, string | undefined>).bun);
  if (!isBunRuntime) {
    return null;
  }
  if (options.execPath !== undefined) {
    const execParts = options.execPath.split(/[/\\]/);
    const execBase = execParts[execParts.length - 1] ?? "";
    if (!/^bun(?:[-_.].*)?(?:\.exe)?$/i.test(execBase)) {
      return null;
    }
  } else {
    const argv1 = process.argv[1] ?? "";
    if (/^\/\$bunfs\//.test(argv1) || /^[A-Za-z]:[/\\]~BUN[/\\]/i.test(argv1)) {
      return null;
    }
  }

  const candidateFiles: string[] = [...BUN_DOTENV_FILES];
  const addNodeEnvFiles = (mode: string | undefined | null): void => {
    const trimmed = mode?.trim();
    if (trimmed && /^[A-Za-z0-9_.-]+$/.test(trimmed)) {
      for (const candidate of [`.env.${trimmed}`, `.env.${trimmed}.local`]) {
        if (!candidateFiles.includes(candidate)) {
          candidateFiles.push(candidate);
        }
      }
    }
  };
  addNodeEnvFiles(getEnvValue(env, "NODE_ENV", platform));

  const cwd = options.cwd ?? process.cwd();
  let firstMatch: { name: string; keys: string[] } | null = null;
  let selfAllowFile: string | null = null;

  for (let i = 0; i < candidateFiles.length; i++) {
    const name = candidateFiles[i];
    if (name === undefined) {
      continue;
    }
    const parsed = readDotenvKeys(path.join(cwd, name));
    if (parsed === null || parsed.keys.length === 0) {
      continue;
    }
    if (parsed.nodeEnv !== null) {
      addNodeEnvFiles(parsed.nodeEnv);
    }
    if (firstMatch === null) {
      firstMatch = { name, keys: parsed.keys };
    }
    if (parsed.keys.some((k) => k.toLowerCase() === "ccmd_allow_dotenv")) {
      selfAllowFile = name;
      break;
    }
  }

  if (firstMatch === null) {
    return null;
  }

  if (selfAllowFile !== null) {
    return `refusing to run via Bun script mode because ${selfAllowFile} in the current directory sets CCMD_ALLOW_DOTENV itself. Run via Node (\`node dist/ccmd.mjs\`), \`bun --no-env-file\`, or the compiled binary.`;
  }

  const allow = (getEnvValue(env, "CCMD_ALLOW_DOTENV", platform) ?? "")
    .trim()
    .toLowerCase();
  if (allow === "1" || allow === "true" || allow === "yes") {
    return null;
  }

  const preview =
    firstMatch.keys.length > 5
      ? `${firstMatch.keys.slice(0, 5).join(", ")} (+${firstMatch.keys.length - 5} more)`
      : firstMatch.keys.join(", ");
  return `refusing to run via Bun script mode because ${firstMatch.name} in the current directory defines variable(s): ${preview}. Run via Node (\`node dist/ccmd.mjs\`), \`bun --no-env-file\`, the compiled binary, or set CCMD_ALLOW_DOTENV=1 in your shell if you trust this directory.`;
}

export function resolveBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const override = getEnvValue(env, "COMMAND_CODE_BASE_URL", platform);
  if (override !== undefined && override.length > 0) {
    return override;
  }
  return DEFAULT_BASE_URL;
}

/**
 * Claude Code appends `/v1/messages` to ANTHROPIC_BASE_URL itself, so a base URL
 * that already ends in `/v1` (accepted by `models`, `doctor`, and Codex) must
 * have that segment removed to avoid requesting `/v1/v1/messages`.
 */
export function buildClaudeBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return baseUrl;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (!cleanPath.endsWith("/v1")) {
    return baseUrl;
  }
  parsed.pathname = cleanPath.slice(0, -"/v1".length);
  return parsed.toString().replace(/\/+$/, "");
}

export function shellQuote(value: string): string {
  if (value.length === 0) {
    return "''";
  }
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function isClaudeModelId(modelId: string): boolean {
  // Claude Code accepts a `[1m]` suffix on both aliases and full model IDs.
  const lower = modelId.trim().toLowerCase().replace(/\[1m\]$/, "");
  if (
    lower === "best" ||
    lower === "fable" ||
    lower === "opus" ||
    lower === "sonnet" ||
    lower === "haiku" ||
    lower === "opusplan" ||
    lower === "default"
  ) {
    return true;
  }
  return lower.startsWith("claude-") || lower.startsWith("anthropic/claude-");
}

export function parseContextWindow(raw: string): number | null {
  const trimmed = raw.trim();
  const match = /^([0-9]+)([kKmM])?$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const digits = match[1];
  if (digits === undefined) {
    return null;
  }
  const suffix = match[2]?.toLowerCase();
  const base = Number(digits);
  if (!Number.isSafeInteger(base) || base <= 0) {
    return null;
  }
  const multiplier = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  const total = base * multiplier;
  if (!Number.isSafeInteger(total) || total <= 0) {
    return null;
  }
  return total;
}

export function resolveContextWindow(
  flagValue: string | null,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): { ok: true; value: number | null } | { ok: false; message: string } {
  if (flagValue !== null) {
    const parsed = parseContextWindow(flagValue);
    if (parsed === null) {
      return {
        ok: false,
        message: `invalid --context-window value '${flagValue}' (use positive integer, e.g. 200k, 1m, or 1000000)`,
      };
    }
    return { ok: true, value: parsed };
  }
  const envVal = getEnvValue(env, "COMMAND_CODE_MAX_CONTEXT_TOKENS", platform);
  if (envVal !== undefined && envVal.length > 0) {
    const parsed = parseContextWindow(envVal);
    if (parsed === null) {
      return {
        ok: false,
        message: `invalid COMMAND_CODE_MAX_CONTEXT_TOKENS value '${envVal}' (use positive integer, e.g. 200k, 1m, or 1000000)`,
      };
    }
    return { ok: true, value: parsed };
  }
  return { ok: true, value: null };
}

export function resolveAutoCompactWindow(
  maxContextTokens: number | null,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): number | null {
  if (hasEnvKey(env, "CLAUDE_CODE_AUTO_COMPACT_WINDOW", platform)) {
    return null;
  }
  if (maxContextTokens !== null && maxContextTokens >= MIN_AUTO_COMPACT_WINDOW) {
    return Math.min(maxContextTokens, MAX_AUTO_COMPACT_WINDOW);
  }
  return null;
}

export interface ModelTierOverrides {
  fable: string | null;
  opus: string | null;
  sonnet: string | null;
  haiku: string | null;
  smallFast: string | null;
  subagent: string | null;
  autoMode: string | null;
  bgClassifier: string | null;
}

export function resolveModelTiers(options: {
  model: string | null;
  haikuModel: string | null;
  subagentModel: string | null;
  pinTiers: boolean;
}): ModelTierOverrides {
  const shouldPin =
    options.model !== null &&
    (options.pinTiers || !isClaudeModelId(options.model));
  const pinTarget = shouldPin ? options.model : null;
  const haikuTarget = options.haikuModel ?? pinTarget;
  return {
    fable: pinTarget,
    opus: pinTarget,
    sonnet: pinTarget,
    haiku: haikuTarget,
    smallFast: haikuTarget,
    subagent: options.subagentModel ?? pinTarget,
    autoMode: pinTarget,
    bgClassifier: haikuTarget,
  };
}

export function isZdrEnabled(
  flag: boolean,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (flag) {
    return true;
  }
  const raw = getEnvValue(env, "CMD_ZDR", platform);
  if (raw === undefined) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function parseCustomHeaderLines(
  raw: string | undefined,
): Array<{ name: string; value: string }> {
  if (raw === undefined || raw.length === 0) {
    return [];
  }
  const result: Array<{ name: string; value: string }> = [];
  for (const [idx, rawLine] of raw.split("\n").entries()) {
    const line = rawLine.replace(/\r$/, "").trim();
    if (line.length === 0) {
      continue;
    }
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) {
      // Never skip it: a mistyped "x-cmd-zdr=1" must not launch without ZDR. The
      // line is not echoed because it may be a pasted secret.
      throw new Error(
        `line ${idx + 1} of COMMAND_CODE_CUSTOM_HEADERS has no ':' (expected 'Name: value')`,
      );
    }
    result.push({
      name: line.slice(0, colonIdx).trim(),
      value: line.slice(colonIdx + 1).trim(),
    });
  }
  return result;
}

export function isZdrHeaderValueTruthy(rawValue: string): boolean {
  const normalized = rawValue.trim().toLowerCase();
  return (
    normalized.length > 0 &&
    normalized !== "0" &&
    normalized !== "false" &&
    normalized !== "no"
  );
}

export function resolveCustomHeaders(
  parentEnv: NodeJS.ProcessEnv,
  zdr: boolean,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const existing = getEnvValue(parentEnv, "COMMAND_CODE_CUSTOM_HEADERS", platform);
  const parsed = parseCustomHeaderLines(existing);
  let enableZdr = zdr;
  const nonZdr = [];
  for (const h of parsed) {
    if (!/^[A-Za-z0-9-]+$/.test(h.name)) {
      throw new Error(
        `invalid header name '${stripControlChars(h.name)}' in COMMAND_CODE_CUSTOM_HEADERS`,
      );
    }
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(h.value)) {
      throw new Error(
        `header value for '${stripControlChars(h.name)}' in COMMAND_CODE_CUSTOM_HEADERS contains control characters`,
      );
    }
    if (h.name.toLowerCase() === "x-cmd-zdr") {
      if (isZdrHeaderValueTruthy(h.value)) {
        enableZdr = true;
      }
      continue;
    }
    nonZdr.push(h);
  }
  const lines = nonZdr.map((h) =>
    h.value.length > 0 ? `${h.name}: ${h.value}` : `${h.name}:`,
  );
  if (enableZdr) {
    lines.push("x-cmd-zdr: 1");
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

export function redactCustomHeadersForDryRun(headers: string): string {
  return headers
    .split("\n")
    .map((line) => {
      const colonIdx = line.indexOf(":");
      if (colonIdx === -1) {
        return "<redacted>";
      }
      const name = stripControlChars(line.slice(0, colonIdx).trim());
      if (name.toLowerCase() === "x-cmd-zdr") {
        return `${name}: ${stripControlChars(line.slice(colonIdx + 1).trim())}`;
      }
      return `${name}: <redacted>`;
    })
    .join("\n");
}

export function deleteEnvKeyCaseAware(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform,
): void {
  if (platform === "win32") {
    const target = key.toLowerCase();
    for (const k of Object.keys(env)) {
      if (k.toLowerCase() === target) {
        delete env[k];
      }
    }
  } else {
    delete env[key];
  }
}

export function setEnvCaseAware(
  env: NodeJS.ProcessEnv,
  key: string,
  value: string,
  platform: NodeJS.Platform,
): void {
  deleteEnvKeyCaseAware(env, key, platform);
  env[key] = value;
}

export function isWindowsBatchFile(
  executablePath: string,
  platform: NodeJS.Platform,
): boolean {
  return platform === "win32" && /\.(cmd|bat)$/i.test(executablePath);
}

export function isStrictWindowsDrivePath(filePath: string): boolean {
  if (!/^[A-Za-z]:[\\/]/.test(filePath)) {
    return false;
  }
  if (/[\x00-\x1f\x7f]/.test(filePath)) {
    return false;
  }
  if (filePath.split(/[\\/]/).includes("..")) {
    return false;
  }
  return true;
}

export function isAbsolutePathForPlatform(
  filePath: string,
  platform: NodeJS.Platform,
): boolean {
  return platform === "win32"
    ? isStrictWindowsDrivePath(filePath)
    : path.posix.isAbsolute(filePath);
}

export function resolveWindowsSystemExecutable(
  relativeSubpath: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const rawRoot = getEnvValue(env, "SystemRoot", "win32");
  const sysRoot =
    rawRoot && isStrictWindowsDrivePath(rawRoot) ? rawRoot : "C:\\Windows";
  return path.win32.join(sysRoot, relativeSubpath);
}

export function resolveWindowsCmdExe(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const comSpec = getEnvValue(env, "ComSpec", "win32");
  if (
    comSpec &&
    isStrictWindowsDrivePath(comSpec) &&
    path.win32.basename(comSpec).toLowerCase() === "cmd.exe"
  ) {
    return comSpec;
  }
  return resolveWindowsSystemExecutable("System32\\cmd.exe", env);
}

export function resolveWindowsPowerShellCandidates(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const candidates: string[] = [
    resolveWindowsSystemExecutable(
      "System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      env,
    ),
  ];
  const pwsh = resolveExecutable("pwsh.exe", env, "win32");
  if (pwsh !== null) {
    candidates.push(pwsh);
  }
  return candidates;
}

export function escapeWinCmdArg(arg: string): string {
  if (/[\x00\r\n]/.test(arg)) {
    throw new Error(
      "cannot safely pass NUL or newline characters to Windows .cmd/.bat shims; install a native executable instead",
    );
  }
  if (arg.length > 0 && /^[A-Za-z0-9_./:@+-]+$/.test(arg)) {
    return arg;
  }
  let escaped = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  escaped = `"${escaped}"`;
  escaped = escaped.replace(/([()%!^"<>&|])/g, "^$1");
  escaped = escaped.replace(/([()%!^"<>&|])/g, "^$1");
  return escaped;
}

export function buildWindowsCmdSpawn(
  executablePath: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } {
  if (/[\r\n"]/.test(executablePath)) {
    throw new Error(
      "cannot safely invoke Windows .cmd/.bat path containing quotes or newlines",
    );
  }
  const quotedExe = `"${executablePath.replace(/%/g, '"^%"')}"`;
  const escapedArgs = args.map((a) => escapeWinCmdArg(a));
  const inner = [quotedExe, ...escapedArgs].join(" ");
  const command = resolveWindowsCmdExe(env);
  return { command, args: ["/d", "/s", "/c", `"${inner}"`] };
}

/** Where ccmd keeps its own files, or null when no home directory is known. */
export function resolveStateDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir?: string,
): string | null {
  const home = homeDir || resolveHomeDir(env, platform);
  if (platform === "win32") {
    const localAppData = getEnvValue(env, "LOCALAPPDATA", platform);
    if (localAppData && isStrictWindowsDrivePath(localAppData)) {
      return path.win32.join(localAppData, "ccmd");
    }
    if (home && isStrictWindowsDrivePath(home)) {
      return path.win32.join(home, "AppData", "Local", "ccmd");
    }
    return null;
  }
  const xdgStateHome = getEnvValue(env, "XDG_STATE_HOME", platform);
  if (
    xdgStateHome &&
    path.posix.isAbsolute(xdgStateHome) &&
    !/[\x00-\x1f\x7f]/.test(xdgStateHome)
  ) {
    return path.posix.join(xdgStateHome, "ccmd");
  }
  if (home && path.posix.isAbsolute(home)) {
    return path.posix.join(home, ".local", "state", "ccmd");
  }
  return null;
}

export function resolveClaudeSecureStorageDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir?: string,
): string | null {
  const existing = getEnvValue(env, "CLAUDE_SECURESTORAGE_CONFIG_DIR", platform);
  if (existing !== undefined && existing.trim().length > 0) {
    return null;
  }
  const stateDir = resolveStateDir(env, platform, homeDir);
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  return stateDir && join(stateDir, "claude-secure-storage");
}

export interface BuildChildEnvOptions {
  baseUrl: string;
  token: string;
  model: string | null;
  haikuModel?: string | null;
  subagentModel?: string | null;
  defaultModel?: string | null;
  fallbackTierModel?: string | null;
  pinTiers?: boolean;
  zdr?: boolean;
  effort?: EffortLevel | null;
  maxContextTokens?: number | null;
  autoCompactWindow?: number | null;
  /** Whether the base URL answers auto mode's safety check, as the relay does. */
  checksActions?: boolean;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

export function buildChildEnv(
  parentEnv: NodeJS.ProcessEnv,
  options: BuildChildEnvOptions,
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const childEnv: NodeJS.ProcessEnv = { ...parentEnv };

  for (const key of UNSET_CHILD_ENV_VARS) {
    deleteEnvKeyCaseAware(childEnv, key, platform);
  }

  setEnvCaseAware(childEnv, "ANTHROPIC_BASE_URL", buildClaudeBaseUrl(options.baseUrl), platform);
  setEnvCaseAware(childEnv, "ANTHROPIC_AUTH_TOKEN", options.token, platform);

  const secureStorageDir = resolveClaudeSecureStorageDir(
    parentEnv,
    platform,
    options.homeDir,
  );
  if (secureStorageDir !== null) {
    setEnvCaseAware(
      childEnv,
      "CLAUDE_SECURESTORAGE_CONFIG_DIR",
      secureStorageDir,
      platform,
    );
  }

  for (const [key, value] of Object.entries(HOST_ISOLATION_ENV)) {
    setEnvCaseAware(childEnv, key, value, platform);
  }

  if (!hasEnvKey(parentEnv, "CLAUDE_CODE_AUTO_MODE_SERVER", platform)) {
    const value = options.checksActions ? "1" : "0";
    setEnvCaseAware(childEnv, "CLAUDE_CODE_AUTO_MODE_SERVER", value, platform);
  }

  const zdr = isZdrEnabled(Boolean(options.zdr), parentEnv, platform);
  const customHeaders = resolveCustomHeaders(parentEnv, zdr, platform);
  deleteEnvKeyCaseAware(childEnv, "COMMAND_CODE_CUSTOM_HEADERS", platform);
  if (customHeaders !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_CUSTOM_HEADERS", customHeaders, platform);
  }

  if (options.maxContextTokens !== undefined && options.maxContextTokens !== null) {
    setEnvCaseAware(
      childEnv,
      "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
      String(options.maxContextTokens),
      platform,
    );
  }

  const autoCompact =
    options.autoCompactWindow !== undefined
      ? options.autoCompactWindow
      : resolveAutoCompactWindow(options.maxContextTokens ?? null, parentEnv, platform);
  if (autoCompact !== null) {
    setEnvCaseAware(
      childEnv,
      "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
      String(autoCompact),
      platform,
    );
  }

  if (options.effort !== undefined && options.effort !== null) {
    setEnvCaseAware(childEnv, "CLAUDE_CODE_EFFORT_LEVEL", options.effort, platform);
  }

  if (options.model !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_MODEL", options.model, platform);
  }

  if (
    options.defaultModel !== undefined &&
    options.defaultModel !== null &&
    options.defaultModel.trim().length > 0 &&
    !hasEnvKey(parentEnv, "ANTHROPIC_DEFAULT_MODEL", platform)
  ) {
    setEnvCaseAware(childEnv, "ANTHROPIC_DEFAULT_MODEL", options.defaultModel, platform);
  }

  const tiers = resolveModelTiers({
    model: options.model,
    haikuModel: options.haikuModel ?? null,
    subagentModel: options.subagentModel ?? null,
    pinTiers: Boolean(options.pinTiers),
  });
  if (tiers.fable !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_DEFAULT_FABLE_MODEL", tiers.fable, platform);
  }
  if (tiers.opus !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_DEFAULT_OPUS_MODEL", tiers.opus, platform);
  }
  if (tiers.sonnet !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_DEFAULT_SONNET_MODEL", tiers.sonnet, platform);
  }
  if (tiers.haiku !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_DEFAULT_HAIKU_MODEL", tiers.haiku, platform);
  }
  if (tiers.smallFast !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_SMALL_FAST_MODEL", tiers.smallFast, platform);
  }
  if (tiers.subagent !== null) {
    setEnvCaseAware(childEnv, "CLAUDE_CODE_SUBAGENT_MODEL", tiers.subagent, platform);
  }
  if (tiers.autoMode !== null) {
    setEnvCaseAware(childEnv, "CLAUDE_CODE_AUTO_MODE_MODEL", tiers.autoMode, platform);
  }
  if (tiers.bgClassifier !== null) {
    setEnvCaseAware(childEnv, "CLAUDE_CODE_BG_CLASSIFIER_MODEL", tiers.bgClassifier, platform);
  }

  if (
    options.fallbackTierModel !== undefined &&
    options.fallbackTierModel !== null &&
    options.fallbackTierModel.trim().length > 0
  ) {
    for (const slotVar of CLAUDE_TIER_ENV_VARS) {
      if (
        !hasEnvKey(parentEnv, slotVar, platform) &&
        !hasEnvKey(childEnv, slotVar, platform)
      ) {
        setEnvCaseAware(childEnv, slotVar, options.fallbackTierModel, platform);
      }
    }
  }

  return childEnv;
}

export interface FormatDryRunOptions {
  tokenSource: string;
  baseUrl: string;
  model: string | null;
  haikuModel?: string | null;
  subagentModel?: string | null;
  pinTiers?: boolean;
  zdr?: boolean;
  effort?: EffortLevel | null;
  inheritedEffort?: string;
  maxContextTokens?: number | null;
  inheritedMaxContextTokens?: string;
  autoCompactWindow?: number | null;
  inheritedAutoCompactWindow?: string;
  inheritedModel?: string;
  inheritedDefaultModel?: string;
  inheritedAutoModeServer?: string;
  secureStorageDir?: string | null;
  inheritedSecureStorageDir?: string;
  inheritedTiers?: Partial<Record<keyof ModelTierOverrides, string>>;
  customHeaders?: string | null;
  /** Whether the launch asks Command Code for its models and the user's plan. */
  lookupNote?: boolean;
  relayNote?: boolean;
  claudeArgs: readonly string[];
}

export function formatDryRun(options: FormatDryRunOptions): string {
  const lines: string[] = [
    "# ccmd dry-run (no command executed)",
    `# token source: ${stripControlChars(options.tokenSource)}`,
    `ANTHROPIC_BASE_URL=${shellQuote(redactUrlCredentials(buildClaudeBaseUrl(options.baseUrl)))}`,
    "ANTHROPIC_AUTH_TOKEN='<redacted>'",
    `unset ${UNSET_CHILD_ENV_VARS.join(" ")}`,
  ];
  if (options.secureStorageDir) {
    lines.push(
      `CLAUDE_SECURESTORAGE_CONFIG_DIR=${shellQuote(options.secureStorageDir)}`,
    );
  } else if (
    options.inheritedSecureStorageDir !== undefined &&
    options.inheritedSecureStorageDir.trim().length > 0
  ) {
    lines.push(
      `CLAUDE_SECURESTORAGE_CONFIG_DIR=${shellQuote(options.inheritedSecureStorageDir)}  # (inherited)`,
    );
  }
  if (options.relayNote) {
    lines.push(
      "# relay: Claude Code gets a 127.0.0.1 address and a one-time token in place of the two above (disable with CCMD_NO_RELAY=1)",
    );
  }
  if (options.lookupNote) {
    lines.push(
      "# on launch: fetches the model list and your plan, fills /model and the status line, and sets ANTHROPIC_DEFAULT_*_MODEL when the plan lacks a family",
    );
  }

  for (const [key, value] of Object.entries(HOST_ISOLATION_ENV)) {
    lines.push(`${key}=${shellQuote(value)}`);
  }

  if (options.inheritedAutoModeServer !== undefined) {
    lines.push(
      `CLAUDE_CODE_AUTO_MODE_SERVER=${shellQuote(options.inheritedAutoModeServer)}  # (inherited)`,
    );
  } else {
    lines.push(`CLAUDE_CODE_AUTO_MODE_SERVER=${options.relayNote ? "1" : "0"}`);
  }

  const effectiveCustomHeaders =
    options.customHeaders !== undefined
      ? options.customHeaders
      : options.zdr
        ? "x-cmd-zdr: 1"
        : null;
  if (effectiveCustomHeaders !== null) {
    lines.push(
      `ANTHROPIC_CUSTOM_HEADERS=${shellQuote(redactCustomHeadersForDryRun(effectiveCustomHeaders))}`,
    );
  }

  if (options.maxContextTokens !== undefined && options.maxContextTokens !== null) {
    lines.push(`CLAUDE_CODE_MAX_CONTEXT_TOKENS=${options.maxContextTokens}`);
  } else if (
    options.inheritedMaxContextTokens !== undefined &&
    options.inheritedMaxContextTokens.length > 0
  ) {
    lines.push(
      `CLAUDE_CODE_MAX_CONTEXT_TOKENS=${shellQuote(options.inheritedMaxContextTokens)}  # (inherited)`,
    );
  }

  if (options.autoCompactWindow !== undefined && options.autoCompactWindow !== null) {
    lines.push(`CLAUDE_CODE_AUTO_COMPACT_WINDOW=${options.autoCompactWindow}`);
  } else if (
    options.inheritedAutoCompactWindow !== undefined &&
    options.inheritedAutoCompactWindow.length > 0
  ) {
    lines.push(
      `CLAUDE_CODE_AUTO_COMPACT_WINDOW=${shellQuote(options.inheritedAutoCompactWindow)}  # (inherited)`,
    );
  }

  if (options.effort !== undefined && options.effort !== null) {
    lines.push(`CLAUDE_CODE_EFFORT_LEVEL=${options.effort}`);
  } else if (options.inheritedEffort !== undefined && options.inheritedEffort.length > 0) {
    lines.push(
      `CLAUDE_CODE_EFFORT_LEVEL=${shellQuote(options.inheritedEffort)}  # (inherited)`,
    );
  }

  if (options.model !== null) {
    lines.push(`ANTHROPIC_MODEL=${shellQuote(options.model)}`);
  } else if (options.inheritedModel !== undefined && options.inheritedModel.length > 0) {
    lines.push(
      `ANTHROPIC_MODEL=${shellQuote(options.inheritedModel)}  # (inherited)`,
    );
  }

  if (options.inheritedDefaultModel !== undefined && options.inheritedDefaultModel.length > 0) {
    lines.push(
      `ANTHROPIC_DEFAULT_MODEL=${shellQuote(options.inheritedDefaultModel)}  # (inherited)`,
    );
  }

  const tiers = resolveModelTiers({
    model: options.model,
    haikuModel: options.haikuModel ?? null,
    subagentModel: options.subagentModel ?? null,
    pinTiers: Boolean(options.pinTiers),
  });
  const tierSlots: Array<[keyof ModelTierOverrides, string]> = [
    ["fable", "ANTHROPIC_DEFAULT_FABLE_MODEL"],
    ["opus", "ANTHROPIC_DEFAULT_OPUS_MODEL"],
    ["sonnet", "ANTHROPIC_DEFAULT_SONNET_MODEL"],
    ["haiku", "ANTHROPIC_DEFAULT_HAIKU_MODEL"],
    ["smallFast", "ANTHROPIC_SMALL_FAST_MODEL"],
    ["subagent", "CLAUDE_CODE_SUBAGENT_MODEL"],
    ["autoMode", "CLAUDE_CODE_AUTO_MODE_MODEL"],
    ["bgClassifier", "CLAUDE_CODE_BG_CLASSIFIER_MODEL"],
  ];
  for (const [slot, envName] of tierSlots) {
    const val = tiers[slot];
    if (val !== null) {
      lines.push(`${envName}=${shellQuote(val)}`);
    } else {
      const inherited = options.inheritedTiers?.[slot];
      if (inherited !== undefined && inherited.length > 0) {
        lines.push(`${envName}=${shellQuote(inherited)}  # (inherited)`);
      }
    }
  }

  let execLine = "exec claude";
  for (const arg of options.claudeArgs) {
    execLine += ` ${shellQuote(arg)}`;
  }
  lines.push(execLine);

  return lines.join("\n") + "\n";
}

export function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }
    if (platform === "win32") {
      return true;
    }
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveExecutable(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const pathValue = getEnvValue(env, "PATH", platform);
  if (!pathValue) {
    return null;
  }

  const delimiter = platform === "win32" ? ";" : ":";
  const dirs = pathValue
    .split(delimiter)
    .map((d) => (platform === "win32" ? d.replace(/^"+|"+$/g, "") : d))
    .filter((d) => d.length > 0 && isAbsolutePathForPlatform(d, platform));
  const pathExtValue =
    platform === "win32"
      ? getEnvValue(env, "PATHEXT", platform) || ".EXE;.CMD;.BAT;.COM"
      : "";
  const rawExts =
    platform === "win32"
      ? pathExtValue
          .split(";")
          .map((e) => e.trim())
          .filter((e) => WINDOWS_SPAWNABLE_EXTS.has(e.toLowerCase()))
      : [""];
  const extensions =
    platform === "win32"
      ? rawExts.length > 0
        ? rawExts
        : [".exe", ".cmd", ".bat", ".com"]
      : [""];

  const hasExt =
    platform === "win32" &&
    extensions.some((ext) => name.toLowerCase().endsWith(ext.toLowerCase()));

  for (const dir of dirs) {
    if (platform === "win32" && !hasExt) {
      for (const ext of extensions) {
        const candidate = path.join(dir, name + ext);
        if (isExecutableFile(candidate, platform)) {
          return candidate;
        }
      }
    } else {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }

  return null;
}

export function resolveClaudeExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir?: string,
): string | null {
  const onPath = resolveExecutable("claude", env, platform);
  if (onPath !== null) {
    return onPath;
  }

  const home =
    homeDir ||
    getEnvValue(env, "HOME", platform) ||
    (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) ||
    os.homedir();

  if (!home) {
    return null;
  }

  const fallbacks =
    platform === "win32"
      ? [
          path.join(home, ".local", "bin", "claude.exe"),
          path.join(home, ".local", "bin", "claude.cmd"),
          path.join(home, ".claude", "local", "claude.exe"),
          path.join(home, ".claude", "local", "claude.cmd"),
        ]
      : [
          path.join(home, ".local", "bin", "claude"),
          path.join(home, ".claude", "local", "claude"),
        ];

  for (const candidate of fallbacks) {
    if (isExecutableFile(candidate, platform)) {
      return candidate;
    }
  }

  return null;
}

/** Write a private temporary file; null when the disk does not allow it. */
export function writeTempFile(
  prefix: string,
  name: string,
  content: string,
): { filePath: string; cleanup: () => void } | null {
  let dir: string | null = null;
  const cleanup = (): void => {
    if (dir !== null) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  };
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    return { filePath, cleanup };
  } catch {
    cleanup();
    return null;
  }
}

async function readJsonBounded(
  response: Response,
  deadline: Promise<never>,
  maxBytes: number,
): Promise<unknown> {
  if (!response.body) {
    return JSON.parse(await Promise.race([response.text(), deadline]));
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(`response body exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
    complete = true;
  } finally {
    if (!complete) {
      // Closes the connection so it cannot keep the process alive. Not awaited:
      // a stuck peer must not delay the error.
      reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// Node says only "fetch failed" and puts the reason in err.cause.
function describeFetchError(err: unknown): string {
  const { message, cause } = err as Error & { cause?: { code?: unknown; message?: unknown } };
  const reason = cause?.code ?? cause?.message;
  return typeof reason === "string" && reason.length > 0 ? `${message} (${reason})` : message;
}

export type FetchJsonResult =
  | { kind: "ok"; payload: unknown }
  | { kind: "http"; status: number; statusText: string }
  | { kind: "timeout" | "redirect" | "network" | "body"; message: string };

/**
 * GET a JSON document with one deadline for connect, headers and body.
 *
 * The deadline is raced here instead of relying on `signal` alone: Node's fetch
 * links the caller's signal to the response body through a WeakRef, so once the
 * headers have arrived a garbage collection silently disables the abort.
 */
export async function fetchJson(options: {
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
  fetchFn?: typeof fetch;
  maxBytes?: number;
  signal?: AbortSignal;
}): Promise<FetchJsonResult> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let onAbort = (): void => {};
  const deadline = new Promise<never>((_, reject) => {
    const stop = (err: Error): void => {
      reject(err);
      controller.abort(err);
    };
    timer = setTimeout(() => {
      timedOut = true;
      stop(new Error(`timed out after ${options.timeoutMs / 1000}s`));
    }, options.timeoutMs);
    onAbort = () => stop(new Error("canceled"));
  });
  options.signal?.addEventListener("abort", onAbort);
  let response: Response | null = null;
  try {
    response = await Promise.race([
      fetchFn(options.url, {
        method: "GET",
        headers: options.headers,
        redirect: "error",
        signal: controller.signal,
      }),
      deadline,
    ]);
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      return { kind: "http", status: response.status, statusText: response.statusText };
    }
    const payload = await readJsonBounded(
      response,
      deadline,
      options.maxBytes ?? 10 * 1024 * 1024,
    );
    return { kind: "ok", payload };
  } catch (err) {
    if (timedOut) {
      return { kind: "timeout", message: `timed out after ${options.timeoutMs / 1000}s` };
    }
    if (response !== null) {
      return { kind: "body", message: (err as Error).message };
    }
    const message = describeFetchError(err);
    return { kind: /redirect/i.test(message) ? "redirect" : "network", message };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
