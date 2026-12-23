import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import type { CliProgram, DoctorTarget } from "./args";
import {
  TESTED_MIN_CODEX_VERSION,
  UNSET_CODEX_CHILD_ENV_VARS,
  resolveCodexExecutable,
  scanCodexConfigConflicts,
  scanCodexNamedProfileFiles,
} from "./codex";
import {
  TESTED_MIN_CLAUDE_VERSION,
  UNSET_CHILD_ENV_VARS,
  buildWindowsCmdSpawn,
  getEnvValue,
  isInsecureNonLocalHttpUrl,
  isWindowsBatchFile,
  readJsonBounded,
  redactUrlCredentials,
  resolveClaudeExecutable,
  stripControlChars,
  validateBaseUrl,
} from "./env";
import { type ProviderModel, buildModelsUrl, filterModels } from "./models";
import { type SecretResolution, resolveToken } from "./secrets";

export interface DoctorCheck {
  name: "token" | "claude" | "codex" | "environment" | "settings" | "provider";
  status: "ok" | "warn" | "fail" | "skipped";
  detail: string;
  remediation?: string;
}

export interface DoctorReport {
  ok: boolean;
  target: DoctorTarget;
  version: string;
  baseUrl: string;
  checks: DoctorCheck[];
}

export function formatDoctorUsage(program: CliProgram = "ccmd"): string {
  const isCxmd = program === "cxmd";
  const claudeDesc = isCxmd
    ? "Check Claude Code setup and /messages models."
    : "Check Claude Code setup and /messages models (default).";
  const codexDesc = isCxmd
    ? "Check Codex CLI setup, config.toml, and /responses models (default)."
    : "Check Codex CLI setup, config.toml, and /responses models.";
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

export function tokenFingerprint(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex").slice(0, 8);
}

function defaultGetBinaryVersion(
  binaryPath: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string | null {
  let command = binaryPath;
  let args: string[] = ["--version"];
  let windowsVerbatimArguments = false;
  if (isWindowsBatchFile(binaryPath, platform)) {
    try {
      const cmdSpawn = buildWindowsCmdSpawn(binaryPath, ["--version"], env);
      command = cmdSpawn.command;
      args = cmdSpawn.args;
      windowsVerbatimArguments = true;
    } catch {
      return null;
    }
  }
  const res = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    windowsVerbatimArguments,
    timeout: 5000,
    windowsHide: true,
    env,
  });
  if (res.error !== undefined || res.status !== 0) {
    return null;
  }
  const firstLine = (res.stdout || res.stderr || "").trim().split(/\r?\n/)[0];
  return firstLine && firstLine.length > 0 ? firstLine : null;
}

function parseSemver(raw: string): [number, number, number] | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw);
  if (!match) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isFinite(major) ||
    !Number.isFinite(minor) ||
    !Number.isFinite(patch)
  ) {
    return null;
  }
  return [major, minor, patch];
}

function isOlderSemver(actual: string, minimum: string): boolean {
  const a = parseSemver(actual);
  const b = parseSemver(minimum);
  if (a === null || b === null) {
    return false;
  }
  for (let i = 0; i < 3; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) {
      return av < bv;
    }
  }
  return false;
}

function findConflictingEnvVars(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  vars: readonly string[],
): string[] {
  const found: string[] = [];
  for (const name of vars) {
    const val = getEnvValue(env, name, platform);
    if (val !== undefined && val.length > 0) {
      found.push(name);
    }
  }
  return found;
}

const CONFLICTING_SETTINGS_ENV_KEYS = new Set<string>([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
  "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL",
  ...UNSET_CHILD_ENV_VARS,
]);

function isConflictingSettingsEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (CONFLICTING_SETTINGS_ENV_KEYS.has(upper)) {
    return true;
  }
  return (
    (upper.startsWith("ANTHROPIC_") && upper.endsWith("_BASE_URL")) ||
    upper.startsWith("CLAUDE_CODE_USE_")
  );
}

export function scanClaudeSettingsConflicts(
  homeDir: string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const claudeConfigDir = getEnvValue(env, "CLAUDE_CONFIG_DIR", platform);
  const userConfigDir =
    claudeConfigDir && claudeConfigDir.length > 0
      ? claudeConfigDir
      : path.join(homeDir, ".claude");
  const candidates = [
    path.join(userConfigDir, "settings.json"),
    path.join(userConfigDir, "settings.local.json"),
  ];
  let dir = path.resolve(cwd);
  for (;;) {
    candidates.push(
      path.join(dir, ".claude", "settings.json"),
      path.join(dir, ".claude", "settings.local.json"),
    );
    if (fs.existsSync(path.join(dir, ".git"))) {
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  if (platform === "darwin") {
    candidates.push("/Library/Application Support/ClaudeCode/managed-settings.json");
  } else if (platform === "linux") {
    candidates.push("/etc/claude-code/managed-settings.json");
  } else if (platform === "win32") {
    candidates.push(
      "C:\\ProgramData\\ClaudeCode\\managed-settings.json",
      "C:\\Program Files\\ClaudeCode\\managed-settings.json",
    );
  }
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

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      continue;
    }

    const obj = parsed as Record<string, unknown>;
    const hits: string[] = [];
    if (
      typeof obj.apiKeyHelper === "string" &&
      obj.apiKeyHelper.trim().length > 0
    ) {
      hits.push("apiKeyHelper");
    }
    if (Array.isArray(obj.availableModels) && obj.availableModels.length > 0) {
      hits.push("availableModels");
    }
    if (
      path.basename(resolved).toLowerCase() === "managed-settings.json" &&
      typeof obj.modelPicker === "object" &&
      obj.modelPicker !== null &&
      !Array.isArray(obj.modelPicker)
    ) {
      hits.push("modelPicker");
    }
    if (
      typeof obj.env === "object" &&
      obj.env !== null &&
      !Array.isArray(obj.env)
    ) {
      for (const k of Object.keys(obj.env as Record<string, unknown>)) {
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

export interface RunDoctorOptions {
  program?: CliProgram;
  target?: DoctorTarget;
  offline: boolean;
  json: boolean;
  help: boolean;
  version: string;
  baseUrl: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  cwd?: string;
  resolveTokenFn?: () => SecretResolution | null;
  resolveClaudeFn?: () => string | null;
  getClaudeVersionFn?: (claudePath: string) => string | null;
  resolveCodexFn?: () => string | null;
  getCodexVersionFn?: (codexPath: string) => string | null;
  fetchFn?: typeof fetch;
  stdout?: (text: string) => void;
}

export async function runDoctorCommand(options: RunDoctorOptions): Promise<number> {
  const stdout = options.stdout ?? ((t: string) => process.stdout.write(t));
  const program: CliProgram = options.program ?? "ccmd";
  const target: DoctorTarget = options.target ?? "claude";
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const safeBaseUrl = stripControlChars(redactUrlCredentials(options.baseUrl));
  const insecureHttp = isInsecureNonLocalHttpUrl(options.baseUrl);
  const homeDir =
    options.homeDir ||
    getEnvValue(env, "HOME", platform) ||
    (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) ||
    os.homedir();
  const cwd = options.cwd ?? process.cwd();

  if (options.help) {
    stdout(formatDoctorUsage(program));
    return 0;
  }

  const checks: DoctorCheck[] = [];

  const resolved = (
    options.resolveTokenFn ?? (() => resolveToken({ platform, env, homeDir }))
  )();
  if (resolved === null) {
    checks.push({
      name: "token",
      status: "fail",
      detail: "no Command Code token found",
      remediation: `Run \`${program} auth set\` or export COMMAND_CODE_API_KEY.`,
    });
  } else {
    const fp = tokenFingerprint(resolved.token);
    checks.push({
      name: "token",
      status: "ok",
      // The provider's model list is public, so a reachable provider does not
      // prove that this token is accepted.
      detail: `configured (${stripControlChars(resolved.source)}, sha256:${fp}; presence only, not validated)`,
    });
  }

  if (target === "codex") {
    const codexPath = (
      options.resolveCodexFn ?? (() => resolveCodexExecutable(env, platform, homeDir))
    )();
    if (codexPath === null) {
      const searchHint =
        platform === "win32"
          ? "~/.local/bin or %APPDATA%\\npm"
          : "~/.local/bin, /opt/homebrew/bin, or /usr/local/bin";
      checks.push({
        name: "codex",
        status: "fail",
        detail: `'codex' executable not found on PATH or in ${searchHint}`,
        remediation: "Install OpenAI Codex CLI (`npm i -g @openai/codex`) or add it to PATH.",
      });
    } else {
      const getVer =
        options.getCodexVersionFn ??
        ((p: string) => defaultGetBinaryVersion(p, platform, env));
      const ver = getVer(codexPath);
      if (ver && isOlderSemver(ver, TESTED_MIN_CODEX_VERSION)) {
        checks.push({
          name: "codex",
          status: "warn",
          detail: `${codexPath} (${ver}; tested minimum is >= ${TESTED_MIN_CODEX_VERSION})`,
          remediation: "Upgrade OpenAI Codex CLI if inline -c isolation flags are unsupported.",
        });
      } else {
        checks.push({
          name: "codex",
          status: "ok",
          detail: ver ? `${codexPath} (${ver})` : codexPath,
        });
      }
    }

    const conflicts = findConflictingEnvVars(env, platform, UNSET_CODEX_CHILD_ENV_VARS);
    if (conflicts.length === 0) {
      checks.push({
        name: "environment",
        status: "ok",
        detail: "no conflicting OpenAI/Codex env vars set",
      });
    } else {
      checks.push({
        name: "environment",
        status: "warn",
        detail: `${conflicts.length} conflicting env var(s) will be cleared on launch: ${conflicts.join(", ")}`,
      });
    }

    const configConflicts = scanCodexConfigConflicts(homeDir, cwd, env, platform);
    const profileConflicts = scanCodexNamedProfileFiles(homeDir, env, platform);
    if (configConflicts.length > 0) {
      const hasManaged = configConflicts.some((c) => c.toLowerCase().includes("managed_config.toml"));
      const note = hasManaged
        ? "managed_config.toml policy may supersede inline -c flags"
        : "inline -c flags override model_provider";
      checks.push({
        name: "settings",
        status: "warn",
        detail: `override(s) in ${configConflicts.join("; ")} (${note})`,
      });
    } else if (profileConflicts.length > 0) {
      checks.push({
        name: "settings",
        status: "ok",
        detail: `no active provider/base-URL overrides found (${profileConflicts.length} named profile file(s) only apply when --profile is passed)`,
      });
    } else {
      checks.push({
        name: "settings",
        status: "ok",
        detail: "no provider/base-URL overrides found in scanned config.toml files",
      });
    }
  } else {
    const claudePath = (
      options.resolveClaudeFn ?? (() => resolveClaudeExecutable(env, platform, homeDir))
    )();
    if (claudePath === null) {
      checks.push({
        name: "claude",
        status: "fail",
        detail: "'claude' executable not found on PATH or in ~/.local/bin or ~/.claude/local",
        remediation: "Install Claude Code or add its directory to PATH.",
      });
    } else {
      const getVer =
        options.getClaudeVersionFn ??
        ((p: string) => defaultGetBinaryVersion(p, platform, env));
      const ver = getVer(claudePath);
      if (ver && isOlderSemver(ver, TESTED_MIN_CLAUDE_VERSION)) {
        checks.push({
          name: "claude",
          status: "warn",
          detail: `${claudePath} (${ver}; tested minimum is >= ${TESTED_MIN_CLAUDE_VERSION})`,
          remediation: "Upgrade Claude Code if host-managed isolation env vars are ignored.",
        });
      } else {
        checks.push({
          name: "claude",
          status: "ok",
          detail: ver ? `${claudePath} (${ver})` : claudePath,
        });
      }
    }

    const conflicts = findConflictingEnvVars(env, platform, UNSET_CHILD_ENV_VARS);
    if (conflicts.length === 0) {
      checks.push({
        name: "environment",
        status: "ok",
        detail: "no conflicting auth/provider env vars set",
      });
    } else {
      checks.push({
        name: "environment",
        status: "warn",
        detail: `${conflicts.length} conflicting env var(s) will be cleared on launch: ${conflicts.join(", ")}`,
      });
    }

    const settingsConflicts = scanClaudeSettingsConflicts(homeDir, cwd, env, platform);
    if (settingsConflicts.length === 0) {
      checks.push({
        name: "settings",
        status: "ok",
        detail: "no auth/base-URL overrides found in scanned settings.json files",
      });
    } else {
      checks.push({
        name: "settings",
        status: "warn",
        detail: `potential override(s) in ${settingsConflicts.join("; ")}`,
        remediation:
          "Review these settings files; host-managed isolation suppresses most, but repo settings should be trusted.",
      });
    }
  }

  const urlCheck = validateBaseUrl(options.baseUrl, env, platform);
  if (!urlCheck.ok) {
    checks.push({
      name: "provider",
      status: "fail",
      detail: stripControlChars(urlCheck.message),
      remediation: "Fix COMMAND_CODE_BASE_URL (or set CCMD_ALLOW_INSECURE_HTTP=1 for non-HTTPS).",
    });
  } else if (options.offline) {
    checks.push({
      name: "provider",
      status: insecureHttp ? "warn" : "skipped",
      detail: insecureHttp
        ? `skipped (--offline); warning: non-HTTPS URL ${safeBaseUrl}`
        : "skipped (--offline)",
    });
  } else {
    const url = buildModelsUrl(urlCheck.url);
    const safeUrl = stripControlChars(redactUrlCredentials(url));
    const fetchFn = options.fetchFn ?? globalThis.fetch;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (resolved !== null) {
      headers.Authorization = `Bearer ${resolved.token}`;
    }
    let response: Response | null = null;
    try {
      response = await fetchFn(url, {
        method: "GET",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      checks.push({
        name: "provider",
        status: "fail",
        detail: `${safeUrl} unreachable: ${stripControlChars((err as Error).message)}`,
        remediation: "Check network access or COMMAND_CODE_BASE_URL.",
      });
    }

    if (response !== null) {
      if (!response.ok) {
        checks.push({
          name: "provider",
          status: "fail",
          detail: `${safeUrl} returned HTTP ${response.status} ${stripControlChars(response.statusText)}`.trim(),
          remediation: "Check COMMAND_CODE_BASE_URL and your token.",
        });
      } else {
        let payload: unknown;
        let jsonOk = false;
        try {
          payload = await readJsonBounded(response);
          jsonOk = true;
        } catch (err) {
          checks.push({
            name: "provider",
            status: "fail",
            detail: `${safeUrl} returned invalid JSON: ${stripControlChars((err as Error).message)}`,
            remediation:
              "Check COMMAND_CODE_BASE_URL — the endpoint did not return JSON.",
          });
        }
        if (jsonOk) {
          if (
            typeof payload === "object" &&
            payload !== null &&
            Array.isArray((payload as { data?: unknown }).data)
          ) {
            const list = (payload as { data: ProviderModel[] }).data;
            let countLabel = "";
            if (target === "codex") {
              const respCount = filterModels(list, "codex").length;
              countLabel = `${respCount} /responses-compatible model(s)`;
            } else {
              const msgCount = filterModels(list, "claude").length;
              const hasResp = list.some(
                (m) =>
                  typeof m === "object" &&
                  m !== null &&
                  Array.isArray(m.supported_endpoints) &&
                  m.supported_endpoints.includes("/responses"),
              );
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
              detail: insecureHttp
                ? `${safeUrl} reachable (${countLabel}; warning: non-HTTPS URL)`
                : `${safeUrl} reachable (${countLabel})`,
            });
          } else {
            checks.push({
              name: "provider",
              status: "warn",
              detail: `${safeUrl} reachable (unexpected JSON shape)`,
            });
          }
        }
      }
    }
  }

  const ok = !checks.some((c) => c.status === "fail");
  const report: DoctorReport = {
    ok,
    target,
    version: options.version,
    baseUrl: safeBaseUrl,
    checks,
  };

  if (options.json) {
    stdout(JSON.stringify(report, null, 2) + "\n");
    return ok ? 0 : 1;
  }

  stdout(`${program} doctor (${target}, ${options.version})\n`);
  stdout(`base url: ${safeBaseUrl}\n`);
  for (const check of checks) {
    const tag = check.status.toUpperCase().padEnd(7);
    stdout(`[${tag}] ${check.name}: ${check.detail}\n`);
    if (check.remediation) {
      stdout(`          fix: ${check.remediation}\n`);
    }
  }
  return ok ? 0 : 1;
}
