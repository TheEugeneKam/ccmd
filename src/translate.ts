/**
 * Translation between the Anthropic Messages API that Claude Code speaks and what
 * Command Code accepts. Pure functions; `relay.ts` does the networking.
 */

export type Json = Record<string, unknown>;

export interface Block extends Json {
  type: string;
}

export interface Message {
  role: string;
  content?: string | Block[];
  output_config?: { effort?: string };
}

export interface Tool extends Json {
  name: string;
  defer_loading?: boolean;
}

export interface MessagesRequest extends Json {
  model: string;
  messages: Message[];
  system?: string | Block[];
  tools?: Tool[];
  tool_choice?: { type?: string; name?: string };
  thinking?: { type?: string; display?: string };
  output_config?: { effort?: string; format?: { type?: string; schema?: unknown } };
  max_tokens?: number;
  stream?: boolean;
}

/** What a request for a model may contain, from Command Code's catalog. */
export interface ModelTraits {
  /** Accepted `reasoning_effort` values; empty when the model takes none. */
  efforts: readonly string[];
  seesImages: boolean;
}

/** A request the target model cannot serve; the message is shown to the user. */
export class UnsupportedRequestError extends Error {}

// Marks thinking blocks that came from a translated model. The rest of the signature is
// the field the model used, so its reasoning can go back to it the same way.
const TRANSLATED_SIGNATURE = "ccmd:";
const REASONING_FIELDS = ["reasoning_content", "reasoning"] as const;

const KNOWN_THINKING_DISPLAYS = ["summarized", "omitted"];

export function toBlocks(content: string | Block[] | undefined): Block[] {
  if (typeof content === "string") {
    return content.length > 0 ? [{ type: "text", text: content }] : [];
  }
  return Array.isArray(content) ? content : [];
}

export function joinText(content: string | Block[] | undefined, separator = "\n\n"): string {
  return toBlocks(content)
    .map((block) => (block.type === "text" ? String(block.text ?? "") : ""))
    .filter((text) => text.length > 0)
    .join(separator);
}

function isTranslatedThinking(block: Block): boolean {
  return (
    block.type === "thinking" && String(block.signature ?? "").startsWith(TRANSLATED_SIGNATURE)
  );
}

/**
 * Rewrite the parts of a Messages request that Command Code answers with a 400.
 * Claude Code would otherwise retry three times and then send every MCP tool definition
 * with every request.
 *
 * - `role: "system"` entries become reminders in the user turn, which is what Claude
 *   Code's own fallback does.
 * - Tool search results (`tool_reference`) become text and the tools they name become
 *   ordinary tools. Deferred tools that nothing has loaded yet are left out.
 * - A `thinking.display` it does not know, such as "updates", is dropped.
 */
export function adaptRequest(request: MessagesRequest): MessagesRequest {
  const loadedTools = new Set<string>();
  const resolveReferences = (block: Block): Block => {
    if (block.type !== "tool_result" || !Array.isArray(block.content)) {
      return block;
    }
    const content = (block.content as Block[]).map((part) => {
      if (part.type !== "tool_reference") {
        return part;
      }
      loadedTools.add(String(part.tool_name));
      return { type: "text", text: `Loaded ${String(part.tool_name)}. Call it directly.` };
    });
    return { ...block, content };
  };
  const toReminder = (block: Block): Block =>
    block.type === "text"
      ? { ...block, text: `<system-reminder>\n${String(block.text ?? "")}\n</system-reminder>` }
      : block;

  let effort = request.output_config?.effort;
  const messages: Message[] = [];
  for (const message of request.messages) {
    if (message.role === "assistant") {
      messages.push(message);
      continue;
    }
    if (message.role === "system") {
      effort = message.output_config?.effort ?? effort;
    }
    const blocks = toBlocks(message.content).map(
      message.role === "system" ? toReminder : resolveReferences,
    );
    const previous = messages.at(-1);
    const merged =
      previous?.role === "user" ? [...toBlocks(previous.content), ...blocks] : blocks;
    if (previous?.role === "user") {
      messages.pop();
    }
    if (merged.length > 0) {
      // Tool results must come first in the turn that answers a tool call.
      const isResult = (block: Block): boolean => block.type === "tool_result";
      messages.push({
        role: "user",
        content: [...merged.filter(isResult), ...merged.filter((block) => !isResult(block))],
      });
    }
  }

  const adapted: MessagesRequest = { ...request, messages };
  if (effort !== undefined) {
    adapted.output_config = { ...request.output_config, effort };
  }
  const { display, ...thinking } = request.thinking ?? {};
  if (display !== undefined && !KNOWN_THINKING_DISPLAYS.includes(display)) {
    adapted.thinking = thinking;
  }
  if (request.tools !== undefined) {
    adapted.tools = request.tools
      .filter((tool) => !tool.defer_loading || loadedTools.has(tool.name))
      .map(({ defer_loading: _, ...tool }) => tool as Tool);
  }
  return adapted;
}

export function dropBlocks(
  request: MessagesRequest,
  isDropped: (block: Block) => boolean,
): MessagesRequest {
  const messages = request.messages
    .map((message) =>
      message.role === "assistant" && Array.isArray(message.content)
        ? { ...message, content: message.content.filter((block) => !isDropped(block)) }
        : message,
    )
    .filter((message) => message.role !== "assistant" || toBlocks(message.content).length > 0);
  return { ...request, messages };
}

/** Claude rejects thinking it did not sign, so drop what other models left behind. */
export function dropTranslatedThinking(request: MessagesRequest): MessagesRequest {
  return dropBlocks(request, isTranslatedThinking);
}

const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];

/** The closest effort the model accepts without exceeding the one asked for. */
export function chooseEffort(request: MessagesRequest, supported: readonly string[]): string | undefined {
  const levels = EFFORT_ORDER.filter((level) => supported.includes(level));
  if (request.thinking?.type === "disabled") {
    return supported.includes("off") ? "off" : levels[0];
  }
  const wanted = EFFORT_ORDER.indexOf(request.output_config?.effort ?? "");
  if (wanted === -1) {
    return undefined;
  }
  return levels.filter((level) => EFFORT_ORDER.indexOf(level) <= wanted).at(-1) ?? levels[0];
}

function toChatContent(blocks: readonly Block[], seesImages: boolean): string | Json[] | null {
  const parts: Json[] = [];
  for (const block of blocks) {
    const source = (block.source ?? {}) as Json;
    if (block.type === "text") {
      parts.push({ type: "text", text: String(block.text ?? "") });
    } else if (block.type === "image" && seesImages) {
      const url =
        source.type === "url"
          ? String(source.url)
          : `data:${String(source.media_type)};base64,${String(source.data)}`;
      parts.push({ type: "image_url", image_url: { url } });
    } else if (block.type === "image") {
      parts.push({ type: "text", text: "[image omitted: this model cannot see images]" });
    } else if (block.type === "document") {
      const text =
        source.type === "text"
          ? String(source.data)
          : "[document omitted: this model only takes text and images]";
      parts.push({ type: "text", text });
    }
  }
  if (parts.length === 0) {
    return null;
  }
  return parts.every((part) => part.type === "text")
    ? parts.map((part) => part.text).join("\n\n")
    : parts;
}

function toChatMessages(request: MessagesRequest, traits: ModelTraits): Json[] {
  const messages: Json[] = [];
  const system = joinText(request.system);
  if (system.length > 0) {
    messages.push({ role: "system", content: system });
  }
  for (const message of request.messages) {
    const blocks = toBlocks(message.content);
    if (message.role === "assistant") {
      const text = joinText(blocks, "");
      const calls = blocks
        .filter((block) => block.type === "tool_use")
        .map((block) => ({
          id: block.id,
          type: "function",
          function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        }));
      if (text.length === 0 && calls.length === 0) {
        continue;
      }
      const reply: Json = { role: "assistant", content: text.length > 0 ? text : null };
      if (calls.length > 0) {
        reply.tool_calls = calls;
      }
      for (const block of blocks.filter(isTranslatedThinking)) {
        const field = String(block.signature).slice(TRANSLATED_SIGNATURE.length);
        if ((REASONING_FIELDS as readonly string[]).includes(field)) {
          reply[field] = `${String(reply[field] ?? "")}${String(block.thinking ?? "")}`;
        }
      }
      messages.push(reply);
      continue;
    }

    // Tool messages only carry text, so images from tool results follow as a user turn.
    const forUser: Block[] = [];
    for (const block of blocks) {
      if (block.type !== "tool_result") {
        forUser.push(block);
        continue;
      }
      const content = toBlocks(block.content as string | Block[] | undefined);
      messages.push({
        role: "tool",
        tool_call_id: block.tool_use_id,
        content: joinText(content) || "(no text output)",
      });
      forUser.push(...content.filter((part) => part.type !== "text"));
    }
    const content = toChatContent(forUser, traits.seesImages);
    if (content !== null) {
      messages.push({ role: "user", content });
    }
  }
  return messages;
}

/** Turn an adapted Messages request into a Chat Completions request. */
export function toChatRequest(request: MessagesRequest, traits: ModelTraits): Json {
  // Server tools such as web search run at Anthropic and have no `input_schema`.
  const tools = (request.tools ?? []).filter((tool) => tool.input_schema !== undefined);
  if (tools.length === 0 && request.tools !== undefined && request.tools.length > 0) {
    throw new UnsupportedRequestError(
      `${request.model} cannot run the ${request.tools[0]!.name} server tool; switch to a Claude model for it.`,
    );
  }

  const chat: Json = {
    model: request.model,
    messages: toChatMessages(request, traits),
    stream: request.stream === true,
  };
  if (request.stream === true) {
    chat.stream_options = { include_usage: true };
  }
  if (request.max_tokens !== undefined) {
    chat.max_tokens = request.max_tokens;
  }
  const effort = chooseEffort(request, traits.efforts);
  if (effort !== undefined) {
    chat.reasoning_effort = effort;
  }
  if (tools.length > 0) {
    chat.tools = tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.input_schema,
      },
    }));
    const choice = request.tool_choice;
    if (choice?.type === "any") {
      chat.tool_choice = "required";
    } else if (choice?.type === "none") {
      chat.tool_choice = "none";
    } else if (choice?.type === "tool") {
      chat.tool_choice = { type: "function", function: { name: choice.name } };
    }
  }
  const format = request.output_config?.format;
  if (format?.type === "json_schema") {
    chat.response_format = {
      type: "json_schema",
      json_schema: { name: "output", schema: format.schema, strict: true },
    };
  }
  return chat;
}

export function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

/** Turns Chat Completions chunks into Messages stream events, passed to `send`. */
export function createStreamTranslator(
  model: string,
  send: (event: Json) => void,
): { push: (chunk: unknown) => void; end: () => void } {
  let index = -1;
  let open: "text" | "thinking" | null = null;
  let reasoningField = "";
  let finishReason: string | null = null;
  let usage: Json = {};
  // Tool calls are sent whole at the end: parallel calls can arrive interleaved, but
  // Messages blocks come one after another.
  const calls: Array<{ id: string; name: string; args: string }> = [];

  send({
    type: "message_start",
    message: {
      id: `msg_${crypto.randomUUID().replaceAll("-", "")}`,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });

  const closeBlock = (): void => {
    if (open === "thinking") {
      const signature = `${TRANSLATED_SIGNATURE}${reasoningField}`;
      send({ type: "content_block_delta", index, delta: { type: "signature_delta", signature } });
    }
    if (open !== null) {
      send({ type: "content_block_stop", index });
      open = null;
    }
  };
  const write = (kind: "text" | "thinking", text: unknown): void => {
    if (typeof text !== "string" || text.length === 0) {
      return;
    }
    if (open !== kind) {
      closeBlock();
      index += 1;
      open = kind;
      send({
        type: "content_block_start",
        index,
        content_block:
          kind === "text"
            ? { type: "text", text: "" }
            : { type: "thinking", thinking: "", signature: "" },
      });
    }
    send({
      type: "content_block_delta",
      index,
      delta:
        kind === "text"
          ? { type: "text_delta", text }
          : { type: "thinking_delta", thinking: text },
    });
  };

  return {
    push(chunk) {
      const { choices, error, usage: chunkUsage } = asRecord(chunk);
      if (error !== undefined && error !== null) {
        throw new Error(String(asRecord(error).message ?? error));
      }
      if (typeof chunkUsage === "object" && chunkUsage !== null) {
        usage = chunkUsage as Json;
      }
      const choice = asRecord(Array.isArray(choices) ? choices[0] : undefined);
      const delta = asRecord(choice.delta);
      const field = REASONING_FIELDS.find(
        (name) => typeof delta[name] === "string" && delta[name] !== "",
      );
      if (field !== undefined) {
        reasoningField = field;
        write("thinking", delta[field]);
      }
      write("text", delta.content);
      write("text", delta.refusal);
      for (const raw of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        const { index: position, id, function: fn } = asRecord(raw);
        const { name, arguments: args } = asRecord(fn);
        const at =
          typeof position === "number" ? position : id ? calls.length : calls.length - 1;
        const call = (calls[Math.max(at, 0)] ??= { id: "", name: "", args: "" });
        call.id ||= typeof id === "string" ? id : "";
        call.name ||= typeof name === "string" ? name : "";
        call.args += typeof args === "string" ? args : args ? JSON.stringify(args) : "";
      }
      if (typeof choice.finish_reason === "string") {
        finishReason = choice.finish_reason;
      }
    },

    end() {
      if (finishReason === null) {
        throw new Error(`${model} stopped responding before its reply was complete`);
      }
      closeBlock();
      for (const call of calls.filter(Boolean)) {
        index += 1;
        const id = call.id || `call_${crypto.randomUUID()}`;
        send({
          type: "content_block_start",
          index,
          content_block: { type: "tool_use", id, name: call.name, input: {} },
        });
        send({
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: call.args || "{}" },
        });
        send({ type: "content_block_stop", index });
      }
      const stopReason =
        finishReason === "length"
          ? "max_tokens"
          : calls.length > 0
            ? "tool_use"
            : finishReason === "content_filter"
              ? "refusal"
              : "end_turn";
      const prompt = Number(usage.prompt_tokens) || 0;
      const cached = Number(asRecord(usage.prompt_tokens_details).cached_tokens) || 0;
      send({
        type: "message_delta",
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: {
          input_tokens: Math.max(prompt - cached, 0),
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: cached,
          output_tokens: Number(usage.completion_tokens) || 0,
        },
      });
      send({ type: "message_stop" });
    },
  };
}

/** Turn a complete Chat Completions response into a Messages response. */
export function toMessagesResponse(model: string, response: unknown): Json {
  const { choices, ...rest } = asRecord(response);
  const { message, finish_reason } = asRecord(Array.isArray(choices) ? choices[0] : undefined);

  let reply: Json = {};
  const content: Json[] = [];
  const translator = createStreamTranslator(model, (event) => {
    const { type, delta, content_block: block } = event as { type: string } & Record<string, Json>;
    if (type === "message_start") {
      reply = { ...asRecord(event.message) };
    } else if (type === "content_block_start") {
      content.push({ ...block });
    } else if (type === "content_block_delta") {
      const current = content.at(-1)!;
      if (delta!.type === "input_json_delta") {
        current.input = JSON.parse(String(delta!.partial_json));
      } else {
        const field = String(delta!.type).replace(/_delta$/, "");
        current[field] = `${String(current[field] ?? "")}${String(delta![field])}`;
      }
    } else if (type === "message_delta") {
      reply = { ...reply, ...delta, usage: event.usage, content };
    }
  });
  translator.push({ ...rest, choices: [{ delta: message, finish_reason }] });
  translator.end();
  return reply;
}
