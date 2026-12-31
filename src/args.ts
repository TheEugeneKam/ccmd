import process from "node:process";
import {
  CODEX_EFFORT_LEVELS,
  type CodexEffortLevel,
  parseCodexEffortLevel,
} from "./codex";
import type { CompletionShell } from "./completions";
import {
  EFFORT_LEVELS,
  type EffortLevel,
  parseContextWindow,
  parseEffortLevel,
} from "./env";

export type CliProgram = "ccmd" | "cxmd";
export type AuthSubcommand = "set" | "import" | "status" | "clear" | "help";
export type ModelsTarget = "claude" | "codex" | "all";
export type DoctorTarget = "claude" | "codex";

export interface ParseArgsOptions {
  defaultTarget?: "claude" | "codex";
  program?: CliProgram;
}

export function detectProgramName(
  argv: readonly string[] = process.argv,
  execPath: string = process.execPath,
  globalObj: Record<string, unknown> = globalThis as Record<string, unknown>,
  argv0: string | undefined = process.argv0,
): CliProgram {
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

export type ParseResult =
  | { kind: "help" }
  | { kind: "codex-help" }
  | { kind: "version" }
  | { kind: "auth"; subcommand: AuthSubcommand; openBrowser?: boolean }
  | { kind: "models"; target: ModelsTarget; json: boolean; help: boolean }
  | { kind: "usage"; json: boolean; help: boolean }
  | { kind: "doctor"; target: DoctorTarget; offline: boolean; json: boolean; help: boolean }
  | { kind: "completions"; shell: CompletionShell | null; help: boolean }
  | { kind: "error"; message: string; exitCode: number }
  | {
      kind: "run";
      dryRun: boolean;
      model: string | null;
      haikuModel: string | null;
      subagentModel: string | null;
      pinTiers: boolean;
      zdr: boolean;
      contextWindow: string | null;
      effort: EffortLevel | null;
      claudeArgs: string[];
    }
  | {
      kind: "codex";
      dryRun: boolean;
      model: string | null;
      subagentModel: string | null;
      reviewModel: string | null;
      pinTiers: boolean;
      zdr: boolean;
      contextWindow: string | null;
      effort: CodexEffortLevel | null;
      codexArgs: string[];
    };

function parseValueFlag(
  argv: readonly string[],
  index: number,
  flag: string,
  placeholder = "<id>",
): { ok: true; value: string; nextIndex: number } | { ok: false; message: string } {
  const arg = argv[index] ?? "";
  if (arg === flag) {
    const next = argv[index + 1];
    // A following flag means the value was omitted; swallowing it would silently
    // drop options such as --zdr. Use `--flag=<value>` for values starting with "-".
    if (next === undefined || next.length === 0 || next.startsWith("-")) {
      return {
        ok: false,
        message: `missing value for ${flag} (use ${flag} ${placeholder} or ${flag}=${placeholder})`,
      };
    }
    return { ok: true, value: next, nextIndex: index + 1 };
  }

  const val = arg.slice(flag.length + 1);
  if (val.length === 0) {
    return {
      ok: false,
      message: `empty value for ${flag}= (use ${flag}=${placeholder})`,
    };
  }
  return { ok: true, value: val, nextIndex: index };
}

function parseClaudeArgs(argv: readonly string[]): ParseResult {
  let dryRun = false;
  let model: string | null = null;
  let haikuModel: string | null = null;
  let subagentModel: string | null = null;
  let pinTiers = false;
  let zdr = false;
  let contextWindow: string | null = null;
  let effort: EffortLevel | null = null;
  const claudeArgs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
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
          exitCode: 2,
        };
      }
      contextWindow = parsed.value;
      i = parsed.nextIndex;
      continue;
    }

    if (
      arg === "--effort" ||
      arg.startsWith("--effort=") ||
      arg === "--reasoning-effort" ||
      arg.startsWith("--reasoning-effort=")
    ) {
      const flag = arg.startsWith("--reasoning-effort")
        ? "--reasoning-effort"
        : "--effort";
      const parsed = parseValueFlag(argv, i, flag, "<level>");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      const level = parseEffortLevel(parsed.value);
      if (level === null) {
        return {
          kind: "error",
          message: `invalid ${flag} value '${parsed.value}' (expected ${EFFORT_LEVELS.join(", ")})`,
          exitCode: 2,
        };
      }
      effort = level;
      i = parsed.nextIndex;
      continue;
    }

    if (arg === "--") {
      for (let j = i + 1; j < argv.length; j++) {
        const rest = argv[j];
        if (rest !== undefined) {
          claudeArgs.push(rest);
        }
      }
      break;
    }

    // Stop intercepting ccmd options at the first Claude Code argument so
    // flags like `-h`, `-V`, and mid-command `--` pass through verbatim.
    claudeArgs.push(arg);
    for (let j = i + 1; j < argv.length; j++) {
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
      exitCode: 2,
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
    claudeArgs,
  };
}

function parseCodexArgs(argv: readonly string[]): ParseResult {
  let dryRun = false;
  let model: string | null = null;
  let subagentModel: string | null = null;
  let reviewModel: string | null = null;
  let pinTiers = false;
  let zdr = false;
  let contextWindow: string | null = null;
  let effort: CodexEffortLevel | null = null;
  const codexArgs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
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
          exitCode: 2,
        };
      }
      contextWindow = parsed.value;
      i = parsed.nextIndex;
      continue;
    }

    if (
      arg === "--effort" ||
      arg.startsWith("--effort=") ||
      arg === "--reasoning-effort" ||
      arg.startsWith("--reasoning-effort=")
    ) {
      const flag = arg.startsWith("--reasoning-effort")
        ? "--reasoning-effort"
        : "--effort";
      const parsed = parseValueFlag(argv, i, flag, "<level>");
      if (!parsed.ok) {
        return { kind: "error", message: parsed.message, exitCode: 2 };
      }
      const level = parseCodexEffortLevel(parsed.value);
      if (level === null) {
        return {
          kind: "error",
          message: `invalid ${flag} value '${parsed.value}' (expected ${CODEX_EFFORT_LEVELS.join(", ")})`,
          exitCode: 2,
        };
      }
      effort = level;
      i = parsed.nextIndex;
      continue;
    }

    if (arg === "--") {
      for (let j = i + 1; j < argv.length; j++) {
        const rest = argv[j];
        if (rest !== undefined) {
          codexArgs.push(rest);
        }
      }
      break;
    }

    codexArgs.push(arg);
    for (let j = i + 1; j < argv.length; j++) {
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
      exitCode: 2,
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
    codexArgs,
  };
}

export function parseArgs(
  argv: readonly string[],
  options?: ParseArgsOptions,
): ParseResult {
  const defaultTarget: "claude" | "codex" =
    options?.defaultTarget ?? (options?.program === "cxmd" ? "codex" : "claude");
  const prog: CliProgram =
    options?.program ?? (defaultTarget === "codex" ? "cxmd" : "ccmd");
  const first = argv[0];

  if (first === "auth") {
    const sub = argv[1];
    if (sub === undefined || sub === "help" || sub === "-h" || sub === "--help") {
      return { kind: "auth", subcommand: "help" };
    }
    if (sub === "set") {
      let openBrowser = false;
      for (let i = 2; i < argv.length; i++) {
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
          exitCode: 2,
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
          exitCode: 2,
        };
      }
      return { kind: "auth", subcommand: sub };
    }
    return {
      kind: "error",
      message: `unknown auth subcommand '${sub}' (expected set, import, status, or clear)`,
      exitCode: 2,
    };
  }

  if (first === "models") {
    let target: ModelsTarget | null = null;
    let json = false;
    let help = false;
    const setTarget = (next: ModelsTarget): ParseResult | null => {
      if (target !== null && target !== next) {
        return {
          kind: "error",
          message: "cannot combine --claude, --codex, and --all (choose one)",
          exitCode: 2,
        };
      }
      target = next;
      return null;
    };
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === undefined) {
        continue;
      }
      if (arg === "-h" || arg === "--help") {
        help = true;
      } else if (arg === "--all") {
        const err = setTarget("all");
        if (err !== null) return err;
      } else if (arg === "--codex") {
        const err = setTarget("codex");
        if (err !== null) return err;
      } else if (arg === "--claude") {
        const err = setTarget("claude");
        if (err !== null) return err;
      } else if (arg === "--json") {
        json = true;
      } else {
        return {
          kind: "error",
          message: `unknown option for models: ${arg} (see '${prog} models --help')`,
          exitCode: 2,
        };
      }
    }
    return { kind: "models", target: target ?? defaultTarget, json, help };
  }

  if (first === "usage") {
    const flags = argv.slice(1);
    const unknown = flags.find((arg) => !["--json", "-h", "--help"].includes(arg));
    if (unknown !== undefined) {
      return {
        kind: "error",
        message: `unknown option for usage: ${unknown} (see '${prog} usage --help')`,
        exitCode: 2,
      };
    }
    return {
      kind: "usage",
      json: flags.includes("--json"),
      help: flags.includes("-h") || flags.includes("--help"),
    };
  }

  if (first === "doctor") {
    let target: DoctorTarget | null = null;
    let offline = false;
    let json = false;
    let help = false;
    const setTarget = (next: DoctorTarget): ParseResult | null => {
      if (target !== null && target !== next) {
        return {
          kind: "error",
          message: "cannot combine --claude and --codex (choose one)",
          exitCode: 2,
        };
      }
      target = next;
      return null;
    };
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === undefined) {
        continue;
      }
      if (arg === "-h" || arg === "--help") {
        help = true;
      } else if (arg === "--codex") {
        const err = setTarget("codex");
        if (err !== null) return err;
      } else if (arg === "--claude") {
        const err = setTarget("claude");
        if (err !== null) return err;
      } else if (arg === "--offline") {
        offline = true;
      } else if (arg === "--json") {
        json = true;
      } else {
        return {
          kind: "error",
          message: `unknown option for doctor: ${arg} (see '${prog} doctor --help')`,
          exitCode: 2,
        };
      }
    }
    return { kind: "doctor", target: target ?? defaultTarget, offline, json, help };
  }

  if (first === "completions") {
    const shellArg = argv[1];
    if (
      shellArg === undefined ||
      argv.slice(1).some((a) => a === "-h" || a === "--help")
    ) {
      return { kind: "completions", shell: null, help: true };
    }
    if (argv.length > 2) {
      return {
        kind: "error",
        message: `unexpected argument for '${prog} completions': ${argv[2]}`,
        exitCode: 2,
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
      exitCode: 2,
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

const CXMD_STANDALONE_FLAGS = new Set(["--dry-run", "--pin-tiers", "--zdr"]);
const CXMD_VALUE_FLAGS = [
  "--model",
  "--subagent",
  "--review-model",
  "--context-window",
  "--effort",
  "--reasoning-effort",
] as const;

export function getAmbiguousCxmdArgWarning(
  rawArgv: readonly string[],
  program: CliProgram,
): string | null {
  if (program !== "cxmd") {
    return null;
  }
  const first = rawArgv[0];
  if (
    first === "auth" ||
    first === "models" ||
    first === "usage" ||
    first === "doctor" ||
    first === "completions"
  ) {
    return null;
  }

  for (let i = 0; i < rawArgv.length; i++) {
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
