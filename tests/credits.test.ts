import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "../src/args";
import { buildCodexModelCatalogJson } from "../src/codex";
import { generateCompletions } from "../src/completions";
import {
  CLAUDE_STATUS_LINE,
  STATUS_URL_ENV,
  createStatusLine,
  formatStatusLine,
  isStatusLineDisabled,
  runUsageCommand,
} from "../src/credits";
import {
  type ModelPrice,
  buildClaudeModelPickerData,
  describeModelRow,
  formatModelsTable,
  formatPrice,
} from "../src/models";
import { type Credits, fetchCredits, lookupPlan, priceOf } from "../src/plan";
import { startRelay } from "../src/relay";

const DIST_CLI = path.resolve(import.meta.dir, "..", "dist", "ccmd.mjs");
const NODE_BIN = Bun.which("node") ?? "node";
const IS_WIN = process.platform === "win32";
const TMP_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-credits-test-")));
afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

type Json = Record<string, any>;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = new Date(2026, 11, 30, 12, 0).getTime();
const BASE_URL = "https://api.example.test/provider";
const PRICED: ModelPrice = { input: 2, output: 10, isTiered: false };

const CATALOG = [
  { id: "claude-sonnet-5-6", minimumPlan: "individual-goat", pricing: { inputCost: 2, outputCost: 10 } },
  {
    id: "claude-haiku-5-5",
    aliases: ["claude-haiku-latest"],
    minimumPlan: "individual-goat",
    pricing: { inputCost: 0.1, outputCost: 0.5, contextTiers: [{ maxContext: 100_000 }, {}] },
  },
  { id: "vendor/gift", minimumPlan: "individual-go", pricing: { inputCost: 0, outputCost: 0 } },
  { id: "vendor/unpriced", minimumPlan: "individual-go", pricing: null },
];
const creditsAnswer = (now: number, extra: Json = {}): Json => ({
  credits: { monthlyCredits: 55.264, purchasedCredits: 0, freeCredits: 0 },
  windowLimits: {
    limited: true,
    fiveHour: { used: 3.64, cap: 14, resetAt: now + 2 * HOUR },
    weekly: { used: 14.7, cap: 35, resetAt: now + 72 * HOUR },
  },
  ...extra,
});
const account = (extra: Json = {}): Json => ({
  "/v1/whoami": { user: {}, org: null },
  "/v1/billing/subscriptions": {
    data: { planId: "individual-goat", status: "active", currentPeriodEnd: "2027-01-24T12:00:00.000Z" },
  },
  "/v1/billing/credits": creditsAnswer(NOW),
  "/v1/usage/summary": { totalCount: 1126, totalCost: 13.111, totalTokensIn: 29_273_748, totalTokensOut: 973_072 },
  "/provider/v1/models": { data: CATALOG },
  ...extra,
});

/** Answers by path; a number is a status code. Remembers what was asked. */
function fakeApi(responses: Json): { fetchFn: typeof fetch; seen: string[] } {
  const seen: string[] = [];
  const fetchFn = (async (url: string) => {
    const { pathname, search } = new URL(url);
    seen.push(pathname + search);
    const body = responses[pathname];
    return typeof body === "number"
      ? new Response("{}", { status: body })
      : Response.json(body ?? null, { status: body === undefined ? 404 : 200 });
  }) as unknown as typeof fetch;
  return { fetchFn, seen };
}

describe("usage", () => {
  const run = async (responses: Json, options: { json?: boolean; baseUrl?: string } = {}) => {
    const { fetchFn, seen } = fakeApi(responses);
    let out = "";
    let err = "";
    const code = await runUsageCommand({
      program: "ccmd",
      json: options.json ?? false,
      baseUrl: options.baseUrl ?? BASE_URL,
      token: "secret-token",
      env: {},
      now: NOW,
      fetchFn,
      stdout: (text) => (out += text),
      stderr: (text) => (err += text),
    });
    return { code, out, err, seen };
  };

  test("shows the plan, its limits, the credits left and recent spending", async () => {
    const { code, out, err, seen } = await run(account());
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toMatch(/^Plan +GOAT$/m);
    expect(out).toMatch(/^5-hour window +\$3\.64 of \$14\.00 used \(26%\), resets \S*2:00/m);
    // Another day needs more than a time.
    const weekday = new Date(NOW + 72 * HOUR).toLocaleDateString(undefined, { weekday: "short" });
    expect(out).toMatch(new RegExp(`^Weekly window +\\$14\\.70 of \\$35\\.00 used \\(42%\\), resets ${weekday} `, "m"));
    expect(out).toMatch(/^Monthly credits +\$55\.26 left until .*24/m);
    expect(out).toMatch(/^Last 24 hours +\$13\.11 for 1126 requests \(29\.3M tokens in, 973k out\)$/m);
    expect(out).not.toContain("Extra credits");
    const since = encodeURIComponent(new Date(NOW - 24 * HOUR).toISOString());
    expect(seen).toContain(`/v1/usage/summary?since=${since}`);
    expect(seen).toHaveLength(4);
  });

  test("--json has numbers and ISO times", async () => {
    const report = JSON.parse((await run(account(), { json: true })).out) as Json;
    expect(report).toEqual({
      plan: "GOAT",
      fiveHour: { used: 3.64, limit: 14, percentUsed: 26, resetsAt: new Date(NOW + 2 * HOUR).toISOString() },
      weekly: { used: 14.7, limit: 35, percentUsed: 42, resetsAt: new Date(NOW + 72 * HOUR).toISOString() },
      monthlyCreditsLeft: 55.264,
      monthlyCreditsUntil: "2027-01-24T12:00:00.000Z",
      extraCredits: 0,
      last24Hours: { cost: 13.111, requests: 1126, tokensIn: 29_273_748, tokensOut: 973_072 },
    });
  });

  test("uses the organization's figures for team members", async () => {
    const { seen } = await run(account({ "/v1/whoami": { org: { id: "org 1" } } }));
    expect(seen).toContain("/v1/billing/credits?orgId=org%201");
    expect(seen.some((url) => url.startsWith("/v1/usage/summary?orgId=org%201&since="))).toBe(true);
  });

  test("handles accounts without a plan or limits", async () => {
    const { code, out } = await run(
      account({
        "/v1/billing/subscriptions": { data: null },
        "/v1/billing/credits": creditsAnswer(NOW, {
          credits: { monthlyCredits: 0, purchasedCredits: 4, freeCredits: 1.5 },
          windowLimits: { limited: false, fiveHour: { used: 1, cap: 14 } },
        }),
      }),
    );
    expect(code).toBe(0);
    expect(out).toMatch(/^Plan +none \(pay as you go\)$/m);
    expect(out).toMatch(/^5-hour window +none reported$/m);
    expect(out).toMatch(/^Extra credits +\$5\.50$/m);
    const bought = await run(account({ "/v1/billing/credits": { credits: { purchasedCredits: 4 } } }));
    expect(bought.out).toMatch(/^Monthly credits +not reported$/m);
  });

  test("says what is missing and shows the rest", async () => {
    const broken = account({ "/v1/usage/summary": 500, "/v1/billing/subscriptions": 404 });
    const partial = await run(broken);
    expect(partial.code).toBe(0);
    expect(partial.err).toContain("could not load your spending: HTTP 500");
    expect(partial.err).toContain("could not load your plan: HTTP 404");
    expect(partial.out).toMatch(/^Plan +unavailable$/m);
    expect(partial.out).toMatch(/^Monthly credits +\$55\.26 left$/m);
    const json = JSON.parse((await run(broken, { json: true })).out) as Json;
    expect(json).toMatchObject({ plan: null, last24Hours: null, monthlyCreditsLeft: 55.264 });

    const changed = await run(account({ "/v1/usage/summary": { spent: "a lot" } }));
    expect(changed.err).toContain("the answer has no total in it");
    expect(changed.out).toMatch(/^Last 24 hours +unavailable$/m);
  });

  test("fails with a reason when there is nothing to show", async () => {
    const problems: Array<[responses: Json, reason: string, baseUrl?: string]> = [
      [account({ "/v1/whoami": 401 }), "rejected your token"],
      [account({ "/v1/whoami": 503 }), "HTTP 503"],
      [account({ "/v1/billing/credits": 500 }), "HTTP 500"],
      [account({ "/v1/billing/credits": 429 }), "try again in a minute"],
      [account({ "/v1/billing/credits": { balance: 5 } }), "no credits in it"],
      [account(), "only Command Code's own API", "https://api.example.test/other"],
      [account(), "HTTPS", "http://api.example.test/provider"],
    ];
    for (const [responses, reason, baseUrl] of problems) {
      const { code, out, err } = await run(responses, { baseUrl });
      expect({ code, out }).toEqual({ code: 1, out: "" });
      expect(err).toContain(reason);
      expect(err).not.toContain("secret-token");
    }
    // Other gateways and insecure ones never see the token.
    expect((await run(account(), { baseUrl: "https://api.example.test/other" })).seen).toEqual([]);
    expect((await run(account(), { baseUrl: "http://api.example.test/provider" })).seen).toEqual([]);
  });

  test("is a command of both programs, with completions", () => {
    expect(parseArgs(["usage", "--json"])).toEqual({ kind: "usage", json: true, help: false });
    expect(parseArgs(["usage", "-h"], { program: "cxmd" })).toEqual({ kind: "usage", json: false, help: true });
    expect(parseArgs(["usage", "--all"])).toMatchObject({ kind: "error", exitCode: 2 });
    expect(parseArgs(["--", "usage"])).toMatchObject({ kind: "run", claudeArgs: ["usage"] });
    for (const shell of ["bash", "zsh", "fish", "powershell"] as const) {
      // Once for each program, as a subcommand and with its options.
      expect(generateCompletions(shell).match(/\busage\b/g)!.length).toBeGreaterThanOrEqual(4);
    }
  });
});

describe("prices", () => {
  test("come from the catalog, by any name of a model", async () => {
    const { fetchFn } = fakeApi(account());
    const lookup = await lookupPlan({ baseUrl: BASE_URL, token: "t", timeoutMs: 1_000, env: {}, fetchFn });
    const price = (id: string) => {
      const found = priceOf(lookup, id);
      return found && formatPrice(found);
    };
    expect(price("Claude-Sonnet-5-6[1m]")).toBe("$2/$10");
    expect(price("claude-haiku-latest")).toBe("from $0.10/$0.50");
    expect(price("vendor/gift")).toBe("free");
    expect(price("vendor/unpriced")).toBeNull();
    expect(price("vendor/unheard-of")).toBeNull();
  });

  test("are short but keep the digits that matter", () => {
    const short = (input: number, output: number) => formatPrice({ input, output, isTiered: false });
    expect(short(0.15, 0.6)).toBe("$0.15/$0.60");
    expect(short(0.075, 0.281)).toBe("$0.075/$0.281");
    expect(short(1.36, 10.25)).toBe("$1.36/$10.25");
  });

  test("are a column of the models table, explained once", () => {
    const models = [
      { id: "claude-sonnet-5-6", name: "Sonnet", context_length: 1_000_000 },
      { id: "vendor/unpriced", name: "Other" },
    ];
    const priceFor = (id: string) => (id === "claude-sonnet-5-6" ? PRICED : null);
    const lines = formatModelsTable(models, "all", "cxmd", { planNeeded: null, priceOf: priceFor }).split("\n");
    expect(lines[0]).toBe("MODEL ID           CONTEXT  PRICE   NAME");
    expect(lines[2]).toBe("claude-sonnet-5-6  1M       $2/$10  Sonnet");
    expect(lines[3]).toBe("vendor/unpriced    -        -       Other");
    expect(lines.filter((line) => line.includes("more than list price"))).toHaveLength(1);
    expect(lines.join("\n")).toContain("`cxmd usage`");
    // Without prices there is nothing to explain.
    expect(formatModelsTable(models, "all")).not.toContain("PRICE");
  });

  test("are in both /model pickers and survive the length limit", () => {
    const id = `vendor/${"x".repeat(200)}`;
    const long = describeModelRow({ id, context: "1M", needed: "Provider", price: PRICED });
    expect(long).toStartWith("Needs the Provider plan · $2/$10 per Mtok · vendor/x");
    expect(long).toHaveLength(120);

    const models = [
      { id: "vendor/chat", context_length: 1_000_000, supported_endpoints: ["/messages", "/responses"] },
    ];
    const row = "$2/$10 per Mtok · vendor/chat · 1M ctx";
    const claude = buildClaudeModelPickerData(models, { priceOf: () => PRICED })!;
    expect(claude.modelPicker.options[0]!.description).toBe(row);
    const codex = buildCodexModelCatalogJson(
      models,
      [{ slug: "gpt", visibility: "list", base_instructions: "x" }],
      { priceOf: () => PRICED },
    )!;
    expect(JSON.parse(codex).models[0].description).toBe(row);
  });
});

const CREDITS: Credits = {
  fiveHour: { used: 3.64, cap: 14, resetAt: NOW + 2 * HOUR },
  weekly: { used: 14.7, cap: 35, resetAt: NOW + 72 * HOUR },
  monthly: 55.264,
  extra: 0,
};
const session = (name: string) => JSON.stringify({ model: { id: "x", display_name: name } });

describe("status line", () => {
  const format = (credits: Partial<Credits>, plan: string | null = "GOAT", model: string | null = null) =>
    formatStatusLine({ plan, credits: { ...CREDITS, ...credits }, model, now: NOW });

  test("is one short line", () => {
    expect(format({}, "GOAT", "Claude Sonnet 5.6")).toBe(
      "GOAT · 5h 26% · week 42% · $55.26 left · Claude Sonnet 5.6",
    );
    expect(format({ fiveHour: null, weekly: null, monthly: 0, extra: 12 }, null)).toBe("$12.00 left");
  });

  test("makes a window from 80% on stand out, and says when it resets", () => {
    const at = (used: number) => format({ fiveHour: { used, cap: 100, resetAt: NOW + 2 * HOUR } });
    expect(at(79)).not.toContain("\x1b");
    expect(at(80)).toMatch(/^GOAT · \x1b\[1;31m5h 80%, resets \S*2:00[^\x1b]*\x1b\[0m · week 42% · /);
    expect(at(130)).toContain("5h 100%");
  });

  test("leaves out a window that has started over, and is empty without figures", () => {
    expect(format({ fiveHour: { used: 14, cap: 14, resetAt: NOW - 1 } })).toBe("GOAT · week 42% · $55.26 left");
    expect(format({ fiveHour: null, weekly: null, monthly: null }, "GOAT", "Sonnet")).toBe("");
  });

  /** A status line on a clock of its own, whose refreshes return `next`. */
  const start = () => {
    const state = { now: NOW, asked: 0, next: { ...CREDITS, monthly: 50 } as Credits | null };
    const line = createStatusLine({
      plan: "GOAT",
      credits: CREDITS,
      fetchCredits: async () => {
        state.asked++;
        return state.next;
      },
      now: () => state.now,
    });
    /** Let time pass while Claude Code runs the command every 30 s, and return the last text. */
    const wait = async (ms: number) => {
      for (const end = state.now + ms; state.now < end; ) {
        state.now += 30_000;
        line.render("");
        await Bun.sleep(0);
      }
      return line.render("");
    };
    return { state, line, wait };
  };

  test("asks for new figures now and then, until the last request must have been counted", async () => {
    const { state, line, wait } = start();
    expect(await wait(10 * MINUTE)).toContain("$55.26 left");
    expect(state.asked).toBe(0);

    // The first look after a pause answers at once with what is there.
    line.noteUse();
    expect(line.render(session("Sonnet"))).toBe("GOAT · 5h 26% · week 42% · $55.26 left · Sonnet");
    expect(await wait(MINUTE)).toContain("$50.00 left");
    for (let i = 0; i < 10; i++) {
      line.noteUse();
      await wait(MINUTE);
    }
    expect(state.asked).toBeWithin(5, 8);

    // Counting takes minutes, so the cost of the last request shows up while nothing happens.
    await wait(5 * MINUTE);
    state.next = { ...CREDITS, monthly: 43 };
    expect(await wait(3 * MINUTE)).toContain("$43.00 left");
    await wait(5 * MINUTE);
    const { asked } = state;
    await wait(20 * MINUTE);
    expect(state.asked).toBe(asked);
  });

  test("survives a refused refresh, but does not pass off old figures as current ones", async () => {
    const { state, line, wait } = start();
    state.next = null;
    line.noteUse();
    expect(await wait(9 * MINUTE)).toContain("$55.26 left");
    line.noteUse();
    expect(await wait(5 * MINUTE)).toBe("");
    state.next = CREDITS;
    line.noteUse();
    expect(await wait(3 * MINUTE)).toContain("$55.26 left");
  });

  test("closing cancels a refresh, which would keep ccmd running", async () => {
    let now = NOW;
    let signal: AbortSignal | undefined;
    const line = createStatusLine({
      plan: null,
      credits: CREDITS,
      fetchCredits: (s) => {
        signal = s;
        return new Promise(() => {});
      },
      now: () => now,
    });
    now += 10 * MINUTE;
    line.noteUse();
    line.render("");
    expect(signal!.aborted).toBe(false);
    line.close();
    expect(signal!.aborted).toBe(true);
  });

  test("a canceled request ends at once, whether or not the answer has begun", async () => {
    const hang = new Promise<Response>(() => {});
    const partial = () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([123])) }));
    for (const fetchFn of [() => hang, async () => partial()]) {
      const aborter = new AbortController();
      const options = { baseUrl: BASE_URL, token: "t", timeoutMs: 30_000, env: {}, orgId: null };
      const result = fetchCredits({
        ...options,
        signal: aborter.signal,
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      await Bun.sleep(5);
      const started = Date.now();
      aborter.abort();
      expect(await result).toBeNull();
      expect(Date.now() - started).toBeLessThan(1_000);
    }
  });

  test("can be turned off, and is off on Windows", () => {
    expect(isStatusLineDisabled({}, "linux")).toBe(false);
    expect(isStatusLineDisabled({ CCMD_NO_STATUS_LINE: "1" }, "darwin")).toBe(true);
    expect(isStatusLineDisabled({ CCMD_NO_STATUS_LINE: "0" }, "darwin")).toBe(false);
    expect(isStatusLineDisabled({}, "win32")).toBe(true);
  });
});

test("the relay gives the status line to its own secret only, and a use of a model is noted", async () => {
  const provider = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ content: [] }) });
  const sessions: string[] = [];
  let uses = 0;
  const options = {
    baseUrl: `http://127.0.0.1:${provider.port}/provider`,
    token: "real-key",
    models: [],
    getTraits: () => ({ efforts: [], seesImages: true }),
  };
  const relay = (await startRelay({
    ...options,
    statusLine: {
      render: (text) => {
        sessions.push(text);
        return "GOAT · 5h 26%";
      },
      noteUse: () => uses++,
      close: () => {},
    },
  }))!;
  const get = (url: string, init?: RequestInit) => fetch(url, init).then(async (r) => [r.status, await r.text()]);
  const auth = { headers: { authorization: `Bearer ${relay.token}` } };
  expect(await get(relay.statusUrl!)).toEqual([200, "GOAT · 5h 26%"]);
  await get(relay.statusUrl!, { method: "POST", body: "{}" });
  expect(sessions).toEqual(["", "{}"]);
  expect(await get(`${relay.baseUrl}/status/guess`)).toMatchObject([401, expect.any(String)]);
  // It ends up in a command line, so it must not be good for anything else.
  const secret = relay.statusUrl!.split("/").at(-1)!;
  expect(relay.token).not.toBe(secret);
  const models = await get(`${relay.baseUrl}/v1/models`, { headers: { authorization: `Bearer ${secret}` } });
  expect(models[0]).toBe(401);

  expect(uses).toBe(0);
  await get(`${relay.baseUrl}/v1/messages`, { method: "POST", body: JSON.stringify({ model: "m", messages: [] }), ...auth });
  await get(`${relay.baseUrl}/v1/models`, auth);
  for (let i = 0; i < 100 && uses === 0; i++) await Bun.sleep(5);
  expect(uses).toBe(1);
  relay.close();

  const without = (await startRelay(options))!;
  expect(without.statusUrl).toBeNull();
  without.close();
  provider.stop(true);
});

describe.skipIf(IS_WIN)("a launch with a status line", () => {
  const bin = path.join(TMP_DIR, "bin");
  const home = path.join(TMP_DIR, "home");
  const cwd = path.join(TMP_DIR, "work");
  let provider: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    for (const dir of [bin, path.join(home, ".claude"), path.join(cwd, ".claude")]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const { fetchFn } = fakeApi(account({ "/v1/billing/credits": creditsAnswer(Date.now()) }));
    provider = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => fetchFn(req.url) });
    // Stands in for Claude Code: runs the status line command the way Claude Code does.
    fs.writeFileSync(
      path.join(bin, "claude.mjs"),
      `import { spawnSync } from "node:child_process";
const { argv, env } = process;
const at = argv.indexOf("--settings");
const settings = at === -1 ? {} : JSON.parse(argv[at + 1]);
const { ANTHROPIC_AUTH_TOKEN: token, ...rest } = env;
const res = settings.statusLine && spawnSync("/bin/sh", ["-c", settings.statusLine.command], {
  env: rest, input: ${JSON.stringify(session("Sonnet 5.6"))}, encoding: "utf8",
});
console.log(JSON.stringify({ settings, text: res?.stdout, status: res?.status, secretInArgs: argv.join(" ").includes(env.${STATUS_URL_ENV} ?? "-none-") }));
`,
    );
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${NODE_BIN}" "${bin}/claude.mjs" "$@"\n`, { mode: 0o755 });
  });
  afterEach(() => {
    for (const dir of [home, cwd]) fs.rmSync(path.join(dir, ".claude", "settings.json"), { force: true });
  });
  afterAll(() => provider.stop(true));

  const launch = async (env: Record<string, string> = {}, args: string[] = [], runtime = NODE_BIN) => {
    const child = Bun.spawn([runtime, DIST_CLI, ...args], {
      cwd,
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: home,
        COMMAND_CODE_API_KEY: "real-key",
        COMMAND_CODE_BASE_URL: `http://127.0.0.1:${provider.port}/provider`,
        ...env,
      },
      stdin: "ignore",
      stderr: "pipe",
    });
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return JSON.parse(out) as Json;
  };

  for (const [name, runtime] of [["node", NODE_BIN], ["bun", process.execPath]] as const) {
    test(`${name}: the command prints the credits, and its secret is not in the arguments`, async () => {
      const { settings, text, status, secretInArgs } = await launch({}, [], runtime);
      expect(settings.statusLine).toEqual(CLAUDE_STATUS_LINE);
      expect(settings.modelPicker.options[0].description).toStartWith("$2/$10 per Mtok");
      expect({ text, status }).toEqual({ text: "GOAT · 5h 26% · week 42% · $55.26 left · Sonnet 5.6", status: 0 });
      expect(secretInArgs).toBe(false);
    }, 20_000);
  }

  test("a status line of the user's own stays", async () => {
    const own = JSON.stringify({ statusLine: { type: "command", command: "date" } });
    for (const dir of [home, cwd]) {
      const file = path.join(dir, ".claude", "settings.json");
      fs.writeFileSync(file, own);
      expect((await launch()).settings.statusLine).toBeUndefined();
      fs.rmSync(file);
    }
    expect((await launch({}, ["--settings", own])).settings.statusLine.command).toBe("date");
    expect((await launch({ CCMD_NO_STATUS_LINE: "1" })).settings.statusLine).toBeUndefined();
    expect((await launch({ CCMD_NO_RELAY: "1" })).settings.statusLine).toBeUndefined();
    // The same launch has one otherwise, so the checks above mean something.
    expect((await launch({ CCMD_NO_MODEL_PICKER: "1" })).settings).toEqual({ statusLine: CLAUDE_STATUS_LINE });
  }, 30_000);
});
