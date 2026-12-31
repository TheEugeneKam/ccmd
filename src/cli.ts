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
  hasClaudeStatusLine,
  listClaudeSettingsFiles,
  readConversationModel,
  readSavedClaudeModel,
} from "./claude-settings";
import {
  buildCodexChildEnv,
  buildCodexConfigArgs,
  buildCodexModelCatalogJson,
  describeCodexLaunch,
  extractCodexRequestedModels,
  findCodexDefaultModel,
  formatCodexDryRun,
  formatCodexUsage,
  hasCodexProfileFlag,
  rankCodexModels,
  readBundledCodexModelsAsync,
  readSavedCodexModel,
  resolveCodexConfigFile,
  resolveCodexCustomHeaders,
  resolveCodexExecutable,
} from "./codex";
import { runCompletionsCommand } from "./completions";
import {
  CLAUDE_STATUS_LINE,
  STATUS_URL_ENV,
  type StatusLine,
  createStatusLine,
  formatUsageCommandHelp,
  isStatusLineDisabled,
  runUsageCommand,
} from "./credits";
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
  isClaudeModelId,
  isWindowsBatchFile,
  isZdrEnabled,
  resolveAutoCompactWindow,
  resolveBaseUrl,
  resolveClaudeExecutable,
  resolveClaudeSecureStorageDir,
  resolveContextWindow,
  resolveCustomHeaders,
  resolveHomeDir,
  setEnvCaseAware,
  stripControlChars,
  validateBaseUrl,
  writeTempFile,
} from "./env";
import {
  readModelPick,
  readText,
  reclaimClaudePick,
  reclaimCodexPick,
  saveModelPick,
} from "./model-picks";
import {
  LAUNCH_LOOKUP_TIMEOUT_MS,
  type ModelPrice,
  type ProviderModel,
  buildClaudeModelPickerData,
  claudeAliasFamily,
  describeClaudeLaunch,
  fetchProviderModels,
  isClaudeSubcommand,
  isModelPickerDisabled,
  resolveClaudeFamilies,
  runModelsCommand,
  speaksMessages,
  speaksResponses,
} from "./models";
import {
  type Plan,
  type PlanLookup,
  chooseClaudeModels,
  chooseCodexModel,
  describeUnavailable,
  fetchCredits,
  lookupPlanOrLast,
  planNeededFor,
  priceOf,
} from "./plan";
import { type Relay, isRelayDisabled, startRelay } from "./relay";
import { TOKEN_ENV_VARS, formatMissingTokenError, resolveToken } from "./secrets";
import { checkForUpdate } from "./update";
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

/** Report problems that would make every request fail, and return the plan if it is known. */
function reportPlan(lookup: PlanLookup, program: CliProgram): Plan | null {
  if (lookup.kind === "token-rejected") {
    process.stderr.write(
      `${program}: warning: Command Code rejected your token; replace it with \`${program} auth set --open\` or \`cmd login\`.\n`,
    );
  }
  if (lookup.kind !== "ok") {
    return null;
  }
  if (!lookup.plan.hasApiAccess) {
    process.stderr.write(
      `${program}: warning: your ${lookup.plan.name} plan has no Provider API access, so Command Code will refuse every request (https://commandcode.ai/docs/provider).\n`,
    );
  }
  return lookup.plan;
}

function reportNotice(notice: string | null, program: CliProgram): void {
  if (notice !== null) {
    process.stderr.write(`${program}: ${stripControlChars(notice)}\n`);
  }
}

/**
 * Who judges a model's actions in auto mode: the model the user chose for it, or else Haiku
 * for Claude, which is as reliable at a fraction of the price, and other models themselves.
 */
function chooseCheckModel(
  models: readonly ProviderModel[] | null,
  plan: Plan | null,
): (model: string) => string {
  const chosen = getEnvValue(process.env, "CLAUDE_CODE_AUTO_MODE_MODEL", process.platform);
  const included = (models ?? []).filter(
    ({ id }) => isClaudeModelId(id) && planNeededFor(plan, id) === null,
  );
  const haiku = resolveClaudeFamilies(included)?.haiku;
  return (model) => chosen || (isClaudeModelId(model) && haiku) || model;
}

/** Start a relay that knows the models on offer; null when it is unavailable. */
function startModelRelay(
  provider: { baseUrl: string; token: string },
  models: readonly ProviderModel[] | null,
  { traits }: PlanLookup,
  forClaudeCode: { checkModelFor?: (model: string) => string; statusLine?: StatusLine | null } = {},
): Promise<Relay | null> {
  return startRelay({
    ...provider,
    models: models ?? [],
    getTraits: (id) => traits.get(id.toLowerCase()) ?? { efforts: [], seesImages: true },
    ...forClaudeCode,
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
      hasRelay: !isRelayDisabled(),
      env: process.env,
      platform: process.platform,
      lookUpDetails: async () => {
        const lookup =
          resolved &&
          (await lookupPlanOrLast({ baseUrl, token: resolved.token, timeoutMs: 15_000 }));
        return {
          planNeeded:
            lookup?.kind === "ok" && lookup.plan.locked.size > 0
              ? (model) => planNeededFor(lookup.plan, model)
              : null,
          priceOf:
            lookup !== null && lookup.prices.size > 0 ? (model) => priceOf(lookup, model) : null,
        };
      },
    });
    process.exitCode = code;
    return;
  }

  if (parsed.kind === "usage") {
    if (parsed.help) {
      process.stdout.write(formatUsageCommandHelp(program));
      return;
    }
    const guardErr = checkBunDotenvGuard({ env: process.env, platform: process.platform });
    if (guardErr !== null) {
      process.stderr.write(`${program}: ${guardErr}\n`);
      process.exitCode = 1;
      return;
    }
    const resolved = resolveToken({ platform: process.platform, env: process.env });
    if (resolved === null) {
      process.stderr.write(
        formatMissingTokenError(process.platform, process.env, undefined, program),
      );
      process.exitCode = 1;
      return;
    }
    process.exitCode = await runUsageCommand({
      program,
      json: parsed.json,
      baseUrl: resolveBaseUrl(process.env, process.platform),
      token: resolved.token,
      env: process.env,
      platform: process.platform,
    });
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
  const lookupOptions = {
    baseUrl,
    token: resolved.token,
    timeoutMs: LAUNCH_LOOKUP_TIMEOUT_MS,
    env: process.env,
    platform: process.platform,
  };

  const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const cleanups: Array<() => void> = [];
  const runCleanups = (): void => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
  const reportUpdate = (): void => {
    if (isInteractive && process.stderr.isTTY) {
      const update = checkForUpdate();
      cleanups.push(update.cancel);
      reportNotice(update.notice, program);
    }
  };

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

    const codexLaunch = describeCodexLaunch(parsed.codexArgs);
    const forwardedModel = extractCodexRequestedModels(parsed.codexArgs).at(-1) ?? null;
    const useModelFlag = codexLaunch.isTui && forwardedModel === null;
    const usesRelay = codexLaunch.isChat && !isRelayDisabled();
    const hasProfile = hasCodexProfileFlag(parsed.codexArgs);
    if (hasProfile) {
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
            useModelFlag,
            subagentModel: parsed.subagentModel,
            reviewModel: parsed.reviewModel,
            pinTiers: parsed.pinTiers,
            effort: parsed.effort,
            maxContextTokens: contextWindow.value,
            relayNote: usesRelay,
            lookupNote: codexLaunch.isChat,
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

    let model = parsed.model;
    let catalogPath: string | null = null;
    let relay: Relay | null = null;
    if (codexLaunch.isChat) {
      reportUpdate();
      const [allModels, lookup, bundled] = await Promise.all([
        fetchProviderModels(lookupOptions),
        lookupPlanOrLast(lookupOptions),
        readBundledCodexModelsAsync(codexPath),
      ]);
      const plan = reportPlan(lookup, program);
      if (allModels === null) {
        reportNotice("warning: could not load Command Code's model list.", program);
      }
      relay = usesRelay
        ? await startModelRelay({ baseUrl, token: resolved.token }, allModels, lookup)
        : null;
      if (relay !== null) {
        cleanups.push(relay.close);
      }
      const models = allModels?.filter((m) => relay !== null || speaksResponses(m)) ?? null;
      if (models !== null && bundled !== null) {
        const requested = forwardedModel ?? parsed.model;
        // A profile may bring a model ccmd cannot see, so leave the choice to Codex.
        const lastPick = hasProfile ? null : readModelPick("codex");
        const saved = hasProfile ? null : readSavedCodexModel(resolveHomeDir(), process.cwd());
        const ranked = rankCodexModels(models, bundled).map((entry) => entry.id);
        // Without the relay, a pick that needs it is out of reach for this launch only.
        const pick = relay !== null || ranked.includes(lastPick ?? "") ? lastPick : null;
        const choice = chooseCodexModel({
          plan,
          ranked,
          requested,
          saved: pick
            ? { model: pick, origin: "your last pick" }
            : saved
              ? { model: saved, origin: "your Codex config" }
              : null,
          codexDefault: hasProfile ? null : findCodexDefaultModel(bundled),
        });
        reportNotice(choice.notice, program);
        model ??= choice.model ?? (requested === null ? pick : null);
        if (isInteractive) {
          const configFile = resolveCodexConfigFile();
          const before = readText(configFile);
          cleanups.push(() => {
            const picked = reclaimCodexPick(configFile, before, (id) => ranked.includes(id));
            if (picked !== undefined) {
              saveModelPick("codex", picked);
            }
          });
        }
        const catalogJson =
          codexLaunch.takesCatalog && !isModelPickerDisabled()
            ? buildCodexModelCatalogJson(models, bundled, {
                selectedModels: [model, requested, parsed.subagentModel, parsed.reviewModel],
                planNeeded: (id) => planNeededFor(plan, id),
                priceOf: (id) => priceOf(lookup, id),
              })
            : null;
        const catalog =
          catalogJson === null
            ? null
            : writeTempFile("ccmd-codex-catalog-", "catalog.json", catalogJson);
        if (catalog !== null) {
          catalogPath = catalog.filePath;
          cleanups.push(catalog.cleanup);
        }
      }
    }

    let configArgs: string[];
    let childEnv: NodeJS.ProcessEnv;
    try {
      configArgs = buildCodexConfigArgs({
        baseUrl: relay?.baseUrl ?? baseUrl,
        model,
        useModelFlag,
        subagentModel: parsed.subagentModel,
        reviewModel: parsed.reviewModel,
        pinTiers: parsed.pinTiers,
        effort: parsed.effort,
        maxContextTokens: contextWindow.value,
        modelCatalogPath: catalogPath,
        headers: codexHeaders,
      });
      childEnv = buildCodexChildEnv(process.env, {
        token: relay?.token ?? resolved.token,
        headers: codexHeaders,
        platform: process.platform,
      });
    } catch (err) {
      runCleanups();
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
      runCleanups,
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

  const launch = describeClaudeLaunch(parsed.claudeArgs);
  const usesRelay = launch.isChat && launch.isForeground && !isRelayDisabled();
  const requestedModel =
    launch.model ??
    parsed.model ??
    getEnvValue(process.env, "ANTHROPIC_MODEL", process.platform) ??
    null;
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
        relayNote: usesRelay,
        lookupNote: launch.isChat,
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

  let model = parsed.model;
  let familyEnv: Record<string, string> = {};
  let models: ProviderModel[] = [];
  let plan: Plan | null = null;
  let priceOfModel: (id: string) => ModelPrice | null = () => null;
  let relay: Relay | null = null;
  if (launch.isChat) {
    reportUpdate();
    const [allModels, lookup] = await Promise.all([
      fetchProviderModels(lookupOptions),
      lookupPlanOrLast(lookupOptions),
    ]);
    plan = reportPlan(lookup, program);
    priceOfModel = (id) => priceOf(lookup, id);
    const homeDir = resolveHomeDir();
    const settingsFiles = listClaudeSettingsFiles(
      homeDir,
      process.cwd(),
      process.env,
      process.platform,
    );
    const statusLine =
      lookup.kind === "ok" &&
      launch.takesSettings &&
      !isStatusLineDisabled() &&
      !hasClaudeStatusLine(settingsFiles)
        ? createStatusLine({
            plan: lookup.plan.name,
            credits: lookup.credits,
            fetchCredits: (signal) =>
              fetchCredits({ ...lookupOptions, orgId: lookup.orgId, signal }),
          })
        : null;
    relay = usesRelay
      ? await startModelRelay({ baseUrl, token: resolved.token }, allModels, lookup, {
          checkModelFor: chooseCheckModel(allModels, plan),
          statusLine,
        })
      : null;
    if (relay !== null) {
      cleanups.push(relay.close);
    }
    models = (allModels ?? []).filter((m) => relay !== null || speaksMessages(m));
    if (allModels === null) {
      reportNotice("warning: could not load Command Code's model list.", program);
    }

    if (requestedModel === "default") {
      saveModelPick("claude", null);
    }
    const isUsable = (id: string): boolean =>
      describeUnavailable(plan, models.map((m) => m.id), id) === null;
    const conversationModel =
      launch.resumes && readConversationModel(launch.resumes, homeDir, process.cwd());
    const lastPick = readModelPick("claude");
    // Without the relay, a pick that needs it is out of reach for this launch only.
    const pick = relay !== null || (lastPick && isUsable(lastPick)) ? lastPick : null;
    const startingModel =
      conversationModel && isUsable(conversationModel) ? conversationModel : pick;
    const saved = readSavedClaudeModel(settingsFiles);
    const choice = chooseClaudeModels({
      plan,
      models,
      requested: requestedModel,
      saved: startingModel
        ? { model: startingModel, origin: "your last pick" }
        : saved
          ? { model: saved, origin: "your Claude settings" }
          : null,
    });
    reportNotice(choice.notice, program);
    model ??= choice.model ?? (requestedModel === null ? startingModel : null);
    familyEnv = choice.env;

    const userSettings = settingsFiles[0]!;
    if (isInteractive) {
      const before = readText(userSettings);
      const offered = new Set(models.map((m) => m.id));
      const { usedModels } = relay ?? { usedModels: new Set<string>() };
      cleanups.push(() => {
        const picked = reclaimClaudePick(
          userSettings,
          before,
          (id) => offered.has(id) && (!isClaudeModelId(id) || usedModels.has(id)),
        );
        if (picked !== undefined) {
          saveModelPick("claude", picked);
        }
      });
    }
  }

  const childEnv = buildChildEnv(process.env, {
    baseUrl: relay?.baseUrl ?? baseUrl,
    token: relay?.token ?? resolved.token,
    model,
    haikuModel: parsed.haikuModel,
    subagentModel: parsed.subagentModel,
    pinTiers: parsed.pinTiers,
    zdr,
    effort: parsed.effort,
    maxContextTokens: contextWindow.value,
    autoCompactWindow,
    checksActions: relay !== null,
    platform: process.platform,
  });
  const setDefault = (name: string, value: string): void => {
    if (!hasEnvKey(childEnv, name, process.platform)) {
      setEnvCaseAware(childEnv, name, value, process.platform);
    }
  };
  for (const [name, value] of Object.entries(familyEnv)) {
    setDefault(name, value);
  }
  if (relay !== null) {
    for (const name of TOKEN_ENV_VARS) {
      deleteEnvKeyCaseAware(childEnv, name, process.platform);
    }
    // A session sent to the background leaves ccmd and can end up on another account.
    setDefault("CLAUDE_CODE_DISABLE_AGENT_VIEW", "1");
  }

  let launchArgs = parsed.claudeArgs;
  if (model !== null && model !== parsed.model) {
    // As a variable, Claude Code would warn that it overrides the user's next pick.
    deleteEnvKeyCaseAware(childEnv, "ANTHROPIC_MODEL", process.platform);
    launchArgs = ["--model", model, ...launchArgs];
  }
  if (launch.isChat) {
    // Null when Claude Code decides which model an alias or its default stands for.
    const startsOn = model ?? requestedModel;
    const startsOnId =
      startsOn === null || startsOn === "default" || claudeAliasFamily(startsOn)
        ? null
        : startsOn;
    const picker =
      launch.takesSettings && !isModelPickerDisabled()
        ? buildClaudeModelPickerData(models, {
            selectedModel: startsOnId,
            effort:
              parsed.effort ??
              getEnvValue(process.env, "CLAUDE_CODE_EFFORT_LEVEL", process.platform),
            hasContextWindow:
              Number.parseInt(
                getEnvValue(childEnv, "CLAUDE_CODE_MAX_CONTEXT_TOKENS", process.platform) ?? "",
                10,
              ) > 0,
            compactDisabled: /^(1|true|yes|on)$/i.test(
              getEnvValue(process.env, "DISABLE_COMPACT", process.platform)?.trim() ?? "",
            ),
            hasRelay: relay !== null,
            planNeeded: (id) => planNeededFor(plan, id),
            priceOf: priceOfModel,
          })
        : null;
    if (picker !== null) {
      if (picker.contextTokens !== null) {
        setDefault("CLAUDE_CODE_MAX_CONTEXT_TOKENS", String(picker.contextTokens));
      }
      setDefault("ANTHROPIC_DEFAULT_MODEL", picker.defaultModel);
      if (!picker.hasClaudeModels && startsOnId === null) {
        for (const slotVar of CLAUDE_TIER_ENV_VARS) {
          setDefault(slotVar, picker.defaultModel);
        }
      }
    }
    const statusUrl = relay?.statusUrl ?? null;
    if (statusUrl !== null) {
      setEnvCaseAware(childEnv, STATUS_URL_ENV, statusUrl, process.platform);
    }
    if (picker !== null || statusUrl !== null) {
      const settingsJson = JSON.stringify({
        modelPicker: picker?.modelPicker,
        statusLine: statusUrl === null ? undefined : CLAUDE_STATUS_LINE,
      });
      // Windows limits a command line to 32k characters.
      const file =
        process.platform === "win32"
          ? writeTempFile("ccmd-claude-settings-", "settings.json", settingsJson)
          : null;
      if (file !== null) {
        cleanups.push(file.cleanup);
      }
      if (file !== null || process.platform !== "win32") {
        launchArgs = ["--settings", file?.filePath ?? settingsJson, ...launchArgs];
      }
    }
  }

  spawnWithSignals(claudePath, launchArgs, childEnv, "claude", program, runCleanups);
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
