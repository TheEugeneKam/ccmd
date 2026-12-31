import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Relay, isRelayDisabled, startRelay } from "../src/relay";

const DIST_CLI = path.resolve(import.meta.dir, "..", "dist", "ccmd.mjs");
const NODE_BIN = Bun.which("node") ?? "node";
const IS_WIN = process.platform === "win32";
const KEY = "real-command-code-key";
const TMP_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-relay-test-")));

type Json = Record<string, any>;
const MODELS = [
  { id: "claude-sonnet-5-6", context_length: 1_000_000, supported_endpoints: ["/messages"] },
  { id: "Vendor/Chat", context_length: 1_000_000, supported_endpoints: ["/chat/completions", "/responses"] },
];

const sse = (events: unknown[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  });

/** Answers like Command Code, including what it refuses. */
let seen: Array<{ path: string; headers: Headers; body: Json | null }> = [];
let chatReply: (body: Json) => Response;
const provider = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    const body = req.method === "POST" ? ((await req.json()) as Json) : null;
    const where = url.pathname.replace("/provider/v1", "") + url.search;
    seen.push({ path: where, headers: req.headers, body });
    const refuse = (status: number, message: string) =>
      Response.json({ type: "error", error: { type: "invalid_request_error", message } }, { status });
    if (req.headers.get("authorization") !== `Bearer ${KEY}`) {
      return refuse(401, "Invalid 'Authorization' header or token.");
    }
    if (where === "/models") {
      return Response.json({ data: MODELS });
    }
    if (url.pathname.endsWith("/messages")) {
      const bad = body!.messages.findIndex((m: Json) => !["user", "assistant"].includes(m.role));
      return bad === -1
        ? Response.json({ id: "msg_1", content: [{ type: "text", text: "native" }] })
        : refuse(400, `Invalid discriminator value. Expected 'user' | 'assistant' at messages.${bad}.role`);
    }
    return url.pathname.endsWith("/chat/completions") ? chatReply(body!) : refuse(404, "404 Not found.");
  },
});
const BASE_URL = `http://127.0.0.1:${provider.port}/provider`;

let relay: Relay;
beforeAll(async () => {
  relay = (await startRelay({
    baseUrl: BASE_URL,
    token: KEY,
    models: MODELS,
    getTraits: () => ({ efforts: ["low", "high"], seesImages: true }),
  }))!;
});
beforeEach(() => {
  seen = [];
  chatReply = () =>
    sse([{ choices: [{ delta: { content: "translated" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
});
afterAll(() => {
  relay.close();
  provider.stop(true);
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

const post = (body: Json, headers: Record<string, string> = {}) =>
  fetch(`${relay.baseUrl}/v1/messages?beta=true`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${relay.token}`,
      "content-type": "application/json",
      "x-claude-code-session-id": "session-1",
      "x-cmd-zdr": "1",
      ...headers,
    },
    body: JSON.stringify(body),
  });
const messages = [
  { role: "user", content: "hi" },
  { role: "system", content: "Be brief." },
];

describe("relay", () => {
  test("only serves its own session, and never reveals the key", async () => {
    for (const authorization of ["", "Bearer wrong", `Bearer ${KEY}`]) {
      const res = await post({ model: "claude-sonnet-5-6", messages }, { authorization });
      expect(res.status).toBe(401);
    }
    expect(seen).toEqual([]);
    expect(relay.token).not.toContain(KEY);
    expect(new URL(relay.baseUrl).hostname).toBe("127.0.0.1");
    // Claude Code checks the connection without credentials.
    expect((await fetch(`${relay.baseUrl}/api/hello`, { method: "HEAD" })).status).toBe(200);
  });

  test("fixes native requests and passes everything else through", async () => {
    const res = await post({ model: "claude-sonnet-5-6", messages, max_tokens: 5 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).content[0].text).toBe("native");
    const [request] = seen;
    expect(request!.path).toBe("/messages?beta=true");
    expect(request!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(request!.headers.get("x-claude-code-session-id")).toBe("session-1");
    expect(request!.headers.get("x-cmd-zdr")).toBe("1");
    expect(request!.body!.messages.map((m: Json) => m.role)).toEqual(["user"]);
    expect(request!.body!.max_tokens).toBe(5);

    const auth = { headers: { authorization: `Bearer ${relay.token}` } };
    const models = (await (await fetch(`${relay.baseUrl}/v1/models`, auth)).json()) as Json;
    expect(models.data).toHaveLength(MODELS.length);
    const count = await fetch(`${relay.baseUrl}/v1/messages/count_tokens`, { method: "POST", body: "{}", ...auth });
    expect(count.status).toBe(404);
    expect(relay.usedModels.has("claude-sonnet-5-6")).toBe(true);
  });

  test("translates for models without a Messages endpoint", async () => {
    const res = await post({ model: "vendor/chat", messages, stream: true, output_config: { effort: "max" } });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const body = await res.text();
    expect(body).toContain('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"translated"}}');
    expect(body).toEndWith('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    expect(seen[0]!.path).toBe("/chat/completions");
    expect(seen[0]!.body!.reasoning_effort).toBe("high");
    expect(seen[0]!.headers.get("x-cmd-zdr")).toBe("1");

    chatReply = () => Response.json({ choices: [{ message: { content: "whole" }, finish_reason: "stop" }] });
    const whole = (await (await post({ model: "vendor/chat", messages })).json()) as Json;
    expect(whole.content).toEqual([{ type: "text", text: "whole" }]);
  });

  test("errors reach Claude Code in the format it understands", async () => {
    chatReply = () =>
      Response.json(
        { error: { message: "MODEL_NOT_IN_PLAN: X available in Pro", type: "permission_error" } },
        { status: 403, headers: { "retry-after": "7" } },
      );
    const refused = await post({ model: "vendor/chat", messages, stream: true });
    expect(refused.status).toBe(403);
    expect(refused.headers.get("retry-after")).toBe("7");
    expect(await refused.json()).toEqual({
      type: "error",
      error: { type: "permission_error", message: "MODEL_NOT_IN_PLAN: X available in Pro" },
    });

    chatReply = () => sse([{ choices: [{ delta: { content: "Hel" } }] }]);
    const cut = await (await post({ model: "vendor/chat", messages, stream: true })).text();
    expect(cut).toContain("event: error");
    expect(cut).not.toContain("message_stop");

    const tools = [{ type: "web_search_20250305", name: "web_search" }];
    expect((await post({ model: "vendor/chat", messages, tools })).status).toBe(400);
    expect((await post({ model: "vendor/chat" })).status).toBe(400);
  });

  test("interrupting a reply stops it at the provider and leaves the relay running", async () => {
    let stopped = false;
    chatReply = () =>
      new Response(
        new ReadableStream({
          async pull(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"on and on "}}]}\n\n'));
            await Bun.sleep(5);
          },
          cancel() {
            stopped = true;
          },
        }),
      );
    const interrupted = await post({ model: "vendor/chat", messages, stream: true });
    const reader = interrupted.body!.getReader();
    await reader.read();
    await reader.cancel();
    for (let i = 0; i < 100 && !stopped; i++) {
      await Bun.sleep(10);
    }
    expect(stopped).toBe(true);
    expect((await post({ model: "claude-sonnet-5-6", messages })).status).toBe(200);
  });

  test("an unreachable provider is an error Claude Code retries", async () => {
    const offline = (await startRelay({
      baseUrl: "http://127.0.0.1:9/provider",
      token: KEY,
      models: [],
      getTraits: () => ({ efforts: [], seesImages: true }),
    }))!;
    const res = await fetch(`${offline.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${offline.token}` },
      body: JSON.stringify({ model: "claude-sonnet-5-6", messages }),
    });
    expect(res.status).toBe(502);
    expect(((await res.json()) as Json).error.message).toContain("could not reach Command Code");
    offline.close();
  });
});

test("the relay retries once when a pooled connection turns out to be closed", async () => {
  const failWith = (code: string) =>
    Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("closed"), { code }) });
  const ask = async (failures: Error[]) => {
    let calls = 0;
    const flaky = (await startRelay({
      baseUrl: BASE_URL,
      token: KEY,
      models: MODELS,
      getTraits: () => ({ efforts: [], seesImages: true }),
      fetchFn: (async (...args: Parameters<typeof fetch>) => {
        const failure = failures[calls++];
        if (failure) throw failure;
        return fetch(...args);
      }) as typeof fetch,
    }))!;
    const res = await fetch(`${flaky.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${flaky.token}` },
      body: JSON.stringify({ model: "claude-sonnet-5-6", messages }),
    });
    await res.arrayBuffer();
    flaky.close();
    return { status: res.status, calls };
  };
  const closed = failWith("UND_ERR_SOCKET");
  expect(await ask([closed])).toEqual({ status: 200, calls: 2 });
  expect(await ask([closed, closed])).toEqual({ status: 502, calls: 2 });
  // Anything else is left to Claude Code, which waits before it tries again.
  expect(await ask([failWith("ENOTFOUND")])).toEqual({ status: 502, calls: 1 });
});

test("the relay steps aside for proxies, which Node's fetch would bypass", () => {
  expect(isRelayDisabled({}, "linux")).toBe(false);
  expect(isRelayDisabled({ CCMD_NO_RELAY: "1" }, "linux")).toBe(true);
  expect(isRelayDisabled({ CCMD_NO_RELAY: "0" }, "linux")).toBe(false);
  expect(isRelayDisabled({ https_proxy: "http://proxy:3128" }, "linux")).toBe(true);
});

describe.skipIf(IS_WIN)("a launch through the relay", () => {
  const bin = path.join(TMP_DIR, "bin");
  const home = path.join(TMP_DIR, "home");
  beforeAll(() => {
    fs.mkdirSync(bin);
    fs.mkdirSync(home);
    // Stands in for Claude Code: sends one request, then reports what it could see.
    fs.writeFileSync(
      path.join(bin, "claude.mjs"),
      `const { env, argv } = process;
const res = await fetch(env.ANTHROPIC_BASE_URL + "/v1/messages", {
  method: "POST",
  headers: { authorization: "Bearer " + env.ANTHROPIC_AUTH_TOKEN },
  body: JSON.stringify({ model: env.ANTHROPIC_MODEL, messages: ${JSON.stringify(messages)} }),
});
const reply = await res.json();
console.log(JSON.stringify({
  status: res.status,
  text: reply.content?.[0].text,
  seesKey: JSON.stringify([env, argv]).includes(${JSON.stringify(KEY)}),
  agentView: env.CLAUDE_CODE_DISABLE_AGENT_VIEW,
  settings: JSON.parse(argv[argv.indexOf("--settings") + 1]),
}));
process.exit(7);
`,
    );
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${NODE_BIN}" "${bin}/claude.mjs" "$@"\n`, { mode: 0o755 });
  });

  for (const [name, runtime] of [["node", NODE_BIN], ["bun", process.execPath]] as const) {
    test(`${name}: reaches a translated model without exposing the key`, async () => {
      chatReply = () => Response.json({ choices: [{ message: { content: "translated" }, finish_reason: "stop" }] });
      const child = Bun.spawn([runtime, DIST_CLI, "--model", "Vendor/Chat", "-p", "hi"], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, COMMAND_CODE_API_KEY: KEY, COMMAND_CODE_BASE_URL: BASE_URL },
        stdin: "ignore",
        stderr: "pipe",
      });
      const started = Date.now();
      const out = JSON.parse(await new Response(child.stdout).text()) as Json;
      const printed = Date.now();
      expect(await child.exited).toBe(7);
      // An open server or connection must not keep ccmd running after Claude Code exits.
      expect(Date.now() - printed).toBeLessThan(2_000);
      expect(printed - started).toBeLessThan(10_000);
      expect(out).toMatchObject({ status: 200, text: "translated", seesKey: false, agentView: "1" });
      const rows = out.settings.modelPicker.options as Json[];
      expect(rows.map((row) => row.model).sort()).toEqual(["Vendor/Chat", "claude-sonnet-5-6"]);
    }, 20_000);
  }
});
