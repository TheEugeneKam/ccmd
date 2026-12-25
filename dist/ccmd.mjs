#!/usr/bin/env node
// src/cli.ts
import { spawn as spawn2 } from "node:child_process";
import os6 from "node:os";
import process7 from "node:process";

// src/args.ts
import process3 from "node:process";

// src/codex.ts
import { spawn, spawnSync as spawnSync2 } from "node:child_process";
import fs4 from "node:fs";
import os4 from "node:os";
import path4 from "node:path";

// src/env.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var DEFAULT_BASE_URL = "https://api.commandcode.ai/provider";
var TESTED_MIN_CLAUDE_VERSION = "2.1.0";
var UNSET_CHILD_ENV_VARS = [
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
  "CLAUDE_CODE_RATE_LIMIT_TIER"
];
var CLAUDE_TIER_ENV_VARS = [
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_AUTO_MODE_MODEL",
  "CLAUDE_CODE_BG_CLASSIFIER_MODEL"
];
var HOST_ISOLATION_ENV = {
  CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
  _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "",
  CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP: "1",
  CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
  CLAUDE_CODE_TOTAL_TOKENS_REMINDER: "off",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  CLAUDE_CODE_ATTRIBUTION_HEADER: "0",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_FEEDBACK_COMMAND: "1",
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1"
};
var EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
var MIN_AUTO_COMPACT_WINDOW = 1e5;
var MAX_AUTO_COMPACT_WINDOW = 1e6;
var WINDOWS_SPAWNABLE_EXTS = new Set([".exe", ".com", ".cmd", ".bat"]);
function parseEffortLevel(raw) {
  const normalized = raw.trim().toLowerCase();
  if (EFFORT_LEVELS.includes(normalized)) {
    return normalized;
  }
  return null;
}
function findEnvKey(env, key, platform) {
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
  return;
}
function hasEnvKey(env, key, platform = process.platform) {
  const found = findEnvKey(env, key, platform);
  return found !== undefined && env[found] !== undefined;
}
function getEnvValue(env, key, platform = process.platform) {
  const found = findEnvKey(env, key, platform);
  return found !== undefined ? env[found] : undefined;
}
function redactUrlCredentials(rawUrl) {
  try {
    const { protocol, username, password, hostname } = new URL(rawUrl);
    const plausibleHost = /[.:]/.test(hostname) || hostname === "localhost";
    if (/^https?:$/.test(protocol) && username === "" && password === "" && (plausibleHost || !rawUrl.includes("@"))) {
      return rawUrl;
    }
  } catch {}
  return rawUrl.replace(/^([a-z][a-z0-9+.-]*:\/\/)?.*@/is, "$1<redacted>@");
}
function stripControlChars(text) {
  return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}
function isLocalhostHost(rawHost) {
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
function isInsecureNonLocalHttpUrl(rawUrl) {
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
function validateBaseUrl(rawUrl, env = process.env, platform = process.platform) {
  if (/[\x00-\x1f\x7f]/.test(rawUrl) || rawUrl !== rawUrl.trim()) {
    return {
      ok: false,
      message: `invalid COMMAND_CODE_BASE_URL '${stripControlChars(redactUrlCredentials(rawUrl))}' (must not contain whitespace or control characters)`
    };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      message: `invalid COMMAND_CODE_BASE_URL '${stripControlChars(redactUrlCredentials(rawUrl))}' (expected https:// or http:// URL)`
    };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      message: `unsupported COMMAND_CODE_BASE_URL protocol '${parsed.protocol}' (expected https: or http:)`
    };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      message: "COMMAND_CODE_BASE_URL must not contain embedded user:pass credentials"
    };
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return {
      ok: false,
      message: "COMMAND_CODE_BASE_URL must not contain a query string or fragment"
    };
  }
  if (isInsecureNonLocalHttpUrl(rawUrl)) {
    const allow = (getEnvValue(env, "CCMD_ALLOW_INSECURE_HTTP", platform) ?? "").trim().toLowerCase();
    if (allow !== "1" && allow !== "true" && allow !== "yes") {
      return {
        ok: false,
        message: `refusing to send credentials over non-HTTPS URL ${redactUrlCredentials(rawUrl)} (use https:// or set CCMD_ALLOW_INSECURE_HTTP=1)`
      };
    }
  }
  return { ok: true, url: rawUrl };
}
var BUN_DOTENV_FILES = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local",
  ".env.test",
  ".env.test.local"
];
var BUN_DOTENV_ANY_KEY_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
var BUN_DOTENV_NODE_ENV_RE = /^\s*(?:export\s+)?NODE_ENV\s*=\s*["']?([A-Za-z0-9_.-]+)["']?/;
function readDotenvKeys(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  const keys = [];
  let nodeEnv = null;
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
function checkBunDotenvGuard(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const isBunRuntime = options.isBunRuntime ?? Boolean(process.versions.bun);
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
  const candidateFiles = [...BUN_DOTENV_FILES];
  const addNodeEnvFiles = (mode) => {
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
  let firstMatch = null;
  let selfAllowFile = null;
  for (let i = 0;i < candidateFiles.length; i++) {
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
  const allow = (getEnvValue(env, "CCMD_ALLOW_DOTENV", platform) ?? "").trim().toLowerCase();
  if (allow === "1" || allow === "true" || allow === "yes") {
    return null;
  }
  const preview = firstMatch.keys.length > 5 ? `${firstMatch.keys.slice(0, 5).join(", ")} (+${firstMatch.keys.length - 5} more)` : firstMatch.keys.join(", ");
  return `refusing to run via Bun script mode because ${firstMatch.name} in the current directory defines variable(s): ${preview}. Run via Node (\`node dist/ccmd.mjs\`), \`bun --no-env-file\`, the compiled binary, or set CCMD_ALLOW_DOTENV=1 in your shell if you trust this directory.`;
}
function resolveBaseUrl(env = process.env, platform = process.platform) {
  const override = getEnvValue(env, "COMMAND_CODE_BASE_URL", platform);
  if (override !== undefined && override.length > 0) {
    return override;
  }
  return DEFAULT_BASE_URL;
}
function buildClaudeBaseUrl(baseUrl) {
  let parsed;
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
function shellQuote(value) {
  if (value.length === 0) {
    return "''";
  }
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}
function isClaudeModelId(modelId) {
  const lower = modelId.trim().toLowerCase().replace(/\[1m\]$/, "");
  if (lower === "best" || lower === "fable" || lower === "opus" || lower === "sonnet" || lower === "haiku" || lower === "opusplan" || lower === "default") {
    return true;
  }
  return lower.startsWith("claude-") || lower.startsWith("anthropic/claude-");
}
function parseContextWindow(raw) {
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
  const multiplier = suffix === "m" ? 1e6 : suffix === "k" ? 1000 : 1;
  const total = base * multiplier;
  if (!Number.isSafeInteger(total) || total <= 0) {
    return null;
  }
  return total;
}
function resolveContextWindow(flagValue, env = process.env, platform = process.platform) {
  if (flagValue !== null) {
    const parsed = parseContextWindow(flagValue);
    if (parsed === null) {
      return {
        ok: false,
        message: `invalid --context-window value '${flagValue}' (use positive integer, e.g. 200k, 1m, or 1000000)`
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
        message: `invalid COMMAND_CODE_MAX_CONTEXT_TOKENS value '${envVal}' (use positive integer, e.g. 200k, 1m, or 1000000)`
      };
    }
    return { ok: true, value: parsed };
  }
  return { ok: true, value: null };
}
function resolveAutoCompactWindow(maxContextTokens, env = process.env, platform = process.platform) {
  if (hasEnvKey(env, "CLAUDE_CODE_AUTO_COMPACT_WINDOW", platform)) {
    return null;
  }
  if (maxContextTokens !== null && maxContextTokens >= MIN_AUTO_COMPACT_WINDOW) {
    return Math.min(maxContextTokens, MAX_AUTO_COMPACT_WINDOW);
  }
  return null;
}
function resolveModelTiers(options) {
  const shouldPin = options.model !== null && (options.pinTiers || !isClaudeModelId(options.model));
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
    bgClassifier: haikuTarget
  };
}
function isZdrEnabled(flag, env = process.env, platform = process.platform) {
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
function parseCustomHeaderLines(raw) {
  if (raw === undefined || raw.length === 0) {
    return [];
  }
  const result = [];
  for (const [idx, rawLine] of raw.split(`
`).entries()) {
    const line = rawLine.replace(/\r$/, "").trim();
    if (line.length === 0) {
      continue;
    }
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) {
      throw new Error(`line ${idx + 1} of COMMAND_CODE_CUSTOM_HEADERS has no ':' (expected 'Name: value')`);
    }
    result.push({
      name: line.slice(0, colonIdx).trim(),
      value: line.slice(colonIdx + 1).trim()
    });
  }
  return result;
}
function isZdrHeaderValueTruthy(rawValue) {
  const normalized = rawValue.trim().toLowerCase();
  return normalized.length > 0 && normalized !== "0" && normalized !== "false" && normalized !== "no";
}
function resolveCustomHeaders(parentEnv, zdr, platform = process.platform) {
  const existing = getEnvValue(parentEnv, "COMMAND_CODE_CUSTOM_HEADERS", platform);
  const parsed = parseCustomHeaderLines(existing);
  let enableZdr = zdr;
  const nonZdr = [];
  for (const h of parsed) {
    if (!/^[A-Za-z0-9-]+$/.test(h.name)) {
      throw new Error(`invalid header name '${stripControlChars(h.name)}' in COMMAND_CODE_CUSTOM_HEADERS`);
    }
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(h.value)) {
      throw new Error(`header value for '${stripControlChars(h.name)}' in COMMAND_CODE_CUSTOM_HEADERS contains control characters`);
    }
    if (h.name.toLowerCase() === "x-cmd-zdr") {
      if (isZdrHeaderValueTruthy(h.value)) {
        enableZdr = true;
      }
      continue;
    }
    nonZdr.push(h);
  }
  const lines = nonZdr.map((h) => h.value.length > 0 ? `${h.name}: ${h.value}` : `${h.name}:`);
  if (enableZdr) {
    lines.push("x-cmd-zdr: 1");
  }
  return lines.length > 0 ? lines.join(`
`) : null;
}
function redactCustomHeadersForDryRun(headers) {
  return headers.split(`
`).map((line) => {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) {
      return "<redacted>";
    }
    const name = stripControlChars(line.slice(0, colonIdx).trim());
    if (name.toLowerCase() === "x-cmd-zdr") {
      return `${name}: ${stripControlChars(line.slice(colonIdx + 1).trim())}`;
    }
    return `${name}: <redacted>`;
  }).join(`
`);
}
function deleteEnvKeyCaseAware(env, key, platform) {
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
function setEnvCaseAware(env, key, value, platform) {
  deleteEnvKeyCaseAware(env, key, platform);
  env[key] = value;
}
function isWindowsBatchFile(executablePath, platform) {
  return platform === "win32" && /\.(cmd|bat)$/i.test(executablePath);
}
function isStrictWindowsDrivePath(filePath) {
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
function isAbsolutePathForPlatform(filePath, platform) {
  return platform === "win32" ? isStrictWindowsDrivePath(filePath) : path.posix.isAbsolute(filePath);
}
function resolveWindowsSystemExecutable(relativeSubpath, env = process.env) {
  const rawRoot = getEnvValue(env, "SystemRoot", "win32");
  const sysRoot = rawRoot && isStrictWindowsDrivePath(rawRoot) ? rawRoot : "C:\\Windows";
  return path.win32.join(sysRoot, relativeSubpath);
}
function resolveWindowsCmdExe(env = process.env) {
  const comSpec = getEnvValue(env, "ComSpec", "win32");
  if (comSpec && isStrictWindowsDrivePath(comSpec) && path.win32.basename(comSpec).toLowerCase() === "cmd.exe") {
    return comSpec;
  }
  return resolveWindowsSystemExecutable("System32\\cmd.exe", env);
}
function resolveWindowsPowerShellCandidates(env = process.env) {
  const candidates = [
    resolveWindowsSystemExecutable("System32\\WindowsPowerShell\\v1.0\\powershell.exe", env)
  ];
  const pwsh = resolveExecutable("pwsh.exe", env, "win32");
  if (pwsh !== null) {
    candidates.push(pwsh);
  }
  return candidates;
}
function escapeWinCmdArg(arg) {
  if (/[\x00\r\n]/.test(arg)) {
    throw new Error("cannot safely pass NUL or newline characters to Windows .cmd/.bat shims; install a native executable instead");
  }
  if (arg.length > 0 && /^[A-Za-z0-9_./:@+-]+$/.test(arg)) {
    return arg;
  }
  let escaped = arg.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\*)$/, "$1$1");
  escaped = `"${escaped}"`;
  escaped = escaped.replace(/([()%!^"<>&|])/g, "^$1");
  escaped = escaped.replace(/([()%!^"<>&|])/g, "^$1");
  return escaped;
}
function buildWindowsCmdSpawn(executablePath, args, env = process.env) {
  if (/[\r\n"]/.test(executablePath)) {
    throw new Error("cannot safely invoke Windows .cmd/.bat path containing quotes or newlines");
  }
  const quotedExe = `"${executablePath.replace(/%/g, '"^%"')}"`;
  const escapedArgs = args.map((a) => escapeWinCmdArg(a));
  const inner = [quotedExe, ...escapedArgs].join(" ");
  const command = resolveWindowsCmdExe(env);
  return { command, args: ["/d", "/s", "/c", `"${inner}"`] };
}
function resolveClaudeSecureStorageDir(env = process.env, platform = process.platform, homeDir) {
  const existing = getEnvValue(env, "CLAUDE_SECURESTORAGE_CONFIG_DIR", platform);
  if (existing !== undefined && existing.trim().length > 0) {
    return null;
  }
  const home = homeDir || getEnvValue(env, "HOME", platform) || (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) || os.homedir();
  if (platform === "win32") {
    const localAppData = getEnvValue(env, "LOCALAPPDATA", platform);
    if (localAppData && isStrictWindowsDrivePath(localAppData)) {
      return path.win32.join(localAppData, "ccmd", "claude-secure-storage");
    }
    if (home && isStrictWindowsDrivePath(home)) {
      return path.win32.join(home, "AppData", "Local", "ccmd", "claude-secure-storage");
    }
    return null;
  }
  const xdgStateHome = getEnvValue(env, "XDG_STATE_HOME", platform);
  if (xdgStateHome && path.posix.isAbsolute(xdgStateHome) && !/[\x00-\x1f\x7f]/.test(xdgStateHome)) {
    return path.posix.join(xdgStateHome, "ccmd", "claude-secure-storage");
  }
  if (home && path.posix.isAbsolute(home)) {
    return path.posix.join(home, ".local", "state", "ccmd", "claude-secure-storage");
  }
  return null;
}
function buildChildEnv(parentEnv, options) {
  const platform = options.platform ?? process.platform;
  const childEnv = { ...parentEnv };
  for (const key of UNSET_CHILD_ENV_VARS) {
    deleteEnvKeyCaseAware(childEnv, key, platform);
  }
  setEnvCaseAware(childEnv, "ANTHROPIC_BASE_URL", buildClaudeBaseUrl(options.baseUrl), platform);
  setEnvCaseAware(childEnv, "ANTHROPIC_AUTH_TOKEN", options.token, platform);
  const secureStorageDir = resolveClaudeSecureStorageDir(parentEnv, platform, options.homeDir);
  if (secureStorageDir !== null) {
    setEnvCaseAware(childEnv, "CLAUDE_SECURESTORAGE_CONFIG_DIR", secureStorageDir, platform);
  }
  for (const [key, value] of Object.entries(HOST_ISOLATION_ENV)) {
    setEnvCaseAware(childEnv, key, value, platform);
  }
  if (!hasEnvKey(parentEnv, "CLAUDE_CODE_AUTO_MODE_SERVER", platform)) {
    setEnvCaseAware(childEnv, "CLAUDE_CODE_AUTO_MODE_SERVER", "0", platform);
  }
  const zdr = isZdrEnabled(Boolean(options.zdr), parentEnv, platform);
  const customHeaders = resolveCustomHeaders(parentEnv, zdr, platform);
  deleteEnvKeyCaseAware(childEnv, "COMMAND_CODE_CUSTOM_HEADERS", platform);
  if (customHeaders !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_CUSTOM_HEADERS", customHeaders, platform);
  }
  if (options.maxContextTokens !== undefined && options.maxContextTokens !== null) {
    setEnvCaseAware(childEnv, "CLAUDE_CODE_MAX_CONTEXT_TOKENS", String(options.maxContextTokens), platform);
  }
  const autoCompact = options.autoCompactWindow !== undefined ? options.autoCompactWindow : resolveAutoCompactWindow(options.maxContextTokens ?? null, parentEnv, platform);
  if (autoCompact !== null) {
    setEnvCaseAware(childEnv, "CLAUDE_CODE_AUTO_COMPACT_WINDOW", String(autoCompact), platform);
  }
  if (options.effort !== undefined && options.effort !== null) {
    setEnvCaseAware(childEnv, "CLAUDE_CODE_EFFORT_LEVEL", options.effort, platform);
  }
  if (options.model !== null) {
    setEnvCaseAware(childEnv, "ANTHROPIC_MODEL", options.model, platform);
  }
  if (options.defaultModel !== undefined && options.defaultModel !== null && options.defaultModel.trim().length > 0 && !hasEnvKey(parentEnv, "ANTHROPIC_DEFAULT_MODEL", platform)) {
    setEnvCaseAware(childEnv, "ANTHROPIC_DEFAULT_MODEL", options.defaultModel, platform);
  }
  const tiers = resolveModelTiers({
    model: options.model,
    haikuModel: options.haikuModel ?? null,
    subagentModel: options.subagentModel ?? null,
    pinTiers: Boolean(options.pinTiers)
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
  if (options.fallbackTierModel !== undefined && options.fallbackTierModel !== null && options.fallbackTierModel.trim().length > 0) {
    for (const slotVar of CLAUDE_TIER_ENV_VARS) {
      if (!hasEnvKey(parentEnv, slotVar, platform) && !hasEnvKey(childEnv, slotVar, platform)) {
        setEnvCaseAware(childEnv, slotVar, options.fallbackTierModel, platform);
      }
    }
  }
  return childEnv;
}
function formatDryRun(options) {
  const lines = [
    "# ccmd dry-run (no command executed)",
    `# token source: ${stripControlChars(options.tokenSource)}`,
    `ANTHROPIC_BASE_URL=${shellQuote(redactUrlCredentials(buildClaudeBaseUrl(options.baseUrl)))}`,
    "ANTHROPIC_AUTH_TOKEN='<redacted>'",
    `unset ${UNSET_CHILD_ENV_VARS.join(" ")}`
  ];
  if (options.secureStorageDir) {
    lines.push(`CLAUDE_SECURESTORAGE_CONFIG_DIR=${shellQuote(options.secureStorageDir)}`);
  } else if (options.inheritedSecureStorageDir !== undefined && options.inheritedSecureStorageDir.trim().length > 0) {
    lines.push(`CLAUDE_SECURESTORAGE_CONFIG_DIR=${shellQuote(options.inheritedSecureStorageDir)}  # (inherited)`);
  }
  if (options.modelPickerNote) {
    lines.push("# interactive /model picker: fetches /v1/models on TTY launch (disable with CCMD_NO_MODEL_PICKER=1)");
  }
  for (const [key, value] of Object.entries(HOST_ISOLATION_ENV)) {
    lines.push(`${key}=${shellQuote(value)}`);
  }
  if (options.inheritedAutoModeServer !== undefined) {
    lines.push(`CLAUDE_CODE_AUTO_MODE_SERVER=${shellQuote(options.inheritedAutoModeServer)}  # (inherited)`);
  } else {
    lines.push("CLAUDE_CODE_AUTO_MODE_SERVER=0");
  }
  const effectiveCustomHeaders = options.customHeaders !== undefined ? options.customHeaders : options.zdr ? "x-cmd-zdr: 1" : null;
  if (effectiveCustomHeaders !== null) {
    lines.push(`ANTHROPIC_CUSTOM_HEADERS=${shellQuote(redactCustomHeadersForDryRun(effectiveCustomHeaders))}`);
  }
  if (options.maxContextTokens !== undefined && options.maxContextTokens !== null) {
    lines.push(`CLAUDE_CODE_MAX_CONTEXT_TOKENS=${options.maxContextTokens}`);
  } else if (options.inheritedMaxContextTokens !== undefined && options.inheritedMaxContextTokens.length > 0) {
    lines.push(`CLAUDE_CODE_MAX_CONTEXT_TOKENS=${shellQuote(options.inheritedMaxContextTokens)}  # (inherited)`);
  } else if (options.modelPickerNote && options.pickerContextTokens) {
    lines.push(`CLAUDE_CODE_MAX_CONTEXT_TOKENS=${options.pickerContextTokens}  # (interactive launch with xhigh; set --context-window to change)`);
  }
  if (options.autoCompactWindow !== undefined && options.autoCompactWindow !== null) {
    lines.push(`CLAUDE_CODE_AUTO_COMPACT_WINDOW=${options.autoCompactWindow}`);
  } else if (options.inheritedAutoCompactWindow !== undefined && options.inheritedAutoCompactWindow.length > 0) {
    lines.push(`CLAUDE_CODE_AUTO_COMPACT_WINDOW=${shellQuote(options.inheritedAutoCompactWindow)}  # (inherited)`);
  }
  if (options.effort !== undefined && options.effort !== null) {
    lines.push(`CLAUDE_CODE_EFFORT_LEVEL=${options.effort}`);
  } else if (options.inheritedEffort !== undefined && options.inheritedEffort.length > 0) {
    lines.push(`CLAUDE_CODE_EFFORT_LEVEL=${shellQuote(options.inheritedEffort)}  # (inherited)`);
  }
  if (options.model !== null) {
    lines.push(`ANTHROPIC_MODEL=${shellQuote(options.model)}`);
  } else if (options.inheritedModel !== undefined && options.inheritedModel.length > 0) {
    lines.push(`ANTHROPIC_MODEL=${shellQuote(options.inheritedModel)}  # (inherited)`);
  }
  if (options.inheritedDefaultModel !== undefined && options.inheritedDefaultModel.length > 0) {
    lines.push(`ANTHROPIC_DEFAULT_MODEL=${shellQuote(options.inheritedDefaultModel)}  # (inherited)`);
  }
  const tiers = resolveModelTiers({
    model: options.model,
    haikuModel: options.haikuModel ?? null,
    subagentModel: options.subagentModel ?? null,
    pinTiers: Boolean(options.pinTiers)
  });
  const tierSlots = [
    ["fable", "ANTHROPIC_DEFAULT_FABLE_MODEL"],
    ["opus", "ANTHROPIC_DEFAULT_OPUS_MODEL"],
    ["sonnet", "ANTHROPIC_DEFAULT_SONNET_MODEL"],
    ["haiku", "ANTHROPIC_DEFAULT_HAIKU_MODEL"],
    ["smallFast", "ANTHROPIC_SMALL_FAST_MODEL"],
    ["subagent", "CLAUDE_CODE_SUBAGENT_MODEL"],
    ["autoMode", "CLAUDE_CODE_AUTO_MODE_MODEL"],
    ["bgClassifier", "CLAUDE_CODE_BG_CLASSIFIER_MODEL"]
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
  return lines.join(`
`) + `
`;
}
function isExecutableFile(filePath, platform) {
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
function resolveExecutable(name, env = process.env, platform = process.platform) {
  const pathValue = getEnvValue(env, "PATH", platform);
  if (!pathValue) {
    return null;
  }
  const delimiter = platform === "win32" ? ";" : ":";
  const dirs = pathValue.split(delimiter).map((d) => platform === "win32" ? d.replace(/^"+|"+$/g, "") : d).filter((d) => d.length > 0 && isAbsolutePathForPlatform(d, platform));
  const pathExtValue = platform === "win32" ? getEnvValue(env, "PATHEXT", platform) || ".EXE;.CMD;.BAT;.COM" : "";
  const rawExts = platform === "win32" ? pathExtValue.split(";").map((e) => e.trim()).filter((e) => WINDOWS_SPAWNABLE_EXTS.has(e.toLowerCase())) : [""];
  const extensions = platform === "win32" ? rawExts.length > 0 ? rawExts : [".exe", ".cmd", ".bat", ".com"] : [""];
  const hasExt = platform === "win32" && extensions.some((ext) => name.toLowerCase().endsWith(ext.toLowerCase()));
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
function resolveClaudeExecutable(env = process.env, platform = process.platform, homeDir) {
  const onPath = resolveExecutable("claude", env, platform);
  if (onPath !== null) {
    return onPath;
  }
  const home = homeDir || getEnvValue(env, "HOME", platform) || (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) || os.homedir();
  if (!home) {
    return null;
  }
  const fallbacks = platform === "win32" ? [
    path.join(home, ".local", "bin", "claude.exe"),
    path.join(home, ".local", "bin", "claude.cmd"),
    path.join(home, ".claude", "local", "claude.exe"),
    path.join(home, ".claude", "local", "claude.cmd")
  ] : [
    path.join(home, ".local", "bin", "claude"),
    path.join(home, ".claude", "local", "claude")
  ];
  for (const candidate of fallbacks) {
    if (isExecutableFile(candidate, platform)) {
      return candidate;
    }
  }
  return null;
}
async function readJsonBounded(response, deadline, maxBytes) {
  if (!response.body) {
    return JSON.parse(await Promise.race([response.text(), deadline]));
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let complete = false;
  try {
    for (;; ) {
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
      reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function describeFetchError(err) {
  const { message, cause } = err;
  const reason = cause?.code ?? cause?.message;
  return typeof reason === "string" && reason.length > 0 ? `${message} (${reason})` : message;
}
async function fetchJson(options) {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const controller = new AbortController;
  let timer;
  let timedOut = false;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error(`timed out after ${options.timeoutMs / 1000}s`);
      reject(err);
      controller.abort(err);
    }, options.timeoutMs);
  });
  let response = null;
  try {
    response = await Promise.race([
      fetchFn(options.url, {
        method: "GET",
        headers: options.headers,
        redirect: "error",
        signal: controller.signal
      }),
      deadline
    ]);
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      return { kind: "http", status: response.status, statusText: response.statusText };
    }
    const payload = await readJsonBounded(response, deadline, options.maxBytes ?? 10 * 1024 * 1024);
    return { kind: "ok", payload };
  } catch (err) {
    if (timedOut) {
      return { kind: "timeout", message: `timed out after ${options.timeoutMs / 1000}s` };
    }
    if (response !== null) {
      return { kind: "body", message: err.message };
    }
    const message = describeFetchError(err);
    return { kind: /redirect/i.test(message) ? "redirect" : "network", message };
  } finally {
    clearTimeout(timer);
  }
}

// src/models.ts
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";
import process2 from "node:process";
var CLAUDE_MODEL_PICKER_TIMEOUT_MS = 2500;
var CLAUDE_MODEL_PICKER_MAX_OPTIONS = 40;
var CLAUDE_NON_CLAUDE_BEHAVES_AS = "claude-sonnet-4-6";
var CLAUDE_NON_INTERACTIVE_SUBCOMMANDS = new Set([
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
  "upgrade"
]);
var CLAUDE_BEHAVES_AS_CONTEXT_TOKENS = 200000;
function resolvePickerCapabilities(options) {
  if (options.hasContextWindow) {
    return { omitBehavesAs: true, contextTokens: null };
  }
  const wantsXhigh = options.effort?.trim().toLowerCase() === "xhigh";
  return {
    omitBehavesAs: wantsXhigh,
    contextTokens: wantsXhigh && !options.compactDisabled ? CLAUDE_BEHAVES_AS_CONTEXT_TOKENS : null
  };
}
function isClaudeSubcommand(arg) {
  return arg !== undefined && CLAUDE_NON_INTERACTIVE_SUBCOMMANDS.has(arg);
}
var CLAUDE_VALUE_FLAGS = new Set([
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
  "--system-prompt-snapshot"
]);
var CLAUDE_OPTIONAL_VALUE_FLAGS = new Set([
  "-d",
  "--debug",
  "--from-pr",
  "--prompt-suggestions",
  "--remote-control",
  "-r",
  "--resume",
  "--teleport",
  "-w",
  "--worktree"
]);
var CLAUDE_VARIADIC_FLAGS = new Set([
  "--add-dir",
  "--allowedTools",
  "--allowed-tools",
  "--betas",
  "--disallowedTools",
  "--disallowed-tools",
  "--file",
  "--mcp-config",
  "--tools"
]);
function formatModelsUsage(program = "ccmd") {
  const isCxmd = program === "cxmd";
  const defaultDesc = isCxmd ? "By default, shows only models compatible with Codex CLI (/responses)." : "By default, shows only models compatible with Claude Code (/messages).";
  const claudeDesc = isCxmd ? "Show /messages-compatible models for Claude Code." : "Show /messages-compatible models (default).";
  const codexDesc = isCxmd ? "Show /responses-compatible models for Codex CLI (default)." : "Show /responses-compatible models for Codex CLI.";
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
function buildModelsUrl(baseUrl) {
  try {
    const parsed = new URL(baseUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    parsed.pathname = cleanPath.endsWith("/v1") ? `${cleanPath}/models` : `${cleanPath}/v1/models`;
    return parsed.toString();
  } catch {
    const trimmed = baseUrl.replace(/\/+$/, "");
    if (trimmed.endsWith("/v1")) {
      return `${trimmed}/models`;
    }
    return `${trimmed}/v1/models`;
  }
}
function filterModels(models, target) {
  const objects = models.filter((m) => typeof m === "object" && m !== null);
  if (target === "all") {
    return objects;
  }
  const hasEndpointMetadata = objects.some((m) => Array.isArray(m.supported_endpoints));
  if (!hasEndpointMetadata) {
    return objects;
  }
  const requiredEndpoint = target === "codex" ? "/responses" : "/messages";
  return objects.filter((m) => Array.isArray(m.supported_endpoints) && m.supported_endpoints.includes(requiredEndpoint));
}
function formatContextLength(n) {
  if (n === undefined || !Number.isFinite(n) || n <= 0) {
    return "-";
  }
  if (n >= 999500) {
    const millions = Math.round(n / 1e5) / 10;
    return Number.isInteger(millions) ? `${millions}M` : `${millions.toFixed(1)}M`;
  }
  if (n >= 1000) {
    return `${Math.round(n / 1000)}k`;
  }
  return String(n);
}
function formatModelsTable(models, target, program = "ccmd") {
  const filtered = filterModels(models, target);
  if (filtered.length === 0) {
    if (target === "all") {
      return `No models returned by provider.
`;
    }
    const endpoint = target === "codex" ? "/responses" : "/messages";
    return `No ${endpoint}-compatible models found (try \`${program} models --all\`).
`;
  }
  const rows = filtered.map((m) => ({
    id: stripControlChars(typeof m.id === "string" ? m.id : String(m.id ?? "")),
    ctx: formatContextLength(m.context_length),
    name: stripControlChars(typeof m.name === "string" ? m.name : "")
  }));
  const idWidth = Math.max("MODEL ID".length, ...rows.map((r) => r.id.length));
  const ctxWidth = Math.max("CONTEXT".length, ...rows.map((r) => r.ctx.length));
  const lines = [
    `${"MODEL ID".padEnd(idWidth)}  ${"CONTEXT".padEnd(ctxWidth)}  NAME`,
    `${"-".repeat(idWidth)}  ${"-".repeat(ctxWidth)}  ----`
  ];
  for (const row of rows) {
    lines.push(`${row.id.padEnd(idWidth)}  ${row.ctx.padEnd(ctxWidth)}  ${row.name}`.trimEnd());
  }
  return lines.join(`
`) + `
`;
}
async function runModelsCommand(options) {
  const stdout = options.stdout ?? ((t) => process2.stdout.write(t));
  const stderr = options.stderr ?? ((t) => process2.stderr.write(t));
  const program = options.program ?? "ccmd";
  if (options.help) {
    stdout(formatModelsUsage(program));
    return 0;
  }
  const urlCheck = validateBaseUrl(options.baseUrl, options.env ?? process2.env, options.platform ?? process2.platform);
  if (!urlCheck.ok) {
    stderr(`${program}: ${stripControlChars(urlCheck.message)}
`);
    return 1;
  }
  const url = buildModelsUrl(urlCheck.url);
  const safeUrl = stripControlChars(redactUrlCredentials(url));
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const headers = { Accept: "application/json" };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const result = await fetchJson({ url, headers, timeoutMs: 15000, fetchFn });
  if (result.kind !== "ok") {
    const detail = result.kind === "http" ? `HTTP ${result.status} ${result.statusText}` : result.message;
    stderr(`${program}: ${result.kind === "body" ? "invalid JSON from" : "failed to fetch models from"} ${safeUrl}: ${stripControlChars(detail).trim()}
`);
    return 1;
  }
  const payload = result.payload;
  const data = typeof payload === "object" && payload !== null && Array.isArray(payload.data) ? payload.data : null;
  if (data === null) {
    stderr(`${program}: unexpected response shape from ${safeUrl} (expected { data: [...] })
`);
    return 1;
  }
  if (options.json) {
    const filtered = filterModels(data, options.target);
    stdout(JSON.stringify({ object: "list", data: filtered }, null, 2) + `
`);
    return 0;
  }
  stdout(formatModelsTable(data, options.target, program));
  return 0;
}
function isModelPickerDisabled(env = process2.env, platform = process2.platform) {
  const raw = getEnvValue(env, "CCMD_NO_MODEL_PICKER", platform);
  if (raw === undefined) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}
function shouldInjectClaudeModelPicker(claudeArgs, options) {
  const env = options?.env ?? process2.env;
  const platform = options?.platform ?? process2.platform;
  if (isModelPickerDisabled(env, platform)) {
    return false;
  }
  const stdinIsTTY = options?.stdinIsTTY ?? Boolean(process2.stdin.isTTY);
  const stdoutIsTTY = options?.stdoutIsTTY ?? Boolean(process2.stdout.isTTY);
  if (!stdinIsTTY || !stdoutIsTTY) {
    return false;
  }
  let checkedFirstPositional = false;
  for (let i = 0;i < claudeArgs.length; i++) {
    const arg = claudeArgs[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      break;
    }
    if (arg === "-p" || arg === "--print" || arg === "-h" || arg === "--help" || arg === "-v" || arg === "-V" || arg === "--version" || arg === "--bare" || arg === "--settings" || arg.startsWith("--settings=") || arg === "--desktop" || arg === "--cloud" || arg.startsWith("--cloud=") || arg === "--bg" || arg === "--background" || /^-[cphv]*[phv][cphv]*$/.test(arg)) {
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
var CLAUDE_FAMILY_ORDER = ["opus", "fable", "sonnet", "haiku"];
function getClaudeFamilyPriority(id) {
  const normalized = id.trim().toLowerCase().replace(/^anthropic\//, "");
  for (let i = 0;i < CLAUDE_FAMILY_ORDER.length; i++) {
    if (normalized.startsWith(`claude-${CLAUDE_FAMILY_ORDER[i]}-`)) {
      return i;
    }
  }
  return CLAUDE_FAMILY_ORDER.length;
}
function parseClaudeVersion(id) {
  const normalized = id.trim().toLowerCase().replace(/^anthropic\//, "");
  const match = /^claude-(?:opus|fable|sonnet|haiku)-([0-9]+(?:[.-][0-9]+)*)/.exec(normalized);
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
function compareClaudeVersionsDesc(aId, bId) {
  const aVer = parseClaudeVersion(aId);
  const bVer = parseClaudeVersion(bId);
  if (aVer.major !== bVer.major) {
    return bVer.major - aVer.major;
  }
  if (aVer.minor !== bVer.minor) {
    return bVer.minor - aVer.minor;
  }
  if (aVer.date === 0 && bVer.date !== 0) {
    return -1;
  }
  if (aVer.date !== 0 && bVer.date === 0) {
    return 1;
  }
  return bVer.date - aVer.date;
}
function orderClaudePickerModels(models, options) {
  const filtered = filterModels(models, "claude");
  const seen = new Set;
  const claudeModels = [];
  const nonClaudeModels = [];
  for (let i = 0;i < filtered.length; i++) {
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
  const featured = [];
  const featuredIds = new Set;
  for (let famIdx = 0;famIdx < CLAUDE_FAMILY_ORDER.length; famIdx++) {
    const candidates = claudeModels.filter((entry) => getClaudeFamilyPriority(entry.id) === famIdx).sort((a, b) => compareClaudeVersionsDesc(a.id, b.id) || a.index - b.index);
    const newest = candidates[0];
    if (newest !== undefined) {
      featured.push(newest.model);
      featuredIds.add(newest.id);
    }
  }
  const remainingClaude = claudeModels.filter((entry) => !featuredIds.has(entry.id)).sort((a, b) => getClaudeFamilyPriority(a.id) - getClaudeFamilyPriority(b.id) || compareClaudeVersionsDesc(a.id, b.id) || a.index - b.index).map((entry) => entry.model);
  const combined = [...featured, ...nonClaudeModels, ...remainingClaude];
  const selected = options?.selectedModel ? stripControlChars(options.selectedModel).trim() : "";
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
function buildClaudeModelPickerData(models, options) {
  const ordered = orderClaudePickerModels(models, {
    selectedModel: options?.selectedModel
  });
  if (ordered.length === 0) {
    return null;
  }
  const hasClaudeModels = ordered.some((m) => isClaudeModelId(m.id));
  const rows = ordered.map((m) => {
    const model = stripControlChars(m.id).trim();
    const rawLabel = stripControlChars(typeof m.name === "string" ? m.name : "").trim();
    const label = (rawLabel.length > 0 ? rawLabel : model).slice(0, 80);
    const ctx = formatContextLength(m.context_length);
    const description = (`Command Code · ${model}` + (ctx !== "-" ? ` · ${ctx} ctx` : "")).slice(0, 120);
    const row = { model, label, description };
    if (!options?.omitBehavesAs && !isClaudeModelId(model)) {
      row.behavesAs = CLAUDE_NON_CLAUDE_BEHAVES_AS;
    }
    return row;
  });
  const maxBytes = (options?.platform ?? process2.platform) === "win32" ? 6000 : 32000;
  let json = JSON.stringify({
    modelPicker: { options: rows, replaceBuiltInOptions: true }
  });
  while (Buffer.byteLength(json, "utf8") > maxBytes && rows.length > 0) {
    rows.pop();
    json = JSON.stringify({
      modelPicker: { options: rows, replaceBuiltInOptions: true }
    });
  }
  if (rows.length === 0) {
    return null;
  }
  const cleanSelected = options?.selectedModel ? stripControlChars(options.selectedModel).trim() : "";
  const defaultModel = cleanSelected.length > 0 ? cleanSelected : rows[0].model;
  return { settingsJson: json, defaultModel, hasClaudeModels };
}
function prepareClaudeModelPickerTempFile(pickerJson) {
  let tmpDir = null;
  try {
    tmpDir = fs2.mkdtempSync(path2.join(os2.tmpdir(), "ccmd-claude-picker-"));
    const filePath = path2.join(tmpDir, "settings.json");
    fs2.writeFileSync(filePath, pickerJson, {
      encoding: "utf8",
      mode: 384,
      flag: "wx"
    });
    const dirToClean = tmpDir;
    return {
      filePath,
      cleanup: () => {
        try {
          fs2.rmSync(dirToClean, { recursive: true, force: true });
        } catch {}
      }
    };
  } catch {
    if (tmpDir !== null) {
      try {
        fs2.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
    return null;
  }
}
async function fetchClaudeModelPickerData(options) {
  const env = options.env ?? process2.env;
  const platform = options.platform ?? process2.platform;
  const urlCheck = validateBaseUrl(options.baseUrl, env, platform);
  if (!urlCheck.ok) {
    return null;
  }
  const url = buildModelsUrl(urlCheck.url);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const headers = { Accept: "application/json" };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const result = await fetchJson({
    url,
    headers,
    timeoutMs: options.timeoutMs ?? CLAUDE_MODEL_PICKER_TIMEOUT_MS,
    fetchFn
  });
  if (result.kind !== "ok") {
    return null;
  }
  const payload = result.payload;
  const data = typeof payload === "object" && payload !== null && Array.isArray(payload.data) ? payload.data : null;
  if (data === null) {
    return null;
  }
  return buildClaudeModelPickerData(data, {
    platform,
    selectedModel: options.selectedModel,
    omitBehavesAs: options.omitBehavesAs
  });
}

// src/secrets.ts
import { spawnSync } from "node:child_process";
import fs3 from "node:fs";
import os3 from "node:os";
import path3 from "node:path";
var COMMAND_CODE_STUDIO_URL = "https://commandcode.ai/studio";
var TOKEN_ENV_VARS = [
  "COMMAND_CODE_TOKEN",
  "COMMAND_CODE_API_KEY",
  "COMMANDCODE_API_KEY",
  "CMD_API_KEY"
];
var DEFAULT_SERVICE = "ccmd";
var LEGACY_SERVICE = "command-code";
var DEFAULT_PASS_ENTRY = "ccmd/token";
var LEGACY_PASS_ENTRY = "command-code/token";
var SECRET_APP_ATTR = "ccmd";
var SECRET_CMD_TIMEOUT_MS = 1e4;
var WINDOWS_CRED_HELPER_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class CcmdWinCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, uint type, int reservedFlag, out IntPtr credentialPtr);

  [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWrite([In] ref CREDENTIAL userCredential, uint flags);

  [DllImport("Advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDelete(string target, uint type, int flags);

  [DllImport("Advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
  private static extern void CredFree(IntPtr cred);

  public static string Read(string target) {
    IntPtr ptr;
    if (!CredRead(target, 1, 0, out ptr)) return null;
    try {
      var cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return null;
      var bytes = new byte[cred.CredentialBlobSize];
      Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
      return Encoding.UTF8.GetString(bytes);
    } finally {
      CredFree(ptr);
    }
  }

  public static bool Write(string target, string user, string secret) {
    var bytes = Encoding.UTF8.GetBytes(secret);
    var blob = Marshal.AllocCoTaskMem(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      var cred = new CREDENTIAL {
        Type = 1,
        TargetName = target,
        CredentialBlobSize = (uint)bytes.Length,
        CredentialBlob = blob,
        Persist = 2,
        UserName = string.IsNullOrEmpty(user) ? "ccmd" : user
      };
      return CredWrite(ref cred, 0);
    } finally {
      for (int i = 0; i < bytes.Length; i++) {
        Marshal.WriteByte(blob, i, 0);
        bytes[i] = 0;
      }
      Marshal.FreeCoTaskMem(blob);
    }
  }

  public static int Delete(string target) {
    if (CredDelete(target, 1, 0)) return 0;
    int err = Marshal.GetLastWin32Error();
    return err == 1168 ? 3 : 1;
  }
}
`;
var WINDOWS_GET_SECRET_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "try {",
  `  Add-Type -TypeDefinition @'
${WINDOWS_CRED_HELPER_CS}
'@`,
  "  $cm = [CcmdWinCred]::Read($env:__CCMD_CRED_TARGET)",
  "  if ($null -ne $cm) { [Console]::Out.Write($cm); exit 0 }",
  "} catch {",
  "  # Continue to SecretManagement fallback (e.g. Constrained Language Mode blocks Add-Type).",
  "}",
  "if (Get-Command Get-Secret -ErrorAction SilentlyContinue) {",
  "  $params = @{ Name = $env:__CCMD_SECRET_NAME; AsPlainText = $true; ErrorAction = 'Stop' }",
  "  if (-not [string]::IsNullOrEmpty($env:__CCMD_SECRET_VAULT)) { $params['Vault'] = $env:__CCMD_SECRET_VAULT }",
  "  $secret = Get-Secret @params",
  "  if ($null -ne $secret) { [Console]::Out.Write([string]$secret); exit 4 }",
  "}",
  "exit 1"
].join(`
`);
var WINDOWS_SET_SECRET_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$raw = [Console]::In.ReadToEnd()",
  "if ([string]::IsNullOrWhiteSpace($raw)) { exit 2 }",
  `Add-Type -TypeDefinition @'
${WINDOWS_CRED_HELPER_CS}
'@`,
  "if ([CcmdWinCred]::Write($env:__CCMD_CRED_TARGET, $env:USERNAME, $raw)) { exit 0 }",
  "exit 1"
].join(`
`);
var WINDOWS_REMOVE_SECRET_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `Add-Type -TypeDefinition @'
${WINDOWS_CRED_HELPER_CS}
'@`,
  "exit ([CcmdWinCred]::Delete($env:__CCMD_CRED_TARGET))"
].join(`
`);
function isValidPassEntry(entry) {
  if (entry.length === 0 || entry.startsWith("-") || entry.startsWith("/")) {
    return false;
  }
  if (/[\x00-\x1f\x7f\\]/.test(entry)) {
    return false;
  }
  return !entry.split("/").includes("..");
}
function makeEnoentResult(cmd) {
  const err = Object.assign(new Error(`spawnSync ${cmd} ENOENT`), {
    code: "ENOENT"
  });
  return { status: null, stdout: "", error: err, timedOut: false };
}
function defaultRunCommand(cmd, args, env, stdin) {
  let resolvedCmd = cmd;
  if (process.platform === "darwin" && cmd === "security") {
    resolvedCmd = "/usr/bin/security";
  } else if (process.platform === "linux" && (cmd === "secret-tool" || cmd === "pass")) {
    const found = resolveExecutable(cmd, env, "linux");
    if (found === null) {
      return makeEnoentResult(cmd);
    }
    resolvedCmd = found;
  }
  const result = spawnSync(resolvedCmd, [...args], {
    env: { ...env },
    input: stdin,
    encoding: "utf8",
    stdio: [
      stdin !== undefined ? "pipe" : "ignore",
      "pipe",
      cmd === "secret-tool" ? "pipe" : "ignore"
    ],
    timeout: SECRET_CMD_TIMEOUT_MS,
    windowsHide: true
  });
  const code = result.error?.code;
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
    timedOut: code === "ETIMEDOUT"
  };
}
function sanitizeToken(raw) {
  if (raw === undefined || raw === null) {
    return null;
  }
  const newlineIndex = raw.indexOf(`
`);
  let line = newlineIndex === -1 ? raw : raw.slice(0, newlineIndex);
  if (line.endsWith("\r")) {
    line = line.slice(0, -1);
  }
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/[^\x20-\x7e]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}
function detectUsername(env, platform) {
  const fromUser = getEnvValue(env, "USER", platform);
  if (fromUser && fromUser.length > 0) {
    return fromUser;
  }
  const fromUsername = getEnvValue(env, "USERNAME", platform);
  if (fromUsername && fromUsername.length > 0) {
    return fromUsername;
  }
  try {
    return os3.userInfo().username;
  } catch {
    return "";
  }
}
function getActiveTokenEnvVar(env = process.env, platform = process.platform) {
  for (const key of TOKEN_ENV_VARS) {
    const clean = sanitizeToken(getEnvValue(env, key, platform));
    if (clean !== null) {
      return key;
    }
  }
  return null;
}
function escapeSecurityInteractiveArg(val) {
  if (/[\x00-\x1f\x7f]/.test(val)) {
    throw new Error("keychain service/account values cannot contain control characters");
  }
  return val.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}
function buildWindowsSecretEnv(env, platform) {
  const secretName = getEnvValue(env, "COMMAND_CODE_SECRET_NAME", platform) || LEGACY_SERVICE;
  const credTarget = `${DEFAULT_SERVICE}:${secretName}`;
  const secretVault = getEnvValue(env, "COMMAND_CODE_SECRET_VAULT", platform) ?? "";
  const psEnv = { ...env };
  setEnvCaseAware(psEnv, "__CCMD_SECRET_NAME", secretName, platform);
  setEnvCaseAware(psEnv, "__CCMD_CRED_TARGET", credTarget, platform);
  if (secretVault.length > 0) {
    setEnvCaseAware(psEnv, "__CCMD_SECRET_VAULT", secretVault, platform);
  } else {
    deleteEnvKeyCaseAware(psEnv, "__CCMD_SECRET_VAULT", platform);
  }
  return { psEnv, secretName, credTarget, secretVault };
}
function isEnoent(err) {
  if (err === undefined) {
    return false;
  }
  const code = err.code;
  return code === "ENOENT" || err.message.includes("ENOENT");
}
function lookupMacosService(service, hasExplicitAccount, explicitAccount, defaultAccount, env, runCommand) {
  if (hasExplicitAccount) {
    const res = runCommand("security", ["find-generic-password", "-s", service, "-a", explicitAccount, "-w"], env);
    if (res.status === 0) {
      const clean = sanitizeToken(res.stdout);
      if (clean !== null) {
        return {
          token: clean,
          source: `macos-keychain(service=${service},account=${explicitAccount})`
        };
      }
    }
    return null;
  }
  if (defaultAccount.length > 0) {
    const res = runCommand("security", ["find-generic-password", "-s", service, "-a", defaultAccount, "-w"], env);
    if (res.status === 0) {
      const clean = sanitizeToken(res.stdout);
      if (clean !== null) {
        return {
          token: clean,
          source: `macos-keychain(service=${service},account=${defaultAccount})`
        };
      }
    }
  }
  const fallback = runCommand("security", ["find-generic-password", "-s", service, "-w"], env);
  if (fallback.status === 0) {
    const clean = sanitizeToken(fallback.stdout);
    if (clean !== null) {
      return {
        token: clean,
        source: `macos-keychain(service=${service},account=(any))`
      };
    }
  }
  return null;
}
function lookupSecretTool(attrs, label, env, runCommand) {
  const res = runCommand("secret-tool", ["lookup", "--", ...attrs], env);
  if (res.status === 0) {
    const clean = sanitizeToken(res.stdout);
    if (clean !== null) {
      return { token: clean, source: label };
    }
  }
  return null;
}
function resolveCmdAuthFilePath(env = process.env, platform = process.platform, homeDir) {
  const explicitFile = getEnvValue(env, "COMMAND_CODE_AUTH_FILE", platform);
  if (explicitFile && explicitFile.length > 0) {
    return explicitFile;
  }
  const home = homeDir ?? getEnvValue(env, "HOME", platform) ?? (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) ?? os3.homedir();
  if (!home) {
    return null;
  }
  return path3.join(home, ".commandcode", "auth.json");
}
function readCmdCliAuthToken(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (!options.ignoreOptOut) {
    const optOut = (getEnvValue(env, "COMMAND_CODE_NO_CMD_AUTH", platform) ?? "").trim().toLowerCase();
    if (optOut === "1" || optOut === "true" || optOut === "yes") {
      return null;
    }
  }
  const explicitFile = getEnvValue(env, "COMMAND_CODE_AUTH_FILE", platform);
  const filePath = resolveCmdAuthFilePath(env, platform, options.homeDir);
  if (filePath === null) {
    return null;
  }
  let raw;
  try {
    const stat = fs3.statSync(filePath);
    if (!stat.isFile() || stat.size > 64 * 1024) {
      return null;
    }
    raw = fs3.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const apiKey = parsed.apiKey;
  if (typeof apiKey !== "string") {
    return null;
  }
  const clean = sanitizeToken(apiKey);
  if (clean === null) {
    return null;
  }
  const displayPath = explicitFile && explicitFile.length > 0 ? explicitFile : "~/.commandcode/auth.json";
  return { token: clean, source: `cmd-cli-auth(${displayPath})` };
}
function resolveToken(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const baseRunner = options.runCommand ?? defaultRunCommand;
  let timedOut = false;
  const runCommand = (cmd, args, cmdEnv, stdin) => {
    if (timedOut) {
      return { status: null, stdout: "", timedOut: true };
    }
    const res = baseRunner(cmd, args, cmdEnv, stdin);
    if (res.timedOut) {
      timedOut = true;
    }
    return res;
  };
  for (const key of TOKEN_ENV_VARS) {
    const direct = sanitizeToken(getEnvValue(env, key, platform));
    if (direct !== null) {
      return { token: direct, source: `env:${key}` };
    }
  }
  const defaultAccount = options.username !== undefined ? options.username : detectUsername(env, platform) || "default";
  if (platform === "darwin") {
    const explicitService = getEnvValue(env, "COMMAND_CODE_KEYCHAIN_SERVICE", platform);
    const hasExplicitAccount = hasEnvKey(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform);
    const explicitAccount = hasExplicitAccount ? getEnvValue(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) ?? "" : "";
    const services = explicitService && explicitService.length > 0 ? [explicitService] : [DEFAULT_SERVICE, LEGACY_SERVICE];
    for (const service of services) {
      const hit = lookupMacosService(service, hasExplicitAccount, explicitAccount, defaultAccount, env, runCommand);
      if (hit !== null) {
        return hit;
      }
    }
  } else if (platform === "linux") {
    const explicitService = getEnvValue(env, "COMMAND_CODE_SECRET_SERVICE", platform);
    const hasExplicitAccount = hasEnvKey(env, "COMMAND_CODE_SECRET_ACCOUNT", platform);
    const explicitAccount = hasExplicitAccount ? getEnvValue(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) ?? "" : "";
    const services = explicitService && explicitService.length > 0 ? [explicitService] : [DEFAULT_SERVICE, LEGACY_SERVICE];
    for (const service of services) {
      if (hasExplicitAccount) {
        const scoped = lookupSecretTool(["application", SECRET_APP_ATTR, "service", service, "account", explicitAccount], `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${explicitAccount})`, env, runCommand);
        if (scoped !== null)
          return scoped;
      } else {
        if (defaultAccount.length > 0) {
          const scoped = lookupSecretTool(["application", SECRET_APP_ATTR, "service", service, "account", defaultAccount], `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${defaultAccount})`, env, runCommand);
          if (scoped !== null)
            return scoped;
        }
        const scopedAny = lookupSecretTool(["application", SECRET_APP_ATTR, "service", service], `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=(any))`, env, runCommand);
        if (scopedAny !== null)
          return scopedAny;
      }
      if (hasExplicitAccount) {
        const legacy = lookupSecretTool(["service", service, "account", explicitAccount], `secret-tool(service=${service},account=${explicitAccount})`, env, runCommand);
        if (legacy !== null)
          return legacy;
      } else {
        if (defaultAccount.length > 0) {
          const legacy = lookupSecretTool(["service", service, "account", defaultAccount], `secret-tool(service=${service},account=${defaultAccount})`, env, runCommand);
          if (legacy !== null)
            return legacy;
        }
        const legacyAny = lookupSecretTool(["service", service], `secret-tool(service=${service},account=(any))`, env, runCommand);
        if (legacyAny !== null)
          return legacyAny;
      }
    }
    const explicitPass = getEnvValue(env, "COMMAND_CODE_PASS_ENTRY", platform);
    const passEntries = explicitPass && explicitPass.length > 0 ? [explicitPass] : [DEFAULT_PASS_ENTRY, LEGACY_PASS_ENTRY];
    for (const passEntry of passEntries) {
      if (!isValidPassEntry(passEntry)) {
        continue;
      }
      const passRes = runCommand("pass", ["show", "--", passEntry], env);
      if (passRes.status === 0) {
        const clean = sanitizeToken(passRes.stdout);
        if (clean !== null) {
          return { token: clean, source: `pass(${passEntry})` };
        }
      }
    }
  } else if (platform === "win32") {
    const { psEnv, secretName, credTarget, secretVault } = buildWindowsSecretEnv(env, platform);
    const psArgs = [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_GET_SECRET_SCRIPT
    ];
    for (const shell of resolveWindowsPowerShellCandidates(env)) {
      const res = runCommand(shell, psArgs, psEnv);
      if (res.timedOut) {
        break;
      }
      if (res.error !== undefined) {
        continue;
      }
      if (res.status === 0) {
        const clean = sanitizeToken(res.stdout);
        if (clean !== null) {
          return {
            token: clean,
            source: `windows-credential-manager(target=${credTarget})`
          };
        }
        break;
      }
      if (res.status === 4) {
        const clean = sanitizeToken(res.stdout);
        if (clean !== null) {
          const vaultLabel = secretVault.length > 0 ? secretVault : "(default)";
          return {
            token: clean,
            source: `secret-management(name=${secretName},vault=${vaultLabel})`
          };
        }
        break;
      }
      break;
    }
  }
  return readCmdCliAuthToken(options);
}
function storeToken(rawToken, options = {}) {
  const clean = sanitizeToken(rawToken);
  if (clean === null) {
    return {
      ok: false,
      message: "token must be non-empty printable ASCII without control characters"
    };
  }
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const defaultAccount = options.username ?? (detectUsername(env, platform) || "default");
  if (platform === "darwin") {
    const service = getEnvValue(env, "COMMAND_CODE_KEYCHAIN_SERVICE", platform) || DEFAULT_SERVICE;
    const account = hasEnvKey(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) ? getEnvValue(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) ?? "" : defaultAccount;
    let escSvc;
    let escAcct;
    try {
      escSvc = escapeSecurityInteractiveArg(service);
      escAcct = escapeSecurityInteractiveArg(account);
    } catch (err) {
      return { ok: false, message: err.message };
    }
    const hex = Buffer.from(clean, "utf8").toString("hex");
    const stdinCmd = `add-generic-password -U -s "${escSvc}" -a "${escAcct}" -X ${hex}
`;
    const res = runCommand("security", ["-i"], env, stdinCmd);
    if (res.timedOut) {
      return {
        ok: false,
        message: "timed out waiting for macOS Keychain (unlock Keychain Access and retry)"
      };
    }
    if (res.error === undefined && res.status === 0) {
      const verify = runCommand("security", ["find-generic-password", "-s", service, "-a", account, "-w"], env);
      if (verify.timedOut) {
        return {
          ok: false,
          message: "timed out verifying token in macOS Keychain"
        };
      }
      if (verify.error !== undefined || verify.status !== 0 || sanitizeToken(verify.stdout) !== clean) {
        return {
          ok: false,
          message: `failed to verify stored token in macOS Keychain (service=${service}, account=${account})`
        };
      }
      return {
        ok: true,
        source: `macos-keychain(service=${service},account=${account})`
      };
    }
    return {
      ok: false,
      message: `failed to store token in macOS Keychain (service=${service}, account=${account})`
    };
  }
  if (platform === "linux") {
    const service = getEnvValue(env, "COMMAND_CODE_SECRET_SERVICE", platform) || DEFAULT_SERVICE;
    const account = hasEnvKey(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) ? getEnvValue(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) ?? "" : defaultAccount;
    const stRes = runCommand("secret-tool", [
      "store",
      "--label=ccmd (Command Code)",
      "--",
      "application",
      SECRET_APP_ATTR,
      "service",
      service,
      "account",
      account
    ], env, `${clean}
`);
    if (stRes.error === undefined && stRes.status === 0) {
      return {
        ok: true,
        source: `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${account})`
      };
    }
    const passEntry = getEnvValue(env, "COMMAND_CODE_PASS_ENTRY", platform) || DEFAULT_PASS_ENTRY;
    if (!isValidPassEntry(passEntry)) {
      return {
        ok: false,
        message: `invalid COMMAND_CODE_PASS_ENTRY '${passEntry}'`
      };
    }
    const passRes = runCommand("pass", ["insert", "-f", "-e", "--", passEntry], env, `${clean}
`);
    if (passRes.error === undefined && passRes.status === 0) {
      return {
        ok: true,
        source: `pass(${passEntry})`,
        ...isEnoent(stRes.error) ? {} : {
          note: "secret-tool did not accept the token; if an older one is stored there it takes precedence over pass (check with `auth status`)."
        }
      };
    }
    if (stRes.timedOut || passRes.timedOut) {
      return {
        ok: false,
        message: "timed out waiting for Linux secret store (check keyring unlock / gpg pinentry)"
      };
    }
    const stMissing = isEnoent(stRes.error);
    const passMissing = isEnoent(passRes.error);
    if (stMissing && passMissing) {
      return {
        ok: false,
        message: "neither 'secret-tool' nor 'pass' is installed; install one or export COMMAND_CODE_TOKEN"
      };
    }
    if (stMissing) {
      return { ok: false, message: `failed to store token with pass (${passEntry})` };
    }
    if (passMissing) {
      return {
        ok: false,
        message: `failed to store token with secret-tool (application=${SECRET_APP_ATTR}, service=${service}, account=${account})`
      };
    }
    return {
      ok: false,
      message: `failed to store token with secret-tool (application=${SECRET_APP_ATTR}, service=${service}, account=${account}) or pass (${passEntry})`
    };
  }
  if (platform === "win32") {
    const { psEnv, credTarget } = buildWindowsSecretEnv(env, platform);
    const psArgs = [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_SET_SECRET_SCRIPT
    ];
    for (const shell of resolveWindowsPowerShellCandidates(env)) {
      const res = runCommand(shell, psArgs, psEnv, clean);
      if (res.timedOut) {
        return {
          ok: false,
          message: "timed out storing token in Windows Credential Manager"
        };
      }
      if (res.error !== undefined) {
        continue;
      }
      if (res.status === 0) {
        return {
          ok: true,
          source: `windows-credential-manager(target=${credTarget})`
        };
      }
      break;
    }
    return {
      ok: false,
      message: "failed to store token in Windows Credential Manager (PowerShell Constrained Language Mode blocks Add-Type; export COMMAND_CODE_API_KEY instead)"
    };
  }
  return {
    ok: false,
    message: `no OS secret store backend supported on ${platform}; export COMMAND_CODE_TOKEN instead`
  };
}
function clearToken(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const defaultAccount = options.username !== undefined ? options.username : detectUsername(env, platform) || "default";
  if (platform === "darwin") {
    const service = getEnvValue(env, "COMMAND_CODE_KEYCHAIN_SERVICE", platform) || DEFAULT_SERVICE;
    const hasExplicitAccount = hasEnvKey(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform);
    const account = hasExplicitAccount ? getEnvValue(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) ?? "" : defaultAccount;
    if (!hasExplicitAccount && account.length === 0) {
      return {
        ok: false,
        message: "cannot determine keychain account; set COMMAND_CODE_KEYCHAIN_ACCOUNT"
      };
    }
    const res = runCommand("security", ["delete-generic-password", "-s", service, "-a", account], env);
    if (res.timedOut) {
      return { ok: false, message: "timed out invoking macOS 'security' command" };
    }
    if (res.error !== undefined) {
      return { ok: false, message: "failed to invoke macOS 'security' command" };
    }
    if (res.status === 0) {
      return {
        ok: true,
        message: `removed token from macOS Keychain (service=${service}, account=${account})`
      };
    }
    if (res.status === 44) {
      return {
        ok: true,
        message: `no stored macOS Keychain entry found (service=${service}, account=${account})`
      };
    }
    return {
      ok: false,
      message: `failed to remove token from macOS Keychain (service=${service}, account=${account}, status=${res.status ?? "null"})`
    };
  }
  if (platform === "linux") {
    const service = getEnvValue(env, "COMMAND_CODE_SECRET_SERVICE", platform) || DEFAULT_SERVICE;
    const hasExplicitAccount = hasEnvKey(env, "COMMAND_CODE_SECRET_ACCOUNT", platform);
    const account = hasExplicitAccount ? getEnvValue(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) ?? "" : defaultAccount;
    const passEntry = getEnvValue(env, "COMMAND_CODE_PASS_ENTRY", platform) || DEFAULT_PASS_ENTRY;
    const removed = [];
    const errors = [];
    let unchecked = "";
    if (hasExplicitAccount || account.length > 0) {
      const scopedAttrs = [
        "application",
        SECRET_APP_ATTR,
        "service",
        service,
        "account",
        account
      ];
      const existing = runCommand("secret-tool", ["lookup", "--", ...scopedAttrs], env);
      if (existing.timedOut) {
        errors.push("timed out checking secret-tool entry");
      } else if (existing.error === undefined && existing.status === 0) {
        const res = runCommand("secret-tool", ["clear", "--", ...scopedAttrs], env);
        if (res.timedOut) {
          errors.push("timed out clearing secret-tool entry");
        } else if (res.error === undefined && res.status === 0) {
          removed.push(`secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${account})`);
        } else {
          errors.push(`failed to clear secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${account})`);
        }
      } else {
        const reason = /^secret-tool: (.+)$/m.exec(existing.stderr ?? "")?.[1];
        if (reason !== undefined) {
          unchecked = `could not check secret-tool: ${reason}`;
        }
      }
    }
    if (!isValidPassEntry(passEntry)) {
      return {
        ok: false,
        message: `invalid COMMAND_CODE_PASS_ENTRY '${passEntry}'`
      };
    }
    const home = options.homeDir || getEnvValue(env, "HOME", platform) || os3.homedir();
    const passStoreDir = getEnvValue(env, "PASSWORD_STORE_DIR", platform) || (home ? path3.join(home, ".password-store") : "");
    const resolvedStore = passStoreDir.length > 0 ? path3.resolve(passStoreDir) : "";
    const passGpgPath = resolvedStore.length > 0 ? path3.resolve(resolvedStore, `${passEntry}.gpg`) : "";
    const insideStore = resolvedStore.length > 0 && passGpgPath.startsWith(resolvedStore + path3.sep);
    if (insideStore && fs3.existsSync(passGpgPath)) {
      const passRes = runCommand("pass", ["rm", "-f", "--", passEntry], env);
      if (passRes.timedOut) {
        errors.push(`timed out removing pass(${passEntry})`);
      } else if (passRes.error === undefined && passRes.status === 0) {
        removed.push(`pass(${passEntry})`);
      } else {
        errors.push(`failed to remove pass(${passEntry})`);
      }
    }
    if (errors.length > 0) {
      return { ok: false, message: errors.join("; ") };
    }
    if (removed.length > 0) {
      return {
        ok: true,
        message: `removed token from ${removed.join(", ")}${unchecked ? ` (${unchecked})` : ""}`
      };
    }
    if (unchecked) {
      return { ok: false, message: unchecked };
    }
    return { ok: true, message: "no stored Linux secret entry found" };
  }
  if (platform === "win32") {
    const { psEnv, credTarget } = buildWindowsSecretEnv(env, platform);
    const psArgs = [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_REMOVE_SECRET_SCRIPT
    ];
    for (const shell of resolveWindowsPowerShellCandidates(env)) {
      const res = runCommand(shell, psArgs, psEnv);
      if (res.timedOut) {
        return {
          ok: false,
          message: "timed out removing token from Windows Credential Manager"
        };
      }
      if (res.error !== undefined) {
        continue;
      }
      if (res.status === 0) {
        return {
          ok: true,
          message: `removed token from Windows Credential Manager (target=${credTarget})`
        };
      }
      if (res.status === 3) {
        return {
          ok: true,
          message: `no stored Windows Credential Manager entry found (target=${credTarget})`
        };
      }
      break;
    }
    return {
      ok: false,
      message: "failed to remove token from Windows Credential Manager (PowerShell Constrained Language Mode may block Add-Type)"
    };
  }
  return {
    ok: false,
    message: `no OS secret store backend supported on ${platform}`
  };
}
function formatMissingTokenError(platform = process.platform, env = process.env, username, program = "ccmd") {
  const userLabel = username ?? (detectUsername(env, platform) || "<user>");
  const explicitKeychainService = getEnvValue(env, "COMMAND_CODE_KEYCHAIN_SERVICE", platform);
  const explicitSecretService = getEnvValue(env, "COMMAND_CODE_SECRET_SERVICE", platform);
  const explicitPassEntry = getEnvValue(env, "COMMAND_CODE_PASS_ENTRY", platform);
  const keychainService = explicitKeychainService || DEFAULT_SERVICE;
  const keychainAccount = getEnvValue(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) || userLabel;
  const secretService = explicitSecretService || DEFAULT_SERVICE;
  const secretAccount = getEnvValue(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) || userLabel;
  const passEntry = explicitPassEntry || DEFAULT_PASS_ENTRY;
  const secretName = getEnvValue(env, "COMMAND_CODE_SECRET_NAME", platform) || LEGACY_SERVICE;
  const lines = [
    `${program}: no Command Code token found.`,
    "",
    `Checked sources (OS: ${platform}):`,
    `  - env: ${TOKEN_ENV_VARS.join(", ")}`
  ];
  if (platform === "darwin") {
    const fallbackNote = explicitKeychainService ? "" : ` (fallback: ${LEGACY_SERVICE})`;
    lines.push(`  - macOS Keychain: service=${keychainService}${fallbackNote}, account=${keychainAccount}`);
  } else if (platform === "linux") {
    const stFallbackNote = explicitSecretService ? "" : ` (fallback: ${LEGACY_SERVICE})`;
    const passFallbackNote = explicitPassEntry ? "" : ` (fallback: ${LEGACY_PASS_ENTRY})`;
    lines.push(`  - Linux secret-tool: application=${SECRET_APP_ATTR}, service=${secretService}${stFallbackNote}, account=${secretAccount}`);
    lines.push(`  - Linux pass: ${passEntry}${passFallbackNote}`);
  } else if (platform === "win32") {
    lines.push(`  - Windows Credential Manager: target=${DEFAULT_SERVICE}:${secretName} (fallback: SecretManagement ${secretName})`);
  } else {
    lines.push(`  - No OS keychain backend configured for ${platform}`);
  }
  const noCmdAuth = (getEnvValue(env, "COMMAND_CODE_NO_CMD_AUTH", platform) ?? "").trim().toLowerCase();
  if (noCmdAuth !== "1" && noCmdAuth !== "true" && noCmdAuth !== "yes") {
    const authFile = getEnvValue(env, "COMMAND_CODE_AUTH_FILE", platform) || "~/.commandcode/auth.json";
    lines.push(`  - Command Code CLI auth file: ${authFile} (from \`cmd login\`)`);
  }
  lines.push("", `Run \`${program} auth set --open\` (opens ${COMMAND_CODE_STUDIO_URL}), run \`cmd login\`, or:`, '  export COMMAND_CODE_API_KEY="<your-token>"', "Note: OS secret store lookups time out after 10s (and short-circuit on timeout).");
  if (platform === "win32") {
    lines.push("Note: Credentials added manually via Windows Control Panel use UTF-16LE and may not decode properly; use `auth set` or COMMAND_CODE_API_KEY.");
  }
  return lines.join(`
`) + `
`;
}

// src/codex.ts
var CODEX_PROVIDER_ID = "ccmd";
var TESTED_MIN_CODEX_VERSION = "0.179.0";
var CODEX_API_KEY_ENV = "CCMD_CODEX_API_KEY";
var CODEX_HEADER_ENV_PREFIX = "CCMD_CODEX_SECRET_HEADER_";
var LEGACY_CODEX_HEADER_ENV_PREFIX = "CCMD_CODEX_HEADER_";
var CODEX_DEAD_CHATGPT_BASE_URL = "http://127.0.0.1:9/backend-api/";
var CODEX_MODEL_CATALOG_TIMEOUT_MS = 1500;
var CODEX_BUNDLED_MODELS_TIMEOUT_MS = 3000;
var CODEX_MODEL_CATALOG_MAX_MODELS = 200;
var CODEX_MODEL_CATALOG_MAX_BYTES = 8 * 1024 * 1024;
var CODEX_MAX_VALID_CONTEXT_TOKENS = 1e8;
var CODEX_VALUE_FLAGS = new Set([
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
  "--remote-auth-token-env"
]);
var CODEX_NON_INTERACTIVE_SUBCOMMANDS = new Set([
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
  "help"
]);
var DEFAULT_CODEX_REASONING_LEVELS = [
  { effort: "low", description: "Fast responses with lighter reasoning" },
  { effort: "medium", description: "Balanced speed and reasoning depth" },
  { effort: "high", description: "Greater reasoning depth for complex problems" },
  { effort: "xhigh", description: "Extra high reasoning depth for hard problems" }
];
var CODEX_EFFORT_LEVELS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent"
];
var UNSET_CODEX_CHILD_ENV_VARS = [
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
  "AZURE_OPENAI_ENDPOINT"
];
function parseCodexEffortLevel(raw) {
  const normalized = raw.trim().toLowerCase();
  if (CODEX_EFFORT_LEVELS.includes(normalized)) {
    return normalized;
  }
  return null;
}
function buildCodexBaseUrl(baseUrl) {
  try {
    const parsed = new URL(baseUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    parsed.pathname = cleanPath.endsWith("/v1") ? cleanPath : `${cleanPath}/v1`;
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      const user = parsed.username.toLowerCase() === "%3credacted%3e" ? "<redacted>" : parsed.username;
      const auth = parsed.password.length > 0 ? `${user}:${parsed.password}` : user;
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
function hasCodexProfileFlag(codexArgs) {
  for (let i = 0;i < codexArgs.length; i++) {
    const arg = codexArgs[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      break;
    }
    if (arg === "-p" || arg === "--profile" || arg.startsWith("--profile=") || arg.startsWith("-p") && arg.length > 2) {
      return true;
    }
    if (CODEX_VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
  }
  return false;
}
function tomlBasicString(value) {
  if (value.includes("\x00")) {
    throw new Error("cannot encode NUL byte in TOML string");
  }
  let out = '"';
  for (let i = 0;i < value.length; i++) {
    const ch = value[i] ?? "";
    const code = value.charCodeAt(i);
    if (ch === "\\") {
      out += "\\\\";
    } else if (ch === '"') {
      out += "\\\"";
    } else if (ch === "\b") {
      out += "\\b";
    } else if (ch === "\f") {
      out += "\\f";
    } else if (ch === `
`) {
      out += "\\n";
    } else if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else if (code < 32 || code === 127) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      out += ch;
    }
  }
  out += '"';
  return out;
}
function tomlKeySegment(key) {
  if (key.length === 0 || /[\s\x00-\x1f\x7f]/.test(key)) {
    throw new Error(`invalid TOML key segment '${key}'`);
  }
  if (/^[A-Za-z0-9_-]+$/.test(key)) {
    return key;
  }
  return tomlBasicString(key);
}
function resolveCodexCustomHeaders(parentEnv, zdr, platform = process.platform) {
  const raw = getEnvValue(parentEnv, "COMMAND_CODE_CUSTOM_HEADERS", platform);
  const parsed = parseCustomHeaderLines(raw);
  let sendZdrHeader = zdr;
  const envHeaders = [];
  for (const entry of parsed) {
    if (!/^[A-Za-z0-9-]+$/.test(entry.name)) {
      throw new Error(`invalid header name '${stripControlChars(entry.name)}' in COMMAND_CODE_CUSTOM_HEADERS`);
    }
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(entry.value)) {
      throw new Error(`header value for '${stripControlChars(entry.name)}' in COMMAND_CODE_CUSTOM_HEADERS contains control characters`);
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
function buildCodexConfigArgs(options) {
  const v1BaseUrl = buildCodexBaseUrl(options.baseUrl);
  const prefix = `model_providers.${CODEX_PROVIDER_ID}`;
  const args = [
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
    "features.daemon_auto_start=false"
  ];
  if (options.headers.sendZdrHeader) {
    args.push("-c", `${prefix}.http_headers.x-cmd-zdr="1"`);
  }
  for (const hdr of options.headers.envHeaders) {
    args.push("-c", `${prefix}.env_http_headers.${tomlKeySegment(hdr.name)}=${tomlBasicString(hdr.envVar)}`);
  }
  for (const envVar of [
    CODEX_API_KEY_ENV,
    ...options.headers.envHeaders.map((hdr) => hdr.envVar)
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
  const effectiveReview = options.reviewModel ?? (options.pinTiers && options.model !== null ? options.model : null);
  const effectiveSubagent = options.subagentModel ?? (options.pinTiers && options.model !== null ? options.model : null);
  if (effectiveReview !== null) {
    args.push("-c", `review_model=${tomlBasicString(effectiveReview)}`);
  }
  if (effectiveSubagent !== null) {
    args.push("-c", `agents.default_subagent_model=${tomlBasicString(effectiveSubagent)}`);
  }
  if (options.modelCatalogPath) {
    args.push("-c", `model_catalog_json=${tomlBasicString(options.modelCatalogPath)}`);
  }
  return args;
}
function buildCodexChildEnv(parentEnv, options) {
  const platform = options.platform ?? process.platform;
  const childEnv = { ...parentEnv };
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
    const shouldDrop = prefixes.some((prefix) => platform === "win32" ? existingKey.toLowerCase().startsWith(prefix.toLowerCase()) : existingKey.startsWith(prefix));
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
function formatCodexDryRun(options) {
  const headerLine = options.program === "cxmd" ? "# cxmd dry-run (no command executed)" : "# ccmd codex dry-run (no command executed)";
  const lines = [
    headerLine,
    `# token source: ${stripControlChars(options.tokenSource)}`,
    `${CODEX_API_KEY_ENV}='<redacted>'`,
    `unset ${[...UNSET_CODEX_CHILD_ENV_VARS, ...TOKEN_ENV_VARS, "COMMAND_CODE_CUSTOM_HEADERS"].join(" ")}`
  ];
  if (options.modelCatalogNote) {
    lines.push("# interactive /model picker: fetches /v1/models and passes temp model_catalog_json on TTY launch (disable with CCMD_NO_MODEL_PICKER=1)");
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
    headers: options.headers
  });
  let execLine = "exec codex";
  for (const arg of [...configArgs, ...options.codexArgs]) {
    execLine += ` ${shellQuote(arg)}`;
  }
  lines.push(execLine);
  return lines.join(`
`) + `
`;
}
function resolveCodexExecutable(env = process.env, platform = process.platform, homeDir) {
  const onPath = resolveExecutable("codex", env, platform);
  if (onPath !== null) {
    return onPath;
  }
  const home = homeDir || getEnvValue(env, "HOME", platform) || (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) || os4.homedir();
  const fallbacks = [];
  if (platform === "win32") {
    if (home) {
      fallbacks.push(path4.join(home, ".local", "bin", "codex.exe"), path4.join(home, ".local", "bin", "codex.cmd"));
    }
    const appData = getEnvValue(env, "APPDATA", platform);
    if (appData) {
      fallbacks.push(path4.join(appData, "npm", "codex.cmd"));
    }
  } else {
    if (home) {
      fallbacks.push(path4.join(home, ".local", "bin", "codex"));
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
function collectCodexConfigCandidates(homeDir, cwd, env, platform) {
  const candidates = [];
  const codexHome = getEnvValue(env, "CODEX_HOME", platform) || path4.join(homeDir, ".codex");
  candidates.push(path4.join(codexHome, "config.toml"));
  candidates.push(path4.join(codexHome, "managed_config.toml"));
  if (platform !== "win32") {
    candidates.push("/etc/codex/config.toml");
    candidates.push("/etc/codex/managed_config.toml");
  }
  let dir = path4.resolve(cwd);
  for (;; ) {
    candidates.push(path4.join(dir, ".codex", "config.toml"));
    if (fs4.existsSync(path4.join(dir, ".git"))) {
      break;
    }
    const parent = path4.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return candidates;
}
function parseTomlKeySegments(raw) {
  const segments = [];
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
function splitTomlKv(line) {
  let i = 0;
  let inQuote = null;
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
function scanCodexTomlFiles(candidates, platform = process.platform) {
  const seen = new Set;
  const findings = [];
  for (const filePath of candidates) {
    const resolved = path4.resolve(filePath);
    const dedupKey = platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);
    let raw;
    try {
      raw = fs4.readFileSync(resolved, "utf8");
    } catch {
      continue;
    }
    const hits = new Set;
    let section = "";
    let multilineDelim = null;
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
        if (section === `model_providers.${CODEX_PROVIDER_ID}` || section.startsWith(`model_providers.${CODEX_PROVIDER_ID}.`) || section === "model_providers.command_code" || section.startsWith("model_providers.command_code.")) {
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
        if (key === "openai_base_url" || key === "model_provider" || key === "profile" || key === "chatgpt_base_url" || key === "model_catalog_json" || key === "model_providers" || key === "profiles" || key === `model_providers.${CODEX_PROVIDER_ID}` || key.startsWith(`model_providers.${CODEX_PROVIDER_ID}.`) || key === "model_providers.command_code" || key.startsWith("model_providers.command_code.") || key.startsWith("profiles.")) {
          hits.add(safeKey);
        }
      } else if (section === "model_providers") {
        if (key === CODEX_PROVIDER_ID || key.startsWith(`${CODEX_PROVIDER_ID}.`) || key === "command_code" || key.startsWith("command_code.")) {
          hits.add(`model_providers.${safeKey}`);
        }
      } else if (section === "profiles") {
        hits.add(`profiles.${safeKey}`);
      } else if (section.startsWith("profiles.")) {
        if (key === "model_provider" || key === "model" || key === "chatgpt_base_url" || key === "model_reasoning_effort") {
          hits.add(`${stripControlChars(section)}.${safeKey}`);
        }
      } else if (section === `model_providers.${CODEX_PROVIDER_ID}` || section.startsWith(`model_providers.${CODEX_PROVIDER_ID}.`) || section === "model_providers.command_code" || section.startsWith("model_providers.command_code.")) {
        hits.add(`${stripControlChars(section)}.${safeKey}`);
      }
    }
    if (hits.size > 0) {
      findings.push(`${stripControlChars(filePath)} (${Array.from(hits).join(", ")})`);
    }
  }
  return findings;
}
function scanCodexConfigConflicts(homeDir, cwd, env = process.env, platform = process.platform) {
  return scanCodexTomlFiles(collectCodexConfigCandidates(homeDir, cwd, env, platform), platform);
}
function scanCodexNamedProfileFiles(homeDir, env = process.env, platform = process.platform) {
  const codexHome = getEnvValue(env, "CODEX_HOME", platform) || path4.join(homeDir, ".codex");
  const candidates = [];
  try {
    const entries = fs4.readdirSync(codexHome).sort();
    for (const entry of entries) {
      if (entry.length > ".config.toml".length && entry.toLowerCase().endsWith(".config.toml")) {
        candidates.push(path4.join(codexHome, entry));
      }
    }
  } catch {
    return [];
  }
  return scanCodexTomlFiles(candidates, platform);
}
function unquoteTomlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}
function extractCodexRequestedModels(codexArgs) {
  const models = [];
  const push = (val) => {
    const clean = val ? stripControlChars(val).trim() : "";
    if (clean.length > 0 && !models.includes(clean)) {
      models.push(clean);
    }
  };
  const extractFromConfigExpr = (expr) => {
    const m = /^\s*(?:"model"|'model'|model)\s*=\s*(.+)$/.exec(expr);
    if (m && m[1] !== undefined) {
      push(unquoteTomlScalar(m[1]));
    }
  };
  for (let i = 0;i < codexArgs.length; i++) {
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
function shouldInjectCodexModelCatalog(codexArgs, options) {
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
  const setsCatalog = (expr) => /^\s*(?:"model_catalog_json"|'model_catalog_json'|model_catalog_json)\s*=/.test(expr);
  let checkedFirstPositional = false;
  for (let i = 0;i < codexArgs.length; i++) {
    const arg = codexArgs[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      break;
    }
    if (arg === "-h" || arg === "--help" || arg === "-V" || arg === "--version" || arg === "--oss" || arg === "--local-provider" || arg.startsWith("--local-provider=") || arg === "--remote" || arg.startsWith("--remote=") || arg === "--cloud" || arg.startsWith("--cloud=")) {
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
    if (arg.startsWith("-c") && arg.length > 2 && setsCatalog(arg.slice(2).replace(/^=/, ""))) {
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
function parseBundledModelsJson(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray(parsed.models)) {
    return null;
  }
  const entries = parsed.models.filter((entry) => typeof entry === "object" && entry !== null && !Array.isArray(entry));
  return entries.length > 0 ? entries : null;
}
function readBundledCodexModelsAsync(codexPath, options) {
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
    const finish = (val) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
      resolve(val);
    };
    let child;
    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "ignore"],
        shell: false,
        windowsVerbatimArguments,
        windowsHide: true,
        env
      });
    } catch {
      resolve(null);
      return;
    }
    const killChild = () => {
      try {
        child.kill();
      } catch {}
    };
    const onAbort = () => {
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
    const chunks = [];
    child.stdout?.on("data", (chunk) => {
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
function getBundledPriority(entry) {
  return typeof entry.priority === "number" && Number.isFinite(entry.priority) ? entry.priority : Number.POSITIVE_INFINITY;
}
function buildCodexModelCatalogJson(providerModels, bundledModels, options) {
  const bundledBySlug = new Map;
  for (const entry of bundledModels) {
    if (typeof entry.slug === "string" && entry.slug.trim().length > 0) {
      bundledBySlug.set(entry.slug.trim(), entry);
    }
  }
  const withInstructions = bundledModels.filter((entry) => typeof entry.base_instructions === "string" && entry.base_instructions.length > 0);
  const listedWithInstructions = withInstructions.filter((entry) => entry.visibility === "list").sort((a, b) => getBundledPriority(a) - getBundledPriority(b));
  const defaultInstructionsSource = listedWithInstructions[0] ?? withInstructions.sort((a, b) => getBundledPriority(a) - getBundledPriority(b))[0];
  const defaultInstructions = typeof defaultInstructionsSource?.base_instructions === "string" ? defaultInstructionsSource.base_instructions : null;
  if (defaultInstructions === null) {
    return null;
  }
  const findBundled = (id) => {
    const exact = bundledBySlug.get(id);
    if (exact !== undefined) {
      return exact;
    }
    const slashIdx = id.indexOf("/");
    if (slashIdx !== -1) {
      return bundledBySlug.get(id.slice(slashIdx + 1));
    }
    return;
  };
  const toCatalogEntry = (id, name, contextLength, priority, visibility) => {
    const bundled = findBundled(id);
    const rawLabel = stripControlChars(typeof name === "string" ? name : "").trim();
    const displayName = (rawLabel.length > 0 ? rawLabel : id).slice(0, 80);
    const flooredCtx = typeof contextLength === "number" && Number.isFinite(contextLength) && contextLength > 0 ? Math.floor(contextLength) : undefined;
    const validContextLen = flooredCtx !== undefined && Number.isSafeInteger(flooredCtx) && flooredCtx <= CODEX_MAX_VALID_CONTEXT_TOKENS ? flooredCtx : undefined;
    const ctx = formatContextLength(validContextLen);
    const description = (`Command Code · ${id}` + (ctx !== "-" ? ` · ${ctx} ctx` : "")).slice(0, 120);
    if (bundled !== undefined) {
      const baseInstructions = typeof bundled.base_instructions === "string" && bundled.base_instructions.length > 0 ? bundled.base_instructions : defaultInstructions;
      const shouldBumpMaxCtx = validContextLen !== undefined && typeof bundled.max_context_window === "number" && bundled.max_context_window < validContextLen;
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
        ...validContextLen !== undefined ? { context_window: validContextLen } : {},
        ...shouldBumpMaxCtx ? { max_context_window: validContextLen } : {}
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
      truncation_policy: { mode: "bytes", limit: 1e4 },
      supports_parallel_tool_calls: true,
      experimental_supported_tools: [],
      supports_search_tool: false,
      context_window: validContextLen ?? 272000,
      effective_context_window_percent: 95
    };
  };
  const filtered = filterModels(providerModels, "codex");
  const seen = new Set;
  const ranked = [];
  for (let i = 0;i < filtered.length; i++) {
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
      index: i
    });
  }
  ranked.sort((a, b) => a.group - b.group || a.order - b.order || a.index - b.index);
  const visibleEntries = ranked.slice(0, CODEX_MODEL_CATALOG_MAX_MODELS).map((entry, idx) => toCatalogEntry(entry.id, entry.model.name, entry.model.context_length, idx, "list"));
  const listedSlugs = new Set(visibleEntries.map((e) => String(e.slug)));
  const hiddenEntries = [];
  const requestedList = [
    ...options?.selectedModel ? [options.selectedModel] : [],
    ...options?.selectedModels ?? []
  ];
  for (const rawModel of requestedList) {
    const selected = rawModel ? stripControlChars(rawModel).trim() : "";
    if (selected.length === 0 || listedSlugs.has(selected)) {
      continue;
    }
    listedSlugs.add(selected);
    hiddenEntries.push(toCatalogEntry(selected, undefined, undefined, visibleEntries.length + hiddenEntries.length, "hide"));
  }
  let json = JSON.stringify({ models: [...visibleEntries, ...hiddenEntries] });
  while (Buffer.byteLength(json, "utf8") > CODEX_MODEL_CATALOG_MAX_BYTES && visibleEntries.length > 0) {
    visibleEntries.pop();
    json = JSON.stringify({ models: [...visibleEntries, ...hiddenEntries] });
  }
  return visibleEntries.length + hiddenEntries.length > 0 ? json : null;
}
async function prepareCodexModelCatalogFile(options) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const urlCheck = validateBaseUrl(options.baseUrl, env, platform);
  if (!urlCheck.ok) {
    return null;
  }
  const url = buildModelsUrl(urlCheck.url);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const headers = { Accept: "application/json" };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const bundledAbort = new AbortController;
  const bundledPromise = options.readBundledFn ? Promise.resolve(options.readBundledFn(options.codexPath)) : readBundledCodexModelsAsync(options.codexPath, {
    env,
    platform,
    signal: bundledAbort.signal
  });
  const result = await fetchJson({
    url,
    headers,
    timeoutMs: options.timeoutMs ?? CODEX_MODEL_CATALOG_TIMEOUT_MS,
    fetchFn
  });
  const payload = result.kind === "ok" ? result.payload : null;
  const data = typeof payload === "object" && payload !== null && Array.isArray(payload.data) ? payload.data : null;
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
    selectedModels: options.selectedModels
  });
  if (catalogJson === null) {
    return null;
  }
  let tmpDir = null;
  try {
    tmpDir = fs4.mkdtempSync(path4.join(os4.tmpdir(), "ccmd-codex-catalog-"));
    const filePath = path4.join(tmpDir, "catalog.json");
    fs4.writeFileSync(filePath, catalogJson, {
      encoding: "utf8",
      mode: 384,
      flag: "wx"
    });
    const dirToClean = tmpDir;
    return {
      filePath,
      cleanup: () => {
        try {
          fs4.rmSync(dirToClean, { recursive: true, force: true });
        } catch {}
      }
    };
  } catch {
    if (tmpDir !== null) {
      try {
        fs4.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
    return null;
  }
}
function formatCodexUsage(version, program = "ccmd") {
  const isCxmd = program === "cxmd";
  const header = isCxmd ? `cxmd ${version} - Route OpenAI Codex CLI through a Command Code subscription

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
  completions              Print shell completions for both ccmd and cxmd.` : `ccmd ${version} codex - Route OpenAI Codex CLI through a Command Code subscription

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
  const examples = isCxmd ? `Examples:
  cxmd models
  cxmd doctor
  cxmd --model gpt-5.3-codex --effort high
  cxmd --model gpt-5.3-codex exec "Explain the current changes"
  cxmd -- doctor
  cxmd -- --help` : `Examples:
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

// src/args.ts
function detectProgramName(argv = process3.argv, execPath = process3.execPath, globalObj = globalThis, argv0 = process3.argv0) {
  if (globalObj.__CCMD_DEFAULT_TARGET__ === "codex") {
    return "cxmd";
  }
  for (const candidate of [argv[1], argv0, argv[0], execPath]) {
    if (typeof candidate !== "string" || candidate.length === 0) {
      continue;
    }
    const parts = candidate.split(/[/\\]/);
    const rawBase = parts[parts.length - 1] ?? "";
    const stripped = rawBase.replace(/\.(?:exe|cmd|bat|mjs|js)$/i, "");
    if (stripped.toLowerCase() === "cxmd") {
      return "cxmd";
    }
  }
  return "ccmd";
}
function parseValueFlag(argv, index, flag, placeholder = "<id>") {
  const arg = argv[index] ?? "";
  if (arg === flag) {
    const next = argv[index + 1];
    if (next === undefined || next.length === 0 || next.startsWith("-")) {
      return {
        ok: false,
        message: `missing value for ${flag} (use ${flag} ${placeholder} or ${flag}=${placeholder})`
      };
    }
    return { ok: true, value: next, nextIndex: index + 1 };
  }
  const val = arg.slice(flag.length + 1);
  if (val.length === 0) {
    return {
      ok: false,
      message: `empty value for ${flag}= (use ${flag}=${placeholder})`
    };
  }
  return { ok: true, value: val, nextIndex: index };
}
function parseClaudeArgs(argv) {
  let dryRun = false;
  let model = null;
  let haikuModel = null;
  let subagentModel = null;
  let pinTiers = false;
  let zdr = false;
  let contextWindow = null;
  let effort = null;
  const claudeArgs = [];
  for (let i = 0;i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      return { kind: "help" };
    }
    if (arg === "-V" || arg === "--version") {
      return { kind: "version" };
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--pin-tiers") {
      pinTiers = true;
      continue;
    }
    if (arg === "--zdr") {
      zdr = true;
      continue;
    }
    if (arg === "--model" || arg.startsWith("--model=")) {
      const parsed = parseValueFlag(argv, i, "--model");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      model = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--haiku" || arg.startsWith("--haiku=")) {
      const parsed = parseValueFlag(argv, i, "--haiku");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      haikuModel = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--subagent" || arg.startsWith("--subagent=")) {
      const parsed = parseValueFlag(argv, i, "--subagent");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      subagentModel = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--context-window" || arg.startsWith("--context-window=")) {
      const parsed = parseValueFlag(argv, i, "--context-window", "<size>");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      if (parseContextWindow(parsed.value) === null) {
        return {
          kind: "error",
          message: `invalid --context-window value '${parsed.value}' (use positive integer, e.g. 200k, 1m, or 1000000)`,
          exitCode: 2
        };
      }
      contextWindow = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--effort" || arg.startsWith("--effort=") || arg === "--reasoning-effort" || arg.startsWith("--reasoning-effort=")) {
      const flag = arg.startsWith("--reasoning-effort") ? "--reasoning-effort" : "--effort";
      const parsed = parseValueFlag(argv, i, flag, "<level>");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      const level = parseEffortLevel(parsed.value);
      if (level === null) {
        return {
          kind: "error",
          message: `invalid ${flag} value '${parsed.value}' (expected ${EFFORT_LEVELS.join(", ")})`,
          exitCode: 2
        };
      }
      effort = level;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--") {
      for (let j = i + 1;j < argv.length; j++) {
        const rest = argv[j];
        if (rest !== undefined) {
          claudeArgs.push(rest);
        }
      }
      break;
    }
    claudeArgs.push(arg);
    for (let j = i + 1;j < argv.length; j++) {
      const rest = argv[j];
      if (rest !== undefined) {
        claudeArgs.push(rest);
      }
    }
    break;
  }
  if (pinTiers && model === null) {
    return {
      kind: "error",
      message: "--pin-tiers requires --model <id>",
      exitCode: 2
    };
  }
  return {
    kind: "run",
    dryRun,
    model,
    haikuModel,
    subagentModel,
    pinTiers,
    zdr,
    contextWindow,
    effort,
    claudeArgs
  };
}
function parseCodexArgs(argv) {
  let dryRun = false;
  let model = null;
  let subagentModel = null;
  let reviewModel = null;
  let pinTiers = false;
  let zdr = false;
  let contextWindow = null;
  let effort = null;
  const codexArgs = [];
  for (let i = 0;i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      return { kind: "codex-help" };
    }
    if (arg === "-V" || arg === "--version") {
      return { kind: "version" };
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--pin-tiers") {
      pinTiers = true;
      continue;
    }
    if (arg === "--zdr") {
      zdr = true;
      continue;
    }
    if (arg === "--model" || arg.startsWith("--model=")) {
      const parsed = parseValueFlag(argv, i, "--model");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      model = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--subagent" || arg.startsWith("--subagent=")) {
      const parsed = parseValueFlag(argv, i, "--subagent");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      subagentModel = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--review-model" || arg.startsWith("--review-model=")) {
      const parsed = parseValueFlag(argv, i, "--review-model");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      reviewModel = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--context-window" || arg.startsWith("--context-window=")) {
      const parsed = parseValueFlag(argv, i, "--context-window", "<size>");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      if (parseContextWindow(parsed.value) === null) {
        return {
          kind: "error",
          message: `invalid --context-window value '${parsed.value}' (use positive integer, e.g. 200k, 1m, or 1000000)`,
          exitCode: 2
        };
      }
      contextWindow = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--effort" || arg.startsWith("--effort=") || arg === "--reasoning-effort" || arg.startsWith("--reasoning-effort=")) {
      const flag = arg.startsWith("--reasoning-effort") ? "--reasoning-effort" : "--effort";
      const parsed = parseValueFlag(argv, i, flag, "<level>");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      const level = parseCodexEffortLevel(parsed.value);
      if (level === null) {
        return {
          kind: "error",
          message: `invalid ${flag} value '${parsed.value}' (expected ${CODEX_EFFORT_LEVELS.join(", ")})`,
          exitCode: 2
        };
      }
      effort = level;
      i = parsed.nextIndex;
      continue;
    }
    if (arg === "--") {
      for (let j = i + 1;j < argv.length; j++) {
        const rest = argv[j];
        if (rest !== undefined) {
          codexArgs.push(rest);
        }
      }
      break;
    }
    codexArgs.push(arg);
    for (let j = i + 1;j < argv.length; j++) {
      const rest = argv[j];
      if (rest !== undefined) {
        codexArgs.push(rest);
      }
    }
    break;
  }
  if (pinTiers && model === null) {
    return {
      kind: "error",
      message: "--pin-tiers requires --model <id>",
      exitCode: 2
    };
  }
  return {
    kind: "codex",
    dryRun,
    model,
    subagentModel,
    reviewModel,
    pinTiers,
    zdr,
    contextWindow,
    effort,
    codexArgs
  };
}
function parseArgs(argv, options) {
  const defaultTarget = options?.defaultTarget ?? (options?.program === "cxmd" ? "codex" : "claude");
  const prog = options?.program ?? (defaultTarget === "codex" ? "cxmd" : "ccmd");
  const first = argv[0];
  if (first === "auth") {
    const sub = argv[1];
    if (sub === undefined || sub === "help" || sub === "-h" || sub === "--help") {
      return { kind: "auth", subcommand: "help" };
    }
    if (sub === "set") {
      let openBrowser = false;
      for (let i = 2;i < argv.length; i++) {
        const arg = argv[i];
        if (arg === undefined) {
          continue;
        }
        if (arg === "-h" || arg === "--help") {
          return { kind: "auth", subcommand: "help" };
        }
        if (arg === "--open") {
          openBrowser = true;
          continue;
        }
        return {
          kind: "error",
          message: `unknown option for '${prog} auth set': ${arg}`,
          exitCode: 2
        };
      }
      return { kind: "auth", subcommand: "set", openBrowser };
    }
    if (sub === "import" || sub === "status" || sub === "clear") {
      if (argv.slice(2).some((a) => a === "-h" || a === "--help")) {
        return { kind: "auth", subcommand: "help" };
      }
      if (argv.length > 2) {
        return {
          kind: "error",
          message: `unexpected argument for '${prog} auth ${sub}': ${argv[2]}`,
          exitCode: 2
        };
      }
      return { kind: "auth", subcommand: sub };
    }
    return {
      kind: "error",
      message: `unknown auth subcommand '${sub}' (expected set, import, status, or clear)`,
      exitCode: 2
    };
  }
  if (first === "models") {
    let target = null;
    let json = false;
    let help = false;
    const setTarget = (next) => {
      if (target !== null && target !== next) {
        return {
          kind: "error",
          message: "cannot combine --claude, --codex, and --all (choose one)",
          exitCode: 2
        };
      }
      target = next;
      return null;
    };
    for (let i = 1;i < argv.length; i++) {
      const arg = argv[i];
      if (arg === undefined) {
        continue;
      }
      if (arg === "-h" || arg === "--help") {
        help = true;
      } else if (arg === "--all") {
        const err = setTarget("all");
        if (err !== null)
          return err;
      } else if (arg === "--codex") {
        const err = setTarget("codex");
        if (err !== null)
          return err;
      } else if (arg === "--claude") {
        const err = setTarget("claude");
        if (err !== null)
          return err;
      } else if (arg === "--json") {
        json = true;
      } else {
        return {
          kind: "error",
          message: `unknown option for models: ${arg} (see '${prog} models --help')`,
          exitCode: 2
        };
      }
    }
    return { kind: "models", target: target ?? defaultTarget, json, help };
  }
  if (first === "doctor") {
    let target = null;
    let offline = false;
    let json = false;
    let help = false;
    const setTarget = (next) => {
      if (target !== null && target !== next) {
        return {
          kind: "error",
          message: "cannot combine --claude and --codex (choose one)",
          exitCode: 2
        };
      }
      target = next;
      return null;
    };
    for (let i = 1;i < argv.length; i++) {
      const arg = argv[i];
      if (arg === undefined) {
        continue;
      }
      if (arg === "-h" || arg === "--help") {
        help = true;
      } else if (arg === "--codex") {
        const err = setTarget("codex");
        if (err !== null)
          return err;
      } else if (arg === "--claude") {
        const err = setTarget("claude");
        if (err !== null)
          return err;
      } else if (arg === "--offline") {
        offline = true;
      } else if (arg === "--json") {
        json = true;
      } else {
        return {
          kind: "error",
          message: `unknown option for doctor: ${arg} (see '${prog} doctor --help')`,
          exitCode: 2
        };
      }
    }
    return { kind: "doctor", target: target ?? defaultTarget, offline, json, help };
  }
  if (first === "completions") {
    const shellArg = argv[1];
    if (shellArg === undefined || argv.slice(1).some((a) => a === "-h" || a === "--help")) {
      return { kind: "completions", shell: null, help: true };
    }
    if (argv.length > 2) {
      return {
        kind: "error",
        message: `unexpected argument for '${prog} completions': ${argv[2]}`,
        exitCode: 2
      };
    }
    const lower = shellArg.toLowerCase();
    if (lower === "pwsh" || lower === "powershell") {
      return { kind: "completions", shell: "powershell", help: false };
    }
    if (lower === "bash" || lower === "zsh" || lower === "fish") {
      return { kind: "completions", shell: lower, help: false };
    }
    return {
      kind: "error",
      message: `unsupported shell '${shellArg}' (expected bash, zsh, fish, powershell, or pwsh)`,
      exitCode: 2
    };
  }
  if (defaultTarget === "codex") {
    return parseCodexArgs(argv);
  }
  if (first === "codex") {
    return parseCodexArgs(argv.slice(1));
  }
  if (first === "claude") {
    return parseClaudeArgs(argv.slice(1));
  }
  return parseClaudeArgs(argv);
}
var CXMD_STANDALONE_FLAGS = new Set(["--dry-run", "--pin-tiers", "--zdr"]);
var CXMD_VALUE_FLAGS = [
  "--model",
  "--subagent",
  "--review-model",
  "--context-window",
  "--effort",
  "--reasoning-effort"
];
function getAmbiguousCxmdArgWarning(rawArgv, program) {
  if (program !== "cxmd") {
    return null;
  }
  const first = rawArgv[0];
  if (first === "auth" || first === "models" || first === "doctor" || first === "completions") {
    return null;
  }
  for (let i = 0;i < rawArgv.length; i++) {
    const arg = rawArgv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      return null;
    }
    if (arg === "-h" || arg === "--help" || arg === "-V" || arg === "--version") {
      return null;
    }
    if (CXMD_STANDALONE_FLAGS.has(arg)) {
      continue;
    }
    let matchedValueFlag = false;
    for (const flag of CXMD_VALUE_FLAGS) {
      if (arg === flag || arg.startsWith(`${flag}=`)) {
        const parsed = parseValueFlag(rawArgv, i, flag);
        if (!parsed.ok) {
          return null;
        }
        i = parsed.nextIndex;
        matchedValueFlag = true;
        break;
      }
    }
    if (matchedValueFlag) {
      continue;
    }
    if (arg === "claude") {
      return "cxmd: warning: 'claude' is being forwarded to Codex as an argument; use `ccmd` or `ccmd claude` to launch Claude Code (or `cxmd -- claude` to silence this warning).\n";
    }
    if (arg === "codex") {
      return "cxmd: warning: 'codex' is being forwarded to Codex as an argument; `cxmd` already launches Codex directly (use `cxmd -- codex` to silence this warning).\n";
    }
    return null;
  }
  return null;
}

// src/auth.ts
import { spawnSync as spawnSync3 } from "node:child_process";
import process4 from "node:process";
function openBrowserUrl(url, platform = process4.platform, env = process4.env) {
  if (/[\x00-\x1f\x7f\s"'`<>|&;]/.test(url)) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  let res;
  if (platform === "darwin") {
    res = spawnSync3("/usr/bin/open", [url], { env, stdio: "ignore", timeout: 5000 });
  } else if (platform === "linux") {
    const xdgOpen = resolveExecutable("xdg-open", env, "linux");
    if (xdgOpen === null) {
      return false;
    }
    res = spawnSync3(xdgOpen, [url], { env, stdio: "ignore", timeout: 5000 });
    if (res.error?.code === "ETIMEDOUT") {
      return true;
    }
  } else if (platform === "win32") {
    const rundll32 = resolveWindowsSystemExecutable("System32\\rundll32.exe", env);
    res = spawnSync3(rundll32, ["url.dll,FileProtocolHandler", url], {
      env,
      stdio: "ignore",
      timeout: 5000,
      windowsHide: true
    });
  } else {
    return false;
  }
  return res.error === undefined && res.status === 0;
}
function formatAuthUsage(program = "ccmd") {
  const upstreamLabel = program === "cxmd" ? "Codex CLI's" : "Claude Code's";
  return `Usage: ${program} auth <command>

Manage your Command Code token in the OS secret store without exposing it
in shell history or process arguments.

Commands:
  set [--open]  Read a token from a hidden prompt or stdin and store it.
                Pass --open to open Command Code Studio (${COMMAND_CODE_STUDIO_URL})
                in your default browser.
  import        Copy the top-level apiKey from ~/.commandcode/auth.json (created
                by \`cmd login\`) into the OS secret store (read-only source).
  status        Show whether a token is configured (never prints the token).
  clear         Remove the stored token from the OS secret store (does not
                modify ~/.commandcode/auth.json).
  help          Show this help message and exit.

Note: If no env var or OS secret store entry is configured, ${program} falls
back read-only to ~/.commandcode/auth.json (disable with
COMMAND_CODE_NO_CMD_AUTH=1, or override path with COMMAND_CODE_AUTH_FILE).

To run ${upstreamLabel} own auth command, use:
  ${program} -- auth status
`;
}
async function readSecretFromStream(stdin = process4.stdin, stderr = process4.stderr) {
  if (!stdin.isTTY) {
    if (stderr.isTTY) {
      stderr.write(`Reading Command Code token from stdin (press Ctrl-D to finish)...
`);
    }
    const maxBytes = 16 * 1024;
    let totalBytes = 0;
    const chunks = [];
    for await (const chunk of stdin) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        stderr.write(`error: token input exceeded 16 KiB limit
`);
        return null;
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  const canSetRaw = typeof stdin.setRawMode === "function";
  const wasRaw = Boolean(stdin.isRaw);
  if (!canSetRaw) {
    stderr.write("error: cannot hide input in this terminal; pipe via stdin (e.g. `ccmd auth set < token.txt`) or export COMMAND_CODE_API_KEY.\n");
    return null;
  }
  try {
    stdin.setRawMode(true);
  } catch {
    stderr.write("error: cannot enable raw mode to hide input; pipe via stdin (e.g. `ccmd auth set < token.txt`) or export COMMAND_CODE_API_KEY.\n");
    return null;
  }
  stderr.write("Enter Command Code token (input hidden): ");
  return await new Promise((resolve) => {
    let buffer = "";
    let done = false;
    let escState = "none";
    stdin.resume();
    stdin.setEncoding("utf8");
    const restoreRaw = () => {
      try {
        stdin.setRawMode(wasRaw);
      } catch {}
    };
    const onTerm = () => {
      finish(null);
      try {
        process4.kill(process4.pid, "SIGTERM");
      } catch {}
    };
    const onHup = () => {
      finish(null);
      try {
        process4.kill(process4.pid, "SIGHUP");
      } catch {}
    };
    const finish = (value) => {
      if (done) {
        return;
      }
      done = true;
      stdin.off("data", onData);
      stdin.off("end", onEndOrClose);
      stdin.off("close", onEndOrClose);
      stdin.off("error", onError);
      process4.off("SIGTERM", onTerm);
      process4.off("SIGHUP", onHup);
      restoreRaw();
      stdin.pause();
      stderr.write(`
`);
      resolve(value);
    };
    const onEndOrClose = () => {
      finish(buffer.length > 0 ? buffer : null);
    };
    const onError = () => {
      finish(null);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (escState === "esc") {
          if (ch === "[") {
            escState = "csi";
            continue;
          }
          if (ch === "O") {
            escState = "ss3";
            continue;
          }
          if (ch === "]") {
            escState = "osc";
            continue;
          }
          escState = "none";
          continue;
        }
        if (escState === "csi") {
          const code = ch.charCodeAt(0);
          if (code >= 64 && code <= 126) {
            escState = "none";
          }
          continue;
        }
        if (escState === "ss3") {
          escState = "none";
          continue;
        }
        if (escState === "osc") {
          if (ch === "\x07") {
            escState = "none";
          } else if (ch === "\x1B") {
            escState = "osc_esc";
          }
          continue;
        }
        if (escState === "osc_esc") {
          escState = ch === "\\" ? "none" : "osc";
          continue;
        }
        if (ch === "\x1B") {
          escState = "esc";
          continue;
        }
        if (ch === "\x03") {
          finish(null);
          return;
        }
        if (ch === "\r" || ch === `
` || ch === "\x04") {
          finish(buffer);
          return;
        }
        if (ch === "" || ch === "\b") {
          if (buffer.length > 0) {
            buffer = Array.from(buffer).slice(0, -1).join("");
          }
          continue;
        }
        if (ch === "\x15") {
          buffer = "";
          continue;
        }
        buffer += ch;
      }
    };
    process4.once("SIGTERM", onTerm);
    process4.once("SIGHUP", onHup);
    stdin.on("data", onData);
    stdin.once("end", onEndOrClose);
    stdin.once("close", onEndOrClose);
    stdin.once("error", onError);
  });
}
async function runAuthCommand(subcommand, options = {}) {
  const stdout = options.stdout ?? ((t) => process4.stdout.write(t));
  const stderr = options.stderr ?? ((t) => process4.stderr.write(t));
  const program = options.program ?? "ccmd";
  const env = options.env ?? process4.env;
  const platform = options.platform ?? process4.platform;
  if (subcommand === "help") {
    stdout(formatAuthUsage(program));
    return 0;
  }
  if (subcommand === "status") {
    const resolved = resolveToken(options);
    const baseUrl = stripControlChars(redactUrlCredentials(resolveBaseUrl(env, platform)));
    if (resolved === null) {
      stdout(`status: not configured
`);
      stdout(`base url: ${baseUrl}
`);
      stdout(`hint: run \`${program} auth set --open\`, run \`cmd login\`, or export COMMAND_CODE_API_KEY
`);
      return 1;
    }
    stdout(`status: configured
`);
    stdout(`source: ${stripControlChars(resolved.source)}
`);
    stdout(`base url: ${baseUrl}
`);
    return 0;
  }
  if (subcommand === "import") {
    const fromCmd = readCmdCliAuthToken({ ...options, ignoreOptOut: true });
    if (fromCmd === null) {
      const authPath = stripControlChars(resolveCmdAuthFilePath(env, platform, options.homeDir) ?? "~/.commandcode/auth.json");
      stderr(`${program}: no valid apiKey found in ${authPath} (run \`cmd login\` first or use \`${program} auth set --open\`).
`);
      return 1;
    }
    const stored = storeToken(fromCmd.token, options);
    if (!stored.ok) {
      stderr(`${program}: ${stripControlChars(stored.message)}
`);
      return 1;
    }
    stdout(`Imported Command Code token from ${stripControlChars(fromCmd.source)} into ${stripControlChars(stored.source)}
`);
    if (stored.note !== undefined) {
      stderr(`${program}: note: ${stored.note}
`);
    }
    const activeEnvVar = getActiveTokenEnvVar(env, platform);
    if (activeEnvVar !== null) {
      stderr(`${program}: note: ${activeEnvVar} is currently set in your environment and will take precedence over the stored token until unset.
`);
    }
    return 0;
  }
  if (subcommand === "set") {
    if (options.openBrowser) {
      stderr(`Opening Command Code Studio (${COMMAND_CODE_STUDIO_URL})...
`);
      const opener = options.openBrowserFn ?? ((url) => openBrowserUrl(url, platform, env));
      if (!opener(COMMAND_CODE_STUDIO_URL)) {
        stderr(`${program}: could not open browser automatically; open ${COMMAND_CODE_STUDIO_URL} manually.
`);
      }
    } else if (options.isInteractive ?? (!options.readSecret && Boolean(process4.stdin.isTTY))) {
      stderr(`Get an API key from Command Code Studio: ${COMMAND_CODE_STUDIO_URL} (or run \`${program} auth set --open\`)
`);
    }
    const readSecret = options.readSecret ?? (() => readSecretFromStream());
    const raw = await readSecret();
    if (raw === null) {
      stderr(`${program}: cancelled
`);
      return 1;
    }
    const stored = storeToken(raw, options);
    if (!stored.ok) {
      stderr(`${program}: ${stored.message}
`);
      return 1;
    }
    stdout(`Stored Command Code token in ${stored.source}
`);
    if (stored.note !== undefined) {
      stderr(`${program}: note: ${stored.note}
`);
    }
    const activeEnvVar = getActiveTokenEnvVar(env, platform);
    if (activeEnvVar !== null) {
      stderr(`${program}: note: ${activeEnvVar} is currently set in your environment and will take precedence over the stored token until unset.
`);
    }
    return 0;
  }
  const cleared = clearToken(options);
  if (!cleared.ok) {
    stderr(`${program}: ${stripControlChars(cleared.message)}
`);
  } else {
    stdout(`${stripControlChars(cleared.message)}
`);
  }
  const remaining = resolveToken(options);
  if (remaining !== null) {
    const safeSource = stripControlChars(remaining.source);
    if (remaining.source.startsWith("env:")) {
      const varName = safeSource.slice(4);
      stderr(`${program}: note: ${varName} is still set in your environment; unset it to stop using it.
`);
    } else if (remaining.source.startsWith("cmd-cli-auth(")) {
      stderr(`${program}: note: a token is still resolvable from ${safeSource} (run \`cmd logout\` or set COMMAND_CODE_NO_CMD_AUTH=1 to ignore it).
`);
    } else {
      stderr(`${program}: note: a token is still resolvable from ${safeSource}.
`);
    }
  }
  return cleared.ok ? 0 : 1;
}

// src/completions.ts
import process5 from "node:process";
function formatCompletionsUsage(program = "ccmd") {
  return `Usage: ${program} completions <bash|zsh|fish|powershell|pwsh>

Print a shell completion script for both \`ccmd\` and \`cxmd\` to stdout.

Examples:
  # Bash:
  eval "$(${program} completions bash)"

  # Zsh (skip the first line if your ~/.zshrc already runs compinit):
  autoload -Uz compinit && compinit
  eval "$(${program} completions zsh)"

  # Fish:
  ${program} completions fish | source

  # PowerShell:
  ${program} completions powershell | Out-String | Invoke-Expression
`;
}
function generateCompletions(shell) {
  switch (shell) {
    case "bash":
      return `# bash completion for ccmd and cxmd
_ccmd_completions() {
  local cur prev sub
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  sub="\${COMP_WORDS[1]:-}"

  case "$prev" in
    --effort|--reasoning-effort)
      if [[ "$sub" == "codex" ]]; then
        COMPREPLY=( $(compgen -W "none minimal low medium high xhigh max ultra persistent" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "low medium high xhigh max" -- "$cur") )
      fi
      return 0
      ;;
    --context-window)
      COMPREPLY=( $(compgen -W "200k 500k 1m" -- "$cur") )
      return 0
      ;;
    --model|--haiku|--subagent|--review-model)
      return 0
      ;;
  esac

  if [[ "$COMP_CWORD" -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "claude codex auth models doctor completions --model --haiku --subagent --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
    return 0
  fi

  case "$sub" in
    auth)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "set import status clear help --help -h" -- "$cur") )
      elif [[ "\${COMP_WORDS[2]:-}" == "set" ]]; then
        COMPREPLY=( $(compgen -W "--open --help -h" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--help -h" -- "$cur") )
      fi
      ;;
    models)
      COMPREPLY=( $(compgen -W "--claude --codex --all --json --help -h" -- "$cur") )
      ;;
    doctor)
      COMPREPLY=( $(compgen -W "--claude --codex --offline --json --help -h" -- "$cur") )
      ;;
    completions)
      COMPREPLY=( $(compgen -W "bash zsh fish powershell pwsh --help -h" -- "$cur") )
      ;;
    codex)
      COMPREPLY=( $(compgen -W "--model --subagent --review-model --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
      ;;
    *)
      COMPREPLY=( $(compgen -W "--model --haiku --subagent --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
      ;;
  esac
}
complete -F _ccmd_completions ccmd

_cxmd_completions() {
  local cur prev sub
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  sub="\${COMP_WORDS[1]:-}"

  case "$prev" in
    --effort|--reasoning-effort)
      COMPREPLY=( $(compgen -W "none minimal low medium high xhigh max ultra persistent" -- "$cur") )
      return 0
      ;;
    --context-window)
      COMPREPLY=( $(compgen -W "200k 500k 1m" -- "$cur") )
      return 0
      ;;
    --model|--subagent|--review-model)
      return 0
      ;;
  esac

  if [[ "$COMP_CWORD" -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "auth models doctor completions --model --subagent --review-model --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
    return 0
  fi

  case "$sub" in
    auth)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "set import status clear help --help -h" -- "$cur") )
      elif [[ "\${COMP_WORDS[2]:-}" == "set" ]]; then
        COMPREPLY=( $(compgen -W "--open --help -h" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--help -h" -- "$cur") )
      fi
      ;;
    models)
      COMPREPLY=( $(compgen -W "--codex --claude --all --json --help -h" -- "$cur") )
      ;;
    doctor)
      COMPREPLY=( $(compgen -W "--codex --claude --offline --json --help -h" -- "$cur") )
      ;;
    completions)
      COMPREPLY=( $(compgen -W "bash zsh fish powershell pwsh --help -h" -- "$cur") )
      ;;
    *)
      COMPREPLY=( $(compgen -W "--model --subagent --review-model --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
      ;;
  esac
}
complete -F _cxmd_completions cxmd
`;
    case "zsh":
      return `#compdef ccmd cxmd
_ccmd() {
  local -a subcmds opts codex_opts
  subcmds=(
    'claude:Launch Claude Code through Command Code'
    'codex:Launch OpenAI Codex CLI through Command Code (alias: cxmd)'
    'auth:Manage Command Code token in the OS secret store'
    'models:List /messages or /responses models from provider'
    'doctor:Diagnose token, CLI binary, env/config, and connectivity'
    'completions:Print shell completion script'
  )
  opts=(
    '--model[Set ANTHROPIC_MODEL (auto-pins non-Claude IDs)]:model id:'
    '--haiku[Override ANTHROPIC_DEFAULT_HAIKU_MODEL]:model id:'
    '--subagent[Override CLAUDE_CODE_SUBAGENT_MODEL]:model id:'
    '--pin-tiers[Pin all model tiers and subagents to --model]'
    '--context-window[Set CLAUDE_CODE_MAX_CONTEXT_TOKENS]:size:(200k 500k 1m)'
    '--effort[Set CLAUDE_CODE_EFFORT_LEVEL]:level:(low medium high xhigh max)'
    '--reasoning-effort[Alias for --effort]:level:(low medium high xhigh max)'
    '--zdr[Request Zero Data Retention (x-cmd-zdr: 1)]'
    '--dry-run[Print resolved env and command with token redacted]'
    '(-V --version)'{-V,--version}'[Show version and exit]'
    '(-h --help)'{-h,--help}'[Show help and exit]'
  )
  codex_opts=(
    '--model[Set Codex model]:model id:'
    '--subagent[Set agents.default_subagent_model]:model id:'
    '--review-model[Set review_model]:model id:'
    '--pin-tiers[Pin review_model and default_subagent_model to --model]'
    '--context-window[Set model_context_window]:size:(200k 500k 1m)'
    '--effort[Set model_reasoning_effort]:level:(none minimal low medium high xhigh max ultra persistent)'
    '--reasoning-effort[Alias for --effort]:level:(none minimal low medium high xhigh max ultra persistent)'
    '--zdr[Request Zero Data Retention (x-cmd-zdr: 1)]'
    '--dry-run[Print redacted env and command]'
    '(-V --version)'{-V,--version}'[Show version and exit]'
    '(-h --help)'{-h,--help}'[Show help and exit]'
  )

  if (( CURRENT == 2 )); then
    _describe 'command' subcmds
    _arguments -s : $opts
    return
  fi

  case "$words[2]" in
    auth)
      if (( CURRENT == 3 )); then
        _values 'auth command' set import status clear help --help -h
      elif [[ "$words[3]" == "set" ]]; then
        _values 'auth set option' --open --help -h
      else
        _values 'auth option' --help -h
      fi
      ;;
    models)
      shift words; (( CURRENT-- ))
      _arguments '--claude[Show /messages models]' '--codex[Show /responses models]' '--all[Show all models]' '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    doctor)
      shift words; (( CURRENT-- ))
      _arguments '--claude[Check Claude Code]' '--codex[Check Codex CLI]' '--offline[Skip provider check]' '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    completions)
      _values 'shell' bash zsh fish powershell pwsh --help -h
      ;;
    codex)
      shift words; (( CURRENT-- ))
      _arguments -s : $codex_opts
      ;;
    claude)
      shift words; (( CURRENT-- ))
      _arguments -s : $opts
      ;;
    *)
      _arguments -s : $opts
      ;;
  esac
}

_cxmd() {
  local -a subcmds codex_opts
  subcmds=(
    'auth:Manage Command Code token in the OS secret store'
    'models:List /responses models from provider (default)'
    'doctor:Diagnose Codex CLI setup and connectivity (default)'
    'completions:Print shell completion script'
  )
  codex_opts=(
    '--model[Set Codex model]:model id:'
    '--subagent[Set agents.default_subagent_model]:model id:'
    '--review-model[Set review_model]:model id:'
    '--pin-tiers[Pin review_model and default_subagent_model to --model]'
    '--context-window[Set model_context_window]:size:(200k 500k 1m)'
    '--effort[Set model_reasoning_effort]:level:(none minimal low medium high xhigh max ultra persistent)'
    '--reasoning-effort[Alias for --effort]:level:(none minimal low medium high xhigh max ultra persistent)'
    '--zdr[Request Zero Data Retention (x-cmd-zdr: 1)]'
    '--dry-run[Print redacted env and command]'
    '(-V --version)'{-V,--version}'[Show version and exit]'
    '(-h --help)'{-h,--help}'[Show help and exit]'
  )

  if (( CURRENT == 2 )); then
    _describe 'command' subcmds
    _arguments -s : $codex_opts
    return
  fi

  case "$words[2]" in
    auth)
      if (( CURRENT == 3 )); then
        _values 'auth command' set import status clear help --help -h
      elif [[ "$words[3]" == "set" ]]; then
        _values 'auth set option' --open --help -h
      else
        _values 'auth option' --help -h
      fi
      ;;
    models)
      shift words; (( CURRENT-- ))
      _arguments '--codex[Show /responses models]' '--claude[Show /messages models]' '--all[Show all models]' '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    doctor)
      shift words; (( CURRENT-- ))
      _arguments '--codex[Check Codex CLI]' '--claude[Check Claude Code]' '--offline[Skip provider check]' '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    completions)
      _values 'shell' bash zsh fish powershell pwsh --help -h
      ;;
    *)
      _arguments -s : $codex_opts
      ;;
  esac
}
(( $+functions[compdef] )) && compdef _ccmd ccmd
(( $+functions[compdef] )) && compdef _cxmd cxmd
(( $+functions[compdef] )) || print -u2 "ccmd: zsh completions need compinit; run 'autoload -Uz compinit && compinit' first"
`;
    case "fish":
      return `# fish completion for ccmd and cxmd
set -l subcmds claude codex auth models doctor completions
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a claude -d "Launch Claude Code"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a codex -d "Launch Codex CLI (alias: cxmd)"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a auth -d "Manage Command Code token"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a models -d "List available models"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a doctor -d "Diagnose setup and connectivity"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a completions -d "Print shell completions"

set -l non_claude_subcmds codex auth models doctor completions
complete -c ccmd -f -n "__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from set import status clear help" -a "set import status clear help"
complete -c ccmd -f -n "__fish_seen_subcommand_from auth; and __fish_seen_subcommand_from set" -l open -d "Open Command Code Studio"
complete -c ccmd -f -n "__fish_seen_subcommand_from models" -l claude -d "Show /messages models"
complete -c ccmd -f -n "__fish_seen_subcommand_from models" -l codex -d "Show /responses models"
complete -c ccmd -f -n "__fish_seen_subcommand_from models" -l all -d "Show all models"
complete -c ccmd -f -n "__fish_seen_subcommand_from models" -l json -d "Output JSON"
complete -c ccmd -f -n "__fish_seen_subcommand_from doctor" -l claude -d "Check Claude Code"
complete -c ccmd -f -n "__fish_seen_subcommand_from doctor" -l codex -d "Check Codex CLI"
complete -c ccmd -f -n "__fish_seen_subcommand_from doctor" -l offline -d "Skip provider check"
complete -c ccmd -f -n "__fish_seen_subcommand_from doctor" -l json -d "Output JSON"
complete -c ccmd -f -n "__fish_seen_subcommand_from completions" -a "bash zsh fish powershell pwsh"

complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l model -r -d "Set Codex model"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l subagent -r -d "Set default subagent model"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l review-model -r -d "Set review_model"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l pin-tiers -d "Pin review and subagent models"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l context-window -r -a "200k 500k 1m" -d "Set model_context_window"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l effort -r -a "none minimal low medium high xhigh max ultra persistent" -d "Set model_reasoning_effort"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l reasoning-effort -r -a "none minimal low medium high xhigh max ultra persistent" -d "Alias for --effort"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l zdr -d "Request Zero Data Retention"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l dry-run -d "Print redacted env and command"

complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l model -r -d "Set ANTHROPIC_MODEL"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l haiku -r -d "Override Haiku model tier"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l subagent -r -d "Override subagent model"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l pin-tiers -d "Pin all tiers to --model"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l context-window -r -a "200k 500k 1m" -d "Set CLAUDE_CODE_MAX_CONTEXT_TOKENS"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l effort -r -a "low medium high xhigh max" -d "Set CLAUDE_CODE_EFFORT_LEVEL"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l reasoning-effort -r -a "low medium high xhigh max" -d "Alias for --effort"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l zdr -d "Request Zero Data Retention"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l dry-run -d "Print resolved env and command"
complete -c ccmd -f -s V -l version -d "Show version"
complete -c ccmd -f -s h -l help -d "Show help"

set -l cxmd_subcmds auth models doctor completions
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a auth -d "Manage Command Code token"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a models -d "List /responses models (default)"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a doctor -d "Diagnose Codex CLI setup (default)"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a completions -d "Print shell completions"

complete -c cxmd -f -n "__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from set import status clear help" -a "set import status clear help"
complete -c cxmd -f -n "__fish_seen_subcommand_from auth; and __fish_seen_subcommand_from set" -l open -d "Open Command Code Studio"
complete -c cxmd -f -n "__fish_seen_subcommand_from models" -l codex -d "Show /responses models"
complete -c cxmd -f -n "__fish_seen_subcommand_from models" -l claude -d "Show /messages models"
complete -c cxmd -f -n "__fish_seen_subcommand_from models" -l all -d "Show all models"
complete -c cxmd -f -n "__fish_seen_subcommand_from models" -l json -d "Output JSON"
complete -c cxmd -f -n "__fish_seen_subcommand_from doctor" -l codex -d "Check Codex CLI"
complete -c cxmd -f -n "__fish_seen_subcommand_from doctor" -l claude -d "Check Claude Code"
complete -c cxmd -f -n "__fish_seen_subcommand_from doctor" -l offline -d "Skip provider check"
complete -c cxmd -f -n "__fish_seen_subcommand_from doctor" -l json -d "Output JSON"
complete -c cxmd -f -n "__fish_seen_subcommand_from completions" -a "bash zsh fish powershell pwsh"

complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l model -r -d "Set Codex model"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l subagent -r -d "Set default subagent model"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l review-model -r -d "Set review_model"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l pin-tiers -d "Pin review and subagent models"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l context-window -r -a "200k 500k 1m" -d "Set model_context_window"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l effort -r -a "none minimal low medium high xhigh max ultra persistent" -d "Set model_reasoning_effort"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l reasoning-effort -r -a "none minimal low medium high xhigh max ultra persistent" -d "Alias for --effort"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l zdr -d "Request Zero Data Retention"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l dry-run -d "Print redacted env and command"
complete -c cxmd -f -s V -l version -d "Show version"
complete -c cxmd -f -s h -l help -d "Show help"
`;
    case "powershell":
      return `# PowerShell completion for ccmd and cxmd
Register-ArgumentCompleter -Native -CommandName ccmd -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $elements = $commandAst.CommandElements
    $prev = if ([string]::IsNullOrEmpty($wordToComplete) -and $elements.Count -ge 1) {
        $elements[$elements.Count - 1].ToString()
    } elseif ($elements.Count -ge 2) {
        $elements[$elements.Count - 2].ToString()
    } else {
        ''
    }
    $sub = if ($elements.Count -ge 2) { $elements[1].ToString() } else { '' }
    $sub2 = if ($elements.Count -ge 3) { $elements[2].ToString() } else { '' }

    $choices = switch ($prev) {
        '--model' { @() }
        '--haiku' { @() }
        '--subagent' { @() }
        '--review-model' { @() }
        '--effort' { if ($sub -eq 'codex') { @('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') } else { @('low', 'medium', 'high', 'xhigh', 'max') } }
        '--reasoning-effort' { if ($sub -eq 'codex') { @('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') } else { @('low', 'medium', 'high', 'xhigh', 'max') } }
        '--context-window' { @('200k', '500k', '1m') }
        default {
            switch ($sub) {
                'auth' { if ($sub2 -eq 'set') { @('--open', '--help', '-h') } else { @('set', 'import', 'status', 'clear', 'help', '--help', '-h') } }
                'models' { @('--claude', '--codex', '--all', '--json', '--help', '-h') }
                'doctor' { @('--claude', '--codex', '--offline', '--json', '--help', '-h') }
                'completions' { @('bash', 'zsh', 'fish', 'powershell', 'pwsh', '--help', '-h') }
                'claude' {
                    @(
                        '--model', '--haiku', '--subagent', '--pin-tiers',
                        '--context-window', '--effort', '--reasoning-effort',
                        '--zdr', '--dry-run', '--version', '-V', '--help', '-h', '--'
                    )
                }
                'codex' {
                    @(
                        '--model', '--subagent', '--review-model', '--pin-tiers',
                        '--context-window', '--effort', '--reasoning-effort',
                        '--zdr', '--dry-run', '--version', '-V', '--help', '-h', '--'
                    )
                }
                default {
                    @(
                        'claude', 'codex', 'auth', 'models', 'doctor', 'completions',
                        '--model', '--haiku', '--subagent', '--pin-tiers',
                        '--context-window', '--effort', '--reasoning-effort',
                        '--zdr', '--dry-run', '--version', '-V', '--help', '-h', '--'
                    )
                }
            }
        }
    }

    $choices | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}

Register-ArgumentCompleter -Native -CommandName cxmd -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $elements = $commandAst.CommandElements
    $prev = if ([string]::IsNullOrEmpty($wordToComplete) -and $elements.Count -ge 1) {
        $elements[$elements.Count - 1].ToString()
    } elseif ($elements.Count -ge 2) {
        $elements[$elements.Count - 2].ToString()
    } else {
        ''
    }
    $sub = if ($elements.Count -ge 2) { $elements[1].ToString() } else { '' }
    $sub2 = if ($elements.Count -ge 3) { $elements[2].ToString() } else { '' }

    $choices = switch ($prev) {
        '--model' { @() }
        '--subagent' { @() }
        '--review-model' { @() }
        '--effort' { @('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') }
        '--reasoning-effort' { @('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') }
        '--context-window' { @('200k', '500k', '1m') }
        default {
            switch ($sub) {
                'auth' { if ($sub2 -eq 'set') { @('--open', '--help', '-h') } else { @('set', 'import', 'status', 'clear', 'help', '--help', '-h') } }
                'models' { @('--codex', '--claude', '--all', '--json', '--help', '-h') }
                'doctor' { @('--codex', '--claude', '--offline', '--json', '--help', '-h') }
                'completions' { @('bash', 'zsh', 'fish', 'powershell', 'pwsh', '--help', '-h') }
                default {
                    @(
                        'auth', 'models', 'doctor', 'completions',
                        '--model', '--subagent', '--review-model', '--pin-tiers',
                        '--context-window', '--effort', '--reasoning-effort',
                        '--zdr', '--dry-run', '--version', '-V', '--help', '-h', '--'
                    )
                }
            }
        }
    }

    $choices | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}
`;
  }
}
function runCompletionsCommand(options) {
  const stdout = options.stdout ?? ((t) => process5.stdout.write(t));
  if (options.help || options.shell === null) {
    stdout(formatCompletionsUsage(options.program ?? "ccmd"));
    return 0;
  }
  stdout(generateCompletions(options.shell));
  return 0;
}

// src/doctor.ts
import { spawnSync as spawnSync4 } from "node:child_process";
import { createHash } from "node:crypto";
import fs5 from "node:fs";
import os5 from "node:os";
import path5 from "node:path";
import process6 from "node:process";
function formatDoctorUsage(program = "ccmd") {
  const isCxmd = program === "cxmd";
  const claudeDesc = isCxmd ? "Check Claude Code setup and /messages models." : "Check Claude Code setup and /messages models (default).";
  const codexDesc = isCxmd ? "Check Codex CLI setup, config.toml, and /responses models (default)." : "Check Codex CLI setup, config.toml, and /responses models.";
  const forwardLabel = isCxmd ? "Codex CLI's" : "Claude Code's";
  return `Usage: ${program} doctor [options]

Check token configuration, CLI binary, conflicting environment variables,
settings/config overrides, and provider connectivity (never prints any token).

Options:
  --claude     ${claudeDesc}
  --codex      ${codexDesc}
  --offline    Skip the provider HTTP connectivity check.
  --json       Output structured JSON report.
  -h, --help   Show this help message and exit.

Note: To run ${forwardLabel} own doctor command, use:
  ${program} -- doctor
`;
}
function tokenFingerprint(token) {
  return createHash("sha256").update(token, "utf8").digest("hex").slice(0, 8);
}
var VERSION_TIMEOUT_MS = 5000;
function getBinaryVersion(binaryPath, platform, env, timeoutMs = VERSION_TIMEOUT_MS) {
  let command = binaryPath;
  let args = ["--version"];
  let windowsVerbatimArguments = false;
  if (isWindowsBatchFile(binaryPath, platform)) {
    try {
      const cmdSpawn = buildWindowsCmdSpawn(binaryPath, ["--version"], env);
      command = cmdSpawn.command;
      args = cmdSpawn.args;
      windowsVerbatimArguments = true;
    } catch (err) {
      return { status: "fail", detail: err.message };
    }
  }
  const res = spawnSync4(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    windowsVerbatimArguments,
    timeout: timeoutMs,
    windowsHide: true,
    env
  });
  const code = res.error?.code;
  if (code === "ETIMEDOUT") {
    return { status: "warn", detail: `--version did not finish within ${timeoutMs / 1000}s` };
  }
  if (res.error !== undefined || res.status !== 0) {
    return {
      status: "fail",
      detail: `--version failed: ${code ?? (res.status === null ? `killed by ${res.signal}` : `exit ${res.status}`)}`
    };
  }
  const firstLine = (res.stdout || res.stderr || "").trim().split(/\r?\n/)[0];
  return firstLine && firstLine.length > 0 ? firstLine : null;
}
function checkBinary(name, binaryPath, version, minimum, upgradeHint) {
  if (version !== null && typeof version === "object") {
    return {
      name,
      status: version.status,
      detail: `${binaryPath} (${stripControlChars(version.detail)})`,
      remediation: version.status === "fail" ? `Run \`${binaryPath} --version\` to see the error, then reinstall it.` : `Run \`${binaryPath} --version\`; if it finishes, ignore this.`
    };
  }
  if (version && isOlderSemver(version, minimum)) {
    return {
      name,
      status: "warn",
      detail: `${binaryPath} (${version}; tested minimum is >= ${minimum})`,
      remediation: upgradeHint
    };
  }
  return { name, status: "ok", detail: version ? `${binaryPath} (${version})` : binaryPath };
}
function parseSemver(raw) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw);
  if (!match) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  return [major, minor, patch];
}
function isOlderSemver(actual, minimum) {
  const a = parseSemver(actual);
  const b = parseSemver(minimum);
  if (a === null || b === null) {
    return false;
  }
  for (let i = 0;i < 3; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) {
      return av < bv;
    }
  }
  return false;
}
function findConflictingEnvVars(env, platform, vars) {
  const found = [];
  for (const name of vars) {
    const val = getEnvValue(env, name, platform);
    if (val !== undefined && val.length > 0) {
      found.push(name);
    }
  }
  return found;
}
var CONFLICTING_SETTINGS_ENV_KEYS = new Set([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
  "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL",
  ...UNSET_CHILD_ENV_VARS
]);
function isConflictingSettingsEnvKey(key) {
  const upper = key.toUpperCase();
  if (CONFLICTING_SETTINGS_ENV_KEYS.has(upper)) {
    return true;
  }
  return upper.startsWith("ANTHROPIC_") && upper.endsWith("_BASE_URL") || upper.startsWith("CLAUDE_CODE_USE_");
}
function findMainGitRoot(cwd) {
  let dir = path5.resolve(cwd);
  while (!fs5.existsSync(path5.join(dir, ".git"))) {
    const parent = path5.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
  try {
    const link = fs5.readFileSync(path5.join(dir, ".git"), "utf8");
    const gitDir = path5.resolve(dir, link.replace(/^gitdir:\s*/, "").trim());
    const common = path5.resolve(gitDir, fs5.readFileSync(path5.join(gitDir, "commondir"), "utf8").trim());
    if (path5.basename(common) === ".git") {
      return path5.dirname(common);
    }
  } catch {}
  return dir;
}
function scanClaudeSettingsConflicts(homeDir, cwd, env = process6.env, platform = process6.platform) {
  const claudeConfigDir = getEnvValue(env, "CLAUDE_CONFIG_DIR", platform);
  const userConfigDir = claudeConfigDir && claudeConfigDir.length > 0 ? claudeConfigDir : path5.join(homeDir, ".claude");
  const candidates = [
    path5.join(userConfigDir, "settings.json"),
    path5.join(cwd, ".claude", "settings.json"),
    path5.join(cwd, ".claude", "settings.local.json")
  ];
  const gitRoot = platform === "win32" ? null : findMainGitRoot(cwd);
  if (gitRoot !== null && gitRoot !== path5.resolve(homeDir)) {
    candidates.push(path5.join(gitRoot, ".claude", "settings.local.json"));
  }
  if (platform === "darwin") {
    candidates.push("/Library/Application Support/ClaudeCode/managed-settings.json");
  } else if (platform === "linux") {
    candidates.push("/etc/claude-code/managed-settings.json");
  } else if (platform === "win32") {
    candidates.push("C:\\ProgramData\\ClaudeCode\\managed-settings.json", "C:\\Program Files\\ClaudeCode\\managed-settings.json");
  }
  const seen = new Set;
  const findings = [];
  for (const filePath of candidates) {
    const resolved = path5.resolve(filePath);
    const dedupKey = platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);
    let raw;
    try {
      raw = fs5.readFileSync(resolved, "utf8");
    } catch {
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      continue;
    }
    const obj = parsed;
    const hits = [];
    if (typeof obj.apiKeyHelper === "string" && obj.apiKeyHelper.trim().length > 0) {
      hits.push("apiKeyHelper");
    }
    if (Array.isArray(obj.availableModels) && obj.availableModels.length > 0) {
      hits.push("availableModels");
    }
    if (path5.basename(resolved).toLowerCase() === "managed-settings.json" && typeof obj.modelPicker === "object" && obj.modelPicker !== null && !Array.isArray(obj.modelPicker)) {
      hits.push("modelPicker");
    }
    if (typeof obj.env === "object" && obj.env !== null && !Array.isArray(obj.env)) {
      for (const k of Object.keys(obj.env)) {
        if (isConflictingSettingsEnvKey(k)) {
          hits.push(`env.${stripControlChars(k)}`);
        }
      }
    }
    if (hits.length > 0) {
      findings.push(`${stripControlChars(filePath)} (${hits.join(", ")})`);
    }
  }
  return findings;
}
async function runDoctorCommand(options) {
  const stdout = options.stdout ?? ((t) => process6.stdout.write(t));
  const program = options.program ?? "ccmd";
  const target = options.target ?? "claude";
  const env = options.env ?? process6.env;
  const platform = options.platform ?? process6.platform;
  const safeBaseUrl = stripControlChars(redactUrlCredentials(options.baseUrl));
  const insecureHttp = isInsecureNonLocalHttpUrl(options.baseUrl);
  const homeDir = options.homeDir || getEnvValue(env, "HOME", platform) || (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) || os5.homedir();
  const cwd = options.cwd ?? process6.cwd();
  if (options.help) {
    stdout(formatDoctorUsage(program));
    return 0;
  }
  const checks = [];
  const resolved = (options.resolveTokenFn ?? (() => resolveToken({ platform, env, homeDir })))();
  if (resolved === null) {
    checks.push({
      name: "token",
      status: "fail",
      detail: "no Command Code token found",
      remediation: `Run \`${program} auth set\` or export COMMAND_CODE_API_KEY.`
    });
  } else {
    const fp = tokenFingerprint(resolved.token);
    checks.push({
      name: "token",
      status: "ok",
      detail: `configured (${stripControlChars(resolved.source)}, sha256:${fp}; presence only, not validated)`
    });
  }
  if (target === "codex") {
    const codexPath = (options.resolveCodexFn ?? (() => resolveCodexExecutable(env, platform, homeDir)))();
    if (codexPath === null) {
      const searchHint = platform === "win32" ? "~/.local/bin or %APPDATA%\\npm" : "~/.local/bin, /opt/homebrew/bin, or /usr/local/bin";
      checks.push({
        name: "codex",
        status: "fail",
        detail: `'codex' executable not found on PATH or in ${searchHint}`,
        remediation: "Install OpenAI Codex CLI (`npm i -g @openai/codex`) or add it to PATH."
      });
    } else {
      const getVer = options.getCodexVersionFn ?? ((p) => getBinaryVersion(p, platform, env));
      checks.push(checkBinary("codex", codexPath, getVer(codexPath), TESTED_MIN_CODEX_VERSION, "Upgrade OpenAI Codex CLI if inline -c isolation flags are unsupported."));
    }
    const conflicts = findConflictingEnvVars(env, platform, UNSET_CODEX_CHILD_ENV_VARS);
    if (conflicts.length === 0) {
      checks.push({
        name: "environment",
        status: "ok",
        detail: "no conflicting OpenAI/Codex env vars set"
      });
    } else {
      checks.push({
        name: "environment",
        status: "warn",
        detail: `${conflicts.length} conflicting env var(s) will be cleared on launch: ${conflicts.join(", ")}`
      });
    }
    const configConflicts = scanCodexConfigConflicts(homeDir, cwd, env, platform);
    const profileConflicts = scanCodexNamedProfileFiles(homeDir, env, platform);
    if (configConflicts.length > 0) {
      const hasManaged = configConflicts.some((c) => c.toLowerCase().includes("managed_config.toml"));
      const note = hasManaged ? "managed_config.toml policy may supersede inline -c flags" : "inline -c flags override model_provider";
      checks.push({
        name: "settings",
        status: "warn",
        detail: `override(s) in ${configConflicts.join("; ")} (${note})`
      });
    } else if (profileConflicts.length > 0) {
      checks.push({
        name: "settings",
        status: "ok",
        detail: `no active provider/base-URL overrides found (${profileConflicts.length} named profile file(s) only apply when --profile is passed)`
      });
    } else {
      checks.push({
        name: "settings",
        status: "ok",
        detail: "no provider/base-URL overrides found in scanned config.toml files"
      });
    }
  } else {
    const claudePath = (options.resolveClaudeFn ?? (() => resolveClaudeExecutable(env, platform, homeDir)))();
    if (claudePath === null) {
      checks.push({
        name: "claude",
        status: "fail",
        detail: "'claude' executable not found on PATH or in ~/.local/bin or ~/.claude/local",
        remediation: "Install Claude Code or add its directory to PATH."
      });
    } else {
      const getVer = options.getClaudeVersionFn ?? ((p) => getBinaryVersion(p, platform, env));
      checks.push(checkBinary("claude", claudePath, getVer(claudePath), TESTED_MIN_CLAUDE_VERSION, "Upgrade Claude Code if host-managed isolation env vars are ignored."));
    }
    const conflicts = findConflictingEnvVars(env, platform, UNSET_CHILD_ENV_VARS);
    if (conflicts.length === 0) {
      checks.push({
        name: "environment",
        status: "ok",
        detail: "no conflicting auth/provider env vars set"
      });
    } else {
      checks.push({
        name: "environment",
        status: "warn",
        detail: `${conflicts.length} conflicting env var(s) will be cleared on launch: ${conflicts.join(", ")}`
      });
    }
    const settingsConflicts = scanClaudeSettingsConflicts(homeDir, cwd, env, platform);
    if (settingsConflicts.length === 0) {
      checks.push({
        name: "settings",
        status: "ok",
        detail: "no auth/base-URL overrides found in scanned settings.json files"
      });
    } else {
      checks.push({
        name: "settings",
        status: "warn",
        detail: `potential override(s) in ${settingsConflicts.join("; ")}`,
        remediation: "Review these settings files; host-managed isolation suppresses most, but repo settings should be trusted."
      });
    }
  }
  const urlCheck = validateBaseUrl(options.baseUrl, env, platform);
  if (!urlCheck.ok) {
    checks.push({
      name: "provider",
      status: "fail",
      detail: stripControlChars(urlCheck.message),
      remediation: "Fix COMMAND_CODE_BASE_URL (or set CCMD_ALLOW_INSECURE_HTTP=1 for non-HTTPS)."
    });
  } else if (options.offline) {
    checks.push({
      name: "provider",
      status: insecureHttp ? "warn" : "skipped",
      detail: insecureHttp ? `skipped (--offline); warning: non-HTTPS URL ${safeBaseUrl}` : "skipped (--offline)"
    });
  } else {
    const url = buildModelsUrl(urlCheck.url);
    const safeUrl = stripControlChars(redactUrlCredentials(url));
    const fetchFn = options.fetchFn ?? globalThis.fetch;
    const headers = { Accept: "application/json" };
    if (resolved !== null) {
      headers.Authorization = `Bearer ${resolved.token}`;
    }
    const result = await fetchJson({ url, headers, timeoutMs: 15000, fetchFn });
    if (result.kind !== "ok") {
      const fail = (detail, remediation) => {
        checks.push({
          name: "provider",
          status: "fail",
          detail: `${safeUrl} ${stripControlChars(detail)}`.trim(),
          remediation
        });
      };
      if (result.kind === "http") {
        fail(`returned HTTP ${result.status} ${result.statusText}`, "Check COMMAND_CODE_BASE_URL and your token.");
      } else if (result.kind === "body") {
        fail(`returned invalid JSON: ${result.message}`, "Check COMMAND_CODE_BASE_URL — the endpoint did not return JSON.");
      } else if (result.kind === "redirect") {
        fail("redirected, and redirects are not followed", "Set COMMAND_CODE_BASE_URL to the final URL.");
      } else {
        fail(result.kind === "timeout" ? result.message : `unreachable: ${result.message}`, "Check network access or COMMAND_CODE_BASE_URL.");
      }
    } else if (typeof result.payload === "object" && result.payload !== null && Array.isArray(result.payload.data)) {
      const list = result.payload.data;
      let countLabel = "";
      if (target === "codex") {
        const respCount = filterModels(list, "codex").length;
        countLabel = `${respCount} /responses-compatible model(s)`;
      } else {
        const msgCount = filterModels(list, "claude").length;
        const hasResp = list.some((m) => typeof m === "object" && m !== null && Array.isArray(m.supported_endpoints) && m.supported_endpoints.includes("/responses"));
        if (hasResp) {
          const respCount = filterModels(list, "codex").length;
          countLabel = `${msgCount} /messages, ${respCount} /responses model(s)`;
        } else {
          countLabel = `${msgCount} /messages-compatible model(s)`;
        }
      }
      checks.push({
        name: "provider",
        status: insecureHttp ? "warn" : "ok",
        detail: insecureHttp ? `${safeUrl} reachable (${countLabel}; warning: non-HTTPS URL)` : `${safeUrl} reachable (${countLabel})`
      });
    } else {
      checks.push({
        name: "provider",
        status: "warn",
        detail: `${safeUrl} reachable (unexpected JSON shape)`
      });
    }
  }
  const ok = !checks.some((c) => c.status === "fail");
  const report = {
    ok,
    target,
    version: options.version,
    baseUrl: safeBaseUrl,
    checks
  };
  if (options.json) {
    stdout(JSON.stringify(report, null, 2) + `
`);
    return ok ? 0 : 1;
  }
  stdout(`${program} doctor (${target}, ${options.version})
`);
  stdout(`base url: ${safeBaseUrl}
`);
  for (const check of checks) {
    const tag = check.status.toUpperCase().padEnd(7);
    stdout(`[${tag}] ${check.name}: ${check.detail}
`);
    if (check.remediation) {
      stdout(`          fix: ${check.remediation}
`);
    }
  }
  return ok ? 0 : 1;
}

// src/usage.ts
function formatUsage(version) {
  return `ccmd ${version} - Route Claude Code and Codex CLI through a Command Code subscription

Usage:
  ccmd [claude] [ccmd-options] [--] [claude-args...]
  cxmd [codex-launcher-options] [--] [codex-args...]
  ccmd codex [codex-launcher-options] [--] [codex-args...]
  ccmd auth <set|import|status|clear|help>
  ccmd models [--claude|--codex|--all] [--json]
  ccmd doctor [--claude|--codex] [--offline] [--json]
  ccmd completions <bash|zsh|fish|powershell|pwsh>

Launch Claude Code (\`ccmd\` / \`ccmd claude\`) or OpenAI Codex CLI (\`cxmd\` /
\`ccmd codex\`) routed through a Command Code subscription. ccmd itself does not
edit ~/.claude or ~/.codex.

Note: ccmd stops parsing its own flags at the first upstream argument, so
place ccmd options before Claude/Codex arguments. A leading \`--\` is stripped;
mid-command \`--\` (e.g., \`ccmd mcp add foo -- npx server\`) passes through.

Subcommands:
  claude           Explicit alias for launching Claude Code (same as bare ccmd).
  codex            Launch OpenAI Codex CLI via /v1/responses (-c overrides only).
                   Direct shorthand: \`cxmd\`. Run \`cxmd --help\` for options.
  auth set [--open]
                   Store your Command Code token in the OS secret store
                   (--open opens https://commandcode.ai/studio in your browser).
  auth import      Copy apiKey from ~/.commandcode/auth.json into OS store.
  auth status      Show whether a token is configured (never prints the token).
  auth clear       Remove ccmd's stored token from the OS secret store.
  models           List /messages (default), /responses (--codex), or --all models.
  doctor           Diagnose token, CLI binary, env/config, and provider.
  completions      Print shell completions for both ccmd and cxmd.
                   Use \`ccmd -- auth ...\` or \`ccmd -- doctor\` for Claude Code.

Claude Code Options:
  --model <id>     Set ANTHROPIC_MODEL for this run. Non-Claude model IDs
                   automatically pin all model tiers and subagents to <id>.
                   \`default\` means Claude Code's own default model.
  --model=<id>     Same as --model <id>.
  --haiku <id>     Override ANTHROPIC_DEFAULT_HAIKU_MODEL for this run.
  --haiku=<id>     Same as --haiku <id>.
  --subagent <id>  Override CLAUDE_CODE_SUBAGENT_MODEL for this run.
  --subagent=<id>  Same as --subagent <id>.
  --pin-tiers      Pin Fable, Opus, Sonnet, Haiku, small-fast, subagent,
                   auto-mode, and background-classifier slots to --model.
  --context-window <size>
                   Explicitly set CLAUDE_CODE_MAX_CONTEXT_TOKENS (e.g., 200k,
                   1m, 1000000). Opt-in; also via COMMAND_CODE_MAX_CONTEXT_TOKENS.
                   Use it for non-Claude models whose window is not 200k.
                   Claude Code ignores it for the Claude models it knows
                   unless DISABLE_COMPACT is set.
  --context-window=<size>
                   Same as --context-window <size>.
  --effort <level> Set CLAUDE_CODE_EFFORT_LEVEL (low, medium, high, xhigh, max).
  --effort=<level> Same as --effort <level>.
  --reasoning-effort <level>
                   Alias for --effort (also accepts --reasoning-effort=<level>).
  --zdr            Request Zero Data Retention (adds x-cmd-zdr: 1 header).
  --dry-run        Print resolved non-secret environment variables and the exact
                   \`exec claude ...\` command (token & custom headers redacted).
  -V, --version    Show version number and exit.
  -h, --help       Show this help message and exit.
  --               Stop parsing ccmd options and forward remaining arguments
                   verbatim to \`claude\` (e.g., \`ccmd -- --help\`).

Environment & Host Isolation (Claude Code):
  ANTHROPIC_BASE_URL      Set from COMMAND_CODE_BASE_URL (default:
                          https://api.commandcode.ai/provider).
  ANTHROPIC_AUTH_TOKEN    Set from the resolved Command Code token (Bearer auth).
                          Note: child processes spawned by Claude Code inherit
                          this environment variable.
  ANTHROPIC_MODEL         Set when --model is supplied (otherwise inherited).
  ANTHROPIC_CUSTOM_HEADERS
                          Cleared from caller env by default; populated only
                          from COMMAND_CODE_CUSTOM_HEADERS and/or \`x-cmd-zdr: 1\`
                          when --zdr or CMD_ZDR=1 is set.
  CLAUDE_CODE_MAX_CONTEXT_TOKENS
                          Set only when --context-window or
                          COMMAND_CODE_MAX_CONTEXT_TOKENS is specified, or to
                          200000 in interactive sessions with xhigh effort
                          (unless DISABLE_COMPACT is set).
  CLAUDE_CODE_AUTO_COMPACT_WINDOW
                          Set to min(maxContextTokens, 1000000) when >= 100k
                          and unset in the caller environment.
  CLAUDE_CODE_EFFORT_LEVEL
                          Set when --effort / --reasoning-effort is supplied.
  Host-managed isolation  Sets CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1,
                          _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL="",
                          CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP=1,
                          CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1,
                          CLAUDE_CODE_TOTAL_TOKENS_REMINDER=off, and
                          CLAUDE_SECURESTORAGE_CONFIG_DIR (isolating active
                          Claude logins unless set by caller); disables
                          claude.ai MCP servers & feedback/error reporting,
                          sets CLAUDE_CODE_AUTO_MODE_SERVER=0 (if unset), and
                          unsets 39 competing env vars.
  Interactive /model      In TTY sessions (unless --settings, -p, --bare, or
                          CCMD_NO_MODEL_PICKER=1 is set), fetches Command Code's
                          /messages models, sets ANTHROPIC_DEFAULT_MODEL (when
                          unset) so Row 1 does not show first-party pricing,
                          and injects inline --settings modelPicker so
                          non-Claude models appear in /model. Press \`s\` in
                          /model to switch for this session only without writing
                          to ~/.claude/settings.json.

Secret Resolution Order:
  1. COMMAND_CODE_TOKEN, COMMAND_CODE_API_KEY, COMMANDCODE_API_KEY, or
     CMD_API_KEY env var.
  2. macOS Keychain (\`security find-generic-password\`):
       COMMAND_CODE_KEYCHAIN_SERVICE (writes/clears: ccmd; reads also fall back
       to legacy command-code)
       COMMAND_CODE_KEYCHAIN_ACCOUNT (default: current user)
  3. Linux Secret Service (\`secret-tool lookup\`):
       COMMAND_CODE_SECRET_SERVICE (writes/clears: ccmd; reads also fall back
       to legacy command-code)
       COMMAND_CODE_SECRET_ACCOUNT (default: current user)
       Writes/clears scoped with application=ccmd.
  4. Linux \`pass\` (\`pass show\`):
       COMMAND_CODE_PASS_ENTRY (writes/clears: ccmd/token; reads also fall back
       to legacy command-code/token)
  5. Windows Credential Manager (native P/Invoke, target ccmd:<name>):
       COMMAND_CODE_SECRET_NAME (default: command-code)
       COMMAND_CODE_SECRET_VAULT (optional PowerShell SecretManagement vault)
       Reads also fall back to PowerShell SecretManagement (Get-Secret).
  6. Read-only fallback to ~/.commandcode/auth.json (top-level \`apiKey\` from
     \`cmd login\`). Override path with COMMAND_CODE_AUTH_FILE or disable with
     COMMAND_CODE_NO_CMD_AUTH=1.

Quick Start:
  ccmd auth set
  ccmd doctor
  ccmd models
  ccmd --model deepseek/deepseek-v4-flash
  ccmd claude --model claude-sonnet-5-6
  cxmd --model gpt-5.3-codex --effort high
  ccmd codex --model gpt-5.3-codex --effort high
`;
}
// package.json
var version = "0.1.2";

// src/version.ts
var VERSION = version;

// src/cli.ts
function spawnWithSignals(executablePath, args, childEnv, label, program, onCleanup) {
  let cleaned = false;
  const runOnCleanup = () => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    onCleanup?.();
  };
  let spawnCommand = executablePath;
  let spawnArgs = [...args];
  let windowsVerbatimArguments = false;
  if (isWindowsBatchFile(executablePath, process7.platform)) {
    try {
      const cmdSpawn = buildWindowsCmdSpawn(executablePath, args, process7.env);
      spawnCommand = cmdSpawn.command;
      spawnArgs = cmdSpawn.args;
      windowsVerbatimArguments = true;
    } catch (err) {
      runOnCleanup();
      process7.stderr.write(`${program}: ${err.message}
`);
      process7.exitCode = 1;
      return;
    }
  }
  let child;
  try {
    child = spawn2(spawnCommand, spawnArgs, {
      stdio: "inherit",
      env: childEnv,
      shell: false,
      windowsVerbatimArguments
    });
  } catch (err) {
    runOnCleanup();
    process7.stderr.write(`${program}: failed to launch ${label}: ${err.message}
`);
    process7.exitCode = 127;
    return;
  }
  const onSigInt = () => {};
  const onSigTerm = () => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {}
    }
  };
  const onSigHup = () => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGHUP");
      } catch {}
    }
  };
  const cleanup = () => {
    process7.off("SIGINT", onSigInt);
    process7.off("SIGTERM", onSigTerm);
    process7.off("SIGHUP", onSigHup);
    process7.off("exit", runOnCleanup);
    runOnCleanup();
  };
  process7.once("exit", runOnCleanup);
  process7.on("SIGINT", onSigInt);
  process7.on("SIGTERM", onSigTerm);
  process7.on("SIGHUP", onSigHup);
  child.once("error", (err) => {
    cleanup();
    process7.stderr.write(`${program}: failed to launch ${label}: ${err.message}
`);
    process7.exitCode = 127;
  });
  child.once("exit", (code, signal) => {
    cleanup();
    if (signal !== null) {
      const sigNum = os6.constants.signals[signal];
      const fallbackCode = typeof sigNum === "number" ? 128 + sigNum : 1;
      if (signal !== "SIGPIPE") {
        try {
          process7.kill(process7.pid, signal);
        } catch {}
      }
      process7.exit(fallbackCode);
      return;
    }
    process7.exitCode = code ?? 1;
  });
}
async function main() {
  const program = detectProgramName();
  const parsed = parseArgs(process7.argv.slice(2), { program });
  if (parsed.kind === "help") {
    process7.stdout.write(formatUsage(VERSION));
    process7.exitCode = 0;
    return;
  }
  if (parsed.kind === "codex-help") {
    process7.stdout.write(formatCodexUsage(VERSION, program));
    process7.exitCode = 0;
    return;
  }
  if (parsed.kind === "version") {
    process7.stdout.write(`${program} ${VERSION}
`);
    process7.exitCode = 0;
    return;
  }
  if (parsed.kind === "auth") {
    if (parsed.subcommand !== "help") {
      const guardErr = checkBunDotenvGuard({ env: process7.env, platform: process7.platform });
      if (guardErr !== null) {
        process7.stderr.write(`${program}: ${guardErr}
`);
        process7.exitCode = 1;
        return;
      }
    }
    const code = await runAuthCommand(parsed.subcommand, {
      program,
      openBrowser: parsed.openBrowser,
      platform: process7.platform,
      env: process7.env
    });
    process7.exitCode = code;
    return;
  }
  if (parsed.kind === "models") {
    if (!parsed.help) {
      const guardErr = checkBunDotenvGuard({ env: process7.env, platform: process7.platform });
      if (guardErr !== null) {
        process7.stderr.write(`${program}: ${guardErr}
`);
        process7.exitCode = 1;
        return;
      }
    }
    const baseUrl = resolveBaseUrl(process7.env, process7.platform);
    const resolved = parsed.help ? null : resolveToken({ platform: process7.platform, env: process7.env });
    const code = await runModelsCommand({
      program,
      target: parsed.target,
      json: parsed.json,
      help: parsed.help,
      baseUrl,
      token: resolved?.token ?? null,
      env: process7.env,
      platform: process7.platform
    });
    process7.exitCode = code;
    return;
  }
  if (parsed.kind === "doctor") {
    if (!parsed.help) {
      const guardErr = checkBunDotenvGuard({ env: process7.env, platform: process7.platform });
      if (guardErr !== null) {
        process7.stderr.write(`${program}: ${guardErr}
`);
        process7.exitCode = 1;
        return;
      }
    }
    const baseUrl = resolveBaseUrl(process7.env, process7.platform);
    const code = await runDoctorCommand({
      program,
      target: parsed.target,
      offline: parsed.offline,
      json: parsed.json,
      help: parsed.help,
      version: VERSION,
      baseUrl,
      env: process7.env,
      platform: process7.platform
    });
    process7.exitCode = code;
    return;
  }
  if (parsed.kind === "completions") {
    const code = runCompletionsCommand({
      program,
      shell: parsed.shell,
      help: parsed.help
    });
    process7.exitCode = code;
    return;
  }
  if (parsed.kind === "error") {
    process7.stderr.write(`${program}: ${parsed.message}
`);
    process7.exitCode = parsed.exitCode;
    return;
  }
  const guardErr = checkBunDotenvGuard({ env: process7.env, platform: process7.platform });
  if (guardErr !== null) {
    process7.stderr.write(`${program}: ${guardErr}
`);
    process7.exitCode = 1;
    return;
  }
  const rawBaseUrl = resolveBaseUrl(process7.env, process7.platform);
  const urlCheck = validateBaseUrl(rawBaseUrl, process7.env, process7.platform);
  if (!urlCheck.ok) {
    process7.stderr.write(`${program}: ${stripControlChars(urlCheck.message)}
`);
    process7.exitCode = 2;
    return;
  }
  const baseUrl = urlCheck.url;
  const resolved = resolveToken({
    platform: process7.platform,
    env: process7.env
  });
  if (resolved === null) {
    process7.stderr.write(formatMissingTokenError(process7.platform, process7.env, undefined, program));
    process7.exitCode = 1;
    return;
  }
  const contextWindow = resolveContextWindow(parsed.contextWindow, process7.env, process7.platform);
  if (!contextWindow.ok) {
    process7.stderr.write(`${program}: ${contextWindow.message}
`);
    process7.exitCode = 2;
    return;
  }
  const zdr = isZdrEnabled(parsed.zdr, process7.env, process7.platform);
  if (parsed.kind === "codex") {
    let codexHeaders;
    try {
      codexHeaders = resolveCodexCustomHeaders(process7.env, zdr, process7.platform);
    } catch (err) {
      process7.stderr.write(`${program}: ${err.message}
`);
      process7.exitCode = 2;
      return;
    }
    const ambiguousWarning = getAmbiguousCxmdArgWarning(process7.argv.slice(2), program);
    if (ambiguousWarning !== null) {
      process7.stderr.write(ambiguousWarning);
    }
    if (hasCodexProfileFlag(parsed.codexArgs)) {
      process7.stderr.write(`${program}: warning: -p/--profile layers external Codex config; verify routing with \`${program} doctor\`.
`);
    }
    if (parsed.dryRun) {
      try {
        process7.stdout.write(formatCodexDryRun({
          program,
          tokenSource: resolved.source,
          baseUrl,
          model: parsed.model,
          subagentModel: parsed.subagentModel,
          reviewModel: parsed.reviewModel,
          pinTiers: parsed.pinTiers,
          effort: parsed.effort,
          maxContextTokens: contextWindow.value,
          modelCatalogNote: shouldInjectCodexModelCatalog(parsed.codexArgs, {
            env: process7.env,
            platform: process7.platform,
            stdinIsTTY: true,
            stdoutIsTTY: true
          }),
          headers: codexHeaders,
          codexArgs: parsed.codexArgs
        }));
        process7.exitCode = 0;
      } catch (err) {
        process7.stderr.write(`${program}: ${err.message}
`);
        process7.exitCode = 2;
      }
      return;
    }
    const codexPath = resolveCodexExecutable(process7.env, process7.platform);
    if (codexPath === null) {
      const searchHint = process7.platform === "win32" ? "~/.local/bin or %APPDATA%\\npm" : "~/.local/bin, /opt/homebrew/bin, or /usr/local/bin";
      process7.stderr.write(`${program}: 'codex' executable not found on PATH or in ${searchHint}
`);
      process7.exitCode = 127;
      return;
    }
    let catalog = null;
    if (shouldInjectCodexModelCatalog(parsed.codexArgs, {
      env: process7.env,
      platform: process7.platform,
      stdinIsTTY: Boolean(process7.stdin.isTTY),
      stdoutIsTTY: Boolean(process7.stdout.isTTY)
    })) {
      const selectedModels = [
        parsed.model,
        parsed.subagentModel,
        parsed.reviewModel,
        ...extractCodexRequestedModels(parsed.codexArgs)
      ];
      catalog = await prepareCodexModelCatalogFile({
        baseUrl,
        token: resolved.token,
        codexPath,
        selectedModels,
        env: process7.env,
        platform: process7.platform
      });
    }
    let configArgs;
    let childEnv;
    try {
      configArgs = buildCodexConfigArgs({
        baseUrl,
        model: parsed.model,
        subagentModel: parsed.subagentModel,
        reviewModel: parsed.reviewModel,
        pinTiers: parsed.pinTiers,
        effort: parsed.effort,
        maxContextTokens: contextWindow.value,
        modelCatalogPath: catalog?.filePath ?? null,
        headers: codexHeaders
      });
      childEnv = buildCodexChildEnv(process7.env, {
        token: resolved.token,
        headers: codexHeaders,
        platform: process7.platform
      });
    } catch (err) {
      catalog?.cleanup();
      process7.stderr.write(`${program}: ${err.message}
`);
      process7.exitCode = 2;
      return;
    }
    spawnWithSignals(codexPath, [...configArgs, ...parsed.codexArgs], childEnv, "codex", program, catalog?.cleanup);
    return;
  }
  if (parsed.model === "default") {
    parsed.model = null;
    deleteEnvKeyCaseAware(process7.env, "ANTHROPIC_MODEL", process7.platform);
    if (!isClaudeSubcommand(parsed.claudeArgs[0])) {
      parsed.claudeArgs = ["--model", "default", ...parsed.claudeArgs];
    }
  }
  const autoCompactWindow = resolveAutoCompactWindow(contextWindow.value, process7.env, process7.platform);
  let customHeaders;
  try {
    customHeaders = resolveCustomHeaders(process7.env, zdr, process7.platform);
  } catch (err) {
    process7.stderr.write(`${program}: ${err.message}
`);
    process7.exitCode = 2;
    return;
  }
  const selectedModel = parsed.model ?? getEnvValue(process7.env, "ANTHROPIC_MODEL", process7.platform) ?? null;
  const pickerCapabilities = resolvePickerCapabilities({
    effort: parsed.effort ?? getEnvValue(process7.env, "CLAUDE_CODE_EFFORT_LEVEL", process7.platform) ?? null,
    hasContextWindow: contextWindow.value !== null || Number.parseInt(getEnvValue(process7.env, "CLAUDE_CODE_MAX_CONTEXT_TOKENS", process7.platform) ?? "", 10) > 0,
    compactDisabled: /^(1|true|yes|on)$/i.test(getEnvValue(process7.env, "DISABLE_COMPACT", process7.platform)?.trim() ?? "")
  });
  if (parsed.dryRun) {
    process7.stdout.write(formatDryRun({
      tokenSource: resolved.source,
      baseUrl,
      model: parsed.model,
      haikuModel: parsed.haikuModel,
      subagentModel: parsed.subagentModel,
      pinTiers: parsed.pinTiers,
      zdr,
      effort: parsed.effort,
      inheritedEffort: getEnvValue(process7.env, "CLAUDE_CODE_EFFORT_LEVEL", process7.platform),
      maxContextTokens: contextWindow.value,
      inheritedMaxContextTokens: getEnvValue(process7.env, "CLAUDE_CODE_MAX_CONTEXT_TOKENS", process7.platform),
      autoCompactWindow,
      inheritedAutoCompactWindow: getEnvValue(process7.env, "CLAUDE_CODE_AUTO_COMPACT_WINDOW", process7.platform),
      inheritedModel: getEnvValue(process7.env, "ANTHROPIC_MODEL", process7.platform),
      inheritedDefaultModel: getEnvValue(process7.env, "ANTHROPIC_DEFAULT_MODEL", process7.platform),
      inheritedAutoModeServer: getEnvValue(process7.env, "CLAUDE_CODE_AUTO_MODE_SERVER", process7.platform),
      secureStorageDir: resolveClaudeSecureStorageDir(process7.env, process7.platform),
      inheritedSecureStorageDir: getEnvValue(process7.env, "CLAUDE_SECURESTORAGE_CONFIG_DIR", process7.platform),
      inheritedTiers: {
        fable: getEnvValue(process7.env, "ANTHROPIC_DEFAULT_FABLE_MODEL", process7.platform),
        opus: getEnvValue(process7.env, "ANTHROPIC_DEFAULT_OPUS_MODEL", process7.platform),
        sonnet: getEnvValue(process7.env, "ANTHROPIC_DEFAULT_SONNET_MODEL", process7.platform),
        haiku: getEnvValue(process7.env, "ANTHROPIC_DEFAULT_HAIKU_MODEL", process7.platform),
        smallFast: getEnvValue(process7.env, "ANTHROPIC_SMALL_FAST_MODEL", process7.platform),
        subagent: getEnvValue(process7.env, "CLAUDE_CODE_SUBAGENT_MODEL", process7.platform),
        autoMode: getEnvValue(process7.env, "CLAUDE_CODE_AUTO_MODE_MODEL", process7.platform),
        bgClassifier: getEnvValue(process7.env, "CLAUDE_CODE_BG_CLASSIFIER_MODEL", process7.platform)
      },
      customHeaders,
      modelPickerNote: shouldInjectClaudeModelPicker(parsed.claudeArgs, {
        env: process7.env,
        platform: process7.platform,
        stdinIsTTY: true,
        stdoutIsTTY: true
      }),
      pickerContextTokens: pickerCapabilities.contextTokens,
      claudeArgs: parsed.claudeArgs
    }));
    process7.exitCode = 0;
    return;
  }
  const claudePath = resolveClaudeExecutable(process7.env, process7.platform);
  if (claudePath === null) {
    process7.stderr.write(`${program}: 'claude' executable not found on PATH or in ~/.local/bin or ~/.claude/local
`);
    process7.exitCode = 127;
    return;
  }
  const childEnv = buildChildEnv(process7.env, {
    baseUrl,
    token: resolved.token,
    model: parsed.model,
    haikuModel: parsed.haikuModel,
    subagentModel: parsed.subagentModel,
    pinTiers: parsed.pinTiers,
    zdr,
    effort: parsed.effort,
    maxContextTokens: contextWindow.value,
    autoCompactWindow,
    platform: process7.platform
  });
  let launchArgs = parsed.claudeArgs;
  let pickerCleanup;
  if (shouldInjectClaudeModelPicker(parsed.claudeArgs, {
    env: process7.env,
    platform: process7.platform,
    stdinIsTTY: Boolean(process7.stdin.isTTY),
    stdoutIsTTY: Boolean(process7.stdout.isTTY)
  })) {
    const pickerData = await fetchClaudeModelPickerData({
      baseUrl,
      token: resolved.token,
      selectedModel,
      omitBehavesAs: pickerCapabilities.omitBehavesAs,
      env: process7.env,
      platform: process7.platform
    });
    if (pickerData !== null) {
      if (pickerCapabilities.contextTokens !== null) {
        setEnvCaseAware(childEnv, "CLAUDE_CODE_MAX_CONTEXT_TOKENS", String(pickerCapabilities.contextTokens), process7.platform);
      }
      if (!hasEnvKey(process7.env, "ANTHROPIC_DEFAULT_MODEL", process7.platform)) {
        setEnvCaseAware(childEnv, "ANTHROPIC_DEFAULT_MODEL", pickerData.defaultModel, process7.platform);
      }
      if (!pickerData.hasClaudeModels && parsed.model === null && !hasEnvKey(process7.env, "ANTHROPIC_MODEL", process7.platform)) {
        for (const slotVar of CLAUDE_TIER_ENV_VARS) {
          if (!hasEnvKey(process7.env, slotVar, process7.platform) && !hasEnvKey(childEnv, slotVar, process7.platform)) {
            setEnvCaseAware(childEnv, slotVar, pickerData.defaultModel, process7.platform);
          }
        }
      }
      if (isWindowsBatchFile(claudePath, process7.platform)) {
        const tempPicker = prepareClaudeModelPickerTempFile(pickerData.settingsJson);
        if (tempPicker !== null) {
          pickerCleanup = tempPicker.cleanup;
          launchArgs = ["--settings", tempPicker.filePath, ...parsed.claudeArgs];
        }
      } else {
        launchArgs = ["--settings", pickerData.settingsJson, ...parsed.claudeArgs];
      }
    }
  }
  spawnWithSignals(claudePath, launchArgs, childEnv, "claude", program, pickerCleanup);
}
process7.stdout.on("error", (err) => {
  if (err.code === "EPIPE") {
    process7.exit();
  }
  throw err;
});
main().catch((err) => {
  const program = detectProgramName();
  process7.stderr.write(`${program}: ${err?.message ?? String(err)}
`);
  process7.exitCode = 1;
});
