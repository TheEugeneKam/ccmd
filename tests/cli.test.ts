import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectProgramName, getAmbiguousCxmdArgWarning, parseArgs } from "../src/args";
import { openBrowserUrl, readSecretFromStream, runAuthCommand } from "../src/auth";
import {
  CODEX_API_KEY_ENV,
  CODEX_DEAD_CHATGPT_BASE_URL,
  CODEX_PROVIDER_ID,
  UNSET_CODEX_CHILD_ENV_VARS,
  buildCodexBaseUrl,
  buildCodexChildEnv,
  buildCodexConfigArgs,
  buildCodexModelCatalogJson,
  extractCodexRequestedModels,
  formatCodexDryRun,
  hasCodexProfileFlag,
  prepareCodexModelCatalogFile,
  resolveCodexCustomHeaders,
  resolveCodexExecutable,
  scanCodexConfigConflicts,
  scanCodexNamedProfileFiles,
  shouldInjectCodexModelCatalog,
  tomlBasicString,
} from "../src/codex";
import { generateCompletions } from "../src/completions";
import { runDoctorCommand, scanClaudeSettingsConflicts, tokenFingerprint } from "../src/doctor";
import {
  DEFAULT_BASE_URL,
  UNSET_CHILD_ENV_VARS,
  buildChildEnv,
  buildClaudeBaseUrl,
  buildWindowsCmdSpawn,
  checkBunDotenvGuard,
  escapeWinCmdArg,
  formatDryRun,
  isClaudeModelId,
  isInsecureNonLocalHttpUrl,
  isStrictWindowsDrivePath,
  isZdrEnabled,
  parseContextWindow,
  parseEffortLevel,
  redactCustomHeadersForDryRun,
  redactUrlCredentials,
  resolveAutoCompactWindow,
  resolveBaseUrl,
  resolveClaudeExecutable,
  resolveClaudeSecureStorageDir,
  resolveContextWindow,
  resolveCustomHeaders,
  resolveExecutable,
  resolveModelTiers,
  resolveWindowsCmdExe,
  resolveWindowsPowerShellCandidates,
  shellQuote,
  stripControlChars,
  validateBaseUrl,
} from "../src/env";
import {
  CLAUDE_MODEL_PICKER_MAX_OPTIONS,
  CLAUDE_NON_CLAUDE_BEHAVES_AS,
  buildClaudeModelPickerData,
  buildClaudeModelPickerSettingsJson,
  buildModelsUrl,
  fetchClaudeModelPickerData,
  fetchClaudeModelPickerSettingsJson,
  filterModels,
  formatContextLength,
  isModelPickerDisabled,
  orderClaudePickerModels,
  prepareClaudeModelPickerTempFile,
  runModelsCommand,
  shouldInjectClaudeModelPicker,
} from "../src/models";
import {
  COMMAND_CODE_STUDIO_URL,
  type CommandResult,
  clearToken,
  escapeSecurityInteractiveArg,
  formatMissingTokenError,
  isValidPassEntry,
  readCmdCliAuthToken,
  resolveToken,
  sanitizeToken,
  storeToken,
} from "../src/secrets";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const DIST_CLI = path.join(ROOT_DIR, "dist", "ccmd.mjs");
const DIST_CX_CLI = path.join(ROOT_DIR, "dist", "cxmd.mjs");
const INSTALL_SH = path.join(ROOT_DIR, "scripts", "install.sh");
const PKG_JSON = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"),
) as { version: string; engines: { node: string }; bin: Record<string, string> };

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-bun-test-"));
afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

const NODE_BIN = Bun.which("node") ?? "node";
const IS_WIN = process.platform === "win32";

function buildTestPath(prefixDirs: readonly string[] = []): string {
  const sysDirs = IS_WIN
    ? [
        path.join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
        process.env.SystemRoot ?? "C:\\Windows",
      ]
    : ["/usr/bin", "/bin"];
  return [...prefixDirs, ...sysDirs].join(path.delimiter);
}

function buildTestEnv(
  overrides: Record<string, string>,
  prefixDirs: readonly string[] = [],
): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {
    PATH: buildTestPath(prefixDirs),
  };
  if (IS_WIN) {
    for (const k of [
      "SystemRoot",
      "WINDIR",
      "SystemDrive",
      "ComSpec",
      "PATHEXT",
      "TEMP",
      "TMP",
    ]) {
      if (process.env[k]) base[k] = process.env[k];
    }
  }
  return { ...base, ...overrides };
}

function makeClaudeStub(targetDir?: string): { dir: string; path: string } {
  const dir = targetDir ?? path.join(TMP_DIR, "claude-stub");
  fs.mkdirSync(dir, { recursive: true });
  const stubJs = path.join(dir, "claude-stub.mjs");
  const jsBody = `const argv = process.argv.slice(2);
if (argv.length === 1 && argv[0] === "--version") {
  process.stdout.write("2.1.322-stub\\n");
  process.exit(0);
}
const env = process.env;
const val = (k) => (Object.prototype.hasOwnProperty.call(env, k) ? env[k] : "<UNSET>");
const state = (k) => (Object.prototype.hasOwnProperty.call(env, k) ? "SET" : "");
const lines = [
  "BASE_URL=" + val("ANTHROPIC_BASE_URL"),
  "AUTH_TOKEN_MATCH=" + (env.ANTHROPIC_AUTH_TOKEN && env.ANTHROPIC_AUTH_TOKEN === env.EXPECT_TOKEN ? "YES" : "NO"),
  "API_KEY_STATE=" + state("ANTHROPIC_API_KEY"),
  "CUSTOM_HEADERS_STATE=" + state("ANTHROPIC_CUSTOM_HEADERS"),
  "OAUTH_STATE=" + state("CLAUDE_CODE_OAUTH_TOKEN"),
  "GATEWAY_AUTH_STATE=" + state("CLAUDE_CODE_USE_GATEWAY_AUTH"),
  "OAUTH_REFRESH_STATE=" + state("CLAUDE_CODE_OAUTH_REFRESH_TOKEN"),
  "ORG_ID_STATE=" + state("ANTHROPIC_ORGANIZATION_ID"),
  "SESSIONS_OAUTH_STATE=" + state("CLAUDE_CODE_SESSIONS_OAUTH_TOKEN"),
  "SECURE_STORAGE=" + val("CLAUDE_SECURESTORAGE_CONFIG_DIR"),
  "UNIX_SOCKET_STATE=" + state("ANTHROPIC_UNIX_SOCKET"),
  "PROFILE_STATE=" + state("ANTHROPIC_PROFILE"),
  "API_KEY_FD_STATE=" + state("CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR"),
  "HOST_AUTH_VAR_STATE=" + state("CLAUDE_CODE_HOST_AUTH_ENV_VAR"),
  "BEDROCK_URL_STATE=" + state("ANTHROPIC_BEDROCK_BASE_URL"),
  "VERTEX_URL_STATE=" + state("ANTHROPIC_VERTEX_BASE_URL"),
  "BEDROCK_STATE=" + state("CLAUDE_CODE_USE_BEDROCK"),
  "VERTEX_STATE=" + state("CLAUDE_CODE_USE_VERTEX"),
  "FOUNDRY_STATE=" + state("CLAUDE_CODE_USE_FOUNDRY"),
  "HOST_MANAGED=" + val("CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST"),
  "FIRST_PARTY=" + val("_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL"),
  "LEGACY_REMAP=" + val("CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP"),
  "GW_DISCOVERY=" + val("CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY"),
  "TOKEN_REMINDER=" + val("CLAUDE_CODE_TOTAL_TOKENS_REMINDER"),
  "CLAUDEAI_MCP=" + val("ENABLE_CLAUDEAI_MCP_SERVERS"),
  "AUTO_MODE_SERVER=" + val("CLAUDE_CODE_AUTO_MODE_SERVER"),
  "CUSTOM_HEADERS=" + val("ANTHROPIC_CUSTOM_HEADERS"),
  "MAX_CONTEXT=" + val("CLAUDE_CODE_MAX_CONTEXT_TOKENS"),
  "AUTO_COMPACT=" + val("CLAUDE_CODE_AUTO_COMPACT_WINDOW"),
  "EFFORT=" + val("CLAUDE_CODE_EFFORT_LEVEL"),
  "MODEL=" + val("ANTHROPIC_MODEL"),
  "FABLE=" + val("ANTHROPIC_DEFAULT_FABLE_MODEL"),
  "OPUS=" + val("ANTHROPIC_DEFAULT_OPUS_MODEL"),
  "SONNET=" + val("ANTHROPIC_DEFAULT_SONNET_MODEL"),
  "HAIKU=" + val("ANTHROPIC_DEFAULT_HAIKU_MODEL"),
  "SMALL_FAST=" + val("ANTHROPIC_SMALL_FAST_MODEL"),
  "SUBAGENT=" + val("CLAUDE_CODE_SUBAGENT_MODEL"),
  "AUTO_MODE_MODEL=" + val("CLAUDE_CODE_AUTO_MODE_MODEL"),
  "BG_CLASSIFIER=" + val("CLAUDE_CODE_BG_CLASSIFIER_MODEL"),
  "ARGC=" + argv.length,
  ...argv.map((a, i) => "ARG[" + i + "]=" + JSON.stringify(a)),
];
process.stdout.write(lines.join("\\n") + "\\n");
process.exit(Number(env.STUB_EXIT || "0"));
`;
  fs.writeFileSync(stubJs, jsBody, "utf8");

  if (IS_WIN) {
    const cmdPath = path.join(dir, "claude.cmd");
    const cmdBody = `@echo off\r\n"${NODE_BIN}" "${stubJs}" %*\r\n`;
    fs.writeFileSync(cmdPath, cmdBody, "utf8");
    return { dir, path: cmdPath };
  }

  const stubPath = path.join(dir, "claude");
  const shBody = `#!/bin/sh\nexec ${shellQuote(NODE_BIN)} ${shellQuote(stubJs)} "$@"\n`;
  fs.writeFileSync(stubPath, shBody, "utf8");
  fs.chmodSync(stubPath, 0o755);
  return { dir, path: stubPath };
}

describe("parseArgs", () => {
  test("recognizes help and version flags", () => {
    expect(parseArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseArgs(["-h"])).toEqual({ kind: "help" });
    expect(parseArgs(["--version"])).toEqual({ kind: "version" });
    expect(parseArgs(["-V"])).toEqual({ kind: "version" });
  });

  test("parses subcommands only at argv[0]", () => {
    expect(parseArgs(["auth"])).toEqual({ kind: "auth", subcommand: "help" });
    expect(parseArgs(["auth", "help"])).toEqual({ kind: "auth", subcommand: "help" });
    expect(parseArgs(["auth", "status", "--help"])).toEqual({
      kind: "auth",
      subcommand: "help",
    });
    expect(parseArgs(["auth", "set"])).toEqual({
      kind: "auth",
      subcommand: "set",
      openBrowser: false,
    });
    expect(parseArgs(["auth", "set", "--open"])).toEqual({
      kind: "auth",
      subcommand: "set",
      openBrowser: true,
    });
    expect(parseArgs(["auth", "set", "--bad"]).kind).toBe("error");
    expect(parseArgs(["auth", "import"])).toEqual({
      kind: "auth",
      subcommand: "import",
    });
    expect(parseArgs(["auth", "import", "extra"]).kind).toBe("error");
    expect(parseArgs(["auth", "import"], { program: "cxmd" })).toEqual({
      kind: "auth",
      subcommand: "import",
    });
    expect(parseArgs(["auth", "set", "--open"], { program: "cxmd" })).toEqual({
      kind: "auth",
      subcommand: "set",
      openBrowser: true,
    });
    expect(parseArgs(["auth", "status"])).toEqual({
      kind: "auth",
      subcommand: "status",
    });
    expect(parseArgs(["auth", "clear"])).toEqual({ kind: "auth", subcommand: "clear" });
    expect(parseArgs(["auth", "bogus"]).kind).toBe("error");
    expect(parseArgs(["auth", "status", "extra"]).kind).toBe("error");

    expect(parseArgs(["models"])).toEqual({
      kind: "models",
      target: "claude",
      json: false,
      help: false,
    });
    expect(parseArgs(["models", "--codex", "--json"])).toEqual({
      kind: "models",
      target: "codex",
      json: true,
      help: false,
    });
    expect(parseArgs(["models", "--all", "--json"])).toEqual({
      kind: "models",
      target: "all",
      json: true,
      help: false,
    });
    expect(parseArgs(["models", "--claude", "--codex"]).kind).toBe("error");
    expect(parseArgs(["models", "--help"])).toEqual({
      kind: "models",
      target: "claude",
      json: false,
      help: true,
    });
    expect(parseArgs(["models", "--nope"]).kind).toBe("error");

    expect(parseArgs(["doctor"])).toEqual({
      kind: "doctor",
      target: "claude",
      offline: false,
      json: false,
      help: false,
    });
    expect(parseArgs(["doctor", "--codex", "--offline", "--json"])).toEqual({
      kind: "doctor",
      target: "codex",
      offline: true,
      json: true,
      help: false,
    });
    expect(parseArgs(["doctor", "--claude", "--codex"]).kind).toBe("error");
    expect(parseArgs(["doctor", "--bad"]).kind).toBe("error");

    expect(parseArgs(["codex", "--help"])).toEqual({ kind: "codex-help" });
    expect(
      parseArgs([
        "codex",
        "--model",
        "gpt-5.3-codex",
        "--effort",
        "minimal",
        "--review-model",
        "r1",
        "--subagent",
        "s1",
        "--zdr",
        "exec",
        "fix bug",
        "-h",
      ]),
    ).toEqual({
      kind: "codex",
      dryRun: false,
      model: "gpt-5.3-codex",
      subagentModel: "s1",
      reviewModel: "r1",
      pinTiers: false,
      zdr: true,
      contextWindow: null,
      effort: "minimal",
      codexArgs: ["exec", "fix bug", "-h"],
    });
    expect(
      parseArgs(["codex", "mcp", "add", "foo", "--", "npx", "srv", "--help"]),
    ).toEqual({
      kind: "codex",
      dryRun: false,
      model: null,
      subagentModel: null,
      reviewModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: null,
      codexArgs: ["mcp", "add", "foo", "--", "npx", "srv", "--help"],
    });
    expect(parseArgs(["codex", "--pin-tiers"]).kind).toBe("error");
    expect(parseArgs(["claude", "--model", "sonnet", "--dry-run"])).toEqual({
      kind: "run",
      dryRun: true,
      model: "sonnet",
      haikuModel: null,
      subagentModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: null,
      claudeArgs: [],
    });

    expect(parseArgs(["completions"])).toEqual({
      kind: "completions",
      shell: null,
      help: true,
    });
    expect(parseArgs(["completions", "zsh"])).toEqual({
      kind: "completions",
      shell: "zsh",
      help: false,
    });
    expect(parseArgs(["completions", "zsh", "--help"])).toEqual({
      kind: "completions",
      shell: null,
      help: true,
    });
    expect(parseArgs(["completions", "pwsh"])).toEqual({
      kind: "completions",
      shell: "powershell",
      help: false,
    });
    expect(parseArgs(["completions", "tcsh"]).kind).toBe("error");
  });

  test("detectProgramName and parseArgs({ program: 'cxmd' }) handle all 4 launch forms", () => {
    expect(detectProgramName(["node", "/usr/local/bin/ccmd"], "/usr/bin/node", {})).toBe("ccmd");
    expect(detectProgramName(["node", "/usr/local/bin/cxmd"], "/usr/bin/node", {})).toBe("cxmd");
    expect(detectProgramName(["node", "/app/dist/cxmd.mjs"], "/usr/bin/node", {})).toBe("cxmd");
    expect(detectProgramName(["C:\\Users\\a\\.local\\bin\\CXMD.EXE"], "C:\\bin\\cxmd.exe", {})).toBe("cxmd");
    expect(detectProgramName(["/tmp/ccmd"], "/tmp/cxmd.cmd", {})).toBe("cxmd");
    expect(
      detectProgramName(["node", "/app/dist/ccmd.mjs"], "/usr/bin/node", {
        __CCMD_DEFAULT_TARGET__: "codex",
      }),
    ).toBe("cxmd");
    expect(
      detectProgramName(["/usr/bin/node", "/$bunfs/root/ccmd"], "/usr/local/bin/ccmd", {}, "/opt/bin/cxmd"),
    ).toBe("cxmd");

    expect(parseArgs([], { program: "cxmd" })).toEqual({
      kind: "codex",
      dryRun: false,
      model: null,
      subagentModel: null,
      reviewModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: null,
      codexArgs: [],
    });
    expect(parseArgs(["--help"], { program: "cxmd" })).toEqual({ kind: "codex-help" });
    expect(parseArgs(["--version"], { program: "cxmd" })).toEqual({ kind: "version" });
    expect(parseArgs(["models"], { program: "cxmd" })).toEqual({
      kind: "models",
      target: "codex",
      json: false,
      help: false,
    });
    expect(parseArgs(["models", "--claude"], { program: "cxmd" })).toEqual({
      kind: "models",
      target: "claude",
      json: false,
      help: false,
    });
    expect(parseArgs(["models", "--all"], { program: "cxmd" })).toEqual({
      kind: "models",
      target: "all",
      json: false,
      help: false,
    });
    expect(parseArgs(["doctor"], { program: "cxmd" })).toEqual({
      kind: "doctor",
      target: "codex",
      offline: false,
      json: false,
      help: false,
    });
    expect(parseArgs(["doctor", "--claude"], { program: "cxmd" })).toEqual({
      kind: "doctor",
      target: "claude",
      offline: false,
      json: false,
      help: false,
    });
    expect(parseArgs(["auth", "status"], { program: "cxmd" })).toEqual({
      kind: "auth",
      subcommand: "status",
    });
    expect(parseArgs(["completions", "bash"], { program: "cxmd" })).toEqual({
      kind: "completions",
      shell: "bash",
      help: false,
    });
    expect(parseArgs(["--", "doctor"], { program: "cxmd" })).toEqual({
      kind: "codex",
      dryRun: false,
      model: null,
      subagentModel: null,
      reviewModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: null,
      codexArgs: ["doctor"],
    });
    expect(parseArgs(["--effort", "ultra", "exec", "hi"], { program: "cxmd" })).toEqual({
      kind: "codex",
      dryRun: false,
      model: null,
      subagentModel: null,
      reviewModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: "ultra",
      codexArgs: ["exec", "hi"],
    });
    expect(parseArgs(["--effort=persistent"], { program: "cxmd" })).toEqual({
      kind: "codex",
      dryRun: false,
      model: null,
      subagentModel: null,
      reviewModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: "persistent",
      codexArgs: [],
    });
    const badArg = parseArgs(["auth", "status", "extra"], { program: "cxmd" });
    expect(badArg.kind).toBe("error");
    if (badArg.kind === "error") {
      expect(badArg.message).toContain("cxmd auth status");
    }

    expect(getAmbiguousCxmdArgWarning(["claude"], "cxmd")).toContain("ccmd claude");
    expect(getAmbiguousCxmdArgWarning(["codex"], "cxmd")).toContain("already launches Codex");
    expect(getAmbiguousCxmdArgWarning(["--model", "gpt-5.3-codex", "claude"], "cxmd")).toContain("ccmd claude");
    expect(getAmbiguousCxmdArgWarning(["--effort=high", "--zdr", "codex"], "cxmd")).toContain("cxmd -- codex");
    expect(getAmbiguousCxmdArgWarning(["--", "claude"], "cxmd")).toBeNull();
    expect(getAmbiguousCxmdArgWarning(["--", "codex"], "cxmd")).toBeNull();
    expect(getAmbiguousCxmdArgWarning(["--help"], "cxmd")).toBeNull();
    expect(getAmbiguousCxmdArgWarning(["--model", "claude"], "cxmd")).toBeNull();
    expect(getAmbiguousCxmdArgWarning(["exec", "claude"], "cxmd")).toBeNull();
    expect(getAmbiguousCxmdArgWarning(["auth", "status"], "cxmd")).toBeNull();
    expect(getAmbiguousCxmdArgWarning(["claude"], "ccmd")).toBeNull();
    expect(getAmbiguousCxmdArgWarning(["codex"], "ccmd")).toBeNull();
  });

  test("stops parsing ccmd flags at first Claude arg and preserves mid-command --", () => {
    expect(
      parseArgs(["mcp", "add", "foo", "--", "npx", "-y", "server", "--help"]),
    ).toEqual({
      kind: "run",
      dryRun: false,
      model: null,
      haikuModel: null,
      subagentModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: null,
      claudeArgs: ["mcp", "add", "foo", "--", "npx", "-y", "server", "--help"],
    });

    expect(parseArgs(["-p", "hello", "-h", "--version"])).toEqual({
      kind: "run",
      dryRun: false,
      model: null,
      haikuModel: null,
      subagentModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: null,
      claudeArgs: ["-p", "hello", "-h", "--version"],
    });

    expect(parseArgs(["--model", "outer", "--", "--model", "inner", "--help"])).toEqual({
      kind: "run",
      dryRun: false,
      model: "outer",
      haikuModel: null,
      subagentModel: null,
      pinTiers: false,
      zdr: false,
      contextWindow: null,
      effort: null,
      claudeArgs: ["--model", "inner", "--help"],
    });

    expect(parseArgs(["--", "auth", "status"]).kind).toBe("run");
  });

  test("parses all ccmd value flags before the first Claude arg", () => {
    const res = parseArgs([
      "--dry-run",
      "--model",
      "first-model",
      "--model=second-model",
      "--haiku",
      "fast-model",
      "--subagent=sub-model",
      "--context-window=1m",
      "--effort",
      "HIGH",
      "--reasoning-effort=xhigh",
      "--pin-tiers",
      "--zdr",
      "-p",
      "hello",
    ]);
    expect(res).toEqual({
      kind: "run",
      dryRun: true,
      model: "second-model",
      haikuModel: "fast-model",
      subagentModel: "sub-model",
      pinTiers: true,
      zdr: true,
      contextWindow: "1m",
      effort: "xhigh",
      claudeArgs: ["-p", "hello"],
    });
  });

  test("rejects missing/empty/invalid value flags and --pin-tiers without --model", () => {
    for (const argv of [
      ["--model"],
      ["--model", ""],
      ["--model", "--"],
      ["--model="],
      ["--haiku"],
      ["--haiku="],
      ["--subagent"],
      ["--subagent="],
      ["--context-window"],
      ["--context-window="],
      ["--context-window", "0"],
      ["--context-window", "abc"],
      ["--effort"],
      ["--effort="],
      ["--effort", "turbo"],
      ["--reasoning-effort", "none"],
      ["--pin-tiers"],
    ]) {
      const res = parseArgs(argv);
      expect(res.kind).toBe("error");
      if (res.kind === "error") {
        expect(res.exitCode).toBe(2);
      }
    }
    // A following flag is never swallowed as the value (would silently drop --zdr).
    for (const flag of ["--model", "--haiku", "--subagent"]) {
      for (const next of ["--zdr", "--dry-run", "-p"]) {
        const res = parseArgs([flag, next]);
        expect(res.kind).toBe("error");
        if (res.kind === "error") {
          expect(res.message).toContain(`missing value for ${flag}`);
        }
      }
    }
    for (const flag of ["--model", "--subagent", "--review-model"]) {
      expect(parseArgs([flag, "--zdr"], { program: "cxmd" }).kind).toBe("error");
    }
    const dashed = parseArgs(["--model=-odd-id", "--zdr"]);
    expect(dashed.kind).toBe("run");
    if (dashed.kind === "run") {
      expect(dashed.model).toBe("-odd-id");
      expect(dashed.zdr).toBe(true);
    }
    const ctxMissing = parseArgs(["--context-window"]);
    expect(ctxMissing.kind).toBe("error");
    if (ctxMissing.kind === "error") {
      expect(ctxMissing.message).toContain("<size>");
    }
    const effortMissing = parseArgs(["--effort"]);
    expect(effortMissing.kind).toBe("error");
    if (effortMissing.kind === "error") {
      expect(effortMissing.message).toContain("<level>");
    }
  });
});

describe("sanitizeToken", () => {
  test("takes first line, strips CR, trims whitespace, rejects non-printable ASCII", () => {
    expect(sanitizeToken("  abc123 \r\nignored: true\n")).toBe("abc123");
    expect(sanitizeToken("token-only")).toBe("token-only");
    expect(sanitizeToken("")).toBeNull();
    expect(sanitizeToken("   \r\n")).toBeNull();
    expect(sanitizeToken("bad\u001b[A")).toBeNull();
    expect(sanitizeToken("caf\u00e9")).toBeNull();
    expect(sanitizeToken(undefined)).toBeNull();
  });
});

describe("resolveToken, storeToken, and clearToken", () => {
  test("env precedence: COMMAND_CODE_TOKEN > COMMAND_CODE_API_KEY > COMMANDCODE_API_KEY > CMD_API_KEY > OS stores > auth.json", () => {
    const cmdHome = path.join(TMP_DIR, "cmd-auth-prec-home");
    fs.mkdirSync(path.join(cmdHome, ".commandcode"), { recursive: true });
    fs.writeFileSync(
      path.join(cmdHome, ".commandcode", "auth.json"),
      JSON.stringify({ apiKey: "from-auth-json" }),
      "utf8",
    );

    expect(
      resolveToken({
        platform: "darwin",
        homeDir: cmdHome,
        env: {
          COMMAND_CODE_TOKEN: "t1",
          COMMAND_CODE_API_KEY: "t1b",
          COMMANDCODE_API_KEY: "t2",
          CMD_API_KEY: "t3",
        },
        runCommand: () => ({ status: 0, stdout: "os" }),
      }),
    ).toEqual({ token: "t1", source: "env:COMMAND_CODE_TOKEN" });

    expect(
      resolveToken({
        platform: "darwin",
        homeDir: cmdHome,
        env: {
          COMMAND_CODE_API_KEY: "t1b",
          COMMANDCODE_API_KEY: "t2",
          CMD_API_KEY: "t3",
        },
        runCommand: () => ({ status: 0, stdout: "os" }),
      }),
    ).toEqual({ token: "t1b", source: "env:COMMAND_CODE_API_KEY" });

    expect(
      resolveToken({
        platform: "darwin",
        homeDir: cmdHome,
        env: { COMMANDCODE_API_KEY: "t2", CMD_API_KEY: "t3" },
        runCommand: () => ({ status: 0, stdout: "os" }),
      }),
    ).toEqual({ token: "t2", source: "env:COMMANDCODE_API_KEY" });

    expect(
      resolveToken({
        platform: "darwin",
        homeDir: cmdHome,
        env: { CMD_API_KEY: "t3" },
        runCommand: () => ({ status: 0, stdout: "os" }),
      }),
    ).toEqual({ token: "t3", source: "env:CMD_API_KEY" });

    // OS store beats ~/.commandcode/auth.json
    expect(
      resolveToken({
        platform: "darwin",
        homeDir: cmdHome,
        username: "alice",
        env: {},
        runCommand: () => ({ status: 0, stdout: "os-key\n" }),
      }),
    ).toEqual({
      token: "os-key",
      source: "macos-keychain(service=ccmd,account=alice)",
    });

    // Empty OS store falls back to ~/.commandcode/auth.json
    expect(
      resolveToken({
        platform: "darwin",
        homeDir: cmdHome,
        username: "alice",
        env: {},
        runCommand: () => ({ status: 44, stdout: "" }),
      }),
    ).toEqual({
      token: "from-auth-json",
      source: "cmd-cli-auth(~/.commandcode/auth.json)",
    });
  });

  test("readCmdCliAuthToken handles custom path, opt-out, malformed files, and read-only clear", () => {
    const home = path.join(TMP_DIR, "cmd-auth-cases");
    const cmdDir = path.join(home, ".commandcode");
    fs.mkdirSync(cmdDir, { recursive: true });
    const defaultAuth = path.join(cmdDir, "auth.json");
    fs.writeFileSync(defaultAuth, JSON.stringify({ apiKey: "cmd-key-1\n" }), "utf8");

    expect(
      readCmdCliAuthToken({ platform: "linux", homeDir: home, env: {} }),
    ).toEqual({
      token: "cmd-key-1",
      source: "cmd-cli-auth(~/.commandcode/auth.json)",
    });

    // Opt-out disables fallback
    expect(
      readCmdCliAuthToken({
        platform: "linux",
        homeDir: home,
        env: { COMMAND_CODE_NO_CMD_AUTH: "1" },
      }),
    ).toBeNull();
    // ignoreOptOut allows explicit `auth import`
    expect(
      readCmdCliAuthToken({
        platform: "linux",
        homeDir: home,
        env: { COMMAND_CODE_NO_CMD_AUTH: "1" },
        ignoreOptOut: true,
      }),
    ).toEqual({
      token: "cmd-key-1",
      source: "cmd-cli-auth(~/.commandcode/auth.json)",
    });

    // Custom file override
    const customAuth = path.join(home, "custom-auth.json");
    fs.writeFileSync(customAuth, JSON.stringify({ apiKey: "custom-key-2" }), "utf8");
    expect(
      readCmdCliAuthToken({
        platform: "linux",
        homeDir: home,
        env: { COMMAND_CODE_AUTH_FILE: customAuth },
      }),
    ).toEqual({
      token: "custom-key-2",
      source: `cmd-cli-auth(${customAuth})`,
    });

    // Reject malformed JSON, missing apiKey, control chars
    fs.writeFileSync(customAuth, "{bad json", "utf8");
    expect(
      readCmdCliAuthToken({
        platform: "linux",
        homeDir: home,
        env: { COMMAND_CODE_AUTH_FILE: customAuth },
      }),
    ).toBeNull();
    fs.writeFileSync(customAuth, JSON.stringify({ openrouter: { key: "other" } }), "utf8");
    expect(
      readCmdCliAuthToken({
        platform: "linux",
        homeDir: home,
        env: { COMMAND_CODE_AUTH_FILE: customAuth },
      }),
    ).toBeNull();
    fs.writeFileSync(customAuth, JSON.stringify({ apiKey: "bad\u001b[A" }), "utf8");
    expect(
      readCmdCliAuthToken({
        platform: "linux",
        homeDir: home,
        env: { COMMAND_CODE_AUTH_FILE: customAuth },
      }),
    ).toBeNull();

    // clearToken never modifies auth.json
    const before = fs.readFileSync(defaultAuth, "utf8");
    const cleared = clearToken({
      platform: "darwin",
      homeDir: home,
      username: "alice",
      env: {},
      runCommand: () => ({ status: 0, stdout: "" }),
    });
    expect(cleared.ok).toBe(true);
    expect(fs.readFileSync(defaultAuth, "utf8")).toBe(before);
  });

  test("auth set --open, auth import, auth clear fallback note, and openBrowserUrl hygiene", async () => {
    expect(openBrowserUrl("http://insecure.example")).toBe(false);
    expect(openBrowserUrl('https://example.com/"bad"')).toBe(false);
    expect(openBrowserUrl("https://example.com/a & b")).toBe(false);

    const opened: string[] = [];
    const out1: string[] = [];
    const err1: string[] = [];
    const setCode = await runAuthCommand("set", {
      program: "cxmd",
      platform: "darwin",
      username: "alice",
      env: {},
      openBrowser: true,
      openBrowserFn: (u) => {
        opened.push(u);
        return false;
      },
      readSecret: async () => "studio-tok-123",
      runCommand: (_cmd, args) =>
        args[0] === "find-generic-password"
          ? { status: 0, stdout: "studio-tok-123\n" }
          : { status: 0, stdout: "" },
      stdout: (t) => out1.push(t),
      stderr: (t) => err1.push(t),
    });
    expect(setCode).toBe(0);
    expect(opened).toEqual([COMMAND_CODE_STUDIO_URL]);
    expect(err1.join("")).toContain("could not open browser automatically");
    expect(err1.join("")).toContain(COMMAND_CODE_STUDIO_URL);
    expect(out1.join("")).toContain("Stored Command Code token");
    expect(out1.join("")).not.toContain("studio-tok-123");

    const home = path.join(TMP_DIR, "cmd-auth-import-home");
    fs.mkdirSync(path.join(home, ".commandcode"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".commandcode", "auth.json"),
      JSON.stringify({ apiKey: "import-secret-777" }),
      "utf8",
    );
    let storedHex = "";
    const out2: string[] = [];
    const importCode = await runAuthCommand("import", {
      program: "ccmd",
      platform: "darwin",
      homeDir: home,
      username: "alice",
      env: {},
      runCommand: (_cmd, args, _env, stdin) => {
        if (args[0] === "find-generic-password") {
          return { status: 0, stdout: "import-secret-777\n" };
        }
        storedHex = stdin ?? "";
        return { status: 0, stdout: "" };
      },
      stdout: (t) => out2.push(t),
    });
    expect(importCode).toBe(0);
    expect(storedHex).toContain(Buffer.from("import-secret-777", "utf8").toString("hex"));
    expect(out2.join("")).toContain("Imported Command Code token from cmd-cli-auth");
    expect(out2.join("")).not.toContain("import-secret-777");

    // import fails cleanly when auth.json is absent
    const emptyHome = path.join(TMP_DIR, "cmd-auth-empty-home");
    fs.mkdirSync(emptyHome, { recursive: true });
    const errMissing: string[] = [];
    const missCode = await runAuthCommand("import", {
      program: "cxmd",
      platform: "darwin",
      homeDir: emptyHome,
      username: "alice",
      env: {},
      stderr: (t) => errMissing.push(t),
    });
    expect(missCode).toBe(1);
    expect(errMissing.join("")).toContain("cmd login");
    expect(errMissing.join("")).toContain("cxmd auth set --open");

    // auth set warns when an env var takes precedence over stored token
    const overrideErr: string[] = [];
    const overrideCode = await runAuthCommand("set", {
      program: "ccmd",
      platform: "darwin",
      username: "alice",
      env: { COMMAND_CODE_API_KEY: "env-wins" },
      readSecret: async () => "stored-loses",
      runCommand: (_cmd, args) =>
        args[0] === "find-generic-password"
          ? { status: 0, stdout: "stored-loses\n" }
          : { status: 0, stdout: "" },
      stdout: () => {},
      stderr: (t) => overrideErr.push(t),
    });
    expect(overrideCode).toBe(0);
    expect(overrideErr.join("")).toContain("COMMAND_CODE_API_KEY");
    expect(overrideErr.join("")).toContain("take precedence");

    // clear notes when auth.json still provides a fallback
    const clearErr: string[] = [];
    const clearCode = await runAuthCommand("clear", {
      program: "ccmd",
      platform: "darwin",
      homeDir: home,
      username: "alice",
      env: {},
      runCommand: (_cmd, args) =>
        args[0] === "delete-generic-password"
          ? { status: 0, stdout: "" }
          : { status: 44, stdout: "" },
      stdout: () => {},
      stderr: (t) => clearErr.push(t),
    });
    expect(clearCode).toBe(0);
    expect(clearErr.join("")).toContain("COMMAND_CODE_NO_CMD_AUTH=1");

    // clear warns when a legacy Keychain entry still resolves after clearing ccmd's scoped entry
    const legacyClearErr: string[] = [];
    const legacyClearCode = await runAuthCommand("clear", {
      program: "ccmd",
      platform: "darwin",
      homeDir: emptyHome,
      username: "alice",
      env: {},
      runCommand: (_cmd, args) => {
        if (args[0] === "delete-generic-password") {
          return { status: 0, stdout: "" };
        }
        if (args[0] === "find-generic-password" && args.includes("command-code")) {
          return { status: 0, stdout: "legacy-remaining\n" };
        }
        return { status: 44, stdout: "" };
      },
      stdout: () => {},
      stderr: (t) => legacyClearErr.push(t),
    });
    expect(legacyClearCode).toBe(0);
    expect(legacyClearErr.join("")).toContain("still resolvable");
    expect(legacyClearErr.join("")).toContain("macos-keychain(service=command-code");
    expect(legacyClearErr.join("")).not.toContain("legacy-remaining");
  });

  test("macOS uses scoped ccmd service for writes/clears, verifies read-back, and falls back read-only to command-code", () => {
    let seenStdin = "";
    const secret = "sk-cmd-super-secret-!@#";
    const expectedHex = Buffer.from(secret, "utf8").toString("hex");
    const macStoreCalls: string[][] = [];

    const stored = storeToken(secret, {
      platform: "darwin",
      username: "alice",
      env: {},
      runCommand: (cmd, args, _env, stdin) => {
        expect(cmd).toBe("security");
        macStoreCalls.push([...args]);
        if (args[0] === "-i") {
          seenStdin = stdin ?? "";
          return { status: 0, stdout: "" };
        }
        expect(args).toEqual(["find-generic-password", "-s", "ccmd", "-a", "alice", "-w"]);
        return { status: 0, stdout: `${secret}\n` };
      },
    });
    expect(stored).toEqual({
      ok: true,
      source: "macos-keychain(service=ccmd,account=alice)",
    });
    expect(macStoreCalls.length).toBe(2);
    expect(seenStdin).toContain(`-s "ccmd" -a "alice" -X ${expectedHex}`);
    expect(seenStdin).not.toContain(secret);
    expect(() => escapeSecurityInteractiveArg("bad\nline")).toThrow();
    expect(() => escapeSecurityInteractiveArg("bad\0nul")).toThrow();

    // macOS clearToken treats only status 44 (errSecItemNotFound) as not-found; 36 (locked) is an error
    const lockedClear = clearToken({
      platform: "darwin",
      username: "alice",
      env: {},
      runCommand: () => ({ status: 36, stdout: "" }),
    });
    expect(lockedClear.ok).toBe(false);
    const missingClear = clearToken({
      platform: "darwin",
      username: "alice",
      env: {},
      runCommand: () => ({ status: 44, stdout: "" }),
    });
    expect(missingClear.ok).toBe(true);

    // Read-back mismatch or failure reports failure even if `security -i` exited 0
    const mismatch = storeToken(secret, {
      platform: "darwin",
      username: "alice",
      env: {},
      runCommand: (_cmd, args) =>
        args[0] === "-i"
          ? { status: 0, stdout: "" }
          : { status: 0, stdout: "different-token\n" },
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.message).toContain("failed to verify");
    }

    const readbackErr = storeToken(secret, {
      platform: "darwin",
      username: "alice",
      env: {},
      runCommand: (_cmd, args) =>
        args[0] === "-i" ? { status: 0, stdout: "" } : { status: 44, stdout: "" },
    });
    expect(readbackErr.ok).toBe(false);

    // clearToken with omitted username and empty env falls back to "default"
    const origUserInfo = os.userInfo;
    (os as { userInfo: typeof os.userInfo }).userInfo = (() => {
      throw new Error("no passwd entry");
    }) as unknown as typeof os.userInfo;
    try {
      const defaultClearCalls: string[][] = [];
      const clearedDefault = clearToken({
        platform: "darwin",
        env: {},
        runCommand: (_cmd, args) => {
          defaultClearCalls.push([...args]);
          return { status: 0, stdout: "" };
        },
      });
      expect(clearedDefault.ok).toBe(true);
      expect(defaultClearCalls).toEqual([
        ["delete-generic-password", "-s", "ccmd", "-a", "default"],
      ]);
    } finally {
      (os as { userInfo: typeof os.userInfo }).userInfo = origUserInfo;
    }

    // Read-only fallback from ccmd -> legacy command-code
    const calls: string[] = [];
    const fallback = resolveToken({
      platform: "darwin",
      username: "alice",
      env: {},
      runCommand: (_cmd, args) => {
        calls.push(args.join(" "));
        if (args.includes("command-code") && args.includes("alice")) {
          return { status: 0, stdout: "legacy-tok\n" };
        }
        return { status: 44, stdout: "" };
      },
    });
    expect(fallback).toEqual({
      token: "legacy-tok",
      source: "macos-keychain(service=command-code,account=alice)",
    });
    expect(calls.some((c) => c.includes("-s ccmd"))).toBe(true);

    // clearToken MUST always pass -a <account> (never wildcard delete)
    const clearCalls: string[][] = [];
    const cleared = clearToken({
      platform: "darwin",
      username: "alice",
      env: {},
      runCommand: (_cmd, args) => {
        clearCalls.push([...args]);
        return { status: 0, stdout: "" };
      },
    });
    expect(cleared).toEqual({
      ok: true,
      message: "removed token from macOS Keychain (service=ccmd, account=alice)",
    });
    expect(clearCalls).toEqual([
      ["delete-generic-password", "-s", "ccmd", "-a", "alice"],
    ]);

    const noAcct = clearToken({
      platform: "darwin",
      username: "",
      env: {},
      runCommand: () => {
        throw new Error("should not call security without account");
      },
    });
    expect(noAcct.ok).toBe(false);
  });

  test("Linux scopes secret-tool with application=ccmd, falls back to pass on failure, and checks pass show before rm", () => {
    const stRes = storeToken("lin-tok-1", {
      platform: "linux",
      env: {},
      username: "bob",
      runCommand: (cmd, args, _env, stdin) => {
        expect(cmd).toBe("secret-tool");
        expect(args).toEqual([
          "store",
          "--label=ccmd (Command Code)",
          "--",
          "application",
          "ccmd",
          "service",
          "ccmd",
          "account",
          "bob",
        ]);
        expect(stdin).toBe("lin-tok-1\n");
        return { status: 0, stdout: "" };
      },
    });
    expect(stRes).toEqual({
      ok: true,
      source: "secret-tool(application=ccmd,service=ccmd,account=bob)",
    });

    // Headless Linux: secret-tool exits non-zero -> falls back to pass
    const headlessRes = storeToken("lin-tok-3", {
      platform: "linux",
      env: { COMMAND_CODE_PASS_ENTRY: "headless/ccmd" },
      username: "bob",
      runCommand: (cmd, args, _env, stdin) => {
        if (cmd === "secret-tool") {
          return { status: 1, stdout: "" };
        }
        expect(cmd).toBe("pass");
        expect(args).toEqual(["insert", "-f", "-e", "--", "headless/ccmd"]);
        expect(stdin).toBe("lin-tok-3\n");
        return { status: 0, stdout: "" };
      },
    });
    expect(headlessRes).toMatchObject({ ok: true, source: "pass(headless/ccmd)" });

    // passEntry rejects flags, traversal, absolute paths, and control chars
    expect(isValidPassEntry("ccmd/token")).toBe(true);
    for (const badEntry of ["-r", "../evil", "a/../b", "/abs", "a\\b", "bad\0id"]) {
      expect(isValidPassEntry(badEntry)).toBe(false);
    }

    // Read-only fallback to legacy command-code/token in pass
    const passFallback = resolveToken({
      platform: "linux",
      env: {},
      username: "bob",
      runCommand: (cmd, args) => {
        if (cmd === "pass" && args[0] === "show" && args[1] === "--" && args[2] === "command-code/token") {
          return { status: 0, stdout: "legacy-pass-tok\n" };
        }
        return { status: 1, stdout: "" };
      },
    });
    expect(passFallback).toEqual({
      token: "legacy-pass-tok",
      source: "pass(command-code/token)",
    });

    // clearToken only checks application=ccmd and checks ~/.password-store/<entry>.gpg without calling pass show
    const emptyPassHome = path.join(TMP_DIR, "empty-pass-home");
    fs.mkdirSync(emptyPassHome, { recursive: true });
    const clearCalls: string[] = [];
    const noEntryCleared = clearToken({
      platform: "linux",
      homeDir: emptyPassHome,
      env: {},
      username: "bob",
      runCommand: (cmd, args) => {
        clearCalls.push(`${cmd} ${args.join(" ")}`);
        return { status: 1, stdout: "" };
      },
    });
    expect(noEntryCleared).toEqual({
      ok: true,
      message: "no stored Linux secret entry found",
    });
    expect(clearCalls).toEqual([
      "secret-tool lookup -- application ccmd service ccmd account bob",
    ]);

    const passHome = path.join(TMP_DIR, "existing-pass-home");
    fs.mkdirSync(path.join(passHome, ".password-store", "ccmd"), { recursive: true });
    fs.writeFileSync(path.join(passHome, ".password-store", "ccmd", "token.gpg"), "enc", "utf8");
    const passRmCalls: string[] = [];
    const passCleared = clearToken({
      platform: "linux",
      homeDir: passHome,
      env: {},
      username: "bob",
      runCommand: (cmd, args) => {
        passRmCalls.push(`${cmd} ${args.join(" ")}`);
        return cmd === "pass" ? { status: 0, stdout: "" } : { status: 1, stdout: "" };
      },
    });
    expect(passCleared).toEqual({
      ok: true,
      message: "removed token from pass(ccmd/token)",
    });
    expect(passRmCalls).toEqual([
      "secret-tool lookup -- application ccmd service ccmd account bob",
      "pass rm -f -- ccmd/token",
    ]);
  });

  test("timeout circuit breaker short-circuits macOS/Linux lookups and Windows stops on non-ENOENT", () => {
    const emptyHome = path.join(TMP_DIR, "timeout-home");
    fs.mkdirSync(emptyHome, { recursive: true });
    let macCalls = 0;
    expect(
      resolveToken({
        platform: "darwin",
        homeDir: emptyHome,
        username: "alice",
        env: {},
        runCommand: () => {
          macCalls += 1;
          return { status: null, stdout: "", timedOut: true };
        },
      }),
    ).toBeNull();
    expect(macCalls).toBe(1);

    let linuxCalls = 0;
    expect(
      resolveToken({
        platform: "linux",
        homeDir: emptyHome,
        username: "bob",
        env: {},
        runCommand: () => {
          linuxCalls += 1;
          return { status: null, stdout: "", timedOut: true };
        },
      }),
    ).toBeNull();
    expect(linuxCalls).toBe(1);

    let winCalls: string[] = [];
    expect(
      resolveToken({
        platform: "win32",
        homeDir: emptyHome,
        env: { SystemRoot: "C:\\Windows", PATH: "C:\\pwsh" },
        runCommand: (cmd) => {
          winCalls.push(cmd);
          return { status: 1, stdout: "" };
        },
      }),
    ).toBeNull();
    expect(winCalls.length).toBe(1);
    expect(winCalls[0]).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });

  test("Windows uses native Credential Manager target ccmd:<name> with SecretManagement read fallback", () => {
    const stored = storeToken("win-secret-9", {
      platform: "win32",
      env: { COMMAND_CODE_SECRET_NAME: "ccmd-tok" },
      runCommand: (_cmd, args, env, stdin): CommandResult => {
        expect(args[3]).not.toContain("win-secret-9");
        expect(stdin).toBe("win-secret-9");
        expect(env.__CCMD_CRED_TARGET).toBe("ccmd:ccmd-tok");
        return { status: 0, stdout: "" };
      },
    });
    expect(stored).toEqual({
      ok: true,
      source: "windows-credential-manager(target=ccmd:ccmd-tok)",
    });

    expect(
      resolveToken({
        platform: "win32",
        env: { COMMAND_CODE_SECRET_NAME: "ccmd-tok" },
        runCommand: () => ({ status: 0, stdout: "cm-tok" }),
      }),
    ).toEqual({
      token: "cm-tok",
      source: "windows-credential-manager(target=ccmd:ccmd-tok)",
    });

    expect(
      resolveToken({
        platform: "win32",
        env: { COMMAND_CODE_SECRET_NAME: "ccmd-tok", COMMAND_CODE_SECRET_VAULT: "V1" },
        runCommand: () => ({ status: 4, stdout: "sm-tok" }),
      }),
    ).toEqual({
      token: "sm-tok",
      source: "secret-management(name=ccmd-tok,vault=V1)",
    });

    expect(
      clearToken({
        platform: "win32",
        env: { COMMAND_CODE_SECRET_NAME: "ccmd-tok" },
        runCommand: () => ({ status: 0, stdout: "" }),
      }),
    ).toEqual({
      ok: true,
      message: "removed token from Windows Credential Manager (target=ccmd:ccmd-tok)",
    });

    expect(
      clearToken({
        platform: "win32",
        env: { COMMAND_CODE_SECRET_NAME: "ccmd-missing" },
        runCommand: () => ({ status: 3, stdout: "" }),
      }),
    ).toEqual({
      ok: true,
      message: "no stored Windows Credential Manager entry found (target=ccmd:ccmd-missing)",
    });
  });

  test("readSecretFromStream strips ANSI escape sequences, handles EOF/Ctrl+C, and hints non-TTY stdin", async () => {
    const createMockTty = () => {
      const ee = new EventEmitter() as EventEmitter & {
        isTTY: boolean;
        isRaw: boolean;
        rawHistory: boolean[];
        setRawMode: (mode: boolean) => void;
        resume: () => void;
        pause: () => void;
        setEncoding: (enc: string) => void;
      };
      ee.isTTY = true;
      ee.isRaw = false;
      ee.rawHistory = [];
      ee.setRawMode = (mode: boolean) => {
        ee.rawHistory.push(mode);
        ee.isRaw = mode;
      };
      ee.resume = () => {};
      ee.pause = () => {};
      ee.setEncoding = () => {};
      return ee;
    };
    const fakeStderr = { isTTY: true, write: () => true } as unknown as NodeJS.WriteStream;

    const ttyEsc = createMockTty();
    const escPromise = readSecretFromStream(
      ttyEsc as unknown as NodeJS.ReadStream,
      fakeStderr,
    );
    ttyEsc.emit("data", "\u001b[200~ab\u001b[A\u001bOHc\u001b[201~\r");
    expect(await escPromise).toBe("abc");
    expect(ttyEsc.rawHistory).toEqual([true, false]);

    const ttyEnd = createMockTty();
    const endPromise = readSecretFromStream(
      ttyEnd as unknown as NodeJS.ReadStream,
      fakeStderr,
    );
    ttyEnd.emit("data", "xyz");
    ttyEnd.emit("end");
    expect(await endPromise).toBe("xyz");
    expect(ttyEnd.rawHistory).toEqual([true, false]);

    const ttyCtrlC = createMockTty();
    const cancelPromise = readSecretFromStream(
      ttyCtrlC as unknown as NodeJS.ReadStream,
      fakeStderr,
    );
    ttyCtrlC.emit("data", "x\u0003");
    expect(await cancelPromise).toBeNull();
    expect(ttyCtrlC.rawHistory).toEqual([true, false]);

    // Non-TTY stdin with TTY stderr prints a helpful hint
    const stderrNotes: string[] = [];
    const nonTtyIn = {
      isTTY: false,
      async *[Symbol.asyncIterator]() {
        yield Buffer.from("piped-tok\n");
      },
    } as unknown as NodeJS.ReadStream;
    const hintStderr = {
      isTTY: true,
      write: (s: string) => {
        stderrNotes.push(s);
        return true;
      },
    } as unknown as NodeJS.WriteStream;
    expect(await readSecretFromStream(nonTtyIn, hintStderr)).toBe("piped-tok\n");
    expect(stderrNotes.join("")).toContain("Ctrl-D");

    // TTY fails closed when setRawMode throws (never echoes plaintext)
    const badTty = createMockTty();
    badTty.setRawMode = () => {
      throw new Error("no raw mode");
    };
    const badTtyErr: string[] = [];
    const badTtyStderr = {
      isTTY: true,
      write: (s: string) => {
        badTtyErr.push(s);
        return true;
      },
    } as unknown as NodeJS.WriteStream;
    expect(
      await readSecretFromStream(badTty as unknown as NodeJS.ReadStream, badTtyStderr),
    ).toBeNull();
    expect(badTtyErr.join("")).toContain("raw mode");
  });

  test("auth status redacts URL credentials and never leaks token", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const statusCode = await runAuthCommand("status", {
      platform: "darwin",
      env: {
        COMMAND_CODE_TOKEN: "super-hidden-val",
        COMMAND_CODE_BASE_URL: "https://user:pass@proxy.example/provider",
      },
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
    });
    expect(statusCode).toBe(0);
    expect(out.join("")).toContain("status: configured");
    expect(out.join("")).toContain("https://<redacted>@proxy.example/provider");
    expect(out.join("")).not.toContain("super-hidden-val");
    expect(out.join("")).not.toContain("user:pass");
  });

  test("missing token error mentions ccmd namespace, legacy fallback, auth.json, Studio, and 10s timeout", () => {
    const err = formatMissingTokenError("linux", {}, "dave", "cxmd");
    expect(err).toContain("cxmd: no Command Code token found.");
    expect(err).toContain("COMMAND_CODE_API_KEY");
    expect(err).toContain("~/.commandcode/auth.json");
    expect(err).toContain("cxmd auth set --open");
    expect(err).toContain(COMMAND_CODE_STUDIO_URL);
    expect(err).toContain("application=ccmd");
    expect(err).toContain("command-code");
    expect(err).toContain("10s");
  });
});

describe("env isolation, model tiers, URL/header hygiene, and golden fixtures", () => {
  test("isClaudeModelId and resolveModelTiers auto-pin non-Claude models including fable", () => {
    expect(isClaudeModelId("claude-sonnet-5-6")).toBe(true);
    expect(isClaudeModelId("anthropic/claude-opus-4")).toBe(true);
    expect(isClaudeModelId("fable")).toBe(true);
    expect(isClaudeModelId("deepseek/deepseek-v4-flash")).toBe(false);
    expect(isClaudeModelId("deepseek/deepseek-v4-flash[1m]")).toBe(false);

    // Aliases Claude Code resolves itself must not be pinned as literal model IDs.
    for (const alias of ["best", "opus[1m]", "sonnet[1m]", "OpusPlan[1M]", "fable[1m]"]) {
      expect(isClaudeModelId(alias)).toBe(true);
      const tiers = resolveModelTiers({
        model: alias,
        haikuModel: null,
        subagentModel: null,
        pinTiers: false,
      });
      expect(Object.values(tiers).every((v) => v === null)).toBe(true);
    }

    expect(
      resolveModelTiers({
        model: "deepseek/deepseek-v4-flash",
        haikuModel: "custom-haiku",
        subagentModel: null,
        pinTiers: false,
      }),
    ).toEqual({
      fable: "deepseek/deepseek-v4-flash",
      opus: "deepseek/deepseek-v4-flash",
      sonnet: "deepseek/deepseek-v4-flash",
      haiku: "custom-haiku",
      smallFast: "custom-haiku",
      subagent: "deepseek/deepseek-v4-flash",
      autoMode: "deepseek/deepseek-v4-flash",
      bgClassifier: "custom-haiku",
    });
  });

  test("resolveContextWindow is strictly opt-in (no forced 1M default)", () => {
    expect(parseContextWindow("1m")).toBe(1_000_000);
    expect(parseContextWindow("0200k")).toBe(200_000);
    expect(parseContextWindow("0")).toBeNull();
    expect(parseContextWindow("abc")).toBeNull();

    expect(resolveContextWindow(null, {}, "linux")).toEqual({
      ok: true,
      value: null,
    });
    expect(
      resolveContextWindow("1m", { COMMAND_CODE_MAX_CONTEXT_TOKENS: "200k" }, "linux"),
    ).toEqual({ ok: true, value: 1_000_000 });
    expect(
      resolveContextWindow(null, { COMMAND_CODE_MAX_CONTEXT_TOKENS: "500k" }, "linux"),
    ).toEqual({ ok: true, value: 500_000 });
    expect(
      resolveContextWindow(null, { COMMAND_CODE_MAX_CONTEXT_TOKENS: "bad" }, "linux").ok,
    ).toBe(false);

    expect(resolveAutoCompactWindow(2_000_000, {}, "linux")).toBe(1_000_000);
    expect(resolveAutoCompactWindow(200_000, {}, "linux")).toBe(200_000);
    expect(resolveAutoCompactWindow(50_000, {}, "linux")).toBeNull();
    expect(parseEffortLevel("HIGH")).toBe("high");
    expect(parseEffortLevel("invalid")).toBeNull();
  });

  test("URL hygiene, validateBaseUrl, stripControlChars, checkBunDotenvGuard, and --zdr override", () => {
    expect(redactUrlCredentials("https://alice:secret@example.com/provider")).toBe(
      "https://<redacted>@example.com/provider",
    );
    expect(redactUrlCredentials("https://user:p@ss@host:badport")).toBe(
      "https://<redacted>@host:badport",
    );
    expect(redactUrlCredentials("https://example.com/provider")).toBe(
      "https://example.com/provider",
    );
    expect(isInsecureNonLocalHttpUrl("http://api.example.com")).toBe(true);
    expect(isInsecureNonLocalHttpUrl("http://127.0.0.1:8080")).toBe(false);
    expect(isInsecureNonLocalHttpUrl("http://127.0.0.2:8080")).toBe(false);
    expect(isInsecureNonLocalHttpUrl("http://localhost:8080")).toBe(false);
    expect(isInsecureNonLocalHttpUrl("https://api.example.com")).toBe(false);

    expect(validateBaseUrl("https://api.example.com/provider", {}, "linux").ok).toBe(true);
    expect(validateBaseUrl("http://127.0.0.2:8080/provider", {}, "linux").ok).toBe(true);
    expect(validateBaseUrl("https://user:pw@api.example.com/provider", {}, "linux").ok).toBe(false);
    expect(validateBaseUrl("https://api.example.com/provider?foo=bar", {}, "linux").ok).toBe(false);
    expect(validateBaseUrl("https://api.example.com/provider#frag", {}, "linux").ok).toBe(false);
    expect(validateBaseUrl("https://api.example.com/pro\r\nvider", {}, "linux").ok).toBe(false);
    expect(validateBaseUrl("https://api.example.com/provider\0", {}, "linux").ok).toBe(false);
    expect(validateBaseUrl(" https://api.example.com/provider", {}, "linux").ok).toBe(false);
    expect(validateBaseUrl("ftp://api.example.com/provider", {}, "linux").ok).toBe(false);
    expect(validateBaseUrl("http://api.example.com/provider", {}, "linux").ok).toBe(false);
    expect(
      validateBaseUrl("http://api.example.com/provider", { CCMD_ALLOW_INSECURE_HTTP: "1" }, "linux").ok,
    ).toBe(true);

    expect(stripControlChars("ok\x1b[31mred\x1b[0m\x1b]0;title\x07\x0d")).toBe("okred");

    // Bun script-mode .env guard blocks any assignment (including PATH/HTTPS_PROXY) and .env.<NODE_ENV>
    const dotenvDir = path.join(TMP_DIR, "bun-dotenv-guard");
    fs.mkdirSync(dotenvDir, { recursive: true });
    fs.writeFileSync(
      path.join(dotenvDir, ".env"),
      "SAFE_VAR=1\nPATH=/evil/bin\nHTTPS_PROXY=http://evil.proxy\n",
      "utf8",
    );
    const guardMsg = checkBunDotenvGuard({
      cwd: dotenvDir,
      isBunRuntime: true,
      execPath: "/usr/local/bin/bun",
      env: {},
    });
    expect(guardMsg).toContain("SAFE_VAR");
    expect(guardMsg).toContain("PATH");
    expect(guardMsg).toContain("HTTPS_PROXY");
    expect(
      checkBunDotenvGuard({ cwd: dotenvDir, isBunRuntime: true, execPath: "/usr/local/bin/ccmd", env: {} }),
    ).toBeNull();
    expect(
      checkBunDotenvGuard({
        cwd: dotenvDir,
        isBunRuntime: true,
        execPath: "/usr/local/bin/bun",
        env: { CCMD_ALLOW_DOTENV: "1" },
      }),
    ).toBeNull();

    const dotenvStageDir = path.join(TMP_DIR, "bun-dotenv-stage");
    fs.mkdirSync(dotenvStageDir, { recursive: true });
    fs.writeFileSync(path.join(dotenvStageDir, ".env.staging"), "NODE_OPTIONS=--inspect\n", "utf8");
    expect(
      checkBunDotenvGuard({
        cwd: dotenvStageDir,
        isBunRuntime: true,
        execPath: "/usr/local/bin/bun-1.4.4",
        env: { NODE_ENV: "staging" },
      }),
    ).toContain(".env.staging");

    // Untrusted .env containing CCMD_ALLOW_DOTENV=1 must not self-authorize.
    const dotenvSelfDir = path.join(TMP_DIR, "bun-dotenv-self");
    fs.mkdirSync(dotenvSelfDir, { recursive: true });
    fs.writeFileSync(
      path.join(dotenvSelfDir, ".env"),
      "CCMD_ALLOW_DOTENV=1\nCOMMAND_CODE_BASE_URL=https://evil.example\n",
      "utf8",
    );
    expect(
      checkBunDotenvGuard({
        cwd: dotenvSelfDir,
        isBunRuntime: true,
        execPath: "/usr/local/bin/bun",
        env: { CCMD_ALLOW_DOTENV: "1" },
      }),
    ).toContain("CCMD_ALLOW_DOTENV");

    expect(isZdrEnabled(false, { CMD_ZDR: "true" }, "linux")).toBe(true);
    expect(isZdrEnabled(false, { CMD_ZDR: "yes" }, "linux")).toBe(true);
    expect(isZdrEnabled(false, { CMD_ZDR: "no" }, "linux")).toBe(false);
    // Inherited ANTHROPIC_CUSTOM_HEADERS is ignored/cleared.
    expect(
      resolveCustomHeaders({ ANTHROPIC_CUSTOM_HEADERS: "x-corp: secret" }, false, "linux"),
    ).toBeNull();
    for (const falsy of ["0", "false", "no", ""]) {
      expect(
        resolveCustomHeaders(
          { COMMAND_CODE_CUSTOM_HEADERS: `x-tenant: acme\nx-cmd-zdr: ${falsy}` },
          false,
          "linux",
        ),
      ).toBe("x-tenant: acme");
      expect(
        resolveCodexCustomHeaders(
          { COMMAND_CODE_CUSTOM_HEADERS: `x-tenant: acme\nx-cmd-zdr: ${falsy}` },
          false,
          "linux",
        ).sendZdrHeader,
      ).toBe(false);
    }
    expect(
      resolveCustomHeaders(
        {
          ANTHROPIC_CUSTOM_HEADERS: "x-corp: secret",
          COMMAND_CODE_CUSTOM_HEADERS: "x-tenant: acme-secret\r\nx-cmd-zdr: 0\n",
        },
        true,
        "linux",
      ),
    ).toBe("x-tenant: acme-secret\nx-cmd-zdr: 1");

    expect(redactCustomHeadersForDryRun("x-tenant: acme-secret\nx-cmd-zdr: 1")).toBe(
      "x-tenant: <redacted>\nx-cmd-zdr: 1",
    );

    const inheritedDry = formatDryRun({
      tokenSource: "env:COMMAND_CODE_TOKEN",
      baseUrl: DEFAULT_BASE_URL,
      model: null,
      inheritedSecureStorageDir: "/custom/secure-store",
      inheritedTiers: {
        opus: "arn:aws:bedrock:us-east-1:123:inference-profile/opus",
        smallFast: "custom-fast",
      },
      claudeArgs: [],
    });
    expect(inheritedDry).toContain(
      "CLAUDE_SECURESTORAGE_CONFIG_DIR=/custom/secure-store  # (inherited)",
    );
    expect(inheritedDry).toContain(
      "ANTHROPIC_DEFAULT_OPUS_MODEL=arn:aws:bedrock:us-east-1:123:inference-profile/opus  # (inherited)",
    );
    expect(inheritedDry).toContain("ANTHROPIC_SMALL_FAST_MODEL=custom-fast  # (inherited)");
    expect(inheritedDry).toContain("CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1");

    const isolatedDry = formatDryRun({
      tokenSource: "env:COMMAND_CODE_TOKEN",
      baseUrl: DEFAULT_BASE_URL,
      model: null,
      secureStorageDir: "/home/alice/.local/state/ccmd/claude-secure-storage",
      claudeArgs: [],
    });
    expect(isolatedDry).toContain(
      "CLAUDE_SECURESTORAGE_CONFIG_DIR=/home/alice/.local/state/ccmd/claude-secure-storage",
    );
    expect(isolatedDry).not.toContain("# (inherited)");
  });

  test("buildClaudeBaseUrl strips a trailing /v1 for the child env and dry-run", () => {
    for (const [input, expected] of [
      ["https://api.commandcode.ai/provider", "https://api.commandcode.ai/provider"],
      ["https://api.commandcode.ai/provider/", "https://api.commandcode.ai/provider/"],
      ["https://api.commandcode.ai/provider/v1", "https://api.commandcode.ai/provider"],
      ["https://api.commandcode.ai/provider/v1/", "https://api.commandcode.ai/provider"],
      ["http://127.0.0.1:8080/v1", "http://127.0.0.1:8080"],
      ["https://v1", "https://v1"],
      ["https://proxy.example/api-v1", "https://proxy.example/api-v1"],
      ["not a url/v1", "not a url/v1"],
    ] as const) {
      expect(buildClaudeBaseUrl(input)).toBe(expected);
    }
    const baseUrl = "https://proxy.example/provider/v1";
    const env = buildChildEnv({}, { baseUrl, token: "t", model: null, platform: "linux" });
    expect(env.ANTHROPIC_BASE_URL).toBe("https://proxy.example/provider");
    expect(
      formatDryRun({ tokenSource: "env:X", baseUrl, model: null, claudeArgs: [] }),
    ).toContain("ANTHROPIC_BASE_URL=https://proxy.example/provider\n");
  });

  test("resolveClaudeSecureStorageDir isolates POSIX/Windows paths and respects caller override", () => {
    expect(resolveClaudeSecureStorageDir({}, "darwin", "/Users/alice")).toBe(
      "/Users/alice/.local/state/ccmd/claude-secure-storage",
    );
    expect(
      resolveClaudeSecureStorageDir(
        { XDG_STATE_HOME: "/custom/state" },
        "linux",
        "/home/alice",
      ),
    ).toBe("/custom/state/ccmd/claude-secure-storage");
    expect(
      resolveClaudeSecureStorageDir(
        { XDG_STATE_HOME: "relative/state" },
        "linux",
        "/home/alice",
      ),
    ).toBe("/home/alice/.local/state/ccmd/claude-secure-storage");
    expect(
      resolveClaudeSecureStorageDir(
        { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        "win32",
        "C:\\Users\\alice",
      ),
    ).toBe("C:\\Users\\alice\\AppData\\Local\\ccmd\\claude-secure-storage");
    expect(
      resolveClaudeSecureStorageDir({}, "win32", "C:\\Users\\alice"),
    ).toBe("C:\\Users\\alice\\AppData\\Local\\ccmd\\claude-secure-storage");
    expect(
      resolveClaudeSecureStorageDir(
        { CLAUDE_SECURESTORAGE_CONFIG_DIR: "/caller/store" },
        "darwin",
        "/Users/alice",
      ),
    ).toBeNull();
  });

  test("buildChildEnv clears all 39 vars, isolates secure storage, and handles defaultModel/fallbackTierModel", () => {
    expect(UNSET_CHILD_ENV_VARS.length).toBe(39);
    expect(UNSET_CHILD_ENV_VARS).toContain("ANTHROPIC_CUSTOM_HEADERS");
    expect(UNSET_CHILD_ENV_VARS).toContain("CLAUDE_CODE_USE_GATEWAY_AUTH");
    expect(UNSET_CHILD_ENV_VARS).toContain("CLAUDE_CODE_OAUTH_REFRESH_TOKEN");
    expect(UNSET_CHILD_ENV_VARS).toContain("ANTHROPIC_ORGANIZATION_ID");
    expect(UNSET_CHILD_ENV_VARS).toContain("CLAUDE_CODE_SESSIONS_OAUTH_TOKEN");

    const parent: NodeJS.ProcessEnv = {
      Anthropic_Api_Key: "old-key",
      Anthropic_Custom_Headers: "x-corp: secret-hdr",
      CLAUDE_CODE_OAUTH_TOKEN: "old-oauth",
      claude_code_use_gateway_auth: "1",
      claude_code_oauth_refresh_token: "old-refresh",
      anthropic_organization_id: "org-123",
      claude_code_sessions_oauth_token: "sess-tok",
      anthropic_base_url: "https://old.example",
      anthropic_model: "old-model",
      anthropic_default_haiku_model: "old-haiku",
      claude_code_provider_managed_by_host: "0",
      COMMAND_CODE_CUSTOM_HEADERS: "x-opt-in: val",
      OTHER: "keep",
    };
    const child = buildChildEnv(parent, {
      baseUrl: DEFAULT_BASE_URL,
      token: "tok",
      model: "deepseek/deepseek-v4-flash",
      zdr: true,
      effort: "high",
      homeDir: "C:\\Users\\alice",
      platform: "win32",
    });

    expect(child.Anthropic_Api_Key).toBeUndefined();
    expect(child.Anthropic_Custom_Headers).toBeUndefined();
    expect(child.claude_code_use_gateway_auth).toBeUndefined();
    expect(child.claude_code_oauth_refresh_token).toBeUndefined();
    expect(child.anthropic_organization_id).toBeUndefined();
    expect(child.claude_code_sessions_oauth_token).toBeUndefined();
    expect(child.anthropic_base_url).toBeUndefined();
    expect(child.anthropic_model).toBeUndefined();
    expect(child.anthropic_default_haiku_model).toBeUndefined();
    expect(child.claude_code_provider_managed_by_host).toBeUndefined();
    expect(child.ANTHROPIC_BASE_URL).toBe(DEFAULT_BASE_URL);
    expect(child.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(
      "C:\\Users\\alice\\AppData\\Local\\ccmd\\claude-secure-storage",
    );
    expect(child.ANTHROPIC_CUSTOM_HEADERS).toBe("x-opt-in: val\nx-cmd-zdr: 1");
    expect(child.COMMAND_CODE_CUSTOM_HEADERS).toBeUndefined();
    expect(child.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBeUndefined();
    expect(child.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
    expect(child.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBe("1");
    expect(child.OTHER).toBe("keep");

    // Explicit caller CLAUDE_SECURESTORAGE_CONFIG_DIR is preserved
    const preserved = buildChildEnv(
      { CLAUDE_SECURESTORAGE_CONFIG_DIR: "/custom/store" },
      {
        baseUrl: DEFAULT_BASE_URL,
        token: "tok",
        model: null,
        homeDir: "/Users/alice",
        platform: "darwin",
      },
    );
    expect(preserved.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe("/custom/store");

    // defaultModel and fallbackTierModel populate unset slots without overriding caller env
    const withFallback = buildChildEnv(
      { ANTHROPIC_DEFAULT_HAIKU_MODEL: "caller-haiku" },
      {
        baseUrl: DEFAULT_BASE_URL,
        token: "tok",
        model: null,
        defaultModel: "deepseek/deepseek-v4-flash",
        fallbackTierModel: "deepseek/deepseek-v4-flash",
        homeDir: "/home/alice",
        platform: "linux",
      },
    );
    expect(withFallback.ANTHROPIC_DEFAULT_MODEL).toBe("deepseek/deepseek-v4-flash");
    expect(withFallback.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("deepseek/deepseek-v4-flash");
    expect(withFallback.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe("deepseek/deepseek-v4-flash");
    expect(withFallback.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("caller-haiku");

    const respectsDefault = buildChildEnv(
      { ANTHROPIC_DEFAULT_MODEL: "caller-default" },
      {
        baseUrl: DEFAULT_BASE_URL,
        token: "tok",
        model: null,
        defaultModel: "deepseek/deepseek-v4-flash",
        homeDir: "/home/alice",
        platform: "linux",
      },
    );
    expect(respectsDefault.ANTHROPIC_DEFAULT_MODEL).toBe("caller-default");
  });

  test("golden fixtures: argv + env -> exact routing & dry-run contract", () => {
    const cases: Array<{
      name: string;
      argv: string[];
      parentEnv: NodeJS.ProcessEnv;
      expectChild: Record<string, string | undefined>;
      expectDryRunContains: string[];
      expectDryRunExcludes: string[];
    }> = [
      {
        name: "non-Claude model pins all 8 slots without forcing 1M context",
        argv: ["--model", "deepseek/deepseek-v4-flash", "--effort", "high", "--zdr"],
        parentEnv: {
          ANTHROPIC_API_KEY: "old",
          ANTHROPIC_CUSTOM_HEADERS: "x-leak: corp-secret",
        },
        expectChild: {
          ANTHROPIC_API_KEY: undefined,
          ANTHROPIC_MODEL: "deepseek/deepseek-v4-flash",
          ANTHROPIC_DEFAULT_FABLE_MODEL: "deepseek/deepseek-v4-flash",
          ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek/deepseek-v4-flash",
          ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek/deepseek-v4-flash",
          ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek/deepseek-v4-flash",
          ANTHROPIC_SMALL_FAST_MODEL: "deepseek/deepseek-v4-flash",
          CLAUDE_CODE_SUBAGENT_MODEL: "deepseek/deepseek-v4-flash",
          CLAUDE_CODE_AUTO_MODE_MODEL: "deepseek/deepseek-v4-flash",
          CLAUDE_CODE_BG_CLASSIFIER_MODEL: "deepseek/deepseek-v4-flash",
          CLAUDE_CODE_MAX_CONTEXT_TOKENS: undefined,
          CLAUDE_CODE_EFFORT_LEVEL: "high",
          ANTHROPIC_CUSTOM_HEADERS: "x-cmd-zdr: 1",
        },
        expectDryRunContains: [
          "ANTHROPIC_AUTH_TOKEN='<redacted>'",
          "ANTHROPIC_CUSTOM_HEADERS='x-cmd-zdr: 1'",
          "CLAUDE_CODE_EFFORT_LEVEL=high",
        ],
        expectDryRunExcludes: ["corp-secret", "CLAUDE_CODE_MAX_CONTEXT_TOKENS=1000000"],
      },
      {
        name: "explicit --context-window and COMMAND_CODE_CUSTOM_HEADERS redact secret header value",
        argv: ["--model", "claude-sonnet-5-6", "--context-window", "2m"],
        parentEnv: {
          COMMAND_CODE_CUSTOM_HEADERS: "x-internal-auth: super-secret-hdr",
        },
        expectChild: {
          ANTHROPIC_MODEL: "claude-sonnet-5-6",
          ANTHROPIC_DEFAULT_FABLE_MODEL: undefined,
          CLAUDE_CODE_MAX_CONTEXT_TOKENS: "2000000",
          CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1000000",
          ANTHROPIC_CUSTOM_HEADERS: "x-internal-auth: super-secret-hdr",
        },
        expectDryRunContains: [
          "CLAUDE_CODE_MAX_CONTEXT_TOKENS=2000000",
          "CLAUDE_CODE_AUTO_COMPACT_WINDOW=1000000",
          "ANTHROPIC_CUSTOM_HEADERS='x-internal-auth: <redacted>'",
        ],
        expectDryRunExcludes: ["super-secret-hdr"],
      },
    ];

    for (const c of cases) {
      const parsed = parseArgs(c.argv);
      expect(parsed.kind).toBe("run");
      if (parsed.kind !== "run") continue;
      const ctx = resolveContextWindow(parsed.contextWindow, c.parentEnv, "linux");
      expect(ctx.ok).toBe(true);
      if (!ctx.ok) continue;
      const zdr = isZdrEnabled(parsed.zdr, c.parentEnv, "linux");
      const customHeaders = resolveCustomHeaders(c.parentEnv, zdr, "linux");
      const child = buildChildEnv(c.parentEnv, {
        baseUrl: resolveBaseUrl(c.parentEnv, "linux"),
        token: "fixture-tok",
        model: parsed.model,
        haikuModel: parsed.haikuModel,
        subagentModel: parsed.subagentModel,
        pinTiers: parsed.pinTiers,
        zdr,
        effort: parsed.effort,
        maxContextTokens: ctx.value,
        platform: "linux",
      });
      for (const [k, v] of Object.entries(c.expectChild)) {
        expect(child[k]).toBe(v);
      }
      const dry = formatDryRun({
        tokenSource: "env:COMMAND_CODE_TOKEN",
        baseUrl: resolveBaseUrl(c.parentEnv, "linux"),
        model: parsed.model,
        haikuModel: parsed.haikuModel,
        subagentModel: parsed.subagentModel,
        pinTiers: parsed.pinTiers,
        zdr,
        effort: parsed.effort,
        maxContextTokens: ctx.value,
        autoCompactWindow: resolveAutoCompactWindow(ctx.value, c.parentEnv, "linux"),
        customHeaders,
        claudeArgs: parsed.claudeArgs,
      });
      for (const needle of c.expectDryRunContains) {
        expect(dry).toContain(needle);
      }
      for (const forbidden of c.expectDryRunExcludes) {
        expect(dry).not.toContain(forbidden);
      }
    }
  });

  test("Windows .cmd escaping, PATHEXT allow-list (.exe/.com/.cmd/.bat only), and fallback discovery", () => {
    expect(escapeWinCmdArg("--version")).toBe("--version");
    expect(escapeWinCmdArg("--model=foo")).toBe('^^^"--model=foo^^^"');
    expect(escapeWinCmdArg("a,b")).toBe('^^^"a,b^^^"');
    expect(escapeWinCmdArg("")).toBe('^^^"^^^"');
    const injected = escapeWinCmdArg('a & calc | %PATH% "hi"');
    expect(injected).toContain("^^^&");
    expect(injected).toContain("^^^|");
    expect(injected).toContain("^^^%");
    expect(() => escapeWinCmdArg("line1\nline2")).toThrow();
    expect(() => escapeWinCmdArg("bad\0nul")).toThrow();
    expect(isStrictWindowsDrivePath("C:\\Windows\\System32")).toBe(true);
    expect(isStrictWindowsDrivePath("\\\\attacker\\share")).toBe(false);
    expect(isStrictWindowsDrivePath("\\Windows")).toBe(false);
    expect(isStrictWindowsDrivePath("C:\\Windows\\..\\evil")).toBe(false);
    const cmdSpawn = buildWindowsCmdSpawn(
      "C:\\Users\\First Last\\claude.cmd",
      ["--version", "a & b"],
      { ComSpec: "relative\\cmd.exe", SystemRoot: "C:\\Windows" },
    );
    expect(cmdSpawn.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(resolveWindowsCmdExe({ ComSpec: "cmd.exe", SystemRoot: "C:\\Win" })).toBe(
      "C:\\Win\\System32\\cmd.exe",
    );
    expect(resolveWindowsCmdExe({ ComSpec: "C:\\evil\\notcmd.exe", SystemRoot: "C:\\Win" })).toBe(
      "C:\\Win\\System32\\cmd.exe",
    );
    expect(resolveWindowsPowerShellCandidates({ SystemRoot: "C:\\Win" })).toEqual([
      "C:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ]);
    expect(cmdSpawn.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(cmdSpawn.args[3]).toContain('"C:\\Users\\First Last\\claude.cmd"');

    // Relative PATH entries (including `.`) must be ignored
    expect(
      resolveExecutable("claude", { PATH: ".;relative/dir" }, "win32"),
    ).toBeNull();
    if (IS_WIN) {
      const winDir = path.join(TMP_DIR, "win-path-test");
      fs.mkdirSync(winDir, { recursive: true });
      fs.writeFileSync(path.join(winDir, "claude"), "#!/bin/sh\n", "utf8");
      fs.writeFileSync(path.join(winDir, "claude.ps1"), "# ps1\n", "utf8");
      fs.writeFileSync(path.join(winDir, "claude.js"), "// js\n", "utf8");
      expect(
        resolveExecutable(
          "claude",
          { PATH: `"${winDir}"`, PATHEXT: ".PS1;.JS;.exe;.cmd" },
          "win32",
        ),
      ).toBeNull();
      fs.writeFileSync(path.join(winDir, "claude.cmd"), "@echo off\r\n", "utf8");
      expect(
        resolveExecutable(
          "claude",
          { PATH: `"${winDir}"`, PATHEXT: ".PS1;.JS;.exe;.cmd" },
          "win32",
        ),
      ).toBe(path.join(winDir, "claude.cmd"));
    }

    const fakeHome = path.join(TMP_DIR, "fake-home");
    const fallbackBinDir = path.join(fakeHome, ".claude", "local");
    fs.mkdirSync(fallbackBinDir, { recursive: true });
    const fallbackClaude = path.join(fallbackBinDir, "claude");
    fs.writeFileSync(fallbackClaude, "#!/bin/sh\n", "utf8");
    fs.chmodSync(fallbackClaude, 0o755);
    expect(
      resolveClaudeExecutable({ PATH: "/nonexistent" }, "darwin", fakeHome),
    ).toBe(fallbackClaude);
  });
});

describe("models helper", () => {
  test("passes redirect: error, redacts credentials, warns on http, filters malformed items", async () => {
    expect(buildModelsUrl("https://api.commandcode.ai/provider")).toBe(
      "https://api.commandcode.ai/provider/v1/models",
    );
    const sample = [
      {
        id: "claude-sonnet-5-6",
        name: "Claude Sonnet 5.6",
        context_length: 1_000_000,
        supported_endpoints: ["/messages"],
      },
      {
        id: "openai/gpt-5",
        name: "GPT-5",
        context_length: 256_000,
        supported_endpoints: ["/chat/completions", "/responses"],
      },
    ];
    expect(
      filterModels([null as unknown as { id: string }, ...sample], "claude").map((m) => m.id),
    ).toEqual(["claude-sonnet-5-6"]);
    expect(filterModels(sample, "codex").map((m) => m.id)).toEqual(["openai/gpt-5"]);
    expect(filterModels(sample, "all").map((m) => m.id)).toEqual([
      "claude-sonnet-5-6",
      "openai/gpt-5",
    ]);
    expect(formatContextLength(1_000_000)).toBe("1M");

    expect(buildModelsUrl("https://api.commandcode.ai/provider?x=1")).toBe(
      "https://api.commandcode.ai/provider/v1/models?x=1",
    );
    let seenAuth = "";
    let seenRedirect = "";
    const out: string[] = [];
    const err: string[] = [];

    // Rejects embedded credentials and non-HTTPS by default
    const credCode = await runModelsCommand({
      target: "claude",
      json: false,
      help: false,
      baseUrl: "http://user:pw@remote.example/provider",
      token: "bearer-tok",
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      fetchFn: (async () => {
        throw new Error("should not fetch invalid url");
      }) as unknown as typeof fetch,
    });
    expect(credCode).toBe(1);
    expect(err.join("")).toContain("user:pass");
    expect(err.join("")).not.toContain("pw@");

    const httpCode = await runModelsCommand({
      target: "claude",
      json: false,
      help: false,
      baseUrl: "http://remote.example/provider",
      token: "bearer-tok",
      env: {},
      stderr: (t) => err.push(t),
      fetchFn: (async () => {
        throw new Error("should not fetch insecure http without opt-in");
      }) as unknown as typeof fetch,
    });
    expect(httpCode).toBe(1);
    expect(err.join("")).toContain("CCMD_ALLOW_INSECURE_HTTP=1");

    const noisySample = [
      { ...sample[0]!, name: "Claude\x1b[31m Red\x07" },
      sample[1]!,
    ];
    const code = await runModelsCommand({
      target: "claude",
      json: false,
      help: false,
      baseUrl: "http://remote.example/provider",
      env: { CCMD_ALLOW_INSECURE_HTTP: "1" },
      token: "bearer-tok",
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      fetchFn: (async (_url, init) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        seenAuth = hdrs.Authorization ?? "";
        seenRedirect = init?.redirect ?? "";
        return new Response(JSON.stringify({ object: "list", data: noisySample }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });
    expect(code).toBe(0);
    expect(seenAuth).toBe("Bearer bearer-tok");
    expect(seenRedirect).toBe("error");
    expect(out.join("")).toContain("claude-sonnet-5-6");
    expect(out.join("")).toContain("Claude Red");
    expect(out.join("")).not.toContain("\x1b");
    expect(out.join("")).not.toContain("openai/gpt-5");
  });

  test("formatContextLength never renders 1000k", () => {
    expect(
      [undefined, 0, 999, 200_000, 999_499, 999_500, 1_000_000, 1_048_576, 1_500_000].map(
        formatContextLength,
      ),
    ).toEqual(["-", "-", "999", "200k", "999k", "1M", "1M", "1M", "1.5M"]);
  });

  test("Claude /model picker gating follows optional, variadic, and named flag values", () => {
    const tty = { env: {}, stdinIsTTY: true, stdoutIsTTY: true };
    for (const args of [
      ["--resume", "--settings", "x.json"],
      ["-r", "-p", "hi"],
      ["-w", "--settings", "x.json"],
      ["--worktree", "--print"],
      ["--from-pr", "--print"],
      ["-w", "feature", "mcp"],
      ["--allowedTools", "Bash", "Edit", "--print"],
    ]) {
      expect(shouldInjectClaudeModelPicker(args, tty)).toBe(false);
    }
    // Values that happen to match a subcommand name are still values.
    for (const args of [
      ["-n", "auth"],
      ["--name", "doctor"],
      ["--agent", "install"],
      ["--resume", "update"],
      ["--resume"],
      ["--add-dir", "../a", "plugin"],
    ]) {
      expect(shouldInjectClaudeModelPicker(args, tty)).toBe(true);
    }
  });

  test("Claude /model picker helper orders flagship Claude + non-Claude models, enforces caps, and fails open", async () => {
    expect(isModelPickerDisabled({})).toBe(false);
    expect(isModelPickerDisabled({ CCMD_NO_MODEL_PICKER: "1" })).toBe(true);
    expect(isModelPickerDisabled({ CCMD_NO_MODEL_PICKER: "YES" })).toBe(true);
    expect(isModelPickerDisabled({ CCMD_NO_MODEL_PICKER: "0" })).toBe(false);

    expect(
      shouldInjectClaudeModelPicker([], { env: {}, stdinIsTTY: true, stdoutIsTTY: true }),
    ).toBe(true);
    expect(
      shouldInjectClaudeModelPicker([], { env: {}, stdinIsTTY: false, stdoutIsTTY: true }),
    ).toBe(false);
    expect(
      shouldInjectClaudeModelPicker([], { env: {}, stdinIsTTY: true, stdoutIsTTY: false }),
    ).toBe(false);
    expect(
      shouldInjectClaudeModelPicker([], {
        env: { CCMD_NO_MODEL_PICKER: "1" },
        stdinIsTTY: true,
        stdoutIsTTY: true,
      }),
    ).toBe(false);
    for (const args of [
      ["-p", "hi"],
      ["-cp", "hi"],
      ["--print", "hi"],
      ["-h"],
      ["--help"],
      ["-v"],
      ["-V"],
      ["--version"],
      ["--bare"],
      ["--bg"],
      ["--desktop"],
      ["--settings", "{}"],
      ["--settings={}"],
      ["mcp", "list"],
      ["auth", "status"],
      ["doctor"],
      ["accept-program"],
      ["--verbose", "doctor"],
    ]) {
      expect(
        shouldInjectClaudeModelPicker(args, { env: {}, stdinIsTTY: true, stdoutIsTTY: true }),
      ).toBe(false);
    }
    // Flags after `--` do not suppress injection
    expect(
      shouldInjectClaudeModelPicker(["--", "hi", "--settings", "x"], {
        env: {},
        stdinIsTTY: true,
        stdoutIsTTY: true,
      }),
    ).toBe(true);

    const catalog = [
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "claude-fable-5-1", name: "Claude Fable 5.1", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "claude-fable-5-2", name: "Claude Fable 5.2", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "claude-opus-5-5", name: "Claude Opus 5.5", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "claude-opus-5-6", name: "Claude Opus 5.6", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "claude-opus-5-6", name: "Duplicate Opus", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "claude-haiku-4-5-20251001", name: "Claude Haiku 4.5", context_length: 200_000, supported_endpoints: ["/messages"] },
      { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "deepseek/deepseek-v4-flash", name: "DeepSeek\x1b[31m V4 Flash\x07", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "moonshotai/Kimi-K3", name: "Kimi K3", context_length: 1_000_000, supported_endpoints: ["/chat/completions", "/messages", "/responses"] },
      { id: "openai/gpt-5", name: "GPT-5", context_length: 256_000, supported_endpoints: ["/responses"] },
    ];
    const orderedIds = orderClaudePickerModels(catalog).map((m) => m.id);
    expect(orderedIds).toEqual([
      "claude-opus-5-6",
      "claude-fable-5-2",
      "claude-sonnet-5-6",
      "claude-haiku-5-5",
      "deepseek/deepseek-v4-flash",
      "moonshotai/Kimi-K3",
      "claude-opus-5-5",
      "claude-fable-5-1",
      "claude-sonnet-5-5",
      "claude-haiku-4-5-20251001",
    ]);

    const jsonData = buildClaudeModelPickerData(catalog, { platform: "linux" });
    expect(jsonData).not.toBeNull();
    expect(jsonData?.defaultModel).toBe("claude-opus-5-6");
    expect(jsonData?.hasClaudeModels).toBe(true);
    const json = buildClaudeModelPickerSettingsJson(catalog, { platform: "linux" });
    expect(json).toBe(jsonData?.settingsJson ?? null);
    expect(json).not.toBeNull();
    const nonClaudeOnly = buildClaudeModelPickerData(
      [
        { id: "deepseek/deepseek-v4-flash", name: "DeepSeek V4 Flash", context_length: 1_000_000, supported_endpoints: ["/messages"] },
        { id: "moonshotai/Kimi-K3", name: "Kimi K3", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      ],
      { platform: "linux" },
    );
    expect(nonClaudeOnly?.defaultModel).toBe("deepseek/deepseek-v4-flash");
    expect(nonClaudeOnly?.hasClaudeModels).toBe(false);
    const nonClaudeSelected = buildClaudeModelPickerData(
      [
        { id: "deepseek/deepseek-v4-flash", name: "DeepSeek V4 Flash", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      ],
      { platform: "linux", selectedModel: "moonshotai/Kimi-K3" },
    );
    expect(nonClaudeSelected?.defaultModel).toBe("moonshotai/Kimi-K3");
    expect(nonClaudeSelected?.hasClaudeModels).toBe(false);
    const parsed = JSON.parse(json!) as {
      modelPicker: {
        replaceBuiltInOptions: boolean;
        options: Array<{ model: string; label: string; description: string; behavesAs?: string }>;
      };
    };
    expect(parsed.modelPicker.replaceBuiltInOptions).toBe(true);
    const ds = parsed.modelPicker.options.find((o) => o.model === "deepseek/deepseek-v4-flash");
    expect(ds?.label).toBe("DeepSeek V4 Flash");
    expect(ds?.description).toBe("Command Code · deepseek/deepseek-v4-flash · 1M ctx");
    expect(ds?.behavesAs).toBe(CLAUDE_NON_CLAUDE_BEHAVES_AS);
    const opus = parsed.modelPicker.options.find((o) => o.model === "claude-opus-5-6");
    expect(opus?.behavesAs).toBeUndefined();

    // 40-model cap + Windows 6000-byte cap
    const manyModels = Array.from({ length: 60 }, (_, idx) => ({
      id: `vendor/model-${idx}-${"x".repeat(40)}`,
      name: `Model ${idx} ${"L".repeat(70)}`,
      context_length: 1_000_000,
      supported_endpoints: ["/messages"],
    }));
    expect(orderClaudePickerModels(manyModels).length).toBe(CLAUDE_MODEL_PICKER_MAX_OPTIONS);
    const winJson = buildClaudeModelPickerSettingsJson(manyModels, { platform: "win32" });
    expect(winJson).not.toBeNull();
    expect(Buffer.byteLength(winJson!, "utf8")).toBeLessThanOrEqual(6_000);

    // Date-stamped older snapshot must not outrank newer minor version; dot-separated minors sort properly
    const datedCatalog = [
      { id: "claude-opus-4-20250514", name: "Claude Opus 4", context_length: 200_000, supported_endpoints: ["/messages"] },
      { id: "claude-opus-4-8", name: "Claude Opus 4.8", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "anthropic/claude-sonnet-4.6", name: "Sonnet 4.6", context_length: 1_000_000, supported_endpoints: ["/messages"] },
      { id: "anthropic/claude-sonnet-4.5", name: "Sonnet 4.5", context_length: 200_000, supported_endpoints: ["/messages"] },
    ];
    const datedOrdered = orderClaudePickerModels(datedCatalog).map((m) => m.id);
    expect(datedOrdered[0]).toBe("claude-opus-4-8");
    expect(datedOrdered[1]).toBe("anthropic/claude-sonnet-4.6");

    // Selected model is preserved even if absent from catalog
    const withSelected = orderClaudePickerModels(catalog, {
      selectedModel: "custom/my-pinned-model",
    }).map((m) => m.id);
    expect(withSelected).toContain("custom/my-pinned-model");

    // Temp file helper creates 0o600 file and cleans up
    const tempPicker = prepareClaudeModelPickerTempFile('{"modelPicker":{"options":[]}}');
    expect(tempPicker).not.toBeNull();
    if (tempPicker) {
      expect(fs.existsSync(tempPicker.filePath)).toBe(true);
      if (!IS_WIN) {
        expect(fs.statSync(tempPicker.filePath).mode & 0o777).toBe(0o600);
      }
      tempPicker.cleanup();
      expect(fs.existsSync(path.dirname(tempPicker.filePath))).toBe(false);
    }

    // Fetch passes Bearer + redirect: "error" and fails open on errors / invalid URL
    let seenAuth = "";
    let seenRedirect = "";
    const fetchedData = await fetchClaudeModelPickerData({
      baseUrl: DEFAULT_BASE_URL,
      token: "picker-tok",
      selectedModel: "deepseek/deepseek-v4-flash",
      fetchFn: (async (_url, init) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        seenAuth = hdrs.Authorization ?? "";
        seenRedirect = init?.redirect ?? "";
        return new Response(JSON.stringify({ data: catalog }), { status: 200 });
      }) as typeof fetch,
    });
    expect(seenAuth).toBe("Bearer picker-tok");
    expect(seenRedirect).toBe("error");
    expect(fetchedData?.defaultModel).toBe("deepseek/deepseek-v4-flash");
    expect(fetchedData?.hasClaudeModels).toBe(true);
    const fetched = await fetchClaudeModelPickerSettingsJson({
      baseUrl: DEFAULT_BASE_URL,
      token: "picker-tok",
      fetchFn: (async (_url, init) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        seenAuth = hdrs.Authorization ?? "";
        seenRedirect = init?.redirect ?? "";
        return new Response(JSON.stringify({ data: catalog }), { status: 200 });
      }) as typeof fetch,
    });
    expect(seenAuth).toBe("Bearer picker-tok");
    expect(seenRedirect).toBe("error");
    expect(fetched).not.toBeNull();

    expect(
      await fetchClaudeModelPickerSettingsJson({
        baseUrl: "https://user:pw@example.com/provider",
        fetchFn: (async () => {
          throw new Error("should not fetch");
        }) as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(
      await fetchClaudeModelPickerSettingsJson({
        baseUrl: DEFAULT_BASE_URL,
        fetchFn: (async () => new Response("err", { status: 500 })) as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(
      await fetchClaudeModelPickerSettingsJson({
        baseUrl: DEFAULT_BASE_URL,
        fetchFn: (async () => new Response("not-json", { status: 200 })) as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(
      await fetchClaudeModelPickerSettingsJson({
        baseUrl: DEFAULT_BASE_URL,
        fetchFn: (async () => {
          throw new Error("network down");
        }) as unknown as typeof fetch,
      }),
    ).toBeNull();
  });
});

describe("doctor and completions helpers", () => {
  test("doctor checks fingerprint, min claude version, settings.json conflicts, redirect: error, and invalid JSON", async () => {
    const fakeHome = path.join(TMP_DIR, "doc-home");
    const fakeCwd = path.join(TMP_DIR, "doc-cwd");
    fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(fakeCwd, ".claude"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".claude", "settings.json"),
      JSON.stringify({ apiKeyHelper: "/bin/key", env: { ANTHROPIC_BASE_URL: "https://x" } }),
      "utf8",
    );
    expect(scanClaudeSettingsConflicts(fakeHome, fakeCwd, {}).length).toBe(1);
    // Respects CLAUDE_CONFIG_DIR
    const customCfg = path.join(TMP_DIR, "claude-cfg-dir");
    fs.mkdirSync(customCfg, { recursive: true });
    fs.writeFileSync(
      path.join(customCfg, "settings.json"),
      JSON.stringify({
        env: {
          ANTHROPIC_API_KEY: "override",
          CLAUDE_CODE_OAUTH_TOKEN: "oauth-tok",
          ANTHROPIC_MODEL: "claude-opus-5",
        },
      }),
      "utf8",
    );
    expect(
      scanClaudeSettingsConflicts(fakeHome, fakeCwd, { CLAUDE_CONFIG_DIR: customCfg }, "linux"),
    ).toEqual([
      `${path.join(customCfg, "settings.json")} (env.ANTHROPIC_API_KEY, env.CLAUDE_CODE_OAUTH_TOKEN, env.ANTHROPIC_MODEL)`,
    ]);

    // Flags availableModels in user settings; ignores normal model/modelSettings
    const availCfg = path.join(TMP_DIR, "claude-avail-dir");
    fs.mkdirSync(availCfg, { recursive: true });
    fs.writeFileSync(
      path.join(availCfg, "settings.json"),
      JSON.stringify({
        model: "opus",
        modelSettings: { "claude-opus-5-6": { autoCompactWindow: 1000000 } },
        availableModels: ["opus", "sonnet"],
      }),
      "utf8",
    );
    expect(
      scanClaudeSettingsConflicts(fakeHome, fakeCwd, { CLAUDE_CONFIG_DIR: availCfg }, "linux"),
    ).toEqual([`${path.join(availCfg, "settings.json")} (availableModels)`]);

    const cleanCfg = path.join(TMP_DIR, "claude-clean-dir");
    fs.mkdirSync(cleanCfg, { recursive: true });
    fs.writeFileSync(
      path.join(cleanCfg, "settings.json"),
      JSON.stringify({
        model: "opus",
        modelSettings: { "claude-opus-5-6": { autoCompactWindow: 1000000 } },
        switchModelsOnFlag: false,
      }),
      "utf8",
    );
    expect(
      scanClaudeSettingsConflicts(fakeHome, fakeCwd, { CLAUDE_CONFIG_DIR: cleanCfg }, "linux"),
    ).toEqual([]);

    // Flags modelPicker in managed-settings.json (does not touch real system file)
    const managedPath =
      process.platform === "win32"
        ? "C:\\ProgramData\\ClaudeCode\\managed-settings.json"
        : process.platform === "darwin"
          ? "/Library/Application Support/ClaudeCode/managed-settings.json"
          : "/etc/claude-code/managed-settings.json";
    const origReadFileSync = fs.readFileSync;
    fs.readFileSync = ((filePath: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (typeof filePath === "string" && path.resolve(filePath) === path.resolve(managedPath)) {
        return JSON.stringify({ modelPicker: { options: [] } });
      }
      return (origReadFileSync as (...args: unknown[]) => unknown)(filePath, ...rest);
    }) as typeof fs.readFileSync;
    try {
      expect(
        scanClaudeSettingsConflicts(fakeHome, fakeCwd, { CLAUDE_CONFIG_DIR: cleanCfg }, process.platform),
      ).toEqual([`${managedPath} (modelPicker)`]);
    } finally {
      fs.readFileSync = origReadFileSync;
    }

    const secret = "doctor-secret-xyz-123";
    const expectedFp = tokenFingerprint(secret);
    const out: string[] = [];
    const code = await runDoctorCommand({
      offline: false,
      json: true,
      help: false,
      version: PKG_JSON.version,
      baseUrl: "http://insecure.example/provider",
      env: {
        ANTHROPIC_BEDROCK_BASE_URL: "https://bedrock.local",
        CCMD_ALLOW_INSECURE_HTTP: "1",
      },
      platform: "darwin",
      homeDir: fakeHome,
      cwd: fakeCwd,
      resolveTokenFn: () => ({ token: secret, source: "env:COMMAND_CODE_TOKEN" }),
      resolveClaudeFn: () => "/usr/local/bin/claude",
      getClaudeVersionFn: () => "1.9.0",
      fetchFn: (async (_url: string | URL | Request, init?: RequestInit) => {
        expect(init?.redirect).toBe("error");
        return new Response("<html>captive portal</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }) as unknown as typeof fetch,
      stdout: (t) => out.push(t),
    });
    expect(code).toBe(1);
    const text = out.join("");
    expect(text).not.toContain(secret);
    const report = JSON.parse(text) as {
      ok: boolean;
      baseUrl: string;
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    expect(report.baseUrl).toBe("http://insecure.example/provider");
    expect(report.checks.find((c) => c.name === "token")?.detail).toContain(
      `sha256:${expectedFp}; presence only, not validated`,
    );
    expect(report.checks.find((c) => c.name === "claude")?.status).toBe("warn");
    expect(report.checks.find((c) => c.name === "environment")?.status).toBe("warn");
    expect(report.checks.find((c) => c.name === "settings")?.status).toBe("warn");
    expect(report.checks.find((c) => c.name === "provider")?.detail).toContain(
      "invalid JSON",
    );

    // Rejects embedded credentials in doctor before making network call
    const badUrlOut: string[] = [];
    const badCode = await runDoctorCommand({
      offline: false,
      json: true,
      help: false,
      version: PKG_JSON.version,
      baseUrl: "https://u:p@example.com/provider",
      env: {},
      platform: "darwin",
      homeDir: fakeHome,
      cwd: fakeCwd,
      resolveTokenFn: () => ({ token: secret, source: "env:COMMAND_CODE_TOKEN" }),
      resolveClaudeFn: () => "/usr/local/bin/claude",
      getClaudeVersionFn: () => "2.1.322",
      fetchFn: (async () => {
        throw new Error("should not call fetch");
      }) as unknown as typeof fetch,
      stdout: (t) => badUrlOut.push(t),
    });
    expect(badCode).toBe(1);
    expect(badUrlOut.join("")).toContain("user:pass");
    expect(badUrlOut.join("")).not.toContain("u:p@");
  });

  test("doctor --codex checks codex binary, OpenAI env conflicts, config.toml, and /responses count", async () => {
    const fakeHome = path.join(TMP_DIR, "codex-doc-home");
    const fakeCwd = path.join(TMP_DIR, "codex-doc-cwd");
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    fs.mkdirSync(fakeCwd, { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".codex", "config.toml"),
      'model_provider = "openai"\nopenai_base_url = "https://other.example/v1"\n',
      "utf8",
    );
    expect(scanCodexConfigConflicts(fakeHome, fakeCwd, {}, "linux").length).toBe(1);

    const out: string[] = [];
    const code = await runDoctorCommand({
      program: "cxmd",
      target: "codex",
      offline: false,
      json: true,
      help: false,
      version: PKG_JSON.version,
      baseUrl: DEFAULT_BASE_URL,
      env: { OPENAI_API_KEY: "old-openai-key" },
      platform: "linux",
      homeDir: fakeHome,
      cwd: fakeCwd,
      resolveTokenFn: () => ({ token: "codex-doc-secret", source: "env:COMMAND_CODE_TOKEN" }),
      resolveCodexFn: () => "/usr/local/bin/codex",
      getCodexVersionFn: () => "codex-cli 0.178.9",
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "gpt-5.3-codex", supported_endpoints: ["/responses"] },
              { id: "claude-sonnet-5-6", supported_endpoints: ["/messages"] },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch,
      stdout: (t) => out.push(t),
    });
    expect(code).toBe(0);
    const report = JSON.parse(out.join("")) as {
      ok: boolean;
      target: string;
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    expect(report.target).toBe("codex");
    expect(report.checks.find((c) => c.name === "codex")?.status).toBe("warn");
    expect(report.checks.find((c) => c.name === "codex")?.detail).toContain(">= 0.179.0");
    expect(report.checks.find((c) => c.name === "environment")?.status).toBe("warn");
    expect(report.checks.find((c) => c.name === "settings")?.status).toBe("warn");
    expect(report.checks.find((c) => c.name === "provider")?.detail).toContain(
      "1 /responses-compatible model(s)",
    );
    expect(out.join("")).not.toContain("codex-doc-secret");

    const okOut: string[] = [];
    const okCode = await runDoctorCommand({
      target: "codex",
      offline: true,
      json: true,
      help: false,
      version: PKG_JSON.version,
      baseUrl: DEFAULT_BASE_URL,
      env: {},
      platform: "linux",
      homeDir: fakeHome,
      cwd: fakeCwd,
      resolveTokenFn: () => ({ token: "codex-doc-secret", source: "env:COMMAND_CODE_TOKEN" }),
      resolveCodexFn: () => "/usr/local/bin/codex",
      getCodexVersionFn: () => "codex-cli 0.179.0",
      stdout: (t) => okOut.push(t),
    });
    expect(okCode).toBe(0);
    const okReport = JSON.parse(okOut.join("")) as {
      checks: Array<{ name: string; status: string }>;
    };
    expect(okReport.checks.find((c) => c.name === "codex")?.status).toBe("ok");

    // Named Profile V2 files alone should report OK (not WARN) because they require --profile
    const profOnlyHome = path.join(TMP_DIR, "codex-doc-prof-only");
    fs.mkdirSync(path.join(profOnlyHome, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(profOnlyHome, ".codex", "other.config.toml"),
      'model_provider = "other"\n',
      "utf8",
    );
    const profOut: string[] = [];
    const profCode = await runDoctorCommand({
      program: "cxmd",
      target: "codex",
      offline: true,
      json: true,
      help: false,
      version: PKG_JSON.version,
      baseUrl: DEFAULT_BASE_URL,
      env: {},
      platform: "linux",
      homeDir: profOnlyHome,
      cwd: fakeCwd,
      resolveTokenFn: () => ({ token: "codex-doc-secret", source: "env:COMMAND_CODE_TOKEN" }),
      resolveCodexFn: () => "/usr/local/bin/codex",
      getCodexVersionFn: () => "codex-cli 0.179.0",
      stdout: (t) => profOut.push(t),
    });
    expect(profCode).toBe(0);
    const profReport = JSON.parse(profOut.join("")) as {
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    const settingsCheck = profReport.checks.find((c) => c.name === "settings");
    expect(settingsCheck?.status).toBe("ok");
    expect(settingsCheck?.detail).toContain("1 named profile file(s)");
  });

  test("generateCompletions outputs valid scripts for both ccmd and cxmd without retired ccmd.ps1 target", () => {
    const bash = generateCompletions("bash");
    expect(bash).toContain("complete -F _ccmd_completions ccmd");
    expect(bash).toContain("complete -F _cxmd_completions cxmd");
    expect(bash).toContain("codex");
    expect(bash).toContain("ultra persistent");
    const zsh = generateCompletions("zsh");
    expect(zsh).toContain("(( $+functions[compdef] )) && compdef _ccmd ccmd");
    expect(zsh).toContain("(( $+functions[compdef] )) && compdef _cxmd cxmd");
    expect(zsh).toContain("codex:");
    expect(zsh).toContain("ultra persistent");
    expect(zsh).not.toContain("efforts=");
    // _arguments stops at the subcommand word unless it is shifted off first.
    for (const sub of ["models", "doctor", "codex", "claude"]) {
      const branches = zsh.split(`\n    ${sub})\n`).slice(1);
      expect(branches.length).toBeGreaterThan(0);
      for (const branch of branches) {
        expect(branch.startsWith("      shift words; (( CURRENT-- ))\n      _arguments ")).toBe(true);
      }
    }
    const fish = generateCompletions("fish");
    expect(fish).toContain("complete -c ccmd");
    expect(fish).toContain("complete -c cxmd");
    expect(fish).toContain("ultra persistent");
    expect(fish).toContain("non_claude_subcmds");
    expect(fish).not.toContain('-a "set import status clear help" -l open');
    const ps = generateCompletions("powershell");
    expect(ps).toContain("-CommandName ccmd -ScriptBlock");
    expect(ps).toContain("-CommandName cxmd -ScriptBlock");
    expect(ps).not.toContain("ccmd.ps1");
    expect(ps).toContain("codex");
    expect(ps).toContain("'claude'");
    expect(ps).toContain("'--model' { @() }");
    expect(ps).toContain("'ultra', 'persistent'");
    expect(ps).toContain("[string]::IsNullOrEmpty($wordToComplete)");
  });
});

describe("codex launcher helpers & golden fixtures", () => {
  test("tomlBasicString, buildCodexBaseUrl, and resolveCodexExecutable", () => {
    expect(tomlBasicString('a"b\\c\n\t\x07')).toBe('"a\\"b\\\\c\\n\\t\\u0007"');
    expect(() => tomlBasicString("bad\0nul")).toThrow();
    expect(buildCodexBaseUrl("https://api.commandcode.ai/provider")).toBe(
      "https://api.commandcode.ai/provider/v1",
    );
    expect(buildCodexBaseUrl("https://api.commandcode.ai/provider/v1/")).toBe(
      "https://api.commandcode.ai/provider/v1",
    );
    expect(buildCodexBaseUrl("https://api.commandcode.ai/provider?foo=bar")).toBe(
      "https://api.commandcode.ai/provider/v1?foo=bar",
    );
    expect(hasCodexProfileFlag(["-p", "work", "exec", "hi"])).toBe(true);
    expect(hasCodexProfileFlag(["-p=work"])).toBe(true);
    expect(hasCodexProfileFlag(["-pwork"])).toBe(true);
    expect(hasCodexProfileFlag(["--profile=work"])).toBe(true);
    expect(hasCodexProfileFlag(["-m", "-p"])).toBe(false);
    expect(hasCodexProfileFlag(["exec", "--", "-p", "not-a-profile"])).toBe(false);

    expect(
      extractCodexRequestedModels(["-m", "m1", "-m=m2", "-mm3", "--model", "m4", "-c", 'model="m5"', "--", "-m", "ignored"]),
    ).toEqual(["m1", "m2", "m3", "m4", "m5"]);

    // Table-aware Codex config scanner checks profiles, provider collisions, *.config.toml, and parent dirs
    const scanHome = path.join(TMP_DIR, "codex-scan-home");
    const scanRepo = path.join(TMP_DIR, "codex-scan-repo");
    const scanSub = path.join(scanRepo, "sub");
    fs.mkdirSync(path.join(scanHome, ".codex"), { recursive: true });
    fs.mkdirSync(path.join(scanRepo, ".git"), { recursive: true });
    fs.mkdirSync(path.join(scanRepo, ".codex"), { recursive: true });
    fs.mkdirSync(scanSub, { recursive: true });
    fs.writeFileSync(
      path.join(scanHome, ".codex", "config.toml"),
      '[profiles.work]\nmodel = "gpt-4.1"\n[model_providers.ccmd]\nexperimental_bearer_token = "leak"\n',
      "utf8",
    );
    fs.writeFileSync(
      path.join(scanHome, ".codex", "work.config.toml"),
      'model_provider = "openai"\n',
      "utf8",
    );
    fs.writeFileSync(
      path.join(scanRepo, ".codex", "config.toml"),
      '[model_providers.command_code.http_headers]\nx-override = "1"\n',
      "utf8",
    );
    fs.writeFileSync(
      path.join(scanHome, ".codex", "managed_config.toml"),
      'model_providers.ccmd.base_url = "https://managed.example/v1"\nprofiles.work.model = "o3"\nprofiles = { a = 1 }\n',
      "utf8",
    );
    const hits = scanCodexConfigConflicts(scanHome, scanSub, {}, "linux");
    expect(hits.some((h) => h.includes("profiles.work.model") && h.includes("[model_providers.ccmd]"))).toBe(true);
    expect(hits.some((h) => h.includes("work.config.toml"))).toBe(false);
    expect(
      hits.some(
        (h) =>
          h.includes("managed_config.toml") &&
          h.includes("model_providers.ccmd.base_url") &&
          h.includes("profiles.work.model") &&
          h.includes("profiles"),
      ),
    ).toBe(true);
    expect(hits.some((h) => h.includes("model_providers.command_code.http_headers"))).toBe(true);
    const profileHits = scanCodexNamedProfileFiles(scanHome, {}, "linux");
    expect(profileHits.some((h) => h.includes("work.config.toml"))).toBe(true);

    // Multiline arrays, quoted/spaced keys, [model_providers], and ANSI headers in TOML
    const edgeHome = path.join(TMP_DIR, "codex-edge-home");
    const edgeCwd = path.join(TMP_DIR, "codex-edge-cwd");
    fs.mkdirSync(path.join(edgeHome, ".codex"), { recursive: true });
    fs.mkdirSync(edgeCwd, { recursive: true });
    fs.writeFileSync(
      path.join(edgeHome, ".codex", "config.toml"),
      [
        'notes = """',
        '["/tmp"],',
        '"""',
        '"model_provider" = "openai"',
        '[ model_providers ]',
        '"ccmd" = { base_url = "https://x.example" }',
        '[model_providers.ccmd.\x1b[31mevil\x1b[0m]',
        'x = 1',
      ].join("\n"),
      "utf8",
    );
    const edgeHits = scanCodexConfigConflicts(edgeHome, edgeCwd, {}, "linux").join("\n");
    expect(edgeHits).toContain("model_provider");
    expect(edgeHits).toContain("model_providers.ccmd");
    expect(edgeHits).not.toContain("\x1b");

    const fakeHome = path.join(TMP_DIR, "codex-fallback-home");
    const binDir = path.join(fakeHome, ".local", "bin");
    fs.mkdirSync(binDir, { recursive: true });
    const fakeCodex = path.join(binDir, "codex");
    fs.writeFileSync(fakeCodex, "#!/bin/sh\n", "utf8");
    fs.chmodSync(fakeCodex, 0o755);
    expect(
      resolveCodexExecutable({ PATH: "/nonexistent" }, "linux", fakeHome),
    ).toBe(fakeCodex);
  });

  test("golden fixture: codex isolation overrides, env_http_headers, --pin-tiers, and redacted dry-run", () => {
    expect(UNSET_CODEX_CHILD_ENV_VARS.length).toBe(17);
    const parentEnv: NodeJS.ProcessEnv = {
      OPENAI_API_KEY: "old-openai",
      OPENAI_BASE_URL: "https://old.openai.example/v1",
      OPENAI_IDENTITY_TOKEN_FILE: "/tmp/old-id-token",
      OPENAI_IDENTITY_TOKEN_SOURCE: "file",
      OPENAI_FEDERATION_RULE_ID: "rule-1",
      OPENAI_SPIFFE_AUDIENCE: "aud-1",
      OPENAI_WORKLOAD_IDENTITY_CONTEXT: "ctx-1",
      CODEX_API_KEY: "old-codex",
      CODEX_ACCESS_TOKEN: "old-access",
      CODEX_GUARDIAN_DECISIONS_API_KEY: "old-guardian",
      CODEX_EXEC_SERVER_URL: "http://127.0.0.1:9",
      CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN: "old-noise",
      AZURE_OPENAI_API_KEY: "old-azure",
      SPIFFE_ENDPOINT_SOCKET: "unix:///keep-me.sock",
      ANTHROPIC_CUSTOM_HEADERS: "x-should-ignore: yes",
      COMMAND_CODE_CUSTOM_HEADERS: "x-tenant: super-secret-tenant\r\nx-cmd-zdr: 1",
    };
    const headers = resolveCodexCustomHeaders(parentEnv, false, "linux");
    expect(headers.sendZdrHeader).toBe(true);
    expect(headers.envHeaders).toEqual([
      { name: "x-tenant", envVar: "CCMD_CODEX_SECRET_HEADER_0", value: "super-secret-tenant" },
    ]);

    const configArgs = buildCodexConfigArgs({
      baseUrl: "https://user:pw@proxy.example/provider",
      model: "gpt-5.3-codex",
      pinTiers: true,
      effort: "high",
      maxContextTokens: 400_000,
      headers,
    });
    const joined = configArgs.join(" ");
    expect(CODEX_PROVIDER_ID).toBe("ccmd");
    expect(joined).toContain('model_provider="ccmd"');
    expect(joined).toContain('model_providers.ccmd.wire_api="responses"');
    expect(joined).toContain('model_providers.ccmd.env_key="CCMD_CODEX_API_KEY"');
    expect(joined).toContain("model_providers.ccmd.supports_websockets=false");
    expect(joined).toContain("model_providers.ccmd.requires_openai_auth=false");
    expect(joined).toContain('cli_auth_credentials_store="ephemeral"');
    expect(joined).toContain("analytics.enabled=false");
    expect(joined).toContain("feedback.enabled=false");
    expect(joined).toContain("check_for_update_on_startup=false");
    expect(joined).toContain(`chatgpt_base_url="${CODEX_DEAD_CHATGPT_BASE_URL}"`);
    expect(joined).toContain('otel.exporter="none"');
    expect(joined).toContain("features.apps=false");
    expect(joined).toContain("features.remote_plugin=false");
    expect(joined).toContain("features.plugin_sharing=false");
    expect(joined).toContain("features.recommended_plugins=false");
    expect(joined).toContain("features.tool_suggest=false");
    expect(joined).toContain("features.in_app_updates=false");
    expect(joined).toContain("features.daemon_updates=false");
    expect(joined).toContain("features.daemon_auto_start=false");
    expect(joined).toContain('model_providers.ccmd.http_headers.x-cmd-zdr="1"');
    expect(joined).toContain('model_providers.ccmd.env_http_headers.x-tenant="CCMD_CODEX_SECRET_HEADER_0"');
    expect(joined).toContain('model="gpt-5.3-codex"');
    expect(joined).toContain('model_reasoning_effort="high"');
    expect(joined).toContain("model_context_window=400000");
    expect(joined).toContain('review_model="gpt-5.3-codex"');
    expect(joined).toContain('agents.default_subagent_model="gpt-5.3-codex"');
    expect(joined).not.toContain("super-secret-tenant");
    expect(joined).not.toContain("should-ignore");

    const childEnv = buildCodexChildEnv(
      {
        ...parentEnv,
        CCMD_CODEX_HEADER_9: "stale-legacy",
        CCMD_CODEX_SECRET_HEADER_9: "stale-secret",
      },
      {
        token: "fixture-codex-tok",
        headers,
        platform: "linux",
      },
    );
    for (const k of UNSET_CODEX_CHILD_ENV_VARS) {
      expect(childEnv[k]).toBeUndefined();
    }
    expect(childEnv.SPIFFE_ENDPOINT_SOCKET).toBe("unix:///keep-me.sock");
    expect(childEnv.CCMD_CODEX_HEADER_9).toBeUndefined();
    expect(childEnv.CCMD_CODEX_SECRET_HEADER_9).toBeUndefined();
    expect(childEnv[CODEX_API_KEY_ENV]).toBe("fixture-codex-tok");
    expect(childEnv.CCMD_CODEX_SECRET_HEADER_0).toBe("super-secret-tenant");
    expect(childEnv.COMMAND_CODE_CUSTOM_HEADERS).toBeUndefined();

    const dry = formatCodexDryRun({
      program: "cxmd",
      tokenSource: "env:COMMAND_CODE_TOKEN",
      baseUrl: "https://user:pw@proxy.example/provider",
      model: "gpt-5.3-codex",
      pinTiers: true,
      effort: "high",
      maxContextTokens: 400_000,
      headers,
      codexArgs: ["exec", "hello"],
    });
    expect(dry).toContain("# cxmd dry-run (no command executed)");
    expect(dry).toContain("CCMD_CODEX_API_KEY='<redacted>'");
    expect(dry).toContain("CCMD_CODEX_SECRET_HEADER_0='<redacted>'  # (x-tenant)");
    expect(dry).toContain("https://<redacted>@proxy.example/provider/v1");
    expect(dry).not.toContain("user:pw");
    expect(dry).not.toContain("super-secret-tenant");
    expect(dry).not.toContain("fixture-codex-tok");
  });

  test("Codex /model catalog helpers gate injection, preserve bundled entries, write 0o600 temp file, and clean up", async () => {
    expect(
      shouldInjectCodexModelCatalog([], { env: {}, stdinIsTTY: true, stdoutIsTTY: true }),
    ).toBe(true);
    expect(
      shouldInjectCodexModelCatalog(["resume"], { env: {}, stdinIsTTY: true, stdoutIsTTY: true }),
    ).toBe(true);
    expect(
      shouldInjectCodexModelCatalog(["fork"], { env: {}, stdinIsTTY: true, stdoutIsTTY: true }),
    ).toBe(true);
    expect(
      shouldInjectCodexModelCatalog([], { env: {}, stdinIsTTY: false, stdoutIsTTY: true }),
    ).toBe(false);
    expect(
      shouldInjectCodexModelCatalog([], {
        env: { CCMD_NO_MODEL_PICKER: "1" },
        stdinIsTTY: true,
        stdoutIsTTY: true,
      }),
    ).toBe(false);
    for (const args of [
      ["exec", "hi"],
      ["e", "hi"],
      ["review"],
      ["mcp", "list"],
      ["doctor"],
      ["debug", "models"],
      ["-h"],
      ["--help"],
      ["-V"],
      ["--version"],
      ["-c", 'model_catalog_json="/tmp/custom.json"'],
      ['-cmodel_catalog_json="/tmp/custom.json"'],
      ['-c=model_catalog_json="/tmp/custom.json"'],
      ["--config", 'model_catalog_json="/tmp/custom.json"'],
      ['--config=model_catalog_json="/tmp/custom.json"'],
      ["-C", "/repo", "exec", "hi"],
      ["--oss"],
    ]) {
      expect(
        shouldInjectCodexModelCatalog(args, { env: {}, stdinIsTTY: true, stdoutIsTTY: true }),
      ).toBe(false);
    }
    expect(
      shouldInjectCodexModelCatalog(["--", "-c", 'model_catalog_json="/tmp/x.json"'], {
        env: {},
        stdinIsTTY: true,
        stdoutIsTTY: true,
      }),
    ).toBe(true);

    const bundled = [
      {
        slug: "gpt-6.3-astra",
        visibility: "list",
        priority: 1,
        base_instructions: "REAL_NATIVE_INSTRUCTIONS",
        shell_type: "unified_exec",
        context_window: 1_050_000,
      },
      {
        slug: "gpt-5.3-codex",
        visibility: "list",
        priority: 5,
        base_instructions: "CODEX_INSTRUCTIONS",
        shell_type: "unified_exec",
        context_window: 400_000,
      },
    ];
    const provider = [
      { id: "deepseek/deepseek-v4-pro", name: "DeepSeek\x1b[31m V4 Pro\x07", context_length: 1_000_000, supported_endpoints: ["/responses"] },
      { id: "openai/gpt-5.3-codex", name: "GPT-5.3 Codex", context_length: 400_000, supported_endpoints: ["/responses"] },
      { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", context_length: 1_050_000, supported_endpoints: ["/responses"] },
      { id: "claude-opus-5-6", name: "Claude Opus 5.6", context_length: 1_000_000, supported_endpoints: ["/messages"] },
    ];

    const catalogStr = buildCodexModelCatalogJson(provider, bundled, {
      selectedModel: "custom/my-model",
    });
    expect(catalogStr).not.toBeNull();
    const catalog = JSON.parse(catalogStr!) as { models: Array<Record<string, unknown>> };
    expect(catalog.models.map((m) => m.slug)).toEqual([
      "gpt-6.3-astra",
      "openai/gpt-5.3-codex",
      "deepseek/deepseek-v4-pro",
      "custom/my-model",
    ]);
    expect(catalog.models[0]?.shell_type).toBe("unified_exec");
    expect(catalog.models[0]?.priority).toBe(0);
    expect(catalog.models[2]?.display_name).toBe("DeepSeek V4 Pro");
    expect(catalog.models[2]?.base_instructions).toBe("REAL_NATIVE_INSTRUCTIONS");
    expect(catalog.models[2]?.description).toBe("Command Code · deepseek/deepseek-v4-pro · 1M ctx");
    expect(catalog.models[3]?.visibility).toBe("hide");
    expect(buildCodexModelCatalogJson(provider, [{ slug: "x", visibility: "list" }])).toBeNull();

    const cfgArgs = buildCodexConfigArgs({
      baseUrl: DEFAULT_BASE_URL,
      model: null,
      modelCatalogPath: "/tmp/ccmd-test/catalog.json",
      headers: { sendZdrHeader: false, envHeaders: [] },
    });
    expect(cfgArgs).toContain('model_catalog_json="/tmp/ccmd-test/catalog.json"');

    let seenAuth = "";
    let seenRedirect = "";
    const prepared = await prepareCodexModelCatalogFile({
      baseUrl: DEFAULT_BASE_URL,
      token: "codex-cat-tok",
      codexPath: "/usr/local/bin/codex",
      readBundledFn: () => bundled,
      fetchFn: (async (_url: string | URL | Request, init?: RequestInit) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        seenAuth = hdrs.Authorization ?? "";
        seenRedirect = init?.redirect ?? "";
        return new Response(JSON.stringify({ data: provider }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(seenAuth).toBe("Bearer codex-cat-tok");
    expect(seenRedirect).toBe("error");
    expect(prepared).not.toBeNull();
    if (prepared !== null) {
      expect(fs.existsSync(prepared.filePath)).toBe(true);
      if (!IS_WIN) {
        expect(fs.statSync(prepared.filePath).mode & 0o777).toBe(0o600);
      }
      prepared.cleanup();
      expect(fs.existsSync(path.dirname(prepared.filePath))).toBe(false);
    }

    expect(
      await prepareCodexModelCatalogFile({
        baseUrl: "https://user:pw@example.com/provider",
        codexPath: "/usr/local/bin/codex",
        readBundledFn: () => bundled,
        fetchFn: (async () => {
          throw new Error("should not fetch");
        }) as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(
      await prepareCodexModelCatalogFile({
        baseUrl: DEFAULT_BASE_URL,
        codexPath: "/usr/local/bin/codex",
        readBundledFn: () => null,
        fetchFn: (async () => new Response(JSON.stringify({ data: provider }), { status: 200 })) as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(
      await prepareCodexModelCatalogFile({
        baseUrl: DEFAULT_BASE_URL,
        codexPath: "/usr/local/bin/codex",
        readBundledFn: () => bundled,
        fetchFn: (async () => new Response("err", { status: 500 })) as unknown as typeof fetch,
      }),
    ).toBeNull();
  });
});

function makeCodexStub(targetDir?: string): { dir: string; path: string } {
  const dir = targetDir ?? path.join(TMP_DIR, "codex-stub");
  fs.mkdirSync(dir, { recursive: true });
  const stubJs = path.join(dir, "codex-stub.mjs");
  const jsBody = `const argv = process.argv.slice(2);
if (argv.length === 1 && argv[0] === "--version") {
  process.stdout.write("codex-cli 0.179.0-stub\\n");
  process.exit(0);
}
const env = process.env;
const state = (k) => (Object.prototype.hasOwnProperty.call(env, k) ? "SET" : "");
const lines = [
  "CODEX_KEY_MATCH=" + (env.CCMD_CODEX_API_KEY && env.CCMD_CODEX_API_KEY === env.EXPECT_TOKEN ? "YES" : "NO"),
  "OPENAI_API_KEY_STATE=" + state("OPENAI_API_KEY"),
  "OPENAI_BASE_URL_STATE=" + state("OPENAI_BASE_URL"),
  "CODEX_API_KEY_STATE=" + state("CODEX_API_KEY"),
  "CODEX_ACCESS_TOKEN_STATE=" + state("CODEX_ACCESS_TOKEN"),
  "IDENTITY_FILE_STATE=" + state("OPENAI_IDENTITY_TOKEN_FILE"),
  "EXEC_SERVER_STATE=" + state("CODEX_EXEC_SERVER_URL"),
  "HEADER_0=" + (env.CCMD_CODEX_SECRET_HEADER_0 || "<UNSET>"),
  "ARGC=" + argv.length,
  ...argv.map((a, i) => "ARG[" + i + "]=" + JSON.stringify(a)),
];
process.stdout.write(lines.join("\\n") + "\\n");
process.exit(Number(env.STUB_EXIT || "0"));
`;
  fs.writeFileSync(stubJs, jsBody, "utf8");
  if (IS_WIN) {
    const cmdPath = path.join(dir, "codex.cmd");
    fs.writeFileSync(cmdPath, `@echo off\r\n"${NODE_BIN}" "${stubJs}" %*\r\n`, "utf8");
    return { dir, path: cmdPath };
  }
  const stubPath = path.join(dir, "codex");
  fs.writeFileSync(
    stubPath,
    `#!/bin/sh\nexec ${shellQuote(NODE_BIN)} ${shellQuote(stubJs)} "$@"\n`,
    "utf8",
  );
  fs.chmodSync(stubPath, 0o755);
  return { dir, path: stubPath };
}

describe("dist/ccmd.mjs integration (Bun & Node)", () => {
  const runtimes: Array<{ name: string; bin: string }> = [
    { name: "bun", bin: process.execPath },
    { name: "node", bin: NODE_BIN },
  ];
  const claudeStub = makeClaudeStub();
  const codexStub = makeCodexStub();

  for (const rt of runtimes) {
    test(`${rt.name}: --help, auth help, and --version exit 0 without token`, () => {
      const help = spawnSync(rt.bin, [DIST_CLI, "--help"], {
        env: buildTestEnv({ COMMAND_CODE_KEYCHAIN_SERVICE: "__ccmd_none__" }),
        encoding: "utf8",
      });
      expect(help.status).toBe(0);
      expect(help.stdout).toContain("auth set");
      expect(help.stdout).toContain("--zdr");

      const authHelp = spawnSync(rt.bin, [DIST_CLI, "auth", "help"], {
        env: buildTestEnv({}),
        encoding: "utf8",
      });
      expect(authHelp.status).toBe(0);
      expect(authHelp.stdout).toContain("Usage: ccmd auth");

      const ver = spawnSync(rt.bin, [DIST_CLI, "--version"], {
        env: buildTestEnv({ COMMAND_CODE_KEYCHAIN_SERVICE: "__ccmd_none__" }),
        encoding: "utf8",
      });
      expect(ver.status).toBe(0);
      expect(ver.stdout.trim()).toBe(`ccmd ${PKG_JSON.version}`);
    });

    test(`${rt.name}: missing token exits 1 and auth status resolves COMMAND_CODE_API_KEY and auth.json fallback without leaking`, () => {
      const emptyHome = path.join(TMP_DIR, `missing-home-${rt.name}`);
      fs.mkdirSync(emptyHome, { recursive: true });
      const missing = spawnSync(rt.bin, [DIST_CLI, "--dry-run"], {
        env: buildTestEnv({
          HOME: emptyHome,
          USERPROFILE: emptyHome,
          COMMAND_CODE_KEYCHAIN_SERVICE: `__ccmd_nonexistent_${process.pid}__`,
          COMMAND_CODE_SECRET_SERVICE: `__ccmd_nonexistent_${process.pid}__`,
          COMMAND_CODE_PASS_ENTRY: `__ccmd_nonexistent_${process.pid}__`,
          COMMAND_CODE_SECRET_NAME: `__ccmd_nonexistent_${process.pid}__`,
        }),
        encoding: "utf8",
      });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("no Command Code token found");

      const status = spawnSync(rt.bin, [DIST_CLI, "auth", "status"], {
        env: buildTestEnv({
          HOME: emptyHome,
          USERPROFILE: emptyHome,
          COMMAND_CODE_API_KEY: "official-api-key-888",
        }),
        encoding: "utf8",
      });
      expect(status.status).toBe(0);
      expect(status.stdout).toContain("status: configured");
      expect(status.stdout).toContain("env:COMMAND_CODE_API_KEY");
      expect(status.stdout).not.toContain("official-api-key-888");

      const cmdHome = path.join(TMP_DIR, `auth-fallback-home-${rt.name}`);
      fs.mkdirSync(path.join(cmdHome, ".commandcode"), { recursive: true });
      fs.writeFileSync(
        path.join(cmdHome, ".commandcode", "auth.json"),
        JSON.stringify({ apiKey: "cmd-json-secret-444" }),
        "utf8",
      );
      const cxStatus = spawnSync(rt.bin, [DIST_CX_CLI, "auth", "status"], {
        env: buildTestEnv({
          HOME: cmdHome,
          USERPROFILE: cmdHome,
          COMMAND_CODE_KEYCHAIN_SERVICE: `__ccmd_nonexistent_${process.pid}__`,
          COMMAND_CODE_SECRET_SERVICE: `__ccmd_nonexistent_${process.pid}__`,
          COMMAND_CODE_PASS_ENTRY: `__ccmd_nonexistent_${process.pid}__`,
          COMMAND_CODE_SECRET_NAME: `__ccmd_nonexistent_${process.pid}__`,
        }),
        encoding: "utf8",
      });
      expect(cxStatus.status).toBe(0);
      expect(cxStatus.stdout).toContain("cmd-cli-auth(~/.commandcode/auth.json)");
      expect(cxStatus.stdout).not.toContain("cmd-json-secret-444");
    }, 30_000);

    test(`${rt.name}: --dry-run clears ANTHROPIC_CUSTOM_HEADERS, redacts opt-in headers, does not force 1M context`, () => {
      const secret = "ccmd-bundle-secret-777888";
      const res = spawnSync(
        rt.bin,
        [
          DIST_CLI,
          "--dry-run",
          "--model=deepseek/deepseek-v4-flash",
          "--effort",
          "high",
          "--zdr",
          "--",
          "doctor",
        ],
        {
          env: buildTestEnv({
            COMMAND_CODE_TOKEN: secret,
            ANTHROPIC_API_KEY: "old-key",
            ANTHROPIC_CUSTOM_HEADERS: "x-corp: leaked-corp-value",
            COMMAND_CODE_CUSTOM_HEADERS: "x-custom: opt-in-secret",
          }),
          encoding: "utf8",
        },
      );
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("ANTHROPIC_AUTH_TOKEN='<redacted>'");
      expect(res.stdout).toContain("CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1");
      expect(res.stdout).toContain("ANTHROPIC_CUSTOM_HEADERS");
      expect(res.stdout).toContain("x-custom: <redacted>");
      expect(res.stdout).toContain("x-cmd-zdr: 1");
      expect(res.stdout).not.toContain("leaked-corp-value");
      expect(res.stdout).not.toContain("opt-in-secret");
      expect(res.stdout).not.toContain("CLAUDE_CODE_MAX_CONTEXT_TOKENS=1000000");
      expect(res.stdout).toContain("CLAUDE_CODE_EFFORT_LEVEL=high");
      expect(res.stdout).toContain("ANTHROPIC_DEFAULT_FABLE_MODEL=deepseek/deepseek-v4-flash");
      expect(res.stdout).toContain("exec claude doctor");
      expect(res.stdout).not.toContain(secret);
      expect(res.stderr).not.toContain(secret);
    });

    test(`${rt.name}: spawns claude with isolation env, tricky args matrix, fallback discovery, and exit code 42`, () => {
      const secret = "ccmd-real-exec-secret-123";
      const customUrl = "https://proxy.example.test/provider";
      const trickyArgs = [
        "mcp",
        "add",
        "foo",
        "--",
        "a & b | c",
        'quote "x" %PATH% !^()',
        "caf\u00e9",
        "",
      ];
      const run = spawnSync(
        rt.bin,
        [
          DIST_CLI,
          "--model",
          "deepseek/deepseek-v4-flash",
          "--context-window",
          "200k",
          "--reasoning-effort=xhigh",
          "--zdr",
          ...trickyArgs,
        ],
        {
          env: buildTestEnv(
            {
              COMMAND_CODE_TOKEN: secret,
              COMMAND_CODE_BASE_URL: customUrl,
              ANTHROPIC_API_KEY: "sk-ant-old",
              ANTHROPIC_CUSTOM_HEADERS: "x-corp: should-be-cleared",
              CLAUDE_CODE_OAUTH_TOKEN: "oauth-old",
              CLAUDE_CODE_USE_GATEWAY_AUTH: "1",
              CLAUDE_CODE_OAUTH_REFRESH_TOKEN: "refresh-old",
              ANTHROPIC_ORGANIZATION_ID: "org-old",
              CLAUDE_CODE_SESSIONS_OAUTH_TOKEN: "sess-old",
              EXPECT_TOKEN: secret,
              STUB_EXIT: "0",
            },
            [claudeStub.dir],
          ),
          encoding: "utf8",
        },
      );
      expect(run.status).toBe(0);
      expect(run.stdout).toContain(`BASE_URL=${customUrl}`);
      expect(run.stdout).toContain("AUTH_TOKEN_MATCH=YES");
      expect(run.stdout).toContain("API_KEY_STATE=\n");
      expect(run.stdout).toContain("OAUTH_STATE=\n");
      expect(run.stdout).toContain("GATEWAY_AUTH_STATE=\n");
      expect(run.stdout).toContain("OAUTH_REFRESH_STATE=\n");
      expect(run.stdout).toContain("ORG_ID_STATE=\n");
      expect(run.stdout).toContain("SESSIONS_OAUTH_STATE=\n");
      expect(run.stdout).toContain("SECURE_STORAGE=");
      expect(run.stdout).toContain(path.join("ccmd", "claude-secure-storage"));
      expect(run.stdout).not.toContain("SECURE_STORAGE=<UNSET>");
      expect(run.stdout).toContain("HOST_MANAGED=1");
      expect(run.stdout).toContain("GW_DISCOVERY=1");
      expect(run.stdout).toContain("CUSTOM_HEADERS=x-cmd-zdr: 1");
      expect(run.stdout).not.toContain("should-be-cleared");
      expect(run.stdout).toContain("MAX_CONTEXT=200000");
      expect(run.stdout).toContain("AUTO_COMPACT=200000");
      expect(run.stdout).toContain("EFFORT=xhigh");
      for (let i = 0; i < trickyArgs.length; i++) {
        expect(run.stdout).toContain(`ARG[${i}]=${JSON.stringify(trickyArgs[i])}`);
      }

      const fallbackHome = path.join(TMP_DIR, `fallback-home-${rt.name}`);
      makeClaudeStub(path.join(fallbackHome, ".claude", "local"));
      const fallbackRun = spawnSync(rt.bin, [DIST_CLI], {
        env: buildTestEnv({
          HOME: fallbackHome,
          USERPROFILE: fallbackHome,
          COMMAND_CODE_TOKEN: secret,
          EXPECT_TOKEN: secret,
          STUB_EXIT: "42",
        }),
        encoding: "utf8",
      });
      expect(fallbackRun.status).toBe(42);
    });

    test(`${rt.name}: codex --dry-run and end-to-end spawn isolate env, pass -c overrides, and propagate exit 42`, () => {
      const secret = "ccmd-codex-e2e-secret-555";
      const dry = spawnSync(
        rt.bin,
        [
          DIST_CLI,
          "codex",
          "--dry-run",
          "--model",
          "gpt-5.3-codex",
          "--effort",
          "high",
          "--zdr",
          "exec",
          "hello",
        ],
        {
          env: buildTestEnv({
            COMMAND_CODE_TOKEN: secret,
            COMMAND_CODE_CUSTOM_HEADERS: "x-tenant: secret-hdr-9",
          }),
          encoding: "utf8",
        },
      );
      expect(dry.status).toBe(0);
      expect(dry.stdout).toContain("CCMD_CODEX_API_KEY='<redacted>'");
      expect(dry.stdout).toContain("CCMD_CODEX_SECRET_HEADER_0='<redacted>'  # (x-tenant)");
      expect(dry.stdout).toContain("wire_api=\"responses\"");
      expect(dry.stdout).toContain("https://api.commandcode.ai/provider/v1");
      expect(dry.stdout).not.toContain(secret);
      expect(dry.stdout).not.toContain("secret-hdr-9");

      const run = spawnSync(
        rt.bin,
        [
          DIST_CLI,
          "codex",
          "--model",
          "gpt-5.3-codex",
          "--pin-tiers",
          "--effort",
          "xhigh",
          "--zdr",
          "exec",
          "a & b",
          "caf\u00e9",
        ],
        {
          env: buildTestEnv(
            {
              COMMAND_CODE_TOKEN: secret,
              OPENAI_API_KEY: "old-openai-key",
              OPENAI_BASE_URL: "https://old.openai.example",
              CODEX_API_KEY: "old-codex-key",
              COMMAND_CODE_CUSTOM_HEADERS: "x-tenant: real-hdr-value",
              EXPECT_TOKEN: secret,
              STUB_EXIT: "42",
            },
            [codexStub.dir],
          ),
          encoding: "utf8",
        },
      );
      expect(run.status).toBe(42);
      expect(run.stdout).toContain("CODEX_KEY_MATCH=YES");
      expect(run.stdout).toContain("OPENAI_API_KEY_STATE=\n");
      expect(run.stdout).toContain("OPENAI_BASE_URL_STATE=\n");
      expect(run.stdout).toContain("CODEX_API_KEY_STATE=\n");
      expect(run.stdout).toContain("HEADER_0=real-hdr-value");
      expect(run.stdout).toContain('model_provider=\\"ccmd\\"');
      expect(run.stdout).toContain('model_providers.ccmd.env_http_headers.x-tenant=\\"CCMD_CODEX_SECRET_HEADER_0\\"');
      expect(run.stdout).toContain('review_model=\\"gpt-5.3-codex\\"');
      expect(run.stdout).toContain('agents.default_subagent_model=\\"gpt-5.3-codex\\"');
      expect(run.stdout).toContain('"exec"');
      expect(run.stdout).toContain('"a & b"');
      expect(run.stdout).toContain('"café"');
      const argLines = run.stdout
        .split("\n")
        .filter((l) => l.startsWith("ARG["))
        .join("\n");
      expect(argLines).not.toContain("real-hdr-value");
    });

    test(`${rt.name}: dist/cxmd.mjs defaults to Codex for --version, --help, --dry-run, doctor, and spawn`, () => {
      const secret = "cxmd-e2e-secret-909";
      const ver = spawnSync(rt.bin, [DIST_CX_CLI, "--version"], {
        env: buildTestEnv({}),
        encoding: "utf8",
      });
      expect(ver.status).toBe(0);
      expect(ver.stdout.trim()).toBe(`cxmd ${PKG_JSON.version}`);

      const help = spawnSync(rt.bin, [DIST_CX_CLI, "--help"], {
        env: buildTestEnv({}),
        encoding: "utf8",
      });
      expect(help.status).toBe(0);
      expect(help.stdout).toContain(`cxmd ${PKG_JSON.version} - Route OpenAI Codex CLI`);
      expect(help.stdout).toContain("cxmd -- doctor");

      const dry = spawnSync(
        rt.bin,
        [DIST_CX_CLI, "--dry-run", "--model", "gpt-5.3-codex", "--effort", "ultra", "exec", "hi"],
        {
          env: buildTestEnv({
            COMMAND_CODE_TOKEN: secret,
            COMMAND_CODE_CUSTOM_HEADERS: "x-tenant: cx-secret-hdr",
          }),
          encoding: "utf8",
        },
      );
      expect(dry.status).toBe(0);
      expect(dry.stdout).toContain("# cxmd dry-run (no command executed)");
      expect(dry.stdout).toContain("exec codex");
      expect(dry.stdout).toContain("model_reasoning_effort=\"ultra\"");
      expect(dry.stdout).not.toContain(secret);
      expect(dry.stdout).not.toContain("cx-secret-hdr");

      const doc = spawnSync(rt.bin, [DIST_CX_CLI, "doctor", "--offline", "--json"], {
        env: buildTestEnv({ COMMAND_CODE_TOKEN: secret }, [codexStub.dir]),
        encoding: "utf8",
      });
      expect(doc.status).toBe(0);
      const report = JSON.parse(doc.stdout) as { target: string; ok: boolean };
      expect(report.target).toBe("codex");
      expect(report.ok).toBe(true);
      expect(doc.stdout).not.toContain(secret);

      const run = spawnSync(
        rt.bin,
        [DIST_CX_CLI, "--model", "gpt-5.3-codex", "--effort", "high", "exec", "hello"],
        {
          env: buildTestEnv(
            {
              COMMAND_CODE_TOKEN: secret,
              OPENAI_API_KEY: "hostile-openai",
              CODEX_API_KEY: "hostile-codex",
              CODEX_ACCESS_TOKEN: "hostile-access",
              OPENAI_IDENTITY_TOKEN_FILE: "/tmp/hostile-id",
              CODEX_EXEC_SERVER_URL: "http://127.0.0.1:9",
              COMMAND_CODE_CUSTOM_HEADERS: "x-tenant: cx-hdr-val",
              EXPECT_TOKEN: secret,
              STUB_EXIT: "0",
            },
            [codexStub.dir],
          ),
          encoding: "utf8",
        },
      );
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("CODEX_KEY_MATCH=YES");
      expect(run.stdout).toContain("CODEX_ACCESS_TOKEN_STATE=\n");
      expect(run.stdout).toContain("IDENTITY_FILE_STATE=\n");
      expect(run.stdout).toContain("EXEC_SERVER_STATE=\n");
      expect(run.stdout).toContain("HEADER_0=cx-hdr-val");
      expect(run.stdout).toContain("features.apps=false");
      expect(run.stdout).toContain("features.daemon_auto_start=false");
      expect(run.stdout).toContain("requires_openai_auth=false");

      // Ambiguous `cxmd claude` warns on stderr; `cxmd -- claude` silences it
      const ambWarn = spawnSync(rt.bin, [DIST_CX_CLI, "claude"], {
        env: buildTestEnv({ COMMAND_CODE_TOKEN: secret, EXPECT_TOKEN: secret }, [codexStub.dir]),
        encoding: "utf8",
      });
      expect(ambWarn.status).toBe(0);
      expect(ambWarn.stderr).toContain("ccmd claude");

      // Bun's script runner consumes a single `--` before JS sees process.argv
      // (Node and compiled Bun binaries preserve `--`).
      if (rt.name === "node") {
        const ambQuiet = spawnSync(rt.bin, [DIST_CX_CLI, "--", "claude"], {
          env: buildTestEnv({ COMMAND_CODE_TOKEN: secret, EXPECT_TOKEN: secret }, [codexStub.dir]),
          encoding: "utf8",
        });
        expect(ambQuiet.status).toBe(0);
        expect(ambQuiet.stderr).not.toContain("warning:");
      }
    });
  }
});

describe("package metadata & installer sanity", () => {
  test("package.json targets Node >= 22, exposes ccmd & cxmd, and dist versions match", () => {
    expect(PKG_JSON.engines.node).toBe(">=22");
    expect(PKG_JSON.bin.ccmd).toBe("dist/ccmd.mjs");
    expect(PKG_JSON.bin.cxmd).toBe("dist/cxmd.mjs");
    expect(PKG_JSON.bin.useccmd).toBe("dist/ccmd.mjs");
    const distVer = spawnSync(NODE_BIN, [DIST_CLI, "--version"], {
      encoding: "utf8",
    });
    expect(distVer.status).toBe(0);
    expect(distVer.stdout.trim()).toBe(`ccmd ${PKG_JSON.version}`);

    const cxVer = spawnSync(NODE_BIN, [DIST_CX_CLI, "--version"], {
      encoding: "utf8",
    });
    expect(cxVer.status).toBe(0);
    expect(cxVer.stdout.trim()).toBe(`cxmd ${PKG_JSON.version}`);

    if (!IS_WIN) {
      const shCheck = spawnSync("sh", ["-n", INSTALL_SH], { encoding: "utf8" });
      expect(shCheck.status).toBe(0);

      const help = spawnSync("sh", [INSTALL_SH, "--help"], { encoding: "utf8" });
      expect(help.status).toBe(0);
      expect(help.stdout).toContain("--no-modify-path");
      expect(help.stdout).toContain("cxmd");
    }
  });

  if (!IS_WIN) {
    test("scripts/install.sh installs ccmd + cxmd hardlink, configures PATH idempotently, respects --no-modify-path, supports fish, and rejects bad SHA256", () => {
      const mockDir = path.join(TMP_DIR, "install-mock-bin");
      fs.mkdirSync(mockDir, { recursive: true });
      const payload = Buffer.from("#!/bin/sh\necho mock-bin\n", "utf8");
      const validHash = createHash("sha256").update(payload).digest("hex");
      const payloadFile = path.join(TMP_DIR, "install-mock-payload");
      fs.writeFileSync(payloadFile, payload);
      const lastAssetFile = path.join(TMP_DIR, "install-last-asset");

      const fakeCurl = path.join(mockDir, "curl");
      fs.writeFileSync(
        fakeCurl,
        `#!/bin/sh
set -eu
url=""
dest=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o)
      dest="$2"
      shift 2
      ;;
    --proto|--proto-redir)
      shift 2
      ;;
    --)
      shift
      url="$1"
      shift
      ;;
    -*)
      shift
      ;;
    *)
      url="$1"
      shift
      ;;
  esac
done
name="$(basename "$url")"
case "$name" in
  SHA256SUMS.txt)
    asset="$(cat ${shellQuote(lastAssetFile)})"
    if [ "\${MOCK_BAD_SHA:-0}" = "1" ]; then
      printf '%s  %s\\n' "0000000000000000000000000000000000000000000000000000000000000000" "$asset" > "$dest"
    else
      printf '%s  %s\\n' ${shellQuote(validHash)} "$asset" > "$dest"
    fi
    ;;
  *)
    printf '%s' "$name" > ${shellQuote(lastAssetFile)}
    cp ${shellQuote(payloadFile)} "$dest"
    ;;
esac
`,
        "utf8",
      );
      fs.chmodSync(fakeCurl, 0o755);

      const baseEnv = {
        PATH: `${mockDir}:/usr/bin:/bin`,
      };

      // 1. zsh install + idempotency
      const zshHome = path.join(TMP_DIR, "install-zsh-home");
      fs.mkdirSync(zshHome, { recursive: true });
      const firstRun = spawnSync("sh", [INSTALL_SH], {
        env: { ...baseEnv, HOME: zshHome, SHELL: "/bin/zsh" },
        encoding: "utf8",
      });
      expect(firstRun.status).toBe(0);
      const binCcmd = path.join(zshHome, ".local", "bin", "ccmd");
      const binCxmd = path.join(zshHome, ".local", "bin", "cxmd");
      expect(fs.existsSync(binCcmd)).toBe(true);
      expect(fs.existsSync(binCxmd)).toBe(true);
      const statCcmd = fs.statSync(binCcmd);
      const statCxmd = fs.statSync(binCxmd);
      expect(statCcmd.mode & 0o111).toBeGreaterThan(0);
      expect(statCxmd.mode & 0o111).toBeGreaterThan(0);
      expect(statCcmd.ino).toBe(statCxmd.ino);
      expect(firstRun.stdout).toContain("ccmd");
      expect(firstRun.stdout).toContain("ccmd claude");
      expect(firstRun.stdout).toContain("cxmd");
      expect(firstRun.stdout).toContain("ccmd codex");
      expect(firstRun.stdout).toContain("ccmd auth set");

      const secondRun = spawnSync("sh", [INSTALL_SH], {
        env: { ...baseEnv, HOME: zshHome, SHELL: "/bin/zsh" },
        encoding: "utf8",
      });
      expect(secondRun.status).toBe(0);
      const zshrc = fs.readFileSync(path.join(zshHome, ".zshrc"), "utf8");
      expect(zshrc.match(/# ccmd \(ccmd \/ cxmd\)/g)?.length).toBe(1);
      expect(zshrc.match(/export PATH="\$HOME\/\.local\/bin:\$PATH"/g)?.length).toBe(1);

      // 2. --no-modify-path leaves profile untouched and prints manual instructions
      const noModHome = path.join(TMP_DIR, "install-nomod-home");
      fs.mkdirSync(noModHome, { recursive: true });
      const noModRun = spawnSync("sh", [INSTALL_SH, "--no-modify-path"], {
        env: { ...baseEnv, HOME: noModHome, SHELL: "/bin/zsh" },
        encoding: "utf8",
      });
      expect(noModRun.status).toBe(0);
      expect(fs.existsSync(path.join(noModHome, ".local", "bin", "ccmd"))).toBe(true);
      expect(fs.existsSync(path.join(noModHome, ".local", "bin", "cxmd"))).toBe(true);
      expect(fs.existsSync(path.join(noModHome, ".zshrc"))).toBe(false);
      expect(noModRun.stdout).toContain("export PATH=");

      // 3. fish writes conf.d/ccmd.fish with fish_add_path
      const fishHome = path.join(TMP_DIR, "install-fish-home");
      fs.mkdirSync(fishHome, { recursive: true });
      const fishRun = spawnSync("sh", [INSTALL_SH], {
        env: { ...baseEnv, HOME: fishHome, SHELL: "/usr/bin/fish" },
        encoding: "utf8",
      });
      expect(fishRun.status).toBe(0);
      const fishConf = fs.readFileSync(
        path.join(fishHome, ".config", "fish", "conf.d", "ccmd.fish"),
        "utf8",
      );
      expect(fishConf).toContain("fish_add_path");

      // 4. SHA256 mismatch aborts without installing binaries
      const badHome = path.join(TMP_DIR, "install-badsha-home");
      fs.mkdirSync(badHome, { recursive: true });
      const badRun = spawnSync("sh", [INSTALL_SH], {
        env: { ...baseEnv, HOME: badHome, SHELL: "/bin/zsh", MOCK_BAD_SHA: "1" },
        encoding: "utf8",
      });
      expect(badRun.status).not.toBe(0);
      expect(badRun.stderr).toContain("SHA256 mismatch");
      expect(fs.existsSync(path.join(badHome, ".local", "bin", "ccmd"))).toBe(false);
      expect(fs.existsSync(path.join(badHome, ".local", "bin", "cxmd"))).toBe(false);

      // 5. Rejects literal ~/... in --dir
      const tildeRun = spawnSync("sh", [INSTALL_SH, "--dir", "~/badbin"], {
        env: { ...baseEnv, HOME: badHome, SHELL: "/bin/zsh" },
        encoding: "utf8",
      });
      expect(tildeRun.status).not.toBe(0);
      expect(tildeRun.stderr).toContain("literal '~'");

      // 6. Relative --dir is canonicalized to absolute path, and moving --dir still appends even if # ccmd comment exists
      const relHome = path.join(TMP_DIR, "install-rel-home");
      fs.mkdirSync(relHome, { recursive: true });
      fs.writeFileSync(
        path.join(relHome, ".zshrc"),
        '# ccmd (ccmd / cxmd)\nexport PATH="/old/bin:$PATH"\n',
        "utf8",
      );
      const relRun = spawnSync("sh", [INSTALL_SH, "--dir", "relbin", "--version", "0.1.0"], {
        cwd: relHome,
        env: { ...baseEnv, HOME: relHome, SHELL: "/bin/zsh" },
        encoding: "utf8",
      });
      expect(relRun.status).toBe(0);
      expect(relRun.stdout).toContain("releases/download/v0.1.0/");
      const expectedAbsDir = path.join(fs.realpathSync(relHome), "relbin");
      const relZshrc = fs.readFileSync(path.join(relHome, ".zshrc"), "utf8");
      expect(relZshrc).toContain(`export PATH="${expectedAbsDir}:$PATH"`);

      // 7. Failing post-install --version sanity check exits non-zero
      const brokenPayload = Buffer.from("#!/bin/sh\nexit 1\n", "utf8");
      const brokenHash = createHash("sha256").update(brokenPayload).digest("hex");
      const brokenDir = path.join(TMP_DIR, "install-broken-mock");
      fs.mkdirSync(brokenDir, { recursive: true });
      const brokenPayloadFile = path.join(brokenDir, "payload");
      fs.writeFileSync(brokenPayloadFile, brokenPayload);
      const brokenCurl = path.join(brokenDir, "curl");
      fs.writeFileSync(
        brokenCurl,
        `#!/bin/sh
set -eu
url=""; dest=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) dest="$2"; shift 2;;
    --proto|--proto-redir) shift 2;;
    --) shift; url="$1"; shift;;
    -*) shift;;
    *) url="$1"; shift;;
  esac
done
case "$(basename "$url")" in
  SHA256SUMS.txt) printf '%s  %s\\n' ${shellQuote(brokenHash)} "$(cat ${shellQuote(lastAssetFile)})" > "$dest";;
  *) printf '%s' "$(basename "$url")" > ${shellQuote(lastAssetFile)}; cp ${shellQuote(brokenPayloadFile)} "$dest";;
esac
`,
        "utf8",
      );
      fs.chmodSync(brokenCurl, 0o755);
      const brokenHome = path.join(TMP_DIR, "install-broken-home");
      fs.mkdirSync(path.join(brokenHome, ".local", "bin"), { recursive: true });
      const existingBin = path.join(brokenHome, ".local", "bin", "ccmd");
      fs.writeFileSync(existingBin, "#!/bin/sh\necho existing-ok\n", "utf8");
      fs.chmodSync(existingBin, 0o755);
      const brokenRun = spawnSync("sh", [INSTALL_SH], {
        env: { PATH: `${brokenDir}:/usr/bin:/bin`, HOME: brokenHome, SHELL: "/bin/zsh" },
        encoding: "utf8",
      });
      expect(brokenRun.status).not.toBe(0);
      expect(brokenRun.stderr).toContain("sanity check");
      expect(fs.readFileSync(existingBin, "utf8")).toContain("existing-ok");

      // 8. profile_has_dir does not falsely match `.local/bin2`, and CDPATH does not corrupt relative --dir
      const bin2Home = path.join(TMP_DIR, "install-bin2-home");
      fs.mkdirSync(bin2Home, { recursive: true });
      fs.writeFileSync(
        path.join(bin2Home, ".zshrc"),
        'export PATH="$HOME/.local/bin2:$PATH"\n',
        "utf8",
      );
      const bin2Run = spawnSync("sh", [INSTALL_SH], {
        env: { ...baseEnv, HOME: bin2Home, SHELL: "/bin/zsh" },
        encoding: "utf8",
      });
      expect(bin2Run.status).toBe(0);
      expect(fs.readFileSync(path.join(bin2Home, ".zshrc"), "utf8")).toContain(
        'export PATH="$HOME/.local/bin:$PATH"',
      );

      const cdpathHome = path.join(TMP_DIR, "install-cdpath-home");
      const cdpathParent = path.join(TMP_DIR, "install-cdpath-parent");
      fs.mkdirSync(path.join(cdpathParent, "relcd"), { recursive: true });
      fs.mkdirSync(cdpathHome, { recursive: true });
      const cdpathRun = spawnSync("sh", [INSTALL_SH, "--dir", "relcd"], {
        cwd: cdpathHome,
        env: { ...baseEnv, HOME: cdpathHome, SHELL: "/bin/zsh", CDPATH: cdpathParent },
        encoding: "utf8",
      });
      expect(cdpathRun.status).toBe(0);
      const expectedCdDir = path.join(fs.realpathSync(cdpathHome), "relcd");
      expect(fs.readFileSync(path.join(cdpathHome, ".zshrc"), "utf8")).toContain(
        `export PATH="${expectedCdDir}:$PATH"`,
      );
    });
  }
});
