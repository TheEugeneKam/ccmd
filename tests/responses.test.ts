import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rankCodexModels } from "../src/codex";
import { type Relay, startRelay } from "../src/relay";
import {
  type ResponsesRequest,
  createResponsesTranslator,
  dropTranslatedReasoning,
  toMessagesRequest,
  toNativeRequest,
} from "../src/responses";
import { UnsupportedRequestError, adaptRequest, toChatRequest } from "../src/translate";

type Json = Record<string, any>;
const request = (fields: Partial<ResponsesRequest>): ResponsesRequest => ({
  model: "vendor/model",
  input: [say("user", "hi")],
  ...fields,
});
const say = (role: string, text: string) => ({
  type: "message",
  role,
  content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
});
const text = (value: string) => ({ type: "text", text: value });
const schema = { type: "object", properties: { cmd: { type: "string" } } };
const claude = { efforts: ["low", "medium", "high", "xhigh", "max"], seesImages: true };

/** What Codex would send back in its history after a reply made of these Messages events. */
function reply(events: Json[], tools: Json[] = []): { events: Json[]; items: Json[]; last: Json } {
  const sent: Json[] = [];
  const { codexTools } = toMessagesRequest(request({ tools }));
  const translator = createResponsesTranslator("vendor/model", codexTools, (e) => sent.push(e));
  events.forEach(translator.push);
  const items = sent.filter((e) => e.type === "response.output_item.done").map((e) => e.item);
  return { events: sent, items, last: sent.at(-1)! };
}
const block = (content_block: Json, ...deltas: Json[]) => [
  { type: "content_block_start", content_block },
  ...deltas.map((delta) => ({ type: "content_block_delta", delta })),
  { type: "content_block_stop" },
];
const callTool = (id: string, name: string, ...parts: string[]) =>
  block({ type: "tool_use", id, name, input: {} }, ...parts.map((partial_json) => ({ type: "input_json_delta", partial_json })));
const end = (stop_reason: string) => [
  { type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 7 } },
  { type: "message_stop" },
];

const TOOLS = [
  { type: "function", name: "exec_command", description: "Run", strict: false, parameters: schema },
  {
    type: "namespace",
    name: "mcp__logs",
    description: "Read the profile first.",
    tools: [
      { type: "function", name: "get", description: "Get", parameters: schema },
      { type: "function", name: `find_${"x".repeat(60)}`, description: "Find", parameters: schema },
    ],
  },
  { type: "custom", name: "apply_patch", description: "Edit files.", format: { type: "grammar", syntax: "lark", definition: "start: hunk+" } },
  { type: "tool_search", execution: "client", description: "Find tools", parameters: schema },
  { type: "web_search", external_web_access: false },
];

describe("toMessagesRequest", () => {
  test("translates a tool loop", () => {
    const { request: translated } = toMessagesRequest(
      request({
        tools: TOOLS,
        reasoning: { effort: "ultra", summary: "auto" },
        input: [
          say("developer", "You are Codex."),
          say("user", "look"),
          { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "gAAAA-only-openai-can-read-this" },
          say("assistant", "Looking."),
          { type: "function_call", name: "exec_command", arguments: '{"cmd":"ls"}', call_id: "functions.exec:0" },
          { type: "function_call", name: "get", namespace: "mcp__logs", arguments: "{broken", call_id: "c2" },
          { type: "function_call_output", call_id: "functions.exec:0", output: "" },
          {
            type: "function_call_output",
            call_id: "c2",
            output: [
              { type: "input_text", text: "a picture" },
              { type: "input_image", image_url: "data:image/png;base64,AAAA" },
              { type: "input_audio", audio_url: "data:audio/wav;base64,AAAA" },
            ],
          },
          say("developer", "Be brief."),
          { type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch", call_id: "c3" },
          { type: "custom_tool_call_output", call_id: "c3", output: "Done" },
        ],
      }),
    );
    expect(translated.system).toEqual([
      text("You are Codex."),
      text("# Tool groups\n\nmcp__logs__*: Read the profile first."),
    ]);
    expect(translated.output_config).toEqual({ effort: "max" });
    expect(adaptRequest(translated).messages).toEqual([
      { role: "user", content: [text("look")] },
      {
        role: "assistant",
        content: [
          text("Looking."),
          { type: "tool_use", id: "functions_exec_0", name: "exec_command", input: { cmd: "ls" } },
          { type: "tool_use", id: "c2", name: "mcp__logs__get", input: { arguments: "{broken" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "functions_exec_0", content: [text("(no output)")] },
          {
            type: "tool_result",
            tool_use_id: "c2",
            content: [
              text("a picture"),
              { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
              text("[audio omitted: this model cannot read it]"),
            ],
          },
          text("<system-reminder>\nBe brief.\n</system-reminder>"),
        ],
      },
      { role: "assistant", content: [{ type: "tool_use", id: "c3", name: "apply_patch", input: { input: "*** Begin Patch" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c3", content: [text("Done")] }] },
    ]);
  });

  test("declares every tool that runs in Codex, under a name other models accept", () => {
    const { tools } = toMessagesRequest(request({ tools: TOOLS })).request;
    const names = tools!.map((tool) => tool.name);
    expect(names).toEqual([
      "exec_command",
      "mcp__logs__get",
      expect.stringMatching(/^mcp__logs__find_x+_[0-9a-f]{8}$/),
      "apply_patch",
      "tool_search",
    ]);
    expect(names.every((name) => name.length <= 64)).toBe(true);
    expect(tools![0]).toEqual({ name: "exec_command", description: "Run", input_schema: schema });
    expect(tools![3]!.description).toContain("lark grammar:\nstart: hunk+");
    expect(tools![3]!.input_schema).toMatchObject({ required: ["input"] });
  });

  test("takes tools from the input only when the request has none of its own", () => {
    const inherited = { type: "additional_tools", role: "developer", tools: [{ type: "namespace", name: "functions", tools: [TOOLS[2]!] }] };
    const names = (fields: Partial<ResponsesRequest>) =>
      toMessagesRequest(request(fields)).request.tools?.map((tool) => tool.name);
    expect(names({ input: [inherited, say("user", "hi")] })).toEqual(["apply_patch"]);
    expect(names({ input: [inherited, say("user", "hi")], tools: [TOOLS[0]!] })).toEqual(["exec_command"]);

    const found = { type: "tool_search_output", call_id: "s1", tools: [TOOLS[1]!] };
    const input = [say("user", "hi"), { type: "tool_search_call", call_id: "s1", arguments: { query: "logs" } }, found];
    expect(names({ input, tools: [TOOLS[3]!] })?.slice(0, 2)).toEqual(["tool_search", "mcp__logs__get"]);
    const { messages } = toMessagesRequest(request({ input })).request;
    expect(JSON.stringify(messages.at(-1))).toContain("Loaded mcp__logs__get, ");
  });

  test("says what it cannot translate instead of leaving it out", () => {
    const translate = (item: Json) => () => toMessagesRequest(request({ input: [say("user", "hi"), item] }));
    const message = (content: Json) => ({ type: "agent_message", author: "/root", content: [content] });
    expect(translate({ type: "compaction", encrypted_content: "gAAAA" })).toThrow(UnsupportedRequestError);
    expect(translate({ type: "something_new" })).toThrow('"something_new"');
    expect(translate(message({ type: "encrypted_content", encrypted_content: "gAAAAAB" }))).toThrow("encrypted");
    // Codex uses the same label when the provider did not encrypt the message.
    const { request: plain } = translate(message({ type: "encrypted_content", encrypted_content: "Count the files." }))();
    expect(plain.messages.at(-1)!.content).toEqual([text("Message from agent /root:"), text("Count the files.")]);
  });

  test("a reply that broke off is continued by a user turn", () => {
    const { messages } = toMessagesRequest(request({ input: [say("user", "hi"), say("assistant", "Hel")] })).request;
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });
});

test("a reply comes back from Codex's history as the model wrote it", () => {
  const thinking = { type: "thinking", thinking: "Hmm.", signature: "EqQB" };
  const { items } = reply([
    { type: "message_start", message: {} },
    ...block({ type: "thinking", thinking: "", signature: "" }, { type: "thinking_delta", thinking: "Hmm." }, { type: "signature_delta", signature: "EqQB" }),
    ...block({ type: "redacted_thinking", data: "secret" }),
    ...block({ type: "text", text: "" }, { type: "text_delta", text: "Checking." }),
    ...callTool("t1", "mcp__logs__get", '{"cmd":', '"x"}'),
    ...end("tool_use"),
  ], TOOLS);
  const history = [say("user", "hi"), ...items, { type: "function_call_output", call_id: "t1", output: "ok" }];
  const { messages } = toMessagesRequest(request({ input: history })).request;
  expect(messages[1]!.content).toEqual([
    thinking,
    { type: "redacted_thinking", data: "secret" },
    text("Checking."),
    { type: "tool_use", id: "t1", name: "mcp__logs__get", input: { cmd: "x" } },
  ]);
  // Claude refuses thinking that nothing follows, as after an interruption.
  const interrupted = [say("user", "hi"), items[0]!, say("user", "never mind")];
  expect(toMessagesRequest(request({ input: interrupted })).request.messages.map((m) => m.role)).toEqual(["user", "user"]);
  // Other models' endpoints refuse reasoning they did not encrypt.
  expect(dropTranslatedReasoning(request({ input: history })).input.map((item) => item.type)).toEqual([
    "message", "message", "function_call", "function_call_output",
  ]);
  const untouched = request({ input: [{ type: "reasoning", encrypted_content: "gAAAA" }] });
  expect(dropTranslatedReasoning(untouched)).toBe(untouched);
});

test("the same history translates the same way as the conversation grows", () => {
  // Otherwise Claude would refuse its earlier thinking, and prompt caches would miss.
  const thought = reply([...block({ type: "thinking", thinking: "a", signature: "S" })]).items[0]!;
  const history = [
    say("developer", "You are Codex."),
    say("user", "one"),
    thought,
    { type: "function_call", name: "exec_command", arguments: "{}", call_id: "c1" },
    { type: "function_call_output", call_id: "c1", output: "ok" },
    say("developer", "New rules."),
    thought,
    say("assistant", "done"),
    say("user", "two"),
  ];
  const translate = (input: Json[]) => {
    const { system, messages } = adaptRequest(toMessagesRequest(request({ input, tools: TOOLS })).request);
    return { system, messages };
  };
  const whole = translate(history);
  for (const length of [2, 6, 9]) {
    const { system, messages } = translate(history.slice(0, length));
    expect(system).toEqual(whole.system);
    expect(messages).toEqual(whole.messages.slice(0, messages.length));
  }
});

describe("toNativeRequest", () => {
  const input = [say("developer", "You are Codex."), say("user", "a"), say("assistant", "b"), say("user", "c")];
  const native = (fields: Partial<ResponsesRequest>, traits = claude): Json =>
    toNativeRequest(adaptRequest(toMessagesRequest(request({ input, ...fields })).request), traits);

  test("marks what Claude should cache: the instructions and the last two turns", () => {
    const { system, messages } = native({});
    const marked = (content: Json[]) => content.map((b) => b.cache_control?.type ?? null);
    expect(marked(system)).toEqual(["ephemeral"]);
    expect(messages.map((m: Json) => marked(m.content))).toEqual([["ephemeral"], [null], ["ephemeral"]]);
  });

  test("asks for thinking the way each model accepts", () => {
    expect(native({ reasoning: { effort: "high", summary: "auto" } })).toMatchObject({
      max_tokens: 128_000,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    });
    // The newest models cannot turn thinking off.
    expect(native({ reasoning: { effort: "none" } })).toMatchObject({
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
    });
    const older = native({ reasoning: { effort: "high" } }, { efforts: [], seesImages: true });
    expect([older.thinking, older.output_config, older.max_tokens]).toEqual([undefined, undefined, 32_000]);
  });

  test("leaves out schema constraints that Claude refuses, but not properties named like them", () => {
    const title = { type: "string", minLength: 1, maxLength: 36 };
    const format = { type: "json_schema", schema: { type: "object", properties: { title, maximum: { type: "integer" } } } };
    expect(native({ text: { format } }).output_config.format).toEqual({
      type: "json_schema",
      schema: { type: "object", properties: { title: { type: "string" }, maximum: { type: "integer" } } },
    });
  });
});

describe("createResponsesTranslator", () => {
  test("streams a reply in the events Codex reads", () => {
    const { events, items, last } = reply([
      { type: "message_start", message: { usage: { input_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 5 } } },
      ...block({ type: "thinking", thinking: "", signature: "" }, { type: "thinking_delta", thinking: "Hm" }, { type: "thinking_delta", thinking: "m" }),
      ...block({ type: "text", text: "" }, { type: "text_delta", text: "\n" }, { type: "text_delta", text: "Hel" }, { type: "text_delta", text: "lo" }),
      { type: "ping" },
      ...end("end_turn"),
    ]);
    expect(events.map((e) => e.type.replace("response.", ""))).toEqual([
      "created",
      "output_item.added",
      "reasoning_summary_part.added",
      "reasoning_summary_text.delta",
      "reasoning_summary_text.delta",
      "output_item.done",
      "output_item.added",
      "output_text.delta",
      "output_text.delta",
      "output_item.done",
      "in_progress",
      "completed",
    ]);
    expect(items[0]!.summary).toEqual([{ type: "summary_text", text: "Hmm" }]);
    expect(items[1]).toMatchObject({ role: "assistant", content: [{ type: "output_text", text: "\nHello" }] });
    expect(events.slice(1, -2).map((e) => e.output_index)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1]);
    // Codex counts cached tokens as part of the input.
    expect(last.response).toMatchObject({
      status: "completed",
      output: items,
      usage: {
        input_tokens: 95,
        input_tokens_details: { cached_tokens: 80, cache_write_tokens: 5 },
        output_tokens: 7,
        total_tokens: 102,
      },
    });
    // Providers behind Codex check these prefixes when the items come back.
    expect(items.map((item) => item.id.split("_")[0])).toEqual(["rs", "msg"]);
  });

  test("tool calls go back to the kind of tool Codex declared", () => {
    const { events, items } = reply([
      ...block({ type: "text", text: "" }, { type: "text_delta", text: "\n\n" }),
      ...callTool("t1", "exec_command", '{"cmd":', '"ls"}'),
      ...callTool("t2", "mcp__logs__get"),
      ...callTool("t3", "apply_patch", '{"input":"*** Begin Patch\\n"}'),
      ...callTool("t4", "apply_patch", "*** not JSON"),
      ...callTool("t5", "tool_search", '{"cmd":"x"}'),
      ...callTool("t6", "made_up", "{}"),
      ...end("tool_use"),
    ], TOOLS);
    const plain = items.map(({ id, ...item }) => item);
    const status = "completed";
    // A blank text block is no message.
    expect(plain).toEqual([
      { type: "function_call", call_id: "t1", status, name: "exec_command", arguments: '{"cmd":"ls"}' },
      { type: "function_call", call_id: "t2", status, name: "get", namespace: "mcp__logs", arguments: "{}" },
      { type: "custom_tool_call", call_id: "t3", status, name: "apply_patch", input: "*** Begin Patch\n" },
      { type: "custom_tool_call", call_id: "t4", status, name: "apply_patch", input: "*** not JSON" },
      { type: "tool_search_call", call_id: "t5", status, execution: "client", arguments: { cmd: "x" } },
      { type: "function_call", call_id: "t6", status, name: "made_up", arguments: "{}" },
    ]);
    const deltas = events.filter((e) => e.type === "response.function_call_arguments.delta" && e.item_id === items[0]!.id);
    expect(deltas.map((e) => e.delta).join("")).toBe('{"cmd":"ls"}');
    expect(events[0]!.item).toMatchObject({ status: "in_progress", arguments: "" });
  });

  test("tells Codex how a reply ended", () => {
    const ending = (reason: string) => reply(end(reason)).last;
    expect(ending("max_tokens")).toMatchObject({
      type: "response.incomplete",
      response: { incomplete_details: { reason: "max_output_tokens" } },
    });
    expect(ending("refusal")).toMatchObject({
      type: "response.failed",
      response: { error: { code: "content_policy_violation", message: expect.stringContaining("declined") } },
    });
    expect(ending("schema_enforcement_failed").type).toBe("response.failed");
    expect(() => reply([{ type: "error", error: { message: "overloaded" } }])).toThrow("overloaded");
  });
});

const DIST_CLI = path.resolve(import.meta.dir, "..", "dist", "cxmd.mjs");
const NODE_BIN = Bun.which("node") ?? "node";
const KEY = "real-command-code-key";
const TMP_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-responses-test-")));
const MODELS = [
  { id: "claude-haiku-5-5", supported_endpoints: ["/messages"] },
  { id: "gpt-6-luna", supported_endpoints: ["/chat/completions", "/responses"] },
  { id: "Vendor/Chat", supported_endpoints: ["/chat/completions"] },
  { id: "Vendor/Flaky", supported_endpoints: ["/chat/completions", "/responses"] },
  { id: "Vendor/Native", supported_endpoints: ["/responses"] },
];
const REFUSAL = "The provider rejected this request (type: invalid_request_error).";

const sse = (events: Json[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
const refuse = (status: number, message: string, headers = {}) =>
  Response.json({ error: { message, type: "invalid_request_error" } }, { status, headers });
const chatReply = () =>
  sse([{ choices: [{ delta: { content: "translated" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
const nativeReply = () =>
  sse([{ type: "message_start", message: {} }, ...block({ type: "text", text: "" }, { type: "text_delta", text: "from Claude" }), ...end("end_turn")]);

/** Stands in for Command Code; `answers` holds what each endpoint replies. */
let seen: Array<{ path: string; headers: Headers; raw: string; body: Json }> = [];
let answers: Record<string, (body: Json) => Response>;
const provider = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const where = new URL(req.url).pathname.replace("/provider/v1", "");
    if (where === "/models") {
      return Response.json({ data: MODELS });
    }
    const raw = await req.text();
    seen.push({ path: where, headers: req.headers, raw, body: raw ? JSON.parse(raw) : {} });
    return answers[where]?.(seen.at(-1)!.body) ?? refuse(404, "404 Not found.");
  },
});
const BASE_URL = `http://127.0.0.1:${provider.port}/provider`;

let relay: Relay;
const openRelay = async () =>
  (relay = (await startRelay({ baseUrl: BASE_URL, token: KEY, models: MODELS, getTraits: () => claude }))!);
beforeAll(openRelay);
beforeEach(() => {
  seen = [];
  answers = {
    "/responses": () => sse([{ type: "response.completed", response: { id: "native" } }]),
    "/chat/completions": chatReply,
    "/messages": nativeReply,
  };
});
afterAll(() => {
  relay.close();
  provider.stop(true);
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});
const ask = (model: string, input: Json[] = [say("user", "hi")], fields: Json = {}) =>
  fetch(`${relay.baseUrl}/v1/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${relay.token}`, "session-id": "session-1" },
    body: JSON.stringify({ model, input, stream: true, ...fields }, null, 1),
  });
const paths = () => seen.map((r) => r.path);

describe("the relay, for Codex", () => {
  test("passes requests for models with a Responses endpoint through unchanged", async () => {
    const res = await ask("gpt-6-luna");
    expect(await res.text()).toBe('data: {"type":"response.completed","response":{"id":"native"}}\n\n');
    expect(seen[0]!.raw).toBe(JSON.stringify({ model: "gpt-6-luna", input: [say("user", "hi")], stream: true }, null, 1));
    expect(seen[0]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.headers.get("session-id")).toBe("session-1");
    // All but reasoning from translated models, which would make the provider refuse them.
    const [thought] = reply(block({ type: "thinking", thinking: "", signature: "S" })).items;
    await (await ask("gpt-6-luna", [say("user", "hi"), thought!])).text();
    expect(seen[1]!.body.input).toEqual([say("user", "hi")]);
  });

  test("translates for chat models and Claude", async () => {
    const chat = await ask("vendor/chat", undefined, { reasoning: { effort: "high" } });
    expect(chat.headers.get("content-type")).toBe("text/event-stream");
    const body = await chat.text();
    expect(body).toStartWith("event: response.created\n");
    expect(body).toContain('"type":"output_text","text":"translated"');
    expect(body).toContain("event: response.completed\n");
    expect(seen[0]).toMatchObject({ path: "/chat/completions", body: { reasoning_effort: "high", stream: true } });

    // An alias, which the provider does not list.
    expect(await (await ask("claude-haiku-4-5")).text()).toContain("from Claude");
    expect(seen[1]!.path).toBe("/messages");
    expect(seen[1]!.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(seen[1]!.headers.get("session-id")).toBe("session-1");
  });

  test("translates when a model turns out not to work on its Responses endpoint, and remembers it", async () => {
    answers["/responses"] = () => refuse(400, REFUSAL);
    expect(await (await ask("vendor/flaky")).text()).toContain("translated");
    expect(await (await ask("Vendor/Flaky")).text()).toContain("translated");
    expect(paths()).toEqual(["/responses", "/chat/completions", "/chat/completions"]);
    // Without another endpoint, or when that one refuses too, Codex gets the refusal.
    expect((await ask("Vendor/Native")).status).toBe(400);
    answers["/chat/completions"] = () => refuse(404, REFUSAL);
    seen = [];
    for (const _ of [1, 2]) {
      const res = await ask("gpt-6-luna");
      expect([res.status, ((await res.json()) as Json).error.message]).toEqual([404, REFUSAL]);
    }
    expect(paths()).toEqual(["/responses", "/chat/completions", "/responses", "/chat/completions"]);
  });

  describe("when a model is busy", () => {
    const busy = () =>
      refuse(429, "Upstream model provider is temporarily unavailable. Please try again in a moment.");

    test("keeps trying for Codex, which gives up at the first 429", async () => {
      for (const [model, where] of [["gpt-6-luna", "/responses"], ["Vendor/Chat", "/chat/completions"], ["claude-haiku-5-5", "/messages"]] as const) {
        const answer = answers[where]!;
        seen = [];
        answers[where] = (body) => (seen.length === 1 ? busy() : answer(body));
        const res = await ask(model);
        expect([res.status, await res.text()]).toEqual([200, expect.stringContaining("response.completed")]);
        expect(paths()).toEqual([where, where]);
        expect(seen[1]!.raw).toBe(seen[0]!.raw);
      }
    });

    test("stops trying when Codex is interrupted", async () => {
      answers["/chat/completions"] = busy;
      const aborter = new AbortController();
      const asked = fetch(`${relay.baseUrl}/v1/responses`, {
        method: "POST",
        signal: aborter.signal,
        headers: { authorization: `Bearer ${relay.token}` },
        body: JSON.stringify({ model: "Vendor/Chat", input: [say("user", "hi")] }),
      });
      await Bun.sleep(100);
      aborter.abort();
      await expect(asked).rejects.toThrow();
      await Bun.sleep(700);
      expect(paths()).toEqual(["/chat/completions"]);
    });

    test("leaves the retries to Claude Code, which shows them", async () => {
      answers["/chat/completions"] = busy;
      const res = await fetch(`${relay.baseUrl}/v1/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${relay.token}` },
        body: JSON.stringify({ model: "Vendor/Chat", max_tokens: 9, messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(429);
      expect(paths()).toEqual(["/chat/completions"]);
    });
  });

  test("passes every other error through", async () => {
    const errors = [
      refuse(403, "MODEL_NOT_IN_PLAN: X available in Pro"),
      refuse(429, "slow down", { "retry-after": "7" }),
      refuse(400, "input[3]: invalid image"),
    ];
    for (const error of errors) {
      const expected = await error.clone().text();
      for (const [model, where] of [["gpt-6-luna", "/responses"], ["Vendor/Chat", "/chat/completions"], ["claude-haiku-5-5", "/messages"]] as const) {
        answers[where] = () => error.clone();
        const res = await ask(model);
        expect([res.status, await res.text()]).toEqual([error.status, expected]);
        expect(res.headers.get("retry-after")).toBe(error.headers.get("retry-after"));
      }
    }
    expect(paths()).toHaveLength(9);
  });

  test("explains what it cannot translate, and reports broken replies as failures", async () => {
    const res = await ask("Vendor/Chat", [say("user", "hi"), { type: "compaction", encrypted_content: "gAAAA" }]);
    expect(res.status).toBe(400);
    // Codex shows the body of a 400 as it is.
    expect(await res.text()).toStartWith("Vendor/Chat cannot continue this conversation");

    answers["/chat/completions"] = () => sse([{ choices: [{ delta: { content: "Hel" } }] }]);
    const cut = await (await ask("Vendor/Chat")).text();
    expect(cut).toContain("event: response.failed");
    expect(cut).toContain("stopped responding");
    expect(cut).not.toContain("response.completed");
  });

  test("goes on without Claude's earlier thinking once the tools before it changed", async () => {
    const think = (signature: string) => reply(block({ type: "thinking", thinking: "", signature })).items[0]!;
    const turn = (signature: string) => [think(signature), say("assistant", "b"), say("user", "c")];
    const sent = () => [...seen.at(-1)!.raw.matchAll(/"signature":"(\w+)"/g)].map((m) => m[1]);
    let accepted = ["A"];
    answers["/messages"] = () => (sent().every((s) => accepted.includes(s!)) ? nativeReply() : refuse(400, "Invalid `signature`"));
    const old = [TOOLS[0]!];

    const first = [say("user", "a"), ...turn("A")];
    await ask("claude-haiku-5-5", first, { tools: old });
    expect(sent()).toEqual(["A"]);

    accepted = ["B"];
    seen = [];
    expect((await ask("claude-haiku-5-5", first, { tools: TOOLS })).status).toBe(200);
    expect([seen.length, sent()]).toEqual([2, []]);
    // Newer thinking is kept, and nothing is refused a second time.
    expect((await ask("claude-haiku-5-5", [...first, ...turn("B")], { tools: TOOLS })).status).toBe(200);
    expect([seen.length, sent()]).toEqual([3, ["B"]]);
    // With the earlier tools, as in a request on the side, the thinking is still good.
    accepted = ["A"];
    await ask("claude-haiku-5-5", first, { tools: old });
    expect([seen.length, sent()]).toEqual([4, ["A"]]);

    // Another cause for the error is passed on.
    answers["/messages"] = () => refuse(400, "prompt is too long");
    expect(await (await ask("claude-haiku-5-5", first, { tools: old })).text()).toContain("prompt is too long");
  });

  test("interrupting a reply stops it at the provider and leaves the relay running", async () => {
    let stopped = false;
    answers["/chat/completions"] = () =>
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
    const reader = (await ask("Vendor/Chat")).body!.getReader();
    await reader.read();
    await reader.cancel();
    for (let i = 0; i < 100 && !stopped; i++) {
      await Bun.sleep(10);
    }
    expect(stopped).toBe(true);
    expect((await ask("gpt-6-luna")).status).toBe(200);
  });
});

test("Codex's menu, which has no search, lists free models right after those Codex knows", () => {
  const ids = ["vendor/a", "stealth/b:free", "gpt-6-luna", "vendor/c", "vendor/d:free"];
  const models = ids.map((id) => ({ id, supported_endpoints: ["/chat/completions"] }));
  const ranked = rankCodexModels(models, [{ slug: "gpt-6-luna", priority: 9 }]);
  expect(ranked.map(({ id }) => id)).toEqual([
    "gpt-6-luna",
    "stealth/b:free",
    "vendor/d:free",
    "vendor/a",
    "vendor/c",
  ]);
});

describe.skipIf(process.platform === "win32")("a Codex launch", () => {
  const bin = path.join(TMP_DIR, "bin");
  const home = path.join(TMP_DIR, "home");
  beforeAll(() => {
    fs.mkdirSync(bin);
    fs.mkdirSync(home);
    // Stands in for Codex: lists its built-in models, or sends one request and reports what it saw.
    fs.writeFileSync(
      path.join(bin, "codex.mjs"),
      `import fs from "node:fs";
const { env, argv } = process;
if (argv.includes("debug")) {
  const known = { slug: "gpt-6-luna", visibility: "list", priority: 1, base_instructions: "You are Codex." };
  console.log(JSON.stringify({ models: [known] }));
  process.exit(0);
}
const setting = (name) => JSON.parse(argv.find((arg) => arg.startsWith(name + "="))?.slice(name.length + 1) ?? "null");
const base = setting("model_providers.ccmd.base_url");
const res = await fetch(base + "/responses", {
  method: "POST",
  headers: { authorization: "Bearer " + env.CCMD_CODEX_API_KEY },
  body: JSON.stringify({ model: setting("model"), input: ${JSON.stringify([say("user", "hi")])}, stream: true }),
});
const reply = await res.text();
console.log(JSON.stringify({
  status: res.status,
  translated: reply.includes("translated"),
  direct: base.includes("/provider/"),
  seesKey: JSON.stringify([env, argv]).includes(${JSON.stringify(KEY)}),
  models: JSON.parse(fs.readFileSync(setting("model_catalog_json"), "utf8")).models.map((m) => m.slug),
}));
process.exit(7);
`,
    );
    fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh\nexec "${NODE_BIN}" "${bin}/codex.mjs" "$@"\n`, { mode: 0o755 });
  });

  const launch = async (runtime: string, env: Record<string, string>, ...args: string[]) => {
    const child = Bun.spawn([runtime, DIST_CLI, ...args], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, COMMAND_CODE_API_KEY: KEY, COMMAND_CODE_BASE_URL: BASE_URL, ...env },
      stdin: "ignore",
      stderr: "pipe",
    });
    const out = await new Response(child.stdout).text();
    return { out, code: await child.exited };
  };

  for (const [name, runtime] of [["node", NODE_BIN], ["bun", process.execPath]] as const) {
    test(`${name}: offers every model and reaches a translated one without exposing the key`, async () => {
      const { out, code } = await launch(runtime, {}, "--model", "Vendor/Chat", "exec", "hi");
      expect(code).toBe(7);
      expect(JSON.parse(out)).toEqual({
        status: 200,
        translated: true,
        direct: false,
        seesKey: false,
        // The one Codex knows comes first.
        models: ["gpt-6-luna", "claude-haiku-5-5", "Vendor/Chat", "Vendor/Flaky", "Vendor/Native"],
      });
    }, 20_000);
  }

  test("without the relay, works as before with the models that have a Responses endpoint", async () => {
    const { out } = await launch(NODE_BIN, { CCMD_NO_RELAY: "1" }, "--model", "gpt-6-luna", "exec", "hi");
    const native = ["gpt-6-luna", "Vendor/Flaky", "Vendor/Native"];
    expect(JSON.parse(out)).toMatchObject({ status: 200, direct: true, seesKey: true, models: native });
    const list = async (env: Record<string, string>) =>
      JSON.parse((await launch(NODE_BIN, env, "models", "--json")).out).data.map((m: Json) => m.id);
    expect(await list({ CCMD_NO_RELAY: "1" })).toEqual(native);
    expect(await list({})).toHaveLength(MODELS.length);
  }, 20_000);
});
