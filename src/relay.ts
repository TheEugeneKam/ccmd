import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type ActionCheck,
  type NoVerdictReason,
  type ToolCall,
  createCheckedStream,
  hasVerdicts,
  needsVerdict,
  readActionCheck,
  readToolCalls,
  readVerdicts,
  toNoVerdict,
  toVerdictRequest,
} from "./action-check";
import { buildCodexBaseUrl } from "./codex";
import type { StatusLine } from "./credits";
import { getEnvValue, isClaudeModelId } from "./env";
import { type ProviderModel, speaksResponses } from "./models";
import {
  type ResponsesRequest,
  createResponsesTranslator,
  dropTranslatedReasoning,
  isThinking,
  toMessagesRequest,
  toNativeRequest,
} from "./responses";
import {
  type Block,
  type Json,
  type MessagesRequest,
  type ModelTraits,
  UnsupportedRequestError,
  adaptRequest,
  asRecord,
  createStreamTranslator,
  dropBlocks,
  dropTranslatedThinking,
  joinText,
  toBlocks,
  toChatRequest,
  toMessagesResponse,
} from "./translate";

/**
 * A server on 127.0.0.1 between Claude Code or Codex and Command Code, alive as long as
 * the launch. It fixes the requests Command Code would reject and translates for models
 * that lack the API the CLI speaks, so both can use every model on offer.
 *
 * The CLI gets a random token that only works here, so the commands it runs never see the
 * Command Code key.
 */
export interface Relay {
  baseUrl: string;
  token: string;
  /** Models that the CLI has asked for so far. */
  usedModels: ReadonlySet<string>;
  /** Where the status line's text is, secret included. Null without a status line. */
  statusUrl: string | null;
  close: () => void;
}

const PING_INTERVAL_MS = 10_000;

const PROXY_ENV_VARS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];

export function isRelayDisabled(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (/^(1|true|yes)$/i.test(getEnvValue(env, "CCMD_NO_RELAY", platform)?.trim() ?? "")) {
    return true;
  }
  // Node's fetch ignores these, while Claude Code and Codex honor them.
  return PROXY_ENV_VARS.some((name) => (getEnvValue(env, name, platform) ?? "").length > 0);
}

// Set per connection, or describing a body that fetch has already decoded.
const DROPPED_HEADERS = new Set([
  "accept-encoding",
  "authorization",
  "connection",
  "content-encoding",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "transfer-encoding",
  "x-api-key",
]);

// About two minutes, which is how long Claude Code keeps trying by itself.
const BUSY_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, ...Array<number>(14).fill(8_000)];

/** How long auto mode's check may take, waiting for a busy model included. */
const CHECK_TIMEOUT_MS = 60_000;

const CLOSED_CONNECTION_CODES = new Set(["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"]);

/** Node puts the reason for a failed fetch in `cause`; Bun puts it on the error. */
function readErrorCode(err: Error): string {
  const { code, cause } = err as Error & { code?: string; cause?: { code?: string } };
  return cause?.code ?? code ?? "";
}

function isFromCodex(req: IncomingMessage): boolean {
  return req.url?.startsWith("/v1/responses") ?? false;
}

async function readBody(req: IncomingMessage): Promise<Buffer<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function parseRequest<T>(raw: Buffer, history: keyof T & string): T {
  let request: unknown;
  try {
    request = JSON.parse(raw.toString("utf8"));
  } catch {}
  if (!Array.isArray((request as T | undefined)?.[history])) {
    throw new UnsupportedRequestError(`expected a JSON body with an array in \`${history}\``);
  }
  return request as T;
}

function errorType(status: number): string {
  const known: Record<number, string> = {
    400: "invalid_request_error",
    401: "authentication_error",
    403: "permission_error",
    404: "not_found_error",
    413: "request_too_large",
    429: "rate_limit_error",
  };
  return known[status] ?? (status >= 500 ? "api_error" : "invalid_request_error");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { type: "error", error: { type: errorType(status), message } });
}

function startStream(
  res: ServerResponse,
  headers: Record<string, string> = {},
): (event: Record<string, unknown>) => void {
  res.writeHead(200, { ...headers, "content-type": "text/event-stream", "cache-control": "no-cache" });
  return (event) => {
    res.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
  };
}

async function* readEvents(response: Response): AsyncGenerator<unknown> {
  // Skips comments and the closing "[DONE]".
  const parse = (line: string): unknown[] => {
    const data = line.startsWith("data:") ? line.slice("data:".length).trim() : "";
    return data.startsWith("{") ? [JSON.parse(data)] : [];
  };
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      yield* parse(line);
    }
  }
  yield* parse(buffer);
}

/** Turn a Chat Completions stream into Messages events, passed to `send`. */
async function translateChat(
  model: string,
  response: Response,
  send: (event: Record<string, unknown>) => void,
): Promise<void> {
  const translator = createStreamTranslator(model, send);
  for await (const chunk of readEvents(response)) {
    translator.push(chunk);
  }
  translator.end();
}

async function readErrorMessage(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message;
    if (typeof message === "string") {
      return message;
    }
  } catch {}
  return text.slice(0, 500) || `HTTP ${response.status}`;
}

/** Command Code's answer when a model is overloaded; reaching a plan's limit reads differently. */
async function isBusy(response: Response): Promise<boolean> {
  return (
    response.status === 429 &&
    (await readErrorMessage(response.clone())).includes("temporarily unavailable")
  );
}

/** Command Code's answer when a model turns out not to work on an endpoint it lists. */
async function isEndpointRefusal(response: Response): Promise<boolean> {
  return (
    (response.status === 400 || response.status === 404) &&
    (await readErrorMessage(response.clone())).startsWith("The provider rejected this request")
  );
}

function keepHeaders(upstream: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  upstream.headers.forEach((value, name) => {
    if (!DROPPED_HEADERS.has(name)) {
      headers[name] = value;
    }
  });
  return headers;
}

/** Start the relay, or return null when this machine will not let ccmd listen. */
export async function startRelay(options: {
  baseUrl: string;
  token: string;
  models: readonly ProviderModel[];
  getTraits: (model: string) => ModelTraits;
  /** The model that judges a model's actions in auto mode; by default that model itself. */
  checkModelFor?: (model: string) => string;
  statusLine?: StatusLine | null;
  fetchFn?: typeof fetch;
}): Promise<Relay | null> {
  const upstreamUrl = buildCodexBaseUrl(options.baseUrl);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const token = randomBytes(32).toString("hex");
  const expectedAuth = Buffer.from(`Bearer ${token}`);
  const statusLine = options.statusLine ?? null;
  // A secret of its own: it ends up in a command line, and must not be good for requests.
  const statusPath = statusLine && `/status/${randomBytes(32).toString("hex")}`;
  const models = options.models.filter((model) => typeof model?.id === "string");
  const endpoints = new Map(models.map((m) => [m.id.toLowerCase(), m.supported_endpoints]));
  const speaks = (model: string, endpoint: string): boolean =>
    endpoints.get(model.toLowerCase())?.includes(endpoint) ?? false;

  const usedModels = new Set<string>();
  /** Models that `/responses` does not serve, by their listing or by its answer. */
  const withoutResponses = new Set(
    models.filter((model) => !speaksResponses(model)).map((model) => model.id.toLowerCase()),
  );
  /** Thinking that Claude refused to take back, with the instructions and tools it saw. */
  const staleThinking = new Set<string>();

  const isAuthorized = (req: IncomingMessage): boolean => {
    const actual = Buffer.from(req.headers.authorization ?? "");
    return actual.length === expectedAuth.length && timingSafeEqual(actual, expectedAuth);
  };

  const forward = async (
    req: IncomingMessage,
    path: string,
    body: string | Buffer<ArrayBuffer>,
    signal: AbortSignal,
    extraHeaders: Record<string, string> = {},
    waitsForBusyModel = isFromCodex(req),
  ): Promise<Response> => {
    const headers = new Headers(extraHeaders);
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined && !DROPPED_HEADERS.has(name)) {
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
    }
    headers.set("authorization", `Bearer ${options.token}`);
    const post = (): Promise<Response> =>
      fetchFn(`${upstreamUrl}${path}`, {
        method: req.method,
        headers,
        ...(body.length > 0 ? { body } : {}),
        redirect: "error",
        signal,
      });
    const send = (): Promise<Response> =>
      post().catch((err: Error) => {
        // After a pause, the provider may have closed the pooled connection; a new one works.
        if (signal.aborted || !CLOSED_CONNECTION_CODES.has(readErrorCode(err))) {
          throw err;
        }
        return post();
      });
    let response = await send();
    // Codex ends the turn at the first 429, so wait here for a model that is only busy.
    for (const delay of waitsForBusyModel ? BUSY_RETRY_DELAYS_MS : []) {
      if (!(await isBusy(response))) {
        break;
      }
      await sleep(delay, undefined, { signal });
      response = await send();
    }
    return response;
  };

  const passThrough = async (upstream: Response, res: ServerResponse): Promise<void> => {
    res.writeHead(upstream.status, keepHeaders(upstream));
    if (upstream.body === null) {
      res.end();
      return;
    }
    await pipeline(Readable.fromWeb(upstream.body as never), res);
  };

  /** Send a short request of the relay's own, and return the text of the reply. */
  const ask = async (
    req: IncomingMessage,
    request: MessagesRequest,
    signal: AbortSignal,
  ): Promise<string> => {
    const { model } = request;
    const traits = options.getTraits(model);
    const usesChat = speaks(model, "/chat/completions");
    const body = usesChat
      ? toChatRequest(request, traits)
      : { ...toNativeRequest(request, traits), max_tokens: request.max_tokens };
    const upstream = await forward(
      req,
      usesChat ? "/chat/completions" : "/messages",
      JSON.stringify(body),
      signal,
      {},
      true,
    );
    if (!upstream.ok) {
      throw new Error(await readErrorMessage(upstream));
    }
    const reply = await upstream.json();
    const { content } = usesChat ? toMessagesResponse(model, reply) : asRecord(reply);
    return joinText(content as Block[]);
  };

  /** Judge the tool calls of a reply, in place of the server that Claude Code asked. */
  const checkCalls = async (
    req: IncomingMessage,
    check: ActionCheck,
    model: string,
    calls: readonly ToolCall[],
    signal: AbortSignal,
  ): Promise<Json[]> => {
    const pending = calls.filter((call) => needsVerdict(call, check));
    const complete = pending.filter((call) => call.input !== null);
    const withoutVerdict = (reason: NoVerdictReason): Record<string, Json> =>
      Object.fromEntries(complete.map(({ id }) => [id, toNoVerdict(reason)]));
    const judge = async (): Promise<Record<string, Json>> => {
      const request = toVerdictRequest(options.checkModelFor?.(model) ?? model, check, complete);
      if (request === null) {
        return withoutVerdict("input_too_long");
      }
      const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS);
      try {
        return readVerdicts(await ask(req, request, AbortSignal.any([signal, timeout])), complete);
      } catch {
        return withoutVerdict(timeout.aborted ? "timeout" : "error");
      }
    };
    const tool_uses = {
      ...Object.fromEntries(pending.map(({ id }) => [id, toNoVerdict("truncated")])),
      ...(complete.length > 0 ? await judge() : {}),
    };
    return [{ type: check.type, status: { type: "available", tool_uses } }];
  };

  /** Pass a Messages reply on, with verdicts on its tool calls. */
  const relayChecked = async (
    upstream: Response,
    res: ServerResponse,
    check: (calls: ToolCall[]) => Promise<Json[]>,
  ): Promise<void> => {
    if (!upstream.headers.get("content-type")?.includes("text/event-stream")) {
      const reply = asRecord(await upstream.json());
      if (!hasVerdicts(reply.safeguard_results)) {
        reply.safeguard_results = await check(readToolCalls(reply.content));
      }
      res.writeHead(upstream.status, keepHeaders(upstream));
      res.end(JSON.stringify(reply));
      return;
    }
    const send = startStream(res, keepHeaders(upstream));
    const stream = createCheckedStream(send, check);
    const ping = setInterval(() => send({ type: "ping" }), PING_INTERVAL_MS);
    try {
      for await (const event of readEvents(upstream)) {
        stream.push(event);
      }
      await stream.end();
      res.end();
    } finally {
      clearInterval(ping);
    }
  };

  const relayChat = async (
    upstream: Response,
    request: MessagesRequest,
    res: ServerResponse,
    check: ((calls: ToolCall[]) => Promise<Json[]>) | null,
  ): Promise<void> => {
    if (!upstream.ok) {
      const retryAfter = upstream.headers.get("retry-after");
      if (retryAfter !== null) {
        res.setHeader("retry-after", retryAfter);
      }
      sendError(res, upstream.status, await readErrorMessage(upstream));
      return;
    }
    if (request.stream !== true) {
      const reply = toMessagesResponse(request.model, await upstream.json());
      const safeguard_results = await check?.(readToolCalls(reply.content));
      sendJson(res, 200, { ...reply, ...(safeguard_results ? { safeguard_results } : {}) });
      return;
    }
    const send = startStream(res);
    const stream = check && createCheckedStream(send, check);
    // Tool calls are held back until they are complete; show that the reply is alive.
    const ping = setInterval(() => send({ type: "ping" }), PING_INTERVAL_MS);
    try {
      await translateChat(request.model, upstream, stream?.push ?? send);
      await stream?.end();
    } catch (err) {
      send({ type: "error", error: { type: "api_error", message: (err as Error).message } });
    } finally {
      clearInterval(ping);
      res.end();
    }
  };

  /**
   * Send Codex's request to a Claude model. Claude checks that nothing before its earlier
   * thinking has changed, and Codex can change its tools at any time.
   */
  const forwardNative = async (
    req: IncomingMessage,
    request: MessagesRequest,
    signal: AbortSignal,
  ): Promise<Response> => {
    const post = (isDropped: (block: Block) => boolean): Promise<Response> =>
      forward(req, "/messages", JSON.stringify(dropBlocks(request, isDropped)), signal, {
        "anthropic-version": "2023-06-01",
      });
    // Requests on the side, such as compaction, share the history but not the tools.
    const context = createHash("sha256")
      .update(JSON.stringify([request.system, request.tools]))
      .digest("hex");
    const toKey = (block: Block): string => `${context} ${String(block.signature ?? block.data)}`;
    const isStale = (block: Block): boolean =>
      isThinking(block) && staleThinking.has(toKey(block));
    const upstream = await post(isStale);
    const sent = request.messages
      .flatMap((message) => toBlocks(message.content))
      .filter((block) => isThinking(block) && !isStale(block));
    if (upstream.status !== 400 || sent.length === 0) {
      return upstream;
    }
    const retry = await post(isThinking);
    if (!retry.ok) {
      return upstream;
    }
    sent.forEach((block) => staleThinking.add(toKey(block)));
    return retry;
  };

  /** Answer a Responses request with a model that is served through another API. */
  const relayResponses = async (
    req: IncomingMessage,
    source: ResponsesRequest,
    res: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> => {
    const { model } = source;
    const { request, codexTools } = toMessagesRequest(source);
    const adapted = adaptRequest(request);
    const traits = options.getTraits(model);
    const usesChat = speaks(model, "/chat/completions");
    const upstream = usesChat
      ? await forward(req, "/chat/completions", JSON.stringify(toChatRequest(adapted, traits)), signal)
      : await forwardNative(req, toNativeRequest(adapted, traits), signal);
    if (!upstream.ok) {
      await passThrough(upstream, res);
      return;
    }
    withoutResponses.add(model.toLowerCase());

    const translator = createResponsesTranslator(model, codexTools, startStream(res));
    const ping = setInterval(() => translator.push({ type: "ping" }), PING_INTERVAL_MS);
    try {
      if (usesChat) {
        await translateChat(model, upstream, translator.push);
      } else {
        for await (const event of readEvents(upstream)) {
          translator.push(event);
        }
      }
    } catch (err) {
      translator.fail((err as Error).message);
    } finally {
      clearInterval(ping);
      res.end();
    }
  };

  const handleResponses = async (
    req: IncomingMessage,
    raw: Buffer<ArrayBuffer>,
    res: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> => {
    const request = parseRequest<ResponsesRequest>(raw, "input");
    const model = String(request.model);
    usedModels.add(model);
    const id = model.toLowerCase();
    // Aliases such as claude-haiku-4-5 are not listed.
    const isUnlistedClaude = !endpoints.has(id) && isClaudeModelId(id);
    if (!withoutResponses.has(id) && !isUnlistedClaude) {
      const kept = dropTranslatedReasoning(request);
      const body = kept === request ? raw : JSON.stringify(kept);
      const upstream = await forward(req, "/responses", body, signal);
      if (!speaks(model, "/chat/completions") || !(await isEndpointRefusal(upstream))) {
        await passThrough(upstream, res);
        return;
      }
    }
    await relayResponses(req, request, res, signal);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method === "HEAD") {
      // Claude Code's connection check, sent without credentials.
      res.writeHead(200).end();
      return;
    }
    if (statusLine !== null && req.url === statusPath) {
      const text = statusLine.render((await readBody(req)).toString("utf8"));
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(text);
      return;
    }
    if (!isAuthorized(req)) {
      sendError(res, 401, "this relay only serves the ccmd session that started it");
      return;
    }
    const aborter = new AbortController();
    res.once("close", () => aborter.abort());

    const raw = await readBody(req);
    const url = new URL(req.url ?? "/", "http://relay");
    const path = `${url.pathname.replace(/^\/v1(?=\/)/, "")}${url.search}`;
    if (req.method === "POST" && url.pathname === "/v1/responses") {
      await handleResponses(req, raw, res, aborter.signal);
      return;
    }
    if (req.method !== "POST" || url.pathname !== "/v1/messages") {
      await passThrough(await forward(req, path, raw, aborter.signal), res);
      return;
    }

    const source = parseRequest<MessagesRequest>(raw, "messages");
    const isSubagent = req.headers["x-claude-code-agent-id"] !== undefined;
    const actionCheck = readActionCheck(source, isSubagent);
    const { safeguards, ...request } = adaptRequest(source);
    const model = String(request.model);
    const check =
      actionCheck &&
      ((calls: ToolCall[]) => checkCalls(req, actionCheck, model, calls, aborter.signal));
    usedModels.add(model);
    res.once("close", () => statusLine?.noteUse());
    if (speaks(model, "/chat/completions") && !speaks(model, "/messages")) {
      const chat = toChatRequest(request, options.getTraits(request.model));
      const upstream = await forward(
        req,
        "/chat/completions",
        JSON.stringify(chat),
        aborter.signal,
      );
      await relayChat(upstream, request, res, check);
      return;
    }
    // Only Claude's own servers could answer it, should Command Code start to pass it on.
    const asked = safeguards !== undefined && isClaudeModelId(model) ? { safeguards } : {};
    const body = JSON.stringify({ ...dropTranslatedThinking(request), ...asked });
    const upstream = await forward(req, path, body, aborter.signal);
    await (check !== null && upstream.ok
      ? relayChecked(upstream, res, check)
      : passThrough(upstream, res));
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err: Error) => {
      if (res.headersSent || res.destroyed) {
        res.destroy();
      } else if (err instanceof UnsupportedRequestError) {
        if (isFromCodex(req)) {
          // Codex shows the body of a 400 as it is.
          res.writeHead(400, { "content-type": "text/plain" }).end(err.message);
        } else {
          sendError(res, 400, err.message);
        }
      } else {
        const code = readErrorCode(err);
        sendError(res, 502, `could not reach Command Code: ${err.message}${code ? ` (${code})` : ""}`);
      }
    });
  });
  // Closing idle connections would race with the CLI reusing them.
  server.keepAliveTimeout = 0;
  server.requestTimeout = 0;

  const port = await new Promise<number | null>((resolve) => {
    server.once("error", () => resolve(null));
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
  if (port === null) {
    return null;
  }
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    usedModels,
    statusUrl: statusPath && `http://127.0.0.1:${port}${statusPath}`,
    close: () => {
      statusLine?.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
