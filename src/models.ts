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

/** Launching waits at most this long for the model list and the plan. */
export const LAUNCH_LOOKUP_TIMEOUT_MS = 5_000;
export const CLAUDE_MODEL_PICKER_MAX_OPTIONS = 200;

// `behavesAs` names a model Claude Code knows, for the window and effort levels of one it
// does not; without it, Claude Code warns about the model and assumes 1M tokens.
export const CLAUDE_BEHAVES_AS_1M = "claude-opus-4-8";
export const CLAUDE_BEHAVES_AS_200K = "claude-sonnet-4-6";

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
  /** For Claude Code's settings. */
  modelPicker: { options: ClaudeModelPickerOption[]; replaceBuiltInOptions: true };
  /** What the picker's Default row runs. */
  defaultModel: string;
  hasClaudeModels: boolean;
  /** Window to declare for rows without `behavesAs`; Claude Code would assume 1M. */
  contextTokens: number | null;
}

/** List price in dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  /** Requests above some context size cost more. */
  isTiered: boolean;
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
    ? "By default, shows the models Codex CLI can use."
    : "By default, shows the models Claude Code can use.";
  const claudeDesc = isCxmd
    ? "Show models Claude Code can use."
    : "Show models Claude Code can use (default).";
  const codexDesc = isCxmd
    ? "Show models Codex CLI can use (default)."
    : "Show models Codex CLI can use.";
  return `Usage: ${program} models [options]

List models available from the configured Command Code provider endpoint, with
their list prices.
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

/** The provider APIs each CLI can reach, with the relay translating between them. */
const USABLE_ENDPOINTS = {
  claude: ["/messages", "/chat/completions"],
  codex: ["/responses", "/chat/completions", "/messages"],
} as const;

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
  return objects.filter(
    (m) =>
      Array.isArray(m.supported_endpoints) &&
      USABLE_ENDPOINTS[target].some((endpoint) => m.supported_endpoints!.includes(endpoint)),
  );
}

/** Whether Claude Code can use the model without ccmd's relay translating for it. */
export function speaksMessages(model: ProviderModel): boolean {
  return model.supported_endpoints?.includes("/messages") ?? true;
}

/** Whether Codex can use the model without ccmd's relay translating for it. */
export function speaksResponses(model: ProviderModel): boolean {
  return model.supported_endpoints?.includes("/responses") ?? true;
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

function formatPlanNeeded(needed: string | null): string {
  return needed === null ? "included" : `needs ${needed}`;
}

function formatRate(dollars: number): string {
  if (Number.isInteger(dollars)) {
    return `$${dollars}`;
  }
  // Prices such as $0.075 need a third decimal to mean anything.
  return `$${dollars.toFixed(dollars < 1 && Math.round(dollars * 1_000) % 10 !== 0 ? 3 : 2)}`;
}

/** Input and output price, e.g. "$0.15/$0.60". */
export function formatPrice(price: ModelPrice): string {
  return price.input === 0 && price.output === 0
    ? "free"
    : `${price.isTiered ? "from " : ""}${formatRate(price.input)}/${formatRate(price.output)}`;
}

/** The text beside a model in `/model`, most important first because long texts are cut. */
export function describeModelRow(options: {
  id: string;
  context: string;
  needed: string | null;
  price: ModelPrice | null;
}): string {
  const { id, context, needed } = options;
  const price = options.price && formatPrice(options.price);
  return [
    needed && `Needs the ${needed} plan`,
    price && (price === "free" ? price : `${price} per Mtok`),
    needed === null && price === null ? "Command Code" : null,
    id,
    context === "-" ? null : `${context} ctx`,
  ]
    .filter((part) => part !== null)
    .join(" · ")
    .slice(0, 120);
}

/** What ccmd can say about a model beyond the provider's list; null where that is unknown. */
export interface ModelDetails {
  /** The plan a model needs, when the user's does not include it. */
  planNeeded: ((model: string) => string | null) | null;
  priceOf: ((model: string) => ModelPrice | null) | null;
}

export function formatModelsTable(
  models: readonly ProviderModel[],
  target: ModelsTarget,
  program: CliProgram = "ccmd",
  { planNeeded, priceOf }: ModelDetails = { planNeeded: null, priceOf: null },
): string {
  const filtered = filterModels(models, target);
  if (filtered.length === 0) {
    if (target === "all") {
      return "No models returned by provider.\n";
    }
    const cli = target === "codex" ? "Codex CLI" : "Claude Code";
    return `No models for ${cli} found (try \`${program} models --all\`).\n`;
  }

  const text = (value: unknown): string => stripControlChars(String(value ?? ""));
  const columns: Array<[title: string, cell: (model: ProviderModel) => string]> = [
    ["MODEL ID", (m) => text(m.id)],
    ["CONTEXT", (m) => formatContextLength(m.context_length)],
  ];
  if (priceOf !== null) {
    columns.push([
      "PRICE",
      (m) => {
        const price = priceOf(String(m.id));
        return price === null ? "-" : formatPrice(price);
      },
    ]);
  }
  if (planNeeded !== null) {
    columns.push(["PLAN", (m) => formatPlanNeeded(planNeeded(String(m.id)))]);
  }
  columns.push(["NAME", (m) => text(m.name)]);

  const cells = columns.map(([title, cell]) => {
    const values = filtered.map(cell);
    const width = title === "NAME" ? 4 : Math.max(...[title, ...values].map((v) => v.length));
    return [title, "-".repeat(width), ...values].map((value) => value.padEnd(width));
  });
  const lines = cells[0]!.map((_, row) => cells.map((column) => column[row]).join("  ").trimEnd());
  if (priceOf !== null) {
    lines.push(
      "",
      'PRICE is the list price of a million input/output tokens; "from" means that long contexts cost more.',
      `Plans count some models at more than list price: \`${program} usage\` shows what you really spent.`,
    );
  }
  return lines.join("\n") + "\n";
}

function readModelList(payload: unknown): ProviderModel[] | null {
  const data =
    typeof payload === "object" && payload !== null
      ? (payload as { data?: unknown }).data
      : undefined;
  return Array.isArray(data) ? (data as ProviderModel[]) : null;
}

/** The provider's model list for a launch, or null when it is unavailable. */
export async function fetchProviderModels(options: {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchFn?: typeof fetch;
}): Promise<ProviderModel[] | null> {
  const urlCheck = validateBaseUrl(options.baseUrl, options.env, options.platform);
  if (!urlCheck.ok) {
    return null;
  }
  const result = await fetchJson({
    url: buildModelsUrl(urlCheck.url),
    headers: { Accept: "application/json", Authorization: `Bearer ${options.token}` },
    timeoutMs: options.timeoutMs ?? LAUNCH_LOOKUP_TIMEOUT_MS,
    fetchFn: options.fetchFn,
  });
  return result.kind === "ok" ? readModelList(result.payload) : null;
}

export async function runModelsCommand(options: {
  program?: CliProgram;
  target: ModelsTarget;
  json: boolean;
  help: boolean;
  baseUrl: string;
  token?: string | null;
  /** False when launches cannot translate, which leaves models that speak the CLI's own API. */
  hasRelay?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchFn?: typeof fetch;
  lookUpDetails?: () => Promise<ModelDetails>;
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

  const [result, details] = await Promise.all([
    fetchJson({ url, headers, timeoutMs: 15_000, fetchFn }),
    options.json ? undefined : options.lookUpDetails?.(),
  ]);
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
  const listed = readModelList(result.payload);
  if (listed === null) {
    stderr(`${program}: unexpected response shape from ${safeUrl} (expected { data: [...] })\n`);
    return 1;
  }
  const { target } = options;
  const speaksNatively = target === "codex" ? speaksResponses : speaksMessages;
  const data =
    options.hasRelay === false && target !== "all"
      ? filterModels(listed, target).filter(speaksNatively)
      : listed;

  if (options.json) {
    const filtered = filterModels(data, target);
    stdout(JSON.stringify({ object: "list", data: filtered }, null, 2) + "\n");
    return 0;
  }

  stdout(formatModelsTable(data, target, program, details));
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

export interface ClaudeLaunch {
  /** Starts or continues a conversation, as opposed to a subcommand, help or version. */
  isChat: boolean;
  /** Ends with the ccmd process, so it can depend on ccmd's relay. */
  isForeground: boolean;
  /** ccmd may add its own `--settings`. */
  takesSettings: boolean;
  /** The value of a `--model` among the arguments forwarded to Claude Code. */
  model: string | null;
  /** The conversation it continues: a session ID, or "latest" for the folder's last one. */
  resumes: string | null;
}

export function describeClaudeLaunch(claudeArgs: readonly string[]): ClaudeLaunch {
  const launch: ClaudeLaunch = {
    isChat: true,
    isForeground: true,
    takesSettings: true,
    model: null,
    resumes: null,
  };
  const other: ClaudeLaunch = { ...launch, isChat: false };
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
      arg === "--help" ||
      arg === "-V" ||
      arg === "--version" ||
      /^-[cphv]*[hv][cphv]*$/.test(arg)
    ) {
      return other;
    }
    if (
      arg === "--desktop" ||
      arg === "--cloud" ||
      arg.startsWith("--cloud=") ||
      arg === "--bg" ||
      arg === "--background"
    ) {
      launch.isForeground = false;
      launch.takesSettings = false;
    }
    if (arg === "--bare" || arg === "--settings" || arg.startsWith("--settings=")) {
      launch.takesSettings = false;
    }
    if (arg === "--continue" || /^-p?cp?$/.test(arg)) {
      launch.resumes = "latest";
    } else if (arg === "--resume" || arg === "-r") {
      launch.resumes = claudeArgs[i + 1] ?? null;
    } else if (arg.startsWith("--resume=")) {
      launch.resumes = arg.slice("--resume=".length);
    } else if (arg === "--model") {
      launch.model = claudeArgs[i + 1] ?? null;
    } else if (arg.startsWith("--model=")) {
      launch.model = arg.slice("--model=".length);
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
        return other;
      }
    }
  }
  return launch;
}

const CLAUDE_FAMILY_ORDER = ["opus", "fable", "sonnet", "haiku"] as const;
export type ClaudeFamily = (typeof CLAUDE_FAMILY_ORDER)[number];

/** The family an alias such as `opus` or `sonnet[1m]` stands for; null for model IDs. */
export function claudeAliasFamily(model: string): ClaudeFamily | null {
  const alias = model.trim().toLowerCase().replace(/\[1m\]$/, "");
  if (alias === "best" || alias === "opusplan") {
    return "opus";
  }
  return CLAUDE_FAMILY_ORDER.find((family) => family === alias) ?? null;
}

/**
 * What each family alias should run when only `models` are usable: the newest of its
 * family, or else the best model there is.
 */
export function resolveClaudeFamilies(
  models: readonly ProviderModel[],
): Record<ClaudeFamily, string> | null {
  const ordered = orderClaudePickerModels(models);
  const best = ordered[0]?.id;
  if (best === undefined) {
    return null;
  }
  const newest = (family: ClaudeFamily): string =>
    ordered.find((m) => CLAUDE_FAMILY_ORDER[getClaudeFamilyPriority(m.id)] === family)?.id ??
    best;
  return {
    opus: newest("opus"),
    fable: newest("fable"),
    sonnet: newest("sonnet"),
    haiku: newest("haiku"),
  };
}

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

  return combined;
}

export function buildClaudeModelPickerData(
  models: readonly ProviderModel[],
  options: {
    selectedModel?: string | null;
    /** Effort from a flag or variable. */
    effort?: string | null;
    /** The user declared a context window, which Claude Code ignores for models it knows. */
    hasContextWindow?: boolean;
    compactDisabled?: boolean;
    hasRelay?: boolean;
    /** The plan a model needs, when the user's does not include it. */
    planNeeded?: (model: string) => string | null;
    priceOf?: (model: string) => ModelPrice | null;
  } = {},
): ClaudeModelPickerData | null {
  const planNeeded = options.planNeeded ?? (() => null);
  const selected = stripControlChars(options.selectedModel ?? "").trim();
  const isIncluded = (m: ProviderModel): boolean =>
    m.id === selected || planNeeded(m.id) === null;
  const isLocked = (m: ProviderModel): boolean => !isIncluded(m);
  const included = orderClaudePickerModels(models.filter(isIncluded), { selectedModel: selected });
  const best = orderClaudePickerModels(models.filter((m) => planNeeded(m.id) === null))[0];
  const defaultModel = best?.id ?? included[0]?.id;
  if (defaultModel === undefined) {
    return null;
  }
  const listed = new Set(included.map((m) => m.id));
  const locked = orderClaudePickerModels(models.filter(isLocked)).filter((m) => !listed.has(m.id));

  let needsWindow = false;
  const chooseBehavesAs = (m: ProviderModel): string | undefined => {
    if (isClaudeModelId(m.id) || options.hasContextWindow) {
      return undefined;
    }
    // Claude Code sends `role: "system"` messages for this one, which need the relay.
    if (options.hasRelay && (m.context_length ?? 0) >= 1_000_000) {
      return CLAUDE_BEHAVES_AS_1M;
    }
    if (options.effort?.trim().toLowerCase() === "xhigh") {
      // This stand-in would lower xhigh to high.
      needsWindow = true;
      return undefined;
    }
    return CLAUDE_BEHAVES_AS_200K;
  };
  const rows: ClaudeModelPickerOption[] = [...included, ...locked]
    .slice(0, CLAUDE_MODEL_PICKER_MAX_OPTIONS)
    .map((m) => {
      const rawLabel = stripControlChars(typeof m.name === "string" ? m.name : "").trim();
      const label = (rawLabel.length > 0 ? rawLabel : m.id).slice(0, 80);
      const description = describeModelRow({
        id: m.id,
        context: formatContextLength(m.context_length),
        needed: planNeeded(m.id),
        price: options.priceOf?.(m.id) ?? null,
      });
      const behavesAs = chooseBehavesAs(m);
      return { model: m.id, label, description, ...(behavesAs ? { behavesAs } : {}) };
    });

  return {
    modelPicker: { options: rows, replaceBuiltInOptions: true },
    defaultModel,
    hasClaudeModels: included.some((m) => isClaudeModelId(m.id)),
    contextTokens: needsWindow && !options.compactDisabled ? 200_000 : null,
  };
}
