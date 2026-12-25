import { spawn } from "node:child_process";
import os from "node:os";
import process from "node:process";
import {
  type CliProgram,
  detectProgramName,
  getAmbiguousCxmdArgWarning,
  parseArgs,
} from "./args";
import { runAuthCommand } from "./auth";
import {
  buildCodexChildEnv,
  buildCodexConfigArgs,
  extractCodexRequestedModels,
  formatCodexDryRun,
  formatCodexUsage,
  hasCodexProfileFlag,
  prepareCodexModelCatalogFile,
  resolveCodexCustomHeaders,
  resolveCodexExecutable,
  shouldInjectCodexModelCatalog,
} from "./codex";
import { runCompletionsCommand } from "./completions";
import { runDoctorCommand } from "./doctor";
import {
  CLAUDE_TIER_ENV_VARS,
  buildChildEnv,
  buildWindowsCmdSpawn,
  checkBunDotenvGuard,
  formatDryRun,
  deleteEnvKeyCaseAware,
  getEnvValue,
  hasEnvKey,
  isWindowsBatchFile,
  isZdrEnabled,
  resolveAutoCompactWindow,
  resolveBaseUrl,
  resolveClaudeExecutable,
  resolveClaudeSecureStorageDir,
  resolveContextWindow,
  resolveCustomHeaders,
  setEnvCaseAware,
  stripControlChars,
  validateBaseUrl,
} from "./env";
import {
  fetchClaudeModelPickerData,
  isClaudeSubcommand,
  prepareClaudeModelPickerTempFile,
  resolvePickerCapabilities,
  runModelsCommand,
  shouldInjectClaudeModelPicker,
} from "./models";
import { formatMissingTokenError, resolveToken } from "./secrets";
import { formatUsage } from "./usage";
import { VERSION } from "./version";

function spawnWithSignals(
  executablePath: string,
  args: readonly string[],
  childEnv: NodeJS.ProcessEnv,
  label: string,
  program: CliProgram,
  onCleanup?: () => void,
): void {
  let cleaned = false;
  const runOnCleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    onCleanup?.();
  };

  let spawnCommand = executablePath;
  let spawnArgs = [...args];
  let windowsVerbatimArguments = false;
  if (isWindowsBatchFile(executablePath, process.platform)) {
    try {
      const cmdSpawn = buildWindowsCmdSpawn(executablePath, args, process.env);
      spawnCommand = cmdSpawn.command;
      spawnArgs = cmdSpawn.args;
      windowsVerbatimArguments = true;
    } catch (err) {
      runOnCleanup();
      process.stderr.write(`${program}: ${(err as Error).message}\n`);
      process.exitCode = 1;
      return;
    }
  }

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(spawnCommand, spawnArgs, {
      stdio: "inherit",
      env: childEnv,
      shell: false,
      windowsVerbatimArguments,
    });
  } catch (err) {
    runOnCleanup();
    process.stderr.write(`${program}: failed to launch ${label}: ${(err as Error).message}\n`);
    process.exitCode = 127;
    return;
  }

  const onSigInt = (): void => {
    // Let the terminal process group deliver SIGINT directly to the child CLI.
  };
  const onSigTerm = (): void => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {}
    }
  };
  const onSigHup = (): void => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGHUP");
      } catch {}
    }
  };

  const cleanup = (): void => {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    process.off("SIGHUP", onSigHup);
    process.off("exit", runOnCleanup);
    runOnCleanup();
  };

  process.once("exit", runOnCleanup);
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);
  process.on("SIGHUP", onSigHup);

  child.once("error", (err) => {
    cleanup();
    process.stderr.write(`${program}: failed to launch ${label}: ${err.message}\n`);
    process.exitCode = 127;
  });

  child.once("exit", (code, signal) => {
    cleanup();
    if (signal !== null) {
      const sigNum = os.constants.signals[signal];
      const fallbackCode = typeof sigNum === "number" ? 128 + sigNum : 1;
      if (signal !== "SIGPIPE") {
        try {
          process.kill(process.pid, signal);
        } catch {}
      }
      process.exit(fallbackCode);
      return;
    }
    process.exitCode = code ?? 1;
  });
}

async function main(): Promise<void> {
  const program = detectProgramName();
  const parsed = parseArgs(process.argv.slice(2), { program });

  if (parsed.kind === "help") {
    process.stdout.write(formatUsage(VERSION));
    process.exitCode = 0;
    return;
  }

  if (parsed.kind === "codex-help") {
    process.stdout.write(formatCodexUsage(VERSION, program));
    process.exitCode = 0;
    return;
  }

  if (parsed.kind === "version") {
    process.stdout.write(`${program} ${VERSION}\n`);
    process.exitCode = 0;
    return;
  }

  if (parsed.kind === "auth") {
    if (parsed.subcommand !== "help") {
      const guardErr = checkBunDotenvGuard({ env: process.env, platform: process.platform });
      if (guardErr !== null) {
        process.stderr.write(`${program}: ${guardErr}\n`);
        process.exitCode = 1;
        return;
      }
    }
    const code = await runAuthCommand(parsed.subcommand, {
      program,
      openBrowser: parsed.openBrowser,
      platform: process.platform,
      env: process.env,
    });
    process.exitCode = code;
    return;
  }

  if (parsed.kind === "models") {
    if (!parsed.help) {
      const guardErr = checkBunDotenvGuard({ env: process.env, platform: process.platform });
      if (guardErr !== null) {
        process.stderr.write(`${program}: ${guardErr}\n`);
        process.exitCode = 1;
        return;
      }
    }
    const baseUrl = resolveBaseUrl(process.env, process.platform);
    const resolved = parsed.help
      ? null
      : resolveToken({ platform: process.platform, env: process.env });
    const code = await runModelsCommand({
      program,
      target: parsed.target,
      json: parsed.json,
      help: parsed.help,
      baseUrl,
      token: resolved?.token ?? null,
      env: process.env,
      platform: process.platform,
    });
    process.exitCode = code;
    return;
  }

  if (parsed.kind === "doctor") {
    if (!parsed.help) {
      const guardErr = checkBunDotenvGuard({ env: process.env, platform: process.platform });
      if (guardErr !== null) {
        process.stderr.write(`${program}: ${guardErr}\n`);
        process.exitCode = 1;
        return;
      }
    }
    const baseUrl = resolveBaseUrl(process.env, process.platform);
    const code = await runDoctorCommand({
      program,
      target: parsed.target,
      offline: parsed.offline,
      json: parsed.json,
      help: parsed.help,
      version: VERSION,
      baseUrl,
      env: process.env,
      platform: process.platform,
    });
    process.exitCode = code;
    return;
  }

  if (parsed.kind === "completions") {
    const code = runCompletionsCommand({
      program,
      shell: parsed.shell,
      help: parsed.help,
    });
    process.exitCode = code;
    return;
  }

  if (parsed.kind === "error") {
    process.stderr.write(`${program}: ${parsed.message}\n`);
    process.exitCode = parsed.exitCode;
    return;
  }

  const guardErr = checkBunDotenvGuard({ env: process.env, platform: process.platform });
  if (guardErr !== null) {
    process.stderr.write(`${program}: ${guardErr}\n`);
    process.exitCode = 1;
    return;
  }

  const rawBaseUrl = resolveBaseUrl(process.env, process.platform);
  const urlCheck = validateBaseUrl(rawBaseUrl, process.env, process.platform);
  if (!urlCheck.ok) {
    process.stderr.write(`${program}: ${stripControlChars(urlCheck.message)}\n`);
    process.exitCode = 2;
    return;
  }
  const baseUrl = urlCheck.url;
  const resolved = resolveToken({
    platform: process.platform,
    env: process.env,
  });

  if (resolved === null) {
    process.stderr.write(
      formatMissingTokenError(process.platform, process.env, undefined, program),
    );
    process.exitCode = 1;
    return;
  }

  const contextWindow = resolveContextWindow(
    parsed.contextWindow,
    process.env,
    process.platform,
  );
  if (!contextWindow.ok) {
    process.stderr.write(`${program}: ${contextWindow.message}\n`);
    process.exitCode = 2;
    return;
  }

  const zdr = isZdrEnabled(parsed.zdr, process.env, process.platform);

  if (parsed.kind === "codex") {
    let codexHeaders;
    try {
      codexHeaders = resolveCodexCustomHeaders(process.env, zdr, process.platform);
    } catch (err) {
      process.stderr.write(`${program}: ${(err as Error).message}\n`);
      process.exitCode = 2;
      return;
    }

    const ambiguousWarning = getAmbiguousCxmdArgWarning(
      process.argv.slice(2),
      program,
    );
    if (ambiguousWarning !== null) {
      process.stderr.write(ambiguousWarning);
    }

    if (hasCodexProfileFlag(parsed.codexArgs)) {
      process.stderr.write(
        `${program}: warning: -p/--profile layers external Codex config; verify routing with \`${program} doctor\`.\n`,
      );
    }

    if (parsed.dryRun) {
      try {
        process.stdout.write(
          formatCodexDryRun({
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
              env: process.env,
              platform: process.platform,
              stdinIsTTY: true,
              stdoutIsTTY: true,
            }),
            headers: codexHeaders,
            codexArgs: parsed.codexArgs,
          }),
        );
        process.exitCode = 0;
      } catch (err) {
        process.stderr.write(`${program}: ${(err as Error).message}\n`);
        process.exitCode = 2;
      }
      return;
    }

    const codexPath = resolveCodexExecutable(process.env, process.platform);
    if (codexPath === null) {
      const searchHint =
        process.platform === "win32"
          ? "~/.local/bin or %APPDATA%\\npm"
          : "~/.local/bin, /opt/homebrew/bin, or /usr/local/bin";
      process.stderr.write(
        `${program}: 'codex' executable not found on PATH or in ${searchHint}\n`,
      );
      process.exitCode = 127;
      return;
    }

    let catalog: { filePath: string; cleanup: () => void } | null = null;
    if (
      shouldInjectCodexModelCatalog(parsed.codexArgs, {
        env: process.env,
        platform: process.platform,
        stdinIsTTY: Boolean(process.stdin.isTTY),
        stdoutIsTTY: Boolean(process.stdout.isTTY),
      })
    ) {
      const selectedModels = [
        parsed.model,
        parsed.subagentModel,
        parsed.reviewModel,
        ...extractCodexRequestedModels(parsed.codexArgs),
      ];
      catalog = await prepareCodexModelCatalogFile({
        baseUrl,
        token: resolved.token,
        codexPath,
        selectedModels,
        env: process.env,
        platform: process.platform,
      });
    }

    let configArgs: string[];
    let childEnv: NodeJS.ProcessEnv;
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
        headers: codexHeaders,
      });
      childEnv = buildCodexChildEnv(process.env, {
        token: resolved.token,
        headers: codexHeaders,
        platform: process.platform,
      });
    } catch (err) {
      catalog?.cleanup();
      process.stderr.write(`${program}: ${(err as Error).message}\n`);
      process.exitCode = 2;
      return;
    }

    spawnWithSignals(
      codexPath,
      [...configArgs, ...parsed.codexArgs],
      childEnv,
      "codex",
      program,
      catalog?.cleanup,
    );
    return;
  }

  if (parsed.model === "default") {
    // Claude Code resolves "default" only from its own --model flag, not from
    // ANTHROPIC_MODEL. A flag before a subcommand would break its routing.
    parsed.model = null;
    deleteEnvKeyCaseAware(process.env, "ANTHROPIC_MODEL", process.platform);
    if (!isClaudeSubcommand(parsed.claudeArgs[0])) {
      parsed.claudeArgs = ["--model", "default", ...parsed.claudeArgs];
    }
  }

  const autoCompactWindow = resolveAutoCompactWindow(
    contextWindow.value,
    process.env,
    process.platform,
  );
  let customHeaders: string | null;
  try {
    customHeaders = resolveCustomHeaders(process.env, zdr, process.platform);
  } catch (err) {
    process.stderr.write(`${program}: ${(err as Error).message}\n`);
    process.exitCode = 2;
    return;
  }

  const selectedModel =
    parsed.model ?? getEnvValue(process.env, "ANTHROPIC_MODEL", process.platform) ?? null;
  const pickerCapabilities = resolvePickerCapabilities({
    effort:
      parsed.effort ??
      getEnvValue(process.env, "CLAUDE_CODE_EFFORT_LEVEL", process.platform) ??
      null,
    hasContextWindow:
      contextWindow.value !== null ||
      Number.parseInt(
        getEnvValue(process.env, "CLAUDE_CODE_MAX_CONTEXT_TOKENS", process.platform) ?? "",
        10,
      ) > 0,
    compactDisabled: /^(1|true|yes|on)$/i.test(
      getEnvValue(process.env, "DISABLE_COMPACT", process.platform)?.trim() ?? "",
    ),
  });

  if (parsed.dryRun) {
    process.stdout.write(
      formatDryRun({
        tokenSource: resolved.source,
        baseUrl,
        model: parsed.model,
        haikuModel: parsed.haikuModel,
        subagentModel: parsed.subagentModel,
        pinTiers: parsed.pinTiers,
        zdr,
        effort: parsed.effort,
        inheritedEffort: getEnvValue(
          process.env,
          "CLAUDE_CODE_EFFORT_LEVEL",
          process.platform,
        ),
        maxContextTokens: contextWindow.value,
        inheritedMaxContextTokens: getEnvValue(
          process.env,
          "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
          process.platform,
        ),
        autoCompactWindow,
        inheritedAutoCompactWindow: getEnvValue(
          process.env,
          "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
          process.platform,
        ),
        inheritedModel: getEnvValue(process.env, "ANTHROPIC_MODEL", process.platform),
        inheritedDefaultModel: getEnvValue(
          process.env,
          "ANTHROPIC_DEFAULT_MODEL",
          process.platform,
        ),
        inheritedAutoModeServer: getEnvValue(
          process.env,
          "CLAUDE_CODE_AUTO_MODE_SERVER",
          process.platform,
        ),
        secureStorageDir: resolveClaudeSecureStorageDir(
          process.env,
          process.platform,
        ),
        inheritedSecureStorageDir: getEnvValue(
          process.env,
          "CLAUDE_SECURESTORAGE_CONFIG_DIR",
          process.platform,
        ),
        inheritedTiers: {
          fable: getEnvValue(process.env, "ANTHROPIC_DEFAULT_FABLE_MODEL", process.platform),
          opus: getEnvValue(process.env, "ANTHROPIC_DEFAULT_OPUS_MODEL", process.platform),
          sonnet: getEnvValue(process.env, "ANTHROPIC_DEFAULT_SONNET_MODEL", process.platform),
          haiku: getEnvValue(process.env, "ANTHROPIC_DEFAULT_HAIKU_MODEL", process.platform),
          smallFast: getEnvValue(process.env, "ANTHROPIC_SMALL_FAST_MODEL", process.platform),
          subagent: getEnvValue(process.env, "CLAUDE_CODE_SUBAGENT_MODEL", process.platform),
          autoMode: getEnvValue(process.env, "CLAUDE_CODE_AUTO_MODE_MODEL", process.platform),
          bgClassifier: getEnvValue(process.env, "CLAUDE_CODE_BG_CLASSIFIER_MODEL", process.platform),
        },
        customHeaders,
        modelPickerNote: shouldInjectClaudeModelPicker(parsed.claudeArgs, {
          env: process.env,
          platform: process.platform,
          stdinIsTTY: true,
          stdoutIsTTY: true,
        }),
        pickerContextTokens: pickerCapabilities.contextTokens,
        claudeArgs: parsed.claudeArgs,
      }),
    );
    process.exitCode = 0;
    return;
  }

  const claudePath = resolveClaudeExecutable(process.env, process.platform);
  if (claudePath === null) {
    process.stderr.write(
      `${program}: 'claude' executable not found on PATH or in ~/.local/bin or ~/.claude/local\n`,
    );
    process.exitCode = 127;
    return;
  }

  const childEnv = buildChildEnv(process.env, {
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
    platform: process.platform,
  });

  let launchArgs = parsed.claudeArgs;
  let pickerCleanup: (() => void) | undefined;
  if (
    shouldInjectClaudeModelPicker(parsed.claudeArgs, {
      env: process.env,
      platform: process.platform,
      stdinIsTTY: Boolean(process.stdin.isTTY),
      stdoutIsTTY: Boolean(process.stdout.isTTY),
    })
  ) {
    const pickerData = await fetchClaudeModelPickerData({
      baseUrl,
      token: resolved.token,
      selectedModel,
      omitBehavesAs: pickerCapabilities.omitBehavesAs,
      env: process.env,
      platform: process.platform,
    });
    if (pickerData !== null) {
      if (pickerCapabilities.contextTokens !== null) {
        setEnvCaseAware(
          childEnv,
          "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
          String(pickerCapabilities.contextTokens),
          process.platform,
        );
      }
      if (!hasEnvKey(process.env, "ANTHROPIC_DEFAULT_MODEL", process.platform)) {
        setEnvCaseAware(
          childEnv,
          "ANTHROPIC_DEFAULT_MODEL",
          pickerData.defaultModel,
          process.platform,
        );
      }
      if (
        !pickerData.hasClaudeModels &&
        parsed.model === null &&
        !hasEnvKey(process.env, "ANTHROPIC_MODEL", process.platform)
      ) {
        for (const slotVar of CLAUDE_TIER_ENV_VARS) {
          if (
            !hasEnvKey(process.env, slotVar, process.platform) &&
            !hasEnvKey(childEnv, slotVar, process.platform)
          ) {
            setEnvCaseAware(
              childEnv,
              slotVar,
              pickerData.defaultModel,
              process.platform,
            );
          }
        }
      }
      if (isWindowsBatchFile(claudePath, process.platform)) {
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

// A reader such as `head` may close the pipe early; that is not an error.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE") {
    process.exit();
  }
  throw err;
});

main().catch((err) => {
  const program = detectProgramName();
  process.stderr.write(`${program}: ${(err as Error)?.message ?? String(err)}\n`);
  process.exitCode = 1;
});
