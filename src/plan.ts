import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readClaudeSettings } from "./claude-settings";
import { type FetchJsonResult, fetchJson, resolveStateDir, validateBaseUrl } from "./env";
import {
  type ClaudeFamily,
  type ModelPrice,
  type ProviderModel,
  buildModelsUrl,
  claudeAliasFamily,
  filterModels,
  resolveClaudeFamilies,
} from "./models";
import type { ModelTraits } from "./translate";

/** Smallest to largest, in the order Command Code's own CLI ranks them. */
const PLANS: ReadonlyArray<{ id: string; name: string; hasApiAccess?: false }> = [
  { id: "individual-go", name: "Go", hasApiAccess: false },
  { id: "individual-go-v1", name: "Go", hasApiAccess: false },
  { id: "individual-goat", name: "GOAT" },
  { id: "individual-pro", name: "Pro" },
  { id: "individual-pro-v1", name: "Pro" },
  { id: "individual-provider", name: "Provider" },
  { id: "individual-max", name: "Max" },
  { id: "individual-ultra", name: "Ultra" },
  { id: "teams-pro", name: "Teams Pro" },
];
const ACTIVE_STATUSES = new Set(["active", "trialing", "past_due"]);

export interface Plan {
  /** Null without an active plan (pay as you go) or on a plan ccmd does not know. */
  name: string | null;
  /** Command Code refuses every provider request from a Go plan. */
  hasApiAccess: boolean;
  /** Lower-cased ID of each model the plan excludes → smallest plan that includes it. */
  locked: ReadonlyMap<string, string>;
}

/** A spending limit that starts over at `resetAt`. Amounts are in dollars. */
export interface UsageWindow {
  used: number;
  cap: number;
  /** In milliseconds since 1970, or null when Command Code did not say. */
  resetAt: number | null;
}

/** What is left to spend, in dollars. */
export interface Credits {
  /** Null when the plan has no such limit, or Command Code did not report one. */
  fiveHour: UsageWindow | null;
  weekly: UsageWindow | null;
  monthly: number | null;
  /** Bought or granted on top of the plan. */
  extra: number;
}

/** What decides, together with the catalog, which models an account may use. */
interface PlanFacts {
  /** Null without an active plan. */
  planId: string | null;
  hasExtraCredits: boolean;
}

export type PlanLookup = {
  /** By lower-cased model ID. Empty when the catalog was unavailable. */
  traits: ReadonlyMap<string, ModelTraits>;
  /** List prices, by the same IDs. */
  prices: ReadonlyMap<string, ModelPrice>;
} & (
  | { kind: "ok"; plan: Plan; facts: PlanFacts; credits: Credits; orgId: string | null }
  | { kind: "token-rejected" }
  | { kind: "unknown"; message: string }
);

/** Billing lives next to `/provider`; other gateways have no plans to look up. */
function accountApiRoot(baseUrl: string): string | null {
  const parsed = new URL(baseUrl);
  const match = /^(.*)\/provider(?:\/v1)?\/*$/.exec(parsed.pathname);
  return match ? `${parsed.origin}${match[1]}` : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function payloadOf(result: FetchJsonResult): unknown {
  return result.kind === "ok" ? result.payload : null;
}

function describeFailure(result: FetchJsonResult): string | null {
  if (result.kind === "ok") {
    return null;
  }
  if (result.kind !== "http") {
    return result.message;
  }
  // Command Code limits how often an account's figures can be read.
  return result.status === 429
    ? "asked too often (HTTP 429); try again in a minute"
    : `HTTP ${result.status}`;
}

export interface AccountOptions {
  baseUrl: string;
  token: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

interface Account {
  /** Where the account's endpoints are. */
  root: string;
  get: (url: string, params?: Record<string, string>) => Promise<FetchJsonResult>;
}

/** Access to the user's account, all requests sharing one deadline; null on other gateways. */
function openAccount(options: AccountOptions): Account | null {
  const urlCheck = validateBaseUrl(options.baseUrl, options.env, options.platform);
  const root = urlCheck.ok ? accountApiRoot(urlCheck.url) : null;
  if (root === null) {
    return null;
  }
  const deadline = Date.now() + options.timeoutMs;
  return {
    root: `${root}/v1`,
    get: (url, params = {}) => {
      const query = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
      return fetchJson({
        url: query.length > 0 ? `${url}?${query.join("&")}` : url,
        headers: { Accept: "application/json", Authorization: `Bearer ${options.token}` },
        timeoutMs: Math.max(1, deadline - Date.now()),
        fetchFn: options.fetchFn,
        signal: options.signal,
      });
    },
  };
}

/** Load figures of the user or, when the token belongs to an organization, of that. */
async function loadFigures<T>(
  { root, get }: Account,
  load: (org: Record<string, string>) => Promise<T>,
): Promise<{ who: FetchJsonResult; orgId: string | null; figures: T }> {
  const [who, personal] = await Promise.all([get(`${root}/whoami`), load({})]);
  const { id } = asRecord(asRecord(payloadOf(who)).org);
  return typeof id === "string"
    ? { who, orgId: id, figures: await load({ orgId: id }) }
    : { who, orgId: null, figures: personal };
}

function readSubscription(payload: unknown): {
  planId: string | null;
  rank: number;
  periodEnd: number | null;
} {
  const { planId, status, currentPeriodEnd } = asRecord(asRecord(payload).data);
  const isActive = ACTIVE_STATUSES.has(String(status)) && typeof planId === "string";
  const periodEnd = Date.parse(String(currentPeriodEnd));
  return {
    planId: isActive ? planId : null,
    rank: isActive ? PLANS.findIndex((p) => p.id === planId) : -1,
    periodEnd: isActive && Number.isFinite(periodEnd) ? periodEnd : null,
  };
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readCredits(payload: unknown): Credits {
  const { credits, windowLimits } = asRecord(payload);
  const { monthlyCredits, purchasedCredits, freeCredits } = asRecord(credits);
  const limits = asRecord(windowLimits);
  const readWindow = (raw: unknown): UsageWindow | null => {
    const window = asRecord(raw);
    const used = readNumber(window.used);
    const cap = readNumber(window.cap);
    return limits.limited === false || used === null || cap === null || cap <= 0
      ? null
      : { used, cap, resetAt: readNumber(window.resetAt) || null };
  };
  const monthly = readNumber(monthlyCredits);
  return {
    fiveHour: readWindow(limits.fiveHour),
    weekly: readWindow(limits.weekly),
    monthly: monthly === null ? null : Math.max(0, monthly),
    extra: Math.max(0, Number(purchasedCredits) || 0) + Math.max(0, Number(freeCredits) || 0),
  };
}

function readPrice(pricing: unknown): ModelPrice | null {
  const { inputCost, outputCost, contextTiers } = asRecord(pricing);
  const input = readNumber(inputCost);
  const output = readNumber(outputCost);
  return input === null || output === null
    ? null
    : { input, output, isTiered: Array.isArray(contextTiers) && contextTiers.length > 1 };
}

interface CatalogEntry {
  names: string[];
  minimumPlan: unknown;
  traits: ModelTraits;
  price: ModelPrice | null;
}

function readCatalog(payload: unknown): CatalogEntry[] {
  const data = asRecord(payload).data;
  return (Array.isArray(data) ? data : []).map((raw) => {
    const { id, aliases, minimumPlan, reasoningEfforts, inputModalities, pricing } =
      asRecord(raw);
    return {
      names: [id, ...(Array.isArray(aliases) ? aliases : [])]
        .filter((name) => typeof name === "string")
        .map((name) => name.toLowerCase()),
      minimumPlan,
      traits: {
        efforts: Array.isArray(reasoningEfforts) ? reasoningEfforts : [],
        seesImages: !Array.isArray(inputModalities) || inputModalities.includes("image"),
      },
      price: readPrice(pricing),
    };
  });
}

function lockedModels(catalog: readonly CatalogEntry[], planRank: number): Map<string, string> {
  const locked = new Map<string, string>();
  for (const { names, minimumPlan } of catalog) {
    const needed = PLANS.findIndex((p) => p.id === minimumPlan);
    for (const name of needed > planRank ? names : []) {
      locked.set(name, PLANS[needed]!.name);
    }
  }
  return locked;
}

/**
 * Find out which models the token's plan includes. The model list names every
 * model, so without this a launch can default to one that Command Code refuses
 * with `403 MODEL_NOT_IN_PLAN`.
 *
 * Uses the endpoints and rule of Command Code's own CLI. They are undocumented, so
 * anything unexpected is "unknown" and callers must carry on without a plan.
 */
export async function lookupPlan(
  options: AccountOptions & {
    /** Used when Command Code refuses to read the account's billing. */
    lastKnown?: PlanFacts | null;
  },
): Promise<PlanLookup> {
  const account = openAccount(options);
  if (account === null) {
    return {
      kind: "unknown",
      message: "not a Command Code base URL",
      traits: new Map(),
      prices: new Map(),
    };
  }
  const { root, get } = account;
  const [catalogResult, { who, orgId, figures }] = await Promise.all([
    get(buildModelsUrl(options.baseUrl), { view: "client" }),
    loadFigures(account, (org) =>
      Promise.all([
        get(`${root}/billing/subscriptions`, org),
        get(`${root}/billing/credits`, org),
      ]),
    ),
  ]);
  const [subscription, balance] = figures;
  const catalog = readCatalog(payloadOf(catalogResult));
  const known = {
    traits: new Map(catalog.flatMap((entry) => entry.names.map((n) => [n, entry.traits]))),
    prices: new Map(
      catalog.flatMap(({ names, price }) =>
        price === null ? [] : names.map((name): [string, ModelPrice] => [name, price]),
      ),
    ),
  };
  if (who.kind === "http" && who.status === 401) {
    return { kind: "token-rejected", ...known };
  }
  const failure = describeFailure(who) ?? describeFailure(catalogResult);
  const billingFailure = describeFailure(subscription) ?? describeFailure(balance);
  const credits = readCredits(payloadOf(balance));
  const facts =
    billingFailure === null
      ? {
          planId: readSubscription(payloadOf(subscription)).planId,
          hasExtraCredits: credits.extra > 0,
        }
      : options.lastKnown;
  if (failure !== null || !facts) {
    return { kind: "unknown", message: failure ?? billingFailure ?? "", ...known };
  }

  const rank = PLANS.findIndex((p) => p.id === facts.planId);
  const plan = PLANS[rank];
  return {
    kind: "ok",
    ...known,
    facts,
    credits,
    orgId,
    plan: {
      name: plan?.name ?? null,
      hasApiAccess: plan?.hasApiAccess ?? true,
      // Extra credits unlock every model, and so does having no plan at all.
      locked:
        plan === undefined || facts.hasExtraCredits ? new Map() : lockedModels(catalog, rank),
    },
  };
}

/**
 * `lookupPlan`, falling back on the plan it found last time. Command Code limits how often
 * billing can be read, and a launch that knows no plan may start on a model it lacks.
 */
export async function lookupPlanOrLast(options: AccountOptions): Promise<PlanLookup> {
  const dir = resolveStateDir(options.env, options.platform);
  const file = dir && path.join(dir, "plan.json");
  // Another account may have another plan.
  const account = createHash("sha256").update(options.token).digest("hex").slice(0, 16);
  const saved = file ? readClaudeSettings(file) : null;
  const lastKnown =
    saved?.account === account
      ? {
          planId: typeof saved.planId === "string" ? saved.planId : null,
          hasExtraCredits: saved.hasExtraCredits === true,
        }
      : null;
  const lookup = await lookupPlan({ ...options, lastKnown });
  if (dir && file && lookup.kind === "ok" && lookup.facts !== lastKnown) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify({ account, ...lookup.facts }, null, 2)}\n`);
    } catch {}
  }
  return lookup;
}

/** Up-to-date credits of an account that `lookupPlan` found, or null. */
export async function fetchCredits(
  options: AccountOptions & { orgId: string | null },
): Promise<Credits | null> {
  const account = openAccount(options);
  const org: Record<string, string> = options.orgId === null ? {} : { orgId: options.orgId };
  const result = await account?.get(`${account.root}/billing/credits`, org);
  return result?.kind === "ok" ? readCredits(result.payload) : null;
}

export interface Spending {
  /** In dollars, the way the plan counts them. */
  cost: number;
  requests: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
}

export type UsageLookup =
  | {
      kind: "ok";
      /** Null without an active plan (pay as you go). */
      plan: string | null;
      /** When the monthly credits start over, in milliseconds since 1970. */
      periodEnd: number | null;
      credits: Credits;
      /** Since the time asked for. */
      spending: Spending | null;
      /** Why a part is missing although Command Code should have it. */
      problems: { plan: string | null; spending: string | null };
    }
  | { kind: "token-rejected" }
  | { kind: "unknown"; message: string };

/** What the token's account has used and has left. */
export async function lookupUsage(
  options: AccountOptions & { since: Date },
): Promise<UsageLookup> {
  const account = openAccount(options);
  if (account === null) {
    return { kind: "unknown", message: "only Command Code's own API reports usage" };
  }
  const { root, get } = account;
  const since = options.since.toISOString();
  const { who, figures } = await loadFigures(account, (org) =>
    Promise.all([
      get(`${root}/billing/credits`, org),
      get(`${root}/billing/subscriptions`, org),
      get(`${root}/usage/summary`, { ...org, since }),
    ]),
  );
  const [balance, subscription, summary] = figures;
  if (who.kind === "http" && who.status === 401) {
    return { kind: "token-rejected" };
  }
  const problem = describeFailure(who) ?? describeFailure(balance);
  if (problem !== null) {
    return { kind: "unknown", message: problem };
  }
  const credits = readCredits(payloadOf(balance));
  const { fiveHour, weekly, monthly, extra } = credits;
  if (fiveHour === null && weekly === null && monthly === null && extra === 0) {
    return { kind: "unknown", message: "the answer has no credits in it" };
  }

  const { planId, rank, periodEnd } = readSubscription(payloadOf(subscription));
  const { totalCost, totalCount, totalTokensIn, totalTokensOut } = asRecord(payloadOf(summary));
  const cost = readNumber(totalCost);
  return {
    kind: "ok",
    plan: PLANS[rank]?.name ?? planId,
    periodEnd,
    credits,
    spending:
      cost === null
        ? null
        : {
            cost,
            requests: readNumber(totalCount),
            tokensIn: readNumber(totalTokensIn),
            tokensOut: readNumber(totalTokensOut),
          },
    problems: {
      plan: describeFailure(subscription),
      spending:
        cost === null ? (describeFailure(summary) ?? "the answer has no total in it") : null,
    },
  };
}

function catalogKey(modelId: string): string {
  return modelId.trim().toLowerCase().replace(/\[1m\]$/, "");
}

/** The list price of a model, or null when it is unknown. */
export function priceOf(lookup: PlanLookup, modelId: string): ModelPrice | null {
  return lookup.prices.get(catalogKey(modelId)) ?? null;
}

/** The smallest plan that includes `modelId`, or null when it is usable (or unknown). */
export function planNeededFor(plan: Plan | null, modelId: string): string | null {
  return plan?.locked.get(catalogKey(modelId)) ?? null;
}

const FAMILY_VARS: Record<ClaudeFamily, string> = {
  opus: "ANTHROPIC_DEFAULT_OPUS_MODEL",
  fable: "ANTHROPIC_DEFAULT_FABLE_MODEL",
  sonnet: "ANTHROPIC_DEFAULT_SONNET_MODEL",
  haiku: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
};

export interface SavedModel {
  model: string;
  /** For messages, e.g. "your Claude settings". */
  origin: string;
}

function refusalNotice(plan: Plan, model: string, needed: string, best: string): string {
  return `${model} needs the ${needed} plan or extra credits, so Command Code will refuse it. Your ${plan.name} plan includes ${best}, for example.`;
}

/** Why Command Code would not run a model it was not asked for in this launch, or null. */
export function describeUnavailable(
  plan: Plan | null,
  offered: readonly string[],
  model: string,
): string | null {
  if (planNeededFor(plan, model) !== null) {
    return `your ${plan!.name} plan doesn't include`;
  }
  const id = model.toLowerCase().replace(/\[1m\]$/, "");
  // A dated ID such as claude-haiku-4-5-20251001 also answers to its short name.
  const isOffered = offered.some((o) => o.toLowerCase() === id || o.toLowerCase().startsWith(`${id}-20`));
  return isOffered ? null : "Command Code doesn't offer";
}

/**
 * Keep a Claude Code launch on models that work. Aliases such as `opus` are mapped to the
 * closest included model, wherever they come from (settings, flags, subagents). A full
 * model ID the user asked for in this launch is left alone and only reported.
 */
export function chooseClaudeModels(options: {
  plan: Plan | null;
  models: readonly ProviderModel[];
  /** Model from a flag or environment variable. */
  requested: string | null;
  /** Model a session would start on otherwise, and where that comes from. */
  saved: SavedModel | null;
}): { model: string | null; env: Record<string, string>; notice: string | null } {
  const { plan, requested, saved } = options;
  const offered = filterModels(options.models, "claude");
  const included = offered.filter((m) => planNeededFor(plan, m.id) === null);
  const families = resolveClaudeFamilies(included);
  if (families === null) {
    return { model: null, env: {}, notice: null };
  }
  const best = families.opus;
  const env: Record<string, string> =
    included.length === offered.length
      ? {}
      : Object.fromEntries(
          Object.entries(FAMILY_VARS).map(([f, name]) => [name, families[f as ClaudeFamily]]),
        );

  const model = requested ?? saved?.model ?? null;
  if (model === null || model === "default") {
    return { model: null, env, notice: null };
  }
  const family = claudeAliasFamily(model);
  if (family !== null) {
    const runs = families[family];
    const isSubstitute = plan !== null && !runs.toLowerCase().includes(`claude-${family}-`);
    const label = family[0]!.toUpperCase() + family.slice(1);
    return {
      model: null,
      env,
      notice:
        isSubstitute && Object.keys(env).length > 0
          ? `your ${plan.name} plan doesn't include ${label}, so \`${model}\` runs ${runs}.`
          : null,
    };
  }
  if (requested !== null) {
    const needed = planNeededFor(plan, requested);
    return { model: null, env, notice: needed && refusalNotice(plan!, requested, needed, best) };
  }
  const problem = describeUnavailable(plan, offered.map((m) => m.id), model);
  return problem === null
    ? { model: null, env, notice: null }
    : { model: best, env, notice: `${problem} ${model} from ${saved!.origin}; using ${best}.` };
}

/** Pick a model for a Codex launch whose own choice would not work. */
export function chooseCodexModel(options: {
  plan: Plan | null;
  /** The models Codex can use, best first. */
  ranked: readonly string[];
  requested: string | null;
  saved: SavedModel | null;
  /** What Codex starts on when nothing chooses a model. */
  codexDefault: string | null;
}): { model: string | null; notice: string | null } {
  const { plan, ranked, requested, saved } = options;
  const best = ranked.find((id) => planNeededFor(plan, id) === null);
  const current = requested ?? saved?.model ?? options.codexDefault;
  if (best === undefined || current === null) {
    return { model: null, notice: null };
  }
  if (requested !== null) {
    const needed = planNeededFor(plan, requested);
    return { model: null, notice: needed && refusalNotice(plan!, requested, needed, best) };
  }
  const problem = describeUnavailable(plan, ranked, current);
  if (problem === null) {
    return { model: null, notice: null };
  }
  const origin = saved ? `${saved.model} from ${saved.origin}` : `Codex's default, ${current}`;
  return { model: best, notice: `${problem} ${origin}; using ${best}.` };
}
