import { describe, expect, test } from "bun:test";
import {
  type MessagesRequest,
  UnsupportedRequestError,
  adaptRequest,
  createStreamTranslator,
  dropTranslatedThinking,
  toChatRequest,
  toMessagesResponse,
} from "../src/translate";

type Json = Record<string, any>;
const text = (value: string) => ({ type: "text", text: value });
const request = (fields: Partial<MessagesRequest>): MessagesRequest => ({
  model: "vendor/model",
  messages: [{ role: "user", content: "hi" }],
  ...fields,
});
const schema = { type: "object", properties: { q: { type: "string" } } };
const sees = { efforts: [], seesImages: true };

describe("adaptRequest", () => {
  test("system entries become reminders in the user turn", () => {
    const { messages } = adaptRequest(
      request({
        messages: [
          { role: "user", content: "hi" },
          { role: "system", content: "Be brief." },
          { role: "assistant", content: "hello" },
          { role: "system", content: [text("Be kind.")] },
          { role: "user", content: "bye" },
        ],
      }),
    );
    expect(messages).toEqual([
      { role: "user", content: [text("hi"), text("<system-reminder>\nBe brief.\n</system-reminder>")] },
      { role: "assistant", content: "hello" },
      { role: "user", content: [text("<system-reminder>\nBe kind.\n</system-reminder>"), text("bye")] },
    ]);
  });

  test("a reminder never separates a tool call from its result", () => {
    const { messages } = adaptRequest(
      request({
        messages: [
          { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
          { role: "system", content: "Reminder." },
          { role: "user", content: [text("note"), { type: "tool_result", tool_use_id: "t1", content: "ok" }] },
        ],
      }),
    );
    const blocks = messages[1]!.content as Json[];
    expect(messages).toHaveLength(2);
    expect(blocks.map((b) => b.type)).toEqual(["tool_result", "text", "text"]);
  });

  test("an effort set mid-conversation replaces the original one", () => {
    const adapted = adaptRequest(
      request({
        output_config: { effort: "low", format: { type: "json_schema" } },
        messages: [
          { role: "user", content: "hi" },
          { role: "system", content: [], output_config: { effort: "max" } },
        ],
      }),
    );
    expect(adapted.output_config).toEqual({ effort: "max", format: { type: "json_schema" } });
    expect(adapted.messages).toEqual([{ role: "user", content: [text("hi")] }]);
  });

  test("only deferred tools that were loaded are declared", () => {
    const adapted = adaptRequest(
      request({
        tools: [
          { name: "ToolSearch", input_schema: schema },
          { name: "loaded", input_schema: schema, defer_loading: true },
          { name: "placeholder", input_schema: schema, defer_loading: true },
        ],
        messages: [
          { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "ToolSearch", input: {} }] },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "t1",
                content: [{ type: "tool_reference", tool_name: "loaded" }],
                cache_control: { type: "ephemeral" },
              },
            ],
          },
        ],
      }),
    );
    expect(adapted.tools).toEqual([
      { name: "ToolSearch", input_schema: schema },
      { name: "loaded", input_schema: schema },
    ]);
    const [result] = adapted.messages[1]!.content as Json[];
    expect(result!.content).toEqual([text("Loaded loaded. Call it directly.")]);
    expect(result!.cache_control).toEqual({ type: "ephemeral" });
  });

  test("drops only the thinking display that Command Code refuses", () => {
    const adapt = (display?: string) =>
      adaptRequest(request({ thinking: { type: "adaptive", ...(display ? { display } : {}) } })).thinking;
    expect(adapt("updates")).toEqual({ type: "adaptive" });
    expect(adapt("summarized")).toEqual({ type: "adaptive", display: "summarized" });
    expect(adapt()).toEqual({ type: "adaptive" });
    expect(adaptRequest(request({})).thinking).toBeUndefined();
  });

  test("the same turns adapt the same way as the conversation grows", () => {
    // Otherwise the provider's prompt cache would miss on every request.
    const turns = [
      { role: "user", content: "hi" },
      { role: "system", content: "Be brief." },
      { role: "assistant", content: "hello" },
      { role: "user", content: "more" },
    ];
    const short = adaptRequest(request({ messages: turns.slice(0, 2) })).messages;
    expect(adaptRequest(request({ messages: turns })).messages.slice(0, 1)).toEqual(short);
  });
});

test("Claude gets back its own thinking but not another model's", () => {
  const own = { type: "thinking", thinking: "mine", signature: "EqQBCg" };
  const other = { type: "thinking", thinking: "theirs", signature: "ccmd:reasoning" };
  const { messages } = dropTranslatedThinking(
    request({
      messages: [
        { role: "assistant", content: [own, text("a")] },
        { role: "assistant", content: [other, text("b")] },
        { role: "assistant", content: [other] },
      ],
    }),
  );
  expect(messages.map((m) => m.content)).toEqual([[own, text("a")], [text("b")]]);
});

describe("toChatRequest", () => {
  test("translates a tool loop with reasoning, images and errors", () => {
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    const chat = toChatRequest(
      request({
        stream: true,
        max_tokens: 100,
        system: [text("You are"), text("helpful.")],
        tools: [{ name: "Read", description: "d", input_schema: schema }],
        tool_choice: { type: "auto" },
        messages: [
          { role: "user", content: [text("look"), image] },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "hmm", signature: "ccmd:reasoning_content" },
              { type: "thinking", thinking: "claude's", signature: "EqQBCg" },
              { type: "tool_use", id: "t1", name: "Read", input: { q: "x" } },
            ],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "t1", content: [text("42"), image] },
              text("go on"),
            ],
          },
        ],
      }),
      sees,
    );
    const picture = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
    expect(chat).toEqual({
      model: "vendor/model",
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 100,
      tools: [{ type: "function", function: { name: "Read", description: "d", parameters: schema } }],
      messages: [
        { role: "system", content: "You are\n\nhelpful." },
        { role: "user", content: [text("look"), picture] },
        {
          role: "assistant",
          content: null,
          reasoning_content: "hmm",
          tool_calls: [{ id: "t1", type: "function", function: { name: "Read", arguments: '{"q":"x"}' } }],
        },
        { role: "tool", tool_call_id: "t1", content: "42" },
        { role: "user", content: [picture, text("go on")] },
      ],
    });
  });

  test("tells a text-only model what it is missing", () => {
    const image = { type: "image", source: { type: "url", url: "https://x/y.png" } };
    const pdf = { type: "document", source: { type: "base64", data: "AAAA" } };
    const [message] = toChatRequest(
      request({ messages: [{ role: "user", content: [image, pdf] }] }),
      { efforts: [], seesImages: false },
    ).messages as Json[];
    expect(message!.content).toContain("cannot see images");
    expect(message!.content).toContain("document omitted");
  });

  test("effort stays within what the model accepts", () => {
    const effort = (wanted: string | undefined, efforts: string[], thinking = "adaptive") =>
      toChatRequest(
        request({ output_config: { effort: wanted }, thinking: { type: thinking } }),
        { efforts, seesImages: true },
      ).reasoning_effort;
    expect(effort("high", ["low", "medium", "high"])).toBe("high");
    expect(effort("max", ["off", "low", "high", "xhigh"])).toBe("xhigh");
    expect(effort("medium", ["low", "high", "max"])).toBe("low");
    // "off" is not a lower level of thinking.
    expect(effort("low", ["off", "high"])).toBe("high");
    expect(effort("high", ["off", "high"], "disabled")).toBe("off");
    expect(effort("high", ["low", "high"], "disabled")).toBe("low");
    // Command Code answers 400 to any effort for these.
    expect(effort("high", [])).toBeUndefined();
    expect(effort(undefined, ["low", "high"])).toBeUndefined();
  });

  test("tool choice, structured output and server tools", () => {
    const tools = [{ name: "Read", input_schema: schema }];
    const choose = (tool_choice: Json) => toChatRequest(request({ tools, tool_choice }), sees).tool_choice;
    expect(choose({ type: "any" })).toBe("required");
    expect(choose({ type: "none" })).toBe("none");
    expect(choose({ type: "tool", name: "Read" })).toEqual({
      type: "function",
      function: { name: "Read" },
    });
    expect(
      toChatRequest(request({ output_config: { format: { type: "json_schema", schema } } }), sees)
        .response_format,
    ).toEqual({ type: "json_schema", json_schema: { name: "output", schema, strict: true } });
    // Dropping web search silently would make the model answer from memory.
    expect(() =>
      toChatRequest(request({ tools: [{ name: "web_search", type: "web_search_20250305" }] }), sees),
    ).toThrow(UnsupportedRequestError);
  });
});

function translate(chunks: unknown[]): { events: Json[]; error?: string } {
  const events: Json[] = [];
  try {
    const translator = createStreamTranslator("vendor/model", (event) => events.push(event));
    chunks.forEach((chunk) => translator.push(chunk));
    translator.end();
  } catch (err) {
    return { events, error: (err as Error).message };
  }
  return { events };
}
const delta = (fields: Json, finish_reason: string | null = null) => ({
  choices: [{ delta: fields, finish_reason }],
});

describe("createStreamTranslator", () => {
  test("streams thinking and text as separate blocks", () => {
    const { events } = translate([
      delta({ role: "assistant", content: "" }),
      delta({ reasoning: "let " }),
      delta({ reasoning: "me see" }),
      delta({ content: "Hello" }),
      delta({ content: " there" }),
      delta({}, "stop"),
      {
        choices: [],
        usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 80 } },
      },
    ]);
    expect(events.map((e) => e.type)).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ]);
    expect(events[4]!.delta).toEqual({ type: "signature_delta", signature: "ccmd:reasoning" });
    expect(events[6]).toMatchObject({ index: 1, content_block: { type: "text" } });
    expect(events.at(-2)).toMatchObject({
      delta: { stop_reason: "end_turn" },
      usage: { input_tokens: 20, cache_read_input_tokens: 80, output_tokens: 7 },
    });
  });

  test("parallel tool calls stay apart however they arrive", () => {
    const call = (index: number, fn: Json, id?: string) => ({ index, ...(id ? { id } : {}), function: fn });
    const { events } = translate([
      delta({ content: "Checking." }),
      delta({ tool_calls: [call(0, { name: "Read", arguments: "" }, "a"), call(1, { name: "Bash", arguments: "" }, "b")] }),
      delta({ tool_calls: [call(1, { arguments: '{"c":' })] }),
      delta({ tool_calls: [call(0, { arguments: '{"p":1}' })] }),
      delta({ tool_calls: [call(1, { arguments: "2}" })] }),
      // Some providers report "stop" after tool calls.
      delta({}, "stop"),
    ]);
    const tools = events.filter((e) => e.content_block?.type === "tool_use" || e.delta?.partial_json);
    expect(tools.map((e) => e.content_block ?? e.delta)).toEqual([
      { type: "tool_use", id: "a", name: "Read", input: {} },
      { type: "input_json_delta", partial_json: '{"p":1}' },
      { type: "tool_use", id: "b", name: "Bash", input: {} },
      { type: "input_json_delta", partial_json: '{"c":2}' },
    ]);
    expect(events.at(-2)!.delta.stop_reason).toBe("tool_use");
  });

  test("a call without arguments, index or id is still usable", () => {
    const { events } = translate([
      delta({ tool_calls: [{ function: { name: "ListAgents" } }] }),
      delta({}, "tool_calls"),
    ]);
    const start = events.find((e) => e.content_block?.type === "tool_use")!;
    expect(start.content_block.name).toBe("ListAgents");
    expect(start.content_block.id).toMatch(/^call_/);
    expect(events.find((e) => e.delta?.partial_json)!.delta.partial_json).toBe("{}");
  });

  test("reports failures instead of passing off a partial reply as complete", () => {
    expect(translate([delta({ content: "Hel" })]).error).toContain("stopped responding");
    expect(translate([delta({ content: "Hel" }), { error: { message: "overloaded" } }]).error).toBe("overloaded");
    expect(translate([delta({ content: "Hel" }, "length")]).events.at(-2)!.delta.stop_reason).toBe("max_tokens");
    expect(translate([delta({}, "content_filter")]).events.at(-2)!.delta.stop_reason).toBe("refusal");
  });
});

test("toMessagesResponse translates a complete reply", () => {
  const reply = toMessagesResponse("vendor/model", {
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: "Checking.",
          reasoning_content: "hmm",
          tool_calls: [{ id: "a", type: "function", function: { name: "Read", arguments: '{"p":1}' } }],
        },
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 2 },
  });
  expect(reply).toMatchObject({
    type: "message",
    role: "assistant",
    stop_reason: "tool_use",
    usage: { input_tokens: 5, output_tokens: 2 },
    content: [
      { type: "thinking", thinking: "hmm", signature: "ccmd:reasoning_content" },
      { type: "text", text: "Checking." },
      { type: "tool_use", id: "a", name: "Read", input: { p: 1 } },
    ],
  });
});
