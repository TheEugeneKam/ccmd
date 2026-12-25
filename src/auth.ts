import { spawnSync } from "node:child_process";
import process from "node:process";
import type { AuthSubcommand, CliProgram } from "./args";
import {
  redactUrlCredentials,
  resolveBaseUrl,
  resolveExecutable,
  resolveWindowsSystemExecutable,
  stripControlChars,
} from "./env";
import {
  COMMAND_CODE_STUDIO_URL,
  type ResolveTokenOptions,
  clearToken,
  getActiveTokenEnvVar,
  readCmdCliAuthToken,
  resolveCmdAuthFilePath,
  resolveToken,
  storeToken,
} from "./secrets";

export function openBrowserUrl(
  url: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (/[\x00-\x1f\x7f\s"'`<>|&;]/.test(url)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    return false;
  }
  let res;
  if (platform === "darwin") {
    res = spawnSync("/usr/bin/open", [url], { env, stdio: "ignore", timeout: 5000 });
  } else if (platform === "linux") {
    const xdgOpen = resolveExecutable("xdg-open", env, "linux");
    if (xdgOpen === null) {
      return false;
    }
    res = spawnSync(xdgOpen, [url], { env, stdio: "ignore", timeout: 5000 });
    // Without a desktop environment xdg-open runs the browser in the foreground, so
    // still running means it opened. Only xdg-open is killed, not the browser.
    if ((res.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
      return true;
    }
  } else if (platform === "win32") {
    const rundll32 = resolveWindowsSystemExecutable("System32\\rundll32.exe", env);
    res = spawnSync(rundll32, ["url.dll,FileProtocolHandler", url], {
      env,
      stdio: "ignore",
      timeout: 5000,
      windowsHide: true,
    });
  } else {
    return false;
  }
  return res.error === undefined && res.status === 0;
}

export function formatAuthUsage(program: CliProgram = "ccmd"): string {
  const upstreamLabel = program === "cxmd" ? "Codex CLI's" : "Claude Code's";
  return `Usage: ${program} auth <command>

Manage your Command Code token in the OS secret store without exposing it
in shell history or process arguments.

Commands:
  set [--open]  Read a token from a hidden prompt or stdin and store it.
                Pass --open to open Command Code Studio (${COMMAND_CODE_STUDIO_URL})
                in your default browser.
  import        Copy the top-level apiKey from ~/.commandcode/auth.json (created
                by \`cmd login\`) into the OS secret store (read-only source).
  status        Show whether a token is configured (never prints the token).
  clear         Remove the stored token from the OS secret store (does not
                modify ~/.commandcode/auth.json).
  help          Show this help message and exit.

Note: If no env var or OS secret store entry is configured, ${program} falls
back read-only to ~/.commandcode/auth.json (disable with
COMMAND_CODE_NO_CMD_AUTH=1, or override path with COMMAND_CODE_AUTH_FILE).

To run ${upstreamLabel} own auth command, use:
  ${program} -- auth status
`;
}

export async function readSecretFromStream(
  stdin: NodeJS.ReadStream = process.stdin,
  stderr: NodeJS.WriteStream = process.stderr,
): Promise<string | null> {
  if (!stdin.isTTY) {
    if (stderr.isTTY) {
      stderr.write(
        "Reading Command Code token from stdin (press Ctrl-D to finish)...\n",
      );
    }
    const maxBytes = 16 * 1024;
    let totalBytes = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of stdin) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        stderr.write("error: token input exceeded 16 KiB limit\n");
        return null;
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  const canSetRaw = typeof stdin.setRawMode === "function";
  const wasRaw = Boolean(stdin.isRaw);
  if (!canSetRaw) {
    stderr.write(
      "error: cannot hide input in this terminal; pipe via stdin (e.g. `ccmd auth set < token.txt`) or export COMMAND_CODE_API_KEY.\n",
    );
    return null;
  }
  try {
    stdin.setRawMode(true);
  } catch {
    stderr.write(
      "error: cannot enable raw mode to hide input; pipe via stdin (e.g. `ccmd auth set < token.txt`) or export COMMAND_CODE_API_KEY.\n",
    );
    return null;
  }

  stderr.write("Enter Command Code token (input hidden): ");
  return await new Promise<string | null>((resolve) => {
    let buffer = "";
    let done = false;
    // Track terminal escape sequence state so arrow keys, Home/End, OSC, and
    // bracketed-paste wrappers (\x1b[200~ / \x1b[201~) are never stored.
    let escState: "none" | "esc" | "csi" | "ss3" | "osc" | "osc_esc" = "none";
    stdin.resume();
    stdin.setEncoding("utf8");

    const restoreRaw = (): void => {
      try {
        stdin.setRawMode(wasRaw);
      } catch {}
    };

    const onTerm = (): void => {
      finish(null);
      try {
        process.kill(process.pid, "SIGTERM");
      } catch {}
    };
    const onHup = (): void => {
      finish(null);
      try {
        process.kill(process.pid, "SIGHUP");
      } catch {}
    };

    const finish = (value: string | null): void => {
      if (done) {
        return;
      }
      done = true;
      stdin.off("data", onData);
      stdin.off("end", onEndOrClose);
      stdin.off("close", onEndOrClose);
      stdin.off("error", onError);
      process.off("SIGTERM", onTerm);
      process.off("SIGHUP", onHup);
      restoreRaw();
      stdin.pause();
      stderr.write("\n");
      resolve(value);
    };

    const onEndOrClose = (): void => {
      finish(buffer.length > 0 ? buffer : null);
    };

    const onError = (): void => {
      finish(null);
    };

    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (escState === "esc") {
          if (ch === "[") {
            escState = "csi";
            continue;
          }
          if (ch === "O") {
            escState = "ss3";
            continue;
          }
          if (ch === "]") {
            escState = "osc";
            continue;
          }
          escState = "none";
          continue;
        }
        if (escState === "csi") {
          const code = ch.charCodeAt(0);
          if (code >= 0x40 && code <= 0x7e) {
            escState = "none";
          }
          continue;
        }
        if (escState === "ss3") {
          escState = "none";
          continue;
        }
        if (escState === "osc") {
          if (ch === "\u0007") {
            escState = "none";
          } else if (ch === "\u001b") {
            escState = "osc_esc";
          }
          continue;
        }
        if (escState === "osc_esc") {
          escState = ch === "\\" ? "none" : "osc";
          continue;
        }
        if (ch === "\u001b") {
          escState = "esc";
          continue;
        }
        if (ch === "\u0003") {
          finish(null);
          return;
        }
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          finish(buffer);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (buffer.length > 0) {
            buffer = Array.from(buffer).slice(0, -1).join("");
          }
          continue;
        }
        if (ch === "\u0015") {
          // Ctrl-U clears the line.
          buffer = "";
          continue;
        }
        // Keep unsupported characters: sanitizeToken rejects them, whereas dropping
        // them here would silently store a different token.
        buffer += ch;
      }
    };

    process.once("SIGTERM", onTerm);
    process.once("SIGHUP", onHup);
    stdin.on("data", onData);
    stdin.once("end", onEndOrClose);
    stdin.once("close", onEndOrClose);
    stdin.once("error", onError);
  });
}

export async function runAuthCommand(
  subcommand: AuthSubcommand,
  options: ResolveTokenOptions & {
    program?: CliProgram;
    openBrowser?: boolean;
    openBrowserFn?: (url: string) => boolean;
    isInteractive?: boolean;
    readSecret?: () => Promise<string | null>;
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
  } = {},
): Promise<number> {
  const stdout = options.stdout ?? ((t: string) => process.stdout.write(t));
  const stderr = options.stderr ?? ((t: string) => process.stderr.write(t));
  const program: CliProgram = options.program ?? "ccmd";
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;

  if (subcommand === "help") {
    stdout(formatAuthUsage(program));
    return 0;
  }

  if (subcommand === "status") {
    const resolved = resolveToken(options);
    const baseUrl = stripControlChars(redactUrlCredentials(resolveBaseUrl(env, platform)));
    if (resolved === null) {
      stdout("status: not configured\n");
      stdout(`base url: ${baseUrl}\n`);
      stdout(
        `hint: run \`${program} auth set --open\`, run \`cmd login\`, or export COMMAND_CODE_API_KEY\n`,
      );
      return 1;
    }
    stdout("status: configured\n");
    stdout(`source: ${stripControlChars(resolved.source)}\n`);
    stdout(`base url: ${baseUrl}\n`);
    return 0;
  }

  if (subcommand === "import") {
    const fromCmd = readCmdCliAuthToken({ ...options, ignoreOptOut: true });
    if (fromCmd === null) {
      const authPath = stripControlChars(
        resolveCmdAuthFilePath(env, platform, options.homeDir) ??
          "~/.commandcode/auth.json",
      );
      stderr(
        `${program}: no valid apiKey found in ${authPath} (run \`cmd login\` first or use \`${program} auth set --open\`).\n`,
      );
      return 1;
    }
    const stored = storeToken(fromCmd.token, options);
    if (!stored.ok) {
      stderr(`${program}: ${stripControlChars(stored.message)}\n`);
      return 1;
    }
    stdout(
      `Imported Command Code token from ${stripControlChars(fromCmd.source)} into ${stripControlChars(stored.source)}\n`,
    );
    if (stored.note !== undefined) {
      stderr(`${program}: note: ${stored.note}\n`);
    }
    const activeEnvVar = getActiveTokenEnvVar(env, platform);
    if (activeEnvVar !== null) {
      stderr(
        `${program}: note: ${activeEnvVar} is currently set in your environment and will take precedence over the stored token until unset.\n`,
      );
    }
    return 0;
  }

  if (subcommand === "set") {
    if (options.openBrowser) {
      stderr(`Opening Command Code Studio (${COMMAND_CODE_STUDIO_URL})...\n`);
      const opener =
        options.openBrowserFn ?? ((url: string) => openBrowserUrl(url, platform, env));
      if (!opener(COMMAND_CODE_STUDIO_URL)) {
        stderr(
          `${program}: could not open browser automatically; open ${COMMAND_CODE_STUDIO_URL} manually.\n`,
        );
      }
    } else if (
      options.isInteractive ??
      (!options.readSecret && Boolean(process.stdin.isTTY))
    ) {
      stderr(
        `Get an API key from Command Code Studio: ${COMMAND_CODE_STUDIO_URL} (or run \`${program} auth set --open\`)\n`,
      );
    }

    const readSecret = options.readSecret ?? (() => readSecretFromStream());
    const raw = await readSecret();
    if (raw === null) {
      stderr(`${program}: cancelled\n`);
      return 1;
    }
    const stored = storeToken(raw, options);
    if (!stored.ok) {
      stderr(`${program}: ${stored.message}\n`);
      return 1;
    }
    stdout(`Stored Command Code token in ${stored.source}\n`);
    if (stored.note !== undefined) {
      stderr(`${program}: note: ${stored.note}\n`);
    }
    const activeEnvVar = getActiveTokenEnvVar(env, platform);
    if (activeEnvVar !== null) {
      stderr(
        `${program}: note: ${activeEnvVar} is currently set in your environment and will take precedence over the stored token until unset.\n`,
      );
    }
    return 0;
  }

  const cleared = clearToken(options);
  if (!cleared.ok) {
    stderr(`${program}: ${stripControlChars(cleared.message)}\n`);
  } else {
    stdout(`${stripControlChars(cleared.message)}\n`);
  }
  const remaining = resolveToken(options);
  if (remaining !== null) {
    const safeSource = stripControlChars(remaining.source);
    if (remaining.source.startsWith("env:")) {
      const varName = safeSource.slice(4);
      stderr(
        `${program}: note: ${varName} is still set in your environment; unset it to stop using it.\n`,
      );
    } else if (remaining.source.startsWith("cmd-cli-auth(")) {
      stderr(
        `${program}: note: a token is still resolvable from ${safeSource} (run \`cmd logout\` or set COMMAND_CODE_NO_CMD_AUTH=1 to ignore it).\n`,
      );
    } else {
      stderr(`${program}: note: a token is still resolvable from ${safeSource}.\n`);
    }
  }
  return cleared.ok ? 0 : 1;
}
