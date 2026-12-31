import { createHash } from "node:crypto";
import {
  type Block,
  type Json,
  type Message,
  type MessagesRequest,
  type ModelTraits,
  type Tool,
  UnsupportedRequestError,
  asRecord,
  chooseEffort,
  dropTranslatedThinking,
} from "./translate";

/**
 * Translation between the Responses API that Codex speaks and the Messages API, which is
 * how Claude models are reached; `translate.ts` goes on from there to Chat Completions.
 * Pure functions; `relay.ts` does the networking.
 *
 * The same history must always translate the same way as a conversation grows. Otherwise
 * prompt caches miss, and Claude rejects its earlier thinking.
 */

export interface ResponsesRequest extends Json {
  model: string;
  input: Json[];
  instructions?: string;
  tools?: Json[];
  reasoning?: { effort?: string; summary?: string };
  text?: { format?: { type?: string; schema?: unknown } };
}

/** How Codex knows a tool that other models see as a plain function. */
interface CodexTool {
  type: "function" | "custom" | "tool_search";
  name: string;
  namespace?: string;
}

/** By the name that the model sees. */
export type CodexTools = ReadonlyMap<string, CodexTool>;

const MAX_TOOL_NAME_LENGTH = 64;
// Marks reasoning items that hold a thinking block of a translated reply. Codex keeps
// `encrypted_content` and sends it back without reading it.
const PACKED_THINKING = "ccmd:";
const EFFORT_ALIASES: Record<string, string> = { minimal: "low", ultra: "max", persistent: "max" };

/** Only Codex groups tools in namespaces; `functions` is its default one. */
function flattenName(name: string, namespace: unknown): string {
  const flat = namespace && namespace !== "functions" ? `${String(namespace)}__${name}` : name;
  if (flat.length <= MAX_TOOL_NAME_LENGTH) {
    return flat;
  }
  const hash = createHash("sha256").update(flat).digest("hex").slice(0, 8);
  return `${flat.slice(0, MAX_TOOL_NAME_LENGTH - hash.length - 1)}_${hash}`;
}

function listNames(tools: readonly Json[], namespace?: unknown): string[] {
  return tools.flatMap((tool) =>
    tool.type === "namespace"
      ? listNames(tool.tools as Json[], tool.name)
      : [flattenName(String(tool.name), namespace)],
  );
}

/** Free-form tools take their input as text; other models put it in an `input` argument. */
function toFunction(name: string, tool: Json): Tool {
  if (tool.type !== "custom") {
    return { name, description: tool.description, input_schema: tool.parameters };
  }
  const { definition, syntax } = asRecord(tool.format);
  const grammar = definition
    ? `\n\nIts input follows this ${String(syntax)} grammar:\n${String(definition)}`
    : "";
  return {
    name,
    description: `${String(tool.description ?? "")}${grammar}`,
    input_schema: {
      type: "object",
      properties: {
        input: { type: "string", description: "The raw input, exactly as the tool expects it." },
      },
      required: ["input"],
      additionalProperties: false,
    },
  };
}

function translateTools(request: ResponsesRequest): {
  tools: Tool[];
  codexTools: Map<string, CodexTool>;
  groups: string[];
} {
  const tools: Tool[] = [];
  const codexTools = new Map<string, CodexTool>();
  const groups: string[] = [];
  const declare = (tool: Json, namespace?: string): void => {
    const type = tool.type;
    if (type === "namespace") {
      const group = String(tool.name);
      if (group !== "functions" && tool.description) {
        groups.push(`${group}__*: ${String(tool.description)}`);
      }
      (tool.tools as Json[]).forEach((member) => declare(member, group));
      return;
    }
    // Hosted tools such as web search run at OpenAI, so other models go without them.
    if (type !== "function" && type !== "custom" && type !== "tool_search") {
      return;
    }
    const name = String(tool.name ?? type);
    const flat = flattenName(name, namespace);
    if (!codexTools.has(flat)) {
      codexTools.set(flat, { type, name, ...(namespace ? { namespace } : {}) });
      tools.push(toFunction(flat, tool));
    }
  };
  const inInput = (type: string): Json[] =>
    request.input.flatMap((item) => (item.type === type ? (item.tools as Json[]) : []));
  // Newer GPT models get their tools in the input. Next to `tools`, such an item is left
  // over from another model that worked on the conversation.
  for (const tool of request.tools ?? inInput("additional_tools")) {
    declare(tool);
  }
  if (codexTools.has("tool_search")) {
    inInput("tool_search_output").forEach((tool) => declare(tool));
  }
  return { tools, codexTools, groups };
}

/** Codex labels messages between agents as encrypted, also when the provider left them as text. */
function isEncrypted(part: Json): boolean {
  return part.type === "encrypted_content" && String(part.encrypted_content).startsWith("gAAAA");
}

function toBlock(part: Json): Block {
  if (typeof part.text === "string") {
    return { type: "text", text: part.text };
  }
  if (part.type === "encrypted_content" && !isEncrypted(part)) {
    return { type: "text", text: String(part.encrypted_content) };
  }
  if (part.type === "input_image" && typeof part.image_url === "string") {
    const [, media_type, data] = /^data:([^;,]+);base64,(.*)$/s.exec(part.image_url) ?? [];
    return {
      type: "image",
      source: data ? { type: "base64", media_type, data } : { type: "url", url: part.image_url },
    };
  }
  const kind = String(part.type).replace(/^input_/, "").replaceAll("_", " ");
  return { type: "text", text: `[${kind} omitted: this model cannot read it]` };
}

function toBlocks(content: unknown): Block[] {
  const blocks =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : (Array.isArray(content) ? content : []).map(toBlock);
  // Claude refuses blank text.
  return blocks.filter((block) => block.type !== "text" || String(block.text).trim().length > 0);
}

function parseArguments(text: unknown): Json {
  try {
    const parsed: unknown = JSON.parse(String(text));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Json;
    }
  } catch {}
  return text ? { arguments: text } : {};
}

export function isThinking(block: Block | undefined): boolean {
  return block?.type === "thinking" || block?.type === "redacted_thinking";
}

function unpackThinking(item: Json): Block[] {
  const packed = String(item.encrypted_content ?? "");
  return packed.startsWith(PACKED_THINKING)
    ? [JSON.parse(packed.slice(PACKED_THINKING.length)) as Block]
    : [];
}

function toMessages(request: ResponsesRequest): { system: Block[]; messages: Message[] } {
  const system = toBlocks(request.instructions);
  const messages: Array<{ role: string; content: Block[] }> = [];
  const add = (role: string, blocks: Block[]): void => {
    const previous = messages.at(-1);
    if (role === "assistant" && previous?.role === "assistant") {
      previous.content.push(...blocks);
    } else if (blocks.length > 0) {
      messages.push({ role, content: blocks });
    }
  };
  // Claude is stricter about these IDs than the models that made them.
  const toId = (id: unknown): string => String(id).replace(/[^a-zA-Z0-9_-]/g, "_");
  const addCall = (item: Json, name: string, input: unknown): void =>
    add("assistant", [{ type: "tool_use", id: toId(item.call_id), name, input }]);
  const addResult = (item: Json, output: unknown): void => {
    const blocks = toBlocks(output);
    const content = blocks.length > 0 ? blocks : toBlocks("(no output)");
    add("user", [{ type: "tool_result", tool_use_id: toId(item.call_id), content }]);
  };

  for (const item of request.input) {
    const name = flattenName(String(item.name), item.namespace);
    switch (item.type) {
      case "message":
        if (item.role === "user" || item.role === "assistant") {
          add(item.role, toBlocks(item.content));
        } else if (messages.length === 0) {
          system.push(...toBlocks(item.content));
        } else {
          add("system", toBlocks(item.content));
        }
        break;
      case "agent_message":
        if ((item.content as Json[]).some(isEncrypted)) {
          throw new UnsupportedRequestError(
            `${request.model} cannot read messages from GPT agents, which are encrypted. Give both agents the same model.`,
          );
        }
        add("user", [
          { type: "text", text: `Message from agent ${String(item.author)}:` },
          ...toBlocks(item.content),
        ]);
        break;
      case "reasoning":
        add("assistant", unpackThinking(item));
        break;
      case "function_call":
        addCall(item, name, parseArguments(item.arguments));
        break;
      case "custom_tool_call":
        addCall(item, name, { input: item.input });
        break;
      case "tool_search_call":
        addCall(item, "tool_search", asRecord(item.arguments));
        break;
      case "local_shell_call":
        addCall(item, "local_shell", item.action);
        break;
      case "function_call_output":
      case "custom_tool_call_output":
        addResult(item, item.output);
        break;
      case "tool_search_output": {
        const found = listNames(item.tools as Json[]);
        addResult(item, found.length > 0 ? `Loaded ${found.join(", ")}. Call them directly.` : "");
        break;
      }
      case "compaction":
      case "context_compaction":
        if (item.encrypted_content) {
          throw new UnsupportedRequestError(
            `${request.model} cannot continue this conversation: OpenAI compacted it in a form that only GPT models can read. Switch to a GPT model or start a new session.`,
          );
        }
        break;
      case "additional_tools":
      case "configuration_update":
      // The reply that followed one of these already says what came of it.
      case "web_search_call":
      case "image_generation_call":
        break;
      default:
        throw new UnsupportedRequestError(
          `ccmd cannot translate "${String(item.type)}" items from Codex for ${request.model}; a GPT model can take them.`,
        );
    }
  }

  for (const { role, content } of messages) {
    // An interrupted reply can end in thinking, which Claude refuses.
    while (role === "assistant" && isThinking(content.at(-1))) {
      content.pop();
    }
  }
  const replied = messages.filter(({ content }) => content.length > 0);
  if (replied.at(-1)?.role === "assistant") {
    // Codex retries a reply that broke off with the part it got, which Claude refuses to extend.
    replied.push({ role: "user", content: toBlocks("Continue from where you left off.") });
  }
  return { system, messages: replied };
}

/**
 * Turn a Responses request into a Messages request, still to be passed to `adaptRequest`,
 * and the means to translate the tool calls in the reply back.
 */
export function toMessagesRequest(request: ResponsesRequest): {
  request: MessagesRequest;
  codexTools: CodexTools;
} {
  const { tools, codexTools, groups } = translateTools(request);
  const { system, messages } = toMessages(request);
  if (groups.length > 0) {
    system.push({ type: "text", text: `# Tool groups\n\n${groups.join("\n\n")}` });
  }
  const { effort, summary } = request.reasoning ?? {};
  const format = request.text?.format;
  return {
    codexTools,
    request: {
      model: request.model,
      stream: true,
      ...(system.length > 0 ? { system } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      thinking:
        effort === "none"
          ? { type: "disabled" }
          : { type: "adaptive", display: summary ? "summarized" : "omitted" },
      output_config: {
        ...(effort ? { effort: EFFORT_ALIASES[effort] ?? effort } : {}),
        ...(format?.type === "json_schema"
          ? { format: { type: format.type, schema: format.schema } }
          : {}),
      },
    },
  };
}

// What Claude Code asks for too; the models without effort levels stop at 64k.
const MAX_OUTPUT_TOKENS = 128_000;
const MAX_OUTPUT_TOKENS_WITHOUT_EFFORT = 32_000;

/** Claude caches a conversation only up to marked blocks, and bills the rest in full. */
function markForCaching(request: MessagesRequest): MessagesRequest {
  const mark = (content: Message["content"]): Block[] =>
    (content as Block[]).map((block, i, { length }) =>
      i === length - 1 ? { ...block, cache_control: { type: "ephemeral" } } : block,
    );
  // The second-last user turn is where the previous request ended, so what it cached is found.
  const ends = request.messages.filter((message) => message.role === "user").slice(-2);
  return {
    ...request,
    ...(request.system ? { system: mark(request.system) } : {}),
    messages: request.messages.map((message) =>
      ends.includes(message) ? { ...message, content: mark(message.content) } : message,
    ),
  };
}

// JSON Schema keywords that Claude refuses in an output schema. Codex uses some of them when
// it asks for the title of a session.
const REFUSED_CONSTRAINTS = new Set([
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
]);

function relaxSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(relaxSchema);
  }
  if (typeof schema !== "object" || schema === null) {
    return schema;
  }
  const relaxNamed = (schemas: unknown): Json =>
    Object.fromEntries(Object.entries(asRecord(schemas)).map(([k, v]) => [k, relaxSchema(v)]));
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([keyword]) => !REFUSED_CONSTRAINTS.has(keyword))
      .map(([keyword, value]) => [
        keyword,
        // The keys in here are names, not keywords.
        ["properties", "$defs", "definitions"].includes(keyword)
          ? relaxNamed(value)
          : relaxSchema(value),
      ]),
  );
}

/** Complete an adapted request for a model that is reached through the Messages API. */
export function toNativeRequest(request: MessagesRequest, traits: ModelTraits): MessagesRequest {
  const { thinking, output_config, ...rest } = dropTranslatedThinking(request);
  const effort = chooseEffort(request, traits.efforts);
  const format = output_config?.format;
  const config = {
    ...(effort ? { effort } : {}),
    ...(format ? { format: { ...format, schema: relaxSchema(format.schema) } } : {}),
  };
  return markForCaching({
    ...rest,
    max_tokens: effort ? MAX_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS_WITHOUT_EFFORT,
    // Newer Claude models cannot turn thinking off; the lowest effort comes closest.
    ...(effort ? { thinking: { ...thinking, type: "adaptive" } } : {}),
    ...(effort || format ? { output_config: config } : {}),
  });
}

/** Drop the reasoning of translated replies, which other models' endpoints refuse. */
export function dropTranslatedReasoning(request: ResponsesRequest): ResponsesRequest {
  const input = request.input.filter((item) => unpackThinking(item).length === 0);
  return input.length === request.input.length ? request : { ...request, input };
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}

function toUsage(usage: Json): Json {
  const count = (name: string): number => Number(usage[name]) || 0;
  const cached_tokens = count("cache_read_input_tokens");
  const cache_write_tokens = count("cache_creation_input_tokens");
  const input_tokens = count("input_tokens") + cached_tokens + cache_write_tokens;
  const output_tokens = count("output_tokens");
  return {
    input_tokens,
    input_tokens_details: { cached_tokens, cache_write_tokens },
    output_tokens,
    total_tokens: input_tokens + output_tokens,
  };
}

/** The item for a tool call, as it is before (`args` null) or after its input arrived. */
function toCallItem(call: Json, tool: CodexTool, args: string | null): Json {
  const status = args === null ? "in_progress" : "completed";
  const { type, name, namespace } = tool;
  if (type === "tool_search") {
    const query = parseArguments(args);
    return { ...call, type: "tool_search_call", execution: "client", status, arguments: query };
  }
  const named = { ...call, status, name, ...(namespace ? { namespace } : {}) };
  if (type === "function") {
    return { ...named, type: "function_call", arguments: args ?? "" };
  }
  const { input } = parseArguments(args);
  return { ...named, type: "custom_tool_call", input: typeof input === "string" ? input : (args ?? "") };
}

const CALL_ID_PREFIXES = { function: "fc", custom: "ctc", tool_search: "tsc" } as const;

/** Turns Messages stream events into the Responses events Codex reads, passed to `send`. */
export function createResponsesTranslator(
  model: string,
  codexTools: CodexTools,
  send: (event: Json) => void,
): { push: (event: unknown) => void; fail: (message: string) => void } {
  const id = newId("resp");
  const output: Json[] = [];
  let usage: Json = {};
  let stopReason: unknown = null;
  // The block being streamed, the item it becomes, and the text or arguments so far.
  let block: Block = { type: "" };
  let item: Json | null = null;
  let text = "";

  const respond = (type: string, status: string, fields: Json = {}): void =>
    send({ type, response: { id, object: "response", model, status, output, ...fields } });
  const open = (added: Json): void => {
    item = added;
    send({ type: "response.output_item.added", output_index: output.length, item });
  };
  const sendPart = (type: string, fields: Json): void =>
    send({ type, item_id: item?.id, output_index: output.length, ...fields });
  const close = (done: Json): void => {
    send({ type: "response.output_item.done", output_index: output.length, item: done });
    output.push(done);
    item = null;
  };
  const getTool = (): CodexTool =>
    codexTools.get(String(block.name)) ?? { type: "function", name: String(block.name) };

  const start = (): void => {
    text = "";
    if (block.type === "tool_use") {
      const tool = getTool();
      const call = { id: newId(CALL_ID_PREFIXES[tool.type]), call_id: block.id };
      open(toCallItem(call, tool, null));
    } else if (isThinking(block)) {
      open({ id: newId("rs"), type: "reasoning", summary: [] });
    }
  };

  const extend = (delta: Json): void => {
    if (delta.type === "signature_delta") {
      block.signature = `${String(block.signature ?? "")}${String(delta.signature)}`;
      return;
    }
    const added = String(delta.text ?? delta.thinking ?? delta.partial_json ?? "");
    if (added.length === 0) {
      return;
    }
    const isFirst = text.length === 0;
    text += added;
    if (block.type === "thinking") {
      if (isFirst) {
        const part = { type: "summary_text", text: "" };
        sendPart("response.reasoning_summary_part.added", { summary_index: 0, part });
      }
      sendPart("response.reasoning_summary_text.delta", { summary_index: 0, delta: added });
    } else if (block.type === "text" && item !== null) {
      sendPart("response.output_text.delta", { content_index: 0, delta: added });
    } else if (block.type === "text" && text.trim().length > 0) {
      // Not before: some models write only line breaks ahead of a tool call.
      const role = "assistant";
      open({ id: newId("msg"), type: "message", role, status: "in_progress", content: [] });
      sendPart("response.output_text.delta", { content_index: 0, delta: text });
    } else if (item?.type === "function_call") {
      sendPart("response.function_call_arguments.delta", { delta: added });
    }
  };

  const stop = (): void => {
    if (item === null) {
      return;
    }
    if (block.type === "tool_use") {
      const args = text || JSON.stringify(block.input ?? {});
      const done = toCallItem({ id: item.id, call_id: item.call_id }, getTool(), args);
      if (done.type === "custom_tool_call") {
        sendPart("response.custom_tool_call_input.delta", { delta: done.input });
      }
      close(done);
    } else if (block.type === "text") {
      const content = [{ type: "output_text", text, annotations: [] }];
      close({ ...item, status: "completed", content });
    } else {
      const whole = block.type === "thinking" ? { ...block, thinking: text } : block;
      const encrypted_content = `${PACKED_THINKING}${JSON.stringify(whole)}`;
      const summary = text.length > 0 ? [{ type: "summary_text", text }] : [];
      close({ ...item, summary, encrypted_content });
    }
  };

  const fail = (message: string, code = "server_error"): void =>
    respond("response.failed", "failed", { error: { code, message } });

  const finish = (): void => {
    const totals = { usage: toUsage(usage) };
    if (stopReason === "refusal") {
      // Codex shows this message and, unlike for other failures, does not try again.
      fail(`${model} declined to answer this request.`, "content_policy_violation");
    } else if (stopReason === "max_tokens" || stopReason === "model_context_window_exceeded") {
      const incomplete_details = { reason: "max_output_tokens" };
      respond("response.incomplete", "incomplete", { ...totals, incomplete_details });
    } else if (stopReason === "schema_enforcement_failed") {
      fail(`${model} did not keep to the output schema.`);
    } else {
      respond("response.completed", "completed", totals);
    }
  };

  return {
    push(event) {
      const { type, message, content_block, delta, usage: added, error } = asRecord(event);
      switch (type) {
        case "message_start":
          usage = { ...asRecord(asRecord(message).usage) };
          respond("response.created", "in_progress");
          break;
        case "content_block_start":
          block = { ...(content_block as Block) };
          start();
          break;
        case "content_block_delta":
          extend(asRecord(delta));
          break;
        case "content_block_stop":
          stop();
          break;
        case "message_delta":
          stopReason = asRecord(delta).stop_reason;
          usage = { ...usage, ...asRecord(added) };
          break;
        case "message_stop":
          finish();
          break;
        case "ping":
          // Codex gives up on a stream without events for five minutes.
          respond("response.in_progress", "in_progress");
          break;
        case "error":
          throw new Error(String(asRecord(error).message ?? "the provider reported an error"));
      }
    },
    fail,
  };
}
