import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readConversationModel } from "../src/claude-settings";
import { readSavedCodexModel } from "../src/codex";
import { reclaimClaudePick, reclaimCodexPick } from "../src/model-picks";
import type { ProviderModel } from "../src/models";
import {
  type Plan,
  chooseClaudeModels,
  chooseCodexModel,
  lookupPlan,
  lookupPlanOrLast,
  planNeededFor,
} from "../src/plan";

const TMP_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-plan-test-")));
afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

const BASE_URL = "https://api.example.test/provider";
const CATALOG = [
  { id: "claude-opus-5-6", minimumPlan: "individual-provider" },
  { id: "claude-sonnet-5-6", minimumPlan: "individual-goat", reasoningEfforts: ["low", "max"] },
  { id: "claude-haiku-4-5", aliases: ["claude-haiku-4-5-20251001"], minimumPlan: "individual-pro" },
  { id: "vendor/blind", minimumPlan: "individual-go", inputModalities: ["text"] },
  { id: "vendor/new", minimumPlan: "individual-something-new" },
];

type Responses = Record<string, unknown>;
const account = (planId: string | null, extra: Responses = {}): Responses => ({
  "/v1/whoami": { success: true, user: {}, org: null },
  "/provider/v1/models?view=client": { data: CATALOG },
  "/v1/billing/subscriptions": { success: true, data: planId && { planId, status: "active" } },
  "/v1/billing/credits": { credits: { purchasedCredits: 0, freeCredits: 0 } },
  ...extra,
});
const lookup = async (responses: Responses, baseUrl = BASE_URL, lookUp = lookupPlan, env = {}) => {
  const seen: string[] = [];
  const result = await lookUp({
    baseUrl,
    token: "secret-token",
    timeoutMs: 1_000,
    env,
    fetchFn: (async (url: string, init: RequestInit) => {
      const { pathname, search, origin } = new URL(url);
      expect(origin).toBe("https://api.example.test");
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-token");
      seen.push(pathname + search);
      const body = responses[pathname + search];
      return typeof body === "number"
        ? new Response("{}", { status: body })
        : Response.json(body ?? null, { status: body === undefined ? 404 : 200 });
    }) as unknown as typeof fetch,
  });
  return { result, seen };
};

describe("lookupPlanOrLast", () => {
  const TOO_OFTEN = { "/v1/billing/subscriptions": 429, "/v1/billing/credits": 429 };
  const lockedAfter = async (name: string, ...answers: Responses[]) => {
    const dir = path.join(TMP_DIR, name);
    const env = { XDG_STATE_HOME: dir, LOCALAPPDATA: dir };
    let last: Awaited<ReturnType<typeof lookupPlan>> | null = null;
    for (const answer of answers) {
      last = (await lookup(answer, BASE_URL, lookupPlanOrLast, env)).result;
    }
    return last?.kind === "ok" ? [...last.plan.locked.keys()] : last?.kind;
  };

  test("falls back on the last plan when billing cannot be read", async () => {
    const goat = account("individual-goat");
    const locked = ["claude-opus-5-6", "claude-haiku-4-5", "claude-haiku-4-5-20251001"];
    expect(await lockedAfter("a", goat, { ...goat, ...TOO_OFTEN })).toEqual(locked);
    // It keeps up with changes, and extra credits still unlock everything.
    const upgraded = account("individual-provider");
    expect(await lockedAfter("a", upgraded, { ...upgraded, ...TOO_OFTEN })).toEqual([]);
    const topped = account("individual-goat", { "/v1/billing/credits": { credits: { purchasedCredits: 5 } } });
    expect(await lockedAfter("b", topped, { ...goat, ...TOO_OFTEN })).toEqual([]);
  });

  test("does not guess for another account, or without a plan to fall back on", async () => {
    const goat = account("individual-goat");
    expect(await lockedAfter("c", { ...goat, ...TOO_OFTEN })).toBe("unknown");
    await lockedAfter("d", goat);
    const file = path.join(TMP_DIR, "d", "ccmd", "plan.json");
    const saved = fs.readFileSync(file, "utf8");
    expect(saved).not.toContain("secret-token");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), account: "someone else" }));
    expect(await lockedAfter("d", { ...goat, ...TOO_OFTEN })).toBe("unknown");
  });
});

describe("lookupPlan", () => {
  test("locks the models a plan leaves out, aliases included", async () => {
    const { result } = await lookup(account("individual-goat"));
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.plan).toMatchObject({ name: "GOAT", hasApiAccess: true });
    const needed = (id: string) => planNeededFor(result.plan, id);
    expect(needed("Claude-Opus-5-6[1m]")).toBe("Provider");
    expect(needed("claude-haiku-4-5-20251001")).toBe("Pro");
    expect(needed("claude-sonnet-5-6")).toBeNull();
    // An unknown plan or model must never block one that may work.
    expect(needed("vendor/new")).toBeNull();
    expect(needed("vendor/unheard-of")).toBeNull();
    expect(result.traits.get("claude-sonnet-5-6")).toEqual({ efforts: ["low", "max"], seesImages: true });
    expect(result.traits.get("vendor/blind")?.seesImages).toBe(false);
  });

  test("extra credits, pay as you go and lapsed plans lock nothing", async () => {
    for (const responses of [
      account("individual-goat", { "/v1/billing/credits": { credits: { purchasedCredits: 5 } } }),
      account(null),
      account("individual-goat", {
        "/v1/billing/subscriptions": { data: { planId: "individual-goat", status: "canceled" } },
      }),
      account("individual-brand-new"),
    ]) {
      const { result } = await lookup(responses);
      expect(result.kind === "ok" && result.plan.locked.size).toBe(0);
    }
  });

  test("uses the organization's plan for team members", async () => {
    const { result, seen } = await lookup(
      account("individual-goat", {
        "/v1/whoami": { org: { id: "org 1" } },
        "/v1/billing/subscriptions?orgId=org%201": { data: { planId: "teams-pro", status: "active" } },
        "/v1/billing/credits?orgId=org%201": { credits: {} },
      }),
    );
    expect(result.kind === "ok" && result.plan.name).toBe("Teams Pro");
    expect(seen).toContain("/v1/billing/credits?orgId=org%201");
  });

  test("Go has no API access; a refused token is told apart from an outage", async () => {
    const { result } = await lookup(account("individual-go"));
    expect(result.kind === "ok" && result.plan.hasApiAccess).toBe(false);
    expect((await lookup(account(null, { "/v1/whoami": 401 }))).result.kind).toBe("token-rejected");
    const outage = (await lookup(account("individual-goat", { "/v1/billing/credits": 500 }))).result;
    expect(outage).toMatchObject({ kind: "unknown", message: "HTTP 500" });
    expect(outage.traits.size).toBeGreaterThan(0);
  });

  test("never sends the token to a gateway without plans", async () => {
    const { result, seen } = await lookup({}, "https://api.example.test/other");
    expect(result.kind).toBe("unknown");
    expect(seen).toEqual([]);
  });
});

const plan: Plan = {
  name: "GOAT",
  hasApiAccess: true,
  locked: new Map([
    ["claude-opus-5-6", "Provider"],
    ["gpt-astra", "Provider"],
  ]),
};
const unlocked: Plan = { ...plan, locked: new Map() };
const model = (id: string, endpoint = "/messages"): ProviderModel => ({
  id,
  supported_endpoints: [endpoint],
});
const OFFERED = [
  model("claude-opus-5-6"),
  model("claude-sonnet-5-6"),
  model("claude-haiku-5-5-20260901"),
  model("vendor/chat", "/chat/completions"),
];

describe("chooseClaudeModels", () => {
  const choose = (requested: string | null, saved: string | null, on: Plan | null = plan) =>
    chooseClaudeModels({
      plan: on,
      models: OFFERED,
      requested,
      saved: saved === null ? null : { model: saved, origin: "your Claude settings" },
    });

  test("maps every alias to a model the plan includes", () => {
    const { env, model, notice } = choose(null, "opus");
    expect(env).toEqual({
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-sonnet-5-6",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "claude-sonnet-5-6",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-6",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5-20260901",
    });
    expect(model).toBeNull();
    expect(notice).toBe("your GOAT plan doesn't include Opus, so `opus` runs claude-sonnet-5-6.");
    expect(choose("opusplan", null).notice).toContain("Opus");
    expect(choose(null, "sonnet").notice).toBeNull();
    expect(choose(null, null).notice).toBeNull();
    expect(choose("default", "opus").notice).toBeNull();
  });

  test("replaces a saved model that cannot run, but only warns about a requested one", () => {
    expect(choose(null, "claude-opus-5-6")).toMatchObject({
      model: "claude-sonnet-5-6",
      notice: expect.stringContaining("doesn't include claude-opus-5-6 from your Claude settings"),
    });
    expect(choose(null, "claude-retired-1").notice).toContain("doesn't offer claude-retired-1");
    expect(choose("claude-opus-5-6", null)).toMatchObject({
      model: null,
      notice: expect.stringContaining("needs the Provider plan or extra credits"),
    });
    for (const fine of ["vendor/chat", "claude-haiku-5-5", "claude-sonnet-5-6[1m]"]) {
      expect(choose(null, fine)).toMatchObject({ model: null, notice: null });
    }
  });

  test("changes nothing when every model is included or none is known", () => {
    expect(choose(null, "opus", unlocked)).toEqual({ model: null, env: {}, notice: null });
    expect(choose(null, "opus", null)).toEqual({ model: null, env: {}, notice: null });
    expect(
      chooseClaudeModels({ plan, models: [], requested: null, saved: null }),
    ).toEqual({ model: null, env: {}, notice: null });
  });
});

test("chooseCodexModel replaces what Codex would start on, not what the user asked for", () => {
  const choose = (requested: string | null, saved: string | null, on: Plan | null = plan) =>
    chooseCodexModel({
      plan: on,
      ranked: ["gpt-astra", "gpt-luna", "vendor/x"],
      requested,
      saved: saved === null ? null : { model: saved, origin: "your Codex config" },
      codexDefault: "gpt-astra",
    });
  expect(choose(null, null)).toEqual({
    model: "gpt-luna",
    notice: "your GOAT plan doesn't include Codex's default, gpt-astra; using gpt-luna.",
  });
  expect(choose(null, "gpt-brand-new")).toEqual({
    model: "gpt-luna",
    notice: "Command Code doesn't offer gpt-brand-new from your Codex config; using gpt-luna.",
  });
  // Without a known plan, the provider's list still says what exists.
  expect(choose(null, "gpt-brand-new", null).model).toBe("gpt-astra");
  expect(choose(null, "vendor/x")).toEqual({ model: null, notice: null });
  expect(choose("gpt-astra", null)).toMatchObject({
    model: null,
    notice: expect.stringContaining("will refuse it"),
  });
  expect(choose(null, null, unlocked)).toEqual({ model: null, notice: null });
});

test("readSavedCodexModel reads the top-level model of the closest config", () => {
  const home = path.join(TMP_DIR, "home");
  const repo = path.join(TMP_DIR, "repo");
  const cwd = path.join(repo, "src");
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".codex"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".git"));
  fs.mkdirSync(cwd);
  const read = (user: string, project = "") => {
    fs.writeFileSync(path.join(home, ".codex", "config.toml"), user);
    fs.writeFileSync(path.join(repo, ".codex", "config.toml"), project);
    return readSavedCodexModel(home, cwd, {}, "linux");
  };
  expect(read('model = "gpt-a" # mine\n[profiles.x]\nmodel = "gpt-b"\n')).toBe("gpt-a");
  expect(read("model = 'gpt-a'\n", 'model = "gpt-p"\n')).toBe("gpt-p");
  expect(read('[profiles.x]\nmodel = "gpt-b"\n')).toBeNull();
  expect(read('instructions = """\nmodel = "nope"\n"""\n')).toBeNull();
});

describe("model picks", () => {
  const offered = (id: string) => id.startsWith("vendor/");
  const file = path.join(TMP_DIR, "settings");
  const after = (text: string) => {
    fs.writeFileSync(file, text);
    return () => fs.readFileSync(file, "utf8");
  };

  test("a pick leaves Claude's settings as they were", () => {
    // Indentation and key order the way the user wrote them.
    const before = '{"theme":"dark",  "model":"opus"}';
    let read = after('{\n  "theme": "dark",\n  "model": "vendor/x"\n}\n');
    expect(reclaimClaudePick(file, before, offered)).toBe("vendor/x");
    expect(read()).toBe(before);
    // Choosing "Default" removes the key.
    read = after('{\n  "theme": "dark"\n}\n');
    expect(reclaimClaudePick(file, before, offered)).toBeNull();
    expect(read()).toBe(before);
  });

  test("changes made meanwhile survive", () => {
    let read = after('{"theme":"light","model":"vendor/x"}');
    expect(reclaimClaudePick(file, '{"theme":"dark","model":"opus"}', offered)).toBe("vendor/x");
    expect(JSON.parse(read())).toEqual({ theme: "light", model: "opus" });
    read = after('{"theme":"light","model":"vendor/x"}');
    expect(reclaimClaudePick(file, null, offered)).toBe("vendor/x");
    expect(JSON.parse(read())).toEqual({ theme: "light" });
    // Picked in a plain `claude`, not in this session.
    read = after('{"model":"haiku"}');
    expect(reclaimClaudePick(file, '{"model":"opus"}', offered)).toBeUndefined();
    expect(JSON.parse(read())).toEqual({ model: "haiku" });
    read = after("{ not json");
    expect(reclaimClaudePick(file, '{"model":"opus"}', offered)).toBeUndefined();
    expect(read()).toBe("{ not json");
  });

  test("a pick leaves the rest of Codex's config alone", () => {
    const rest = '# mine\nnotify = ["a"]\n\n[profiles.x]\nmodel = "keep"\n';
    let read = after(`model = "vendor/x"\nmodel_reasoning_effort = "high"\n${rest}`);
    expect(reclaimCodexPick(file, rest, offered)).toBe("vendor/x");
    expect(read()).toBe(rest);
    read = after(`model = "vendor/x"\nmodel_reasoning_effort = "high"\n${rest}`);
    expect(reclaimCodexPick(file, `model = "gpt-a"\n${rest}`, offered)).toBe("vendor/x");
    expect(read()).toBe(`model = "gpt-a"\n${rest}`);
    read = after(`model = "gpt-b"\n${rest}`);
    expect(reclaimCodexPick(file, rest, offered)).toBeUndefined();
    expect(read()).toContain("gpt-b");
  });
});

test("readConversationModel finds the model a conversation last ran on", () => {
  const home = path.join(TMP_DIR, "talks");
  const dir = path.join(home, ".claude", "projects", "-work-my-app");
  fs.mkdirSync(dir, { recursive: true });
  const write = (name: string, models: string[], ageSeconds: number, extra = "") => {
    const lines = models.map((m) => JSON.stringify({ type: "assistant", message: { model: m } }));
    const file = path.join(dir, `${name}.jsonl`);
    fs.writeFileSync(file, `${lines.join("\n")}\n${extra}`);
    const at = Date.now() / 1000 - ageSeconds;
    fs.utimesSync(file, at, at);
  };
  const read = (session: string, cwd = "/work/my.app") => readConversationModel(session, home, cwd, {}, "linux");
  write("old", ["vendor/a"], 60);
  // Subagents and Claude Code's own error messages do not count.
  write("new", ["vendor/b", "vendor/c"], 5, [
    JSON.stringify({ isSidechain: true, message: { model: "vendor/sub" } }),
    JSON.stringify({ message: { model: "<synthetic>" } }),
    '{"cut off',
  ].join("\n"));
  expect(read("latest")).toBe("vendor/c");
  expect(read("old")).toBe("vendor/a");
  expect(read("missing")).toBeNull();
  expect(read("latest", "/elsewhere")).toBeNull();
});
