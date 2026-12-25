import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openBrowserUrl, readSecretFromStream, runAuthCommand } from "../src/auth";
import {
  buildCodexConfigArgs,
  formatCodexDryRun,
  resolveCodexCustomHeaders,
  scanCodexConfigConflicts,
} from "../src/codex";
import { runDoctorCommand, scanClaudeSettingsConflicts } from "../src/doctor";
import {
  DEFAULT_BASE_URL,
  formatDryRun,
  redactUrlCredentials,
  resolveCustomHeaders,
} from "../src/env";
import * as models from "../src/models";
import { clearToken, storeToken } from "../src/secrets";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const DIST_CLI = path.join(ROOT_DIR, "dist", "ccmd.mjs");
const INSTALL_SH = path.join(ROOT_DIR, "scripts", "install.sh");
const NODE_BIN = Bun.which("node") ?? "node";
const IS_WIN = process.platform === "win32";
const TMP_DIR = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-regression-test-")),
);
afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function write(file: string, content: string, mode?: number): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
  if (mode !== undefined) {
    fs.chmodSync(file, mode);
  }
  return file;
}

const DEEPSEEK = "deepseek/deepseek-v4-flash";
const CATALOG = [
  { id: "claude-opus-5-6", context_length: 1_000_000, supported_endpoints: ["/messages"] },
  { id: DEEPSEEK, context_length: 1_000_000, supported_endpoints: ["/messages"] },
];

describe("Claude Code launch", () => {
  test("a requested context window or xhigh effort drops behavesAs for non-Claude models", () => {
    const resolve = models.resolvePickerCapabilities;
    const base = { effort: null, hasContextWindow: false, compactDisabled: false };
    expect(resolve(base)).toEqual({ omitBehavesAs: false, contextTokens: null });
    expect(resolve({ ...base, effort: "high" }).omitBehavesAs).toBe(false);
    expect(resolve({ ...base, hasContextWindow: true })).toEqual({
      omitBehavesAs: true,
      contextTokens: null,
    });
    // Without a declared window Claude Code would assume 1M for an unknown model.
    expect(resolve({ ...base, effort: "xhigh" })).toEqual({
      omitBehavesAs: true,
      contextTokens: 200_000,
    });
    expect(resolve({ ...base, effort: "xhigh", hasContextWindow: true })).toEqual({
      omitBehavesAs: true,
      contextTokens: null,
    });
    // With DISABLE_COMPACT the variable would also cap Claude models.
    expect(resolve({ ...base, effort: "xhigh", compactDisabled: true })).toEqual({
      omitBehavesAs: true,
      contextTokens: null,
    });

    const rows = (omitBehavesAs: boolean) =>
      models.buildClaudeModelPickerData(CATALOG, { platform: "linux", omitBehavesAs })
        ?.settingsJson;
    expect(rows(false)).toContain("behavesAs");
    expect(rows(true)).not.toContain("behavesAs");
    expect(rows(true)).toContain(DEEPSEEK);
  });

  test("--dry-run shows the xhigh window and an inherited ANTHROPIC_DEFAULT_MODEL", () => {
    const base = { tokenSource: "env:X", baseUrl: DEFAULT_BASE_URL, model: null, claudeArgs: [] };
    const dry = formatDryRun({
      ...base,
      inheritedDefaultModel: "claude-haiku-4-5",
      modelPickerNote: true,
      pickerContextTokens: 200_000,
    });
    expect(dry).toContain("ANTHROPIC_DEFAULT_MODEL=claude-haiku-4-5  # (inherited)");
    expect(dry).toContain("CLAUDE_CODE_MAX_CONTEXT_TOKENS=200000  #");
    const plain = formatDryRun({ ...base, modelPickerNote: true });
    expect(plain).not.toContain("ANTHROPIC_DEFAULT_MODEL=");
    expect(plain).not.toContain("CLAUDE_CODE_MAX_CONTEXT_TOKENS=");
  });

  test("Claude subcommands never get picker settings", () => {
    for (const sub of ["daemon", "remote-control", "rc", "self-hosted-runner", "self-hosted-agent-proxy"]) {
      expect(
        models.shouldInjectClaudeModelPicker([sub, "status"], {
          env: {},
          stdinIsTTY: true,
          stdoutIsTTY: true,
        }),
      ).toBe(false);
    }
  });

  test("--model default is forwarded to Claude Code instead of being sent as a model ID", () => {
    const run = (...args: string[]) => {
      const res = spawnSync(NODE_BIN, [DIST_CLI, "--dry-run", "--model", "default", ...args], {
        env: {
          ...(IS_WIN ? process.env : { PATH: "/usr/bin:/bin" }),
          HOME: TMP_DIR,
          COMMAND_CODE_TOKEN: "dummy-token",
          ANTHROPIC_MODEL: "claude-haiku-4-5",
        },
        encoding: "utf8",
      });
      expect(res.status).toBe(0);
      expect(res.stdout).not.toContain("ANTHROPIC_MODEL=");
      return res.stdout.trim().split("\n").at(-1);
    };
    expect(run("-p", "hi")).toBe("exec claude --model default -p hi");
    // A flag in front of a subcommand would stop Claude Code from routing to it.
    expect(run("mcp", "list")).toBe("exec claude mcp list");
  });

  test("custom headers keep empty values and reject lines without a colon", () => {
    const env = { COMMAND_CODE_CUSTOM_HEADERS: "x-empty:\nx-foo: bar" };
    expect(resolveCustomHeaders(env, false, "linux")).toBe("x-empty:\nx-foo: bar");
    // Skipping this line would launch without the ZDR the user asked for.
    const typo = { COMMAND_CODE_CUSTOM_HEADERS: "x-foo: bar\nx-cmd-zdr=1" };
    for (const parse of [resolveCustomHeaders, resolveCodexCustomHeaders]) {
      expect(() => parse(typo, false, "linux")).toThrow("line 2 of COMMAND_CODE_CUSTOM_HEADERS");
      expect(() => parse(typo, false, "linux")).not.toThrow("zdr=1");
    }
  });
});

describe("Codex launch", () => {
  const headers = resolveCodexCustomHeaders(
    { COMMAND_CODE_CUSTOM_HEADERS: "x-tenant: secret-tenant" },
    false,
    "linux",
  );

  test("ccmd's secrets are blanked in the shell commands Codex runs", () => {
    const args = buildCodexConfigArgs({ baseUrl: DEFAULT_BASE_URL, model: null, headers });
    for (const name of ["CCMD_CODEX_API_KEY", "CCMD_CODEX_SECRET_HEADER_0"]) {
      const idx = args.indexOf(`shell_environment_policy.set.${name}=""`);
      expect(idx).toBeGreaterThan(0);
      expect(args[idx - 1]).toBe("-c");
    }
    // Replacing the user's own policy would expose variables they chose to hide.
    expect(args.join(" ")).not.toMatch(/shell_environment_policy\.(exclude|filters|ignore)/);
  });

  test("--dry-run lists every variable the launch clears", () => {
    const dry = formatCodexDryRun({
      tokenSource: "env:X",
      baseUrl: DEFAULT_BASE_URL,
      model: null,
      headers,
      codexArgs: [],
    });
    const unset = dry.split("\n").find((l) => l.startsWith("unset "))?.split(" ") ?? [];
    for (const name of ["OPENAI_API_KEY", "COMMAND_CODE_TOKEN", "COMMAND_CODE_API_KEY", "COMMAND_CODE_CUSTOM_HEADERS"]) {
      expect(unset).toContain(name);
    }
  });

  test("the config scan finds inline provider tables", () => {
    const home = path.join(TMP_DIR, "codex-inline");
    const cwd = path.join(TMP_DIR, "codex-inline-cwd");
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    const scan = (toml: string) => {
      write(path.join(home, ".codex", "config.toml"), toml);
      return scanCodexConfigConflicts(home, cwd, {}, process.platform).length;
    };
    expect(scan('model_providers.ccmd = { name = "x" }\n')).toBe(1);
    expect(scan('model_providers.command_code = { name = "x" }\n')).toBe(1);
    expect(scan('model_providers.ccmdx = { name = "x" }\n')).toBe(0);
  });
});

describe("provider requests", () => {
  // Node drops the abort signal's link to the body once headers have arrived, so
  // this body ignores the signal the way a stalled response does there.
  const stalled = () => {
    const state = { cancelled: false };
    const fetchFn = (async () =>
      new Response(
        new ReadableStream({
          start: (c) => c.enqueue(new TextEncoder().encode('{"data":[')),
          cancel: () => {
            state.cancelled = true;
          },
        }),
      )) as unknown as typeof fetch;
    return { state, fetchFn };
  };

  test("a response that stalls after its headers times out and is closed", async () => {
    const { state, fetchFn } = stalled();
    const started = Date.now();
    expect(
      await models.fetchClaudeModelPickerData({ baseUrl: DEFAULT_BASE_URL, timeoutMs: 100, fetchFn }),
    ).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(state.cancelled).toBe(true);
  }, 5_000);

  const providerCheck = async (fetchFn: () => Promise<Response>) => {
    const out: string[] = [];
    await runDoctorCommand({
      offline: false,
      json: true,
      help: false,
      version: "0.0.0",
      baseUrl: DEFAULT_BASE_URL,
      env: {},
      homeDir: TMP_DIR,
      cwd: TMP_DIR,
      resolveTokenFn: () => ({ token: "dummy-token", source: "env:X" }),
      resolveClaudeFn: () => "/bin/claude",
      getClaudeVersionFn: () => "2.1.357",
      fetchFn: fetchFn as unknown as typeof fetch,
      stdout: (t) => out.push(t),
    });
    const report = JSON.parse(out.join("")) as {
      checks: Array<{ name: string; detail: string; remediation?: string }>;
    };
    const check = report.checks.find((c) => c.name === "provider");
    return `${check?.detail} | ${check?.remediation}`;
  };

  test("doctor explains why a request failed", async () => {
    const failWith = (cause: unknown) => async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause });
    };
    expect(await providerCheck(failWith({ code: "ENOTFOUND" }))).toContain("fetch failed (ENOTFOUND)");
    const redirected = await providerCheck(failWith(new Error("unexpected redirect")));
    expect(redirected).toContain("redirected");
    expect(redirected).toContain("final URL");
  });

  test("an HTTP error closes the response body", async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel: () => {
        cancelled = true;
      },
    });
    expect(await providerCheck(async () => new Response(body, { status: 500 }))).toContain("HTTP 500");
    expect(cancelled).toBe(true);
  });

  test("redaction covers passwords with unescaped delimiters", () => {
    for (const url of [
      "https://user:s3cr/et@proxy.example/p",
      "https://user:s3cr#et@proxy.example/p",
      "https://user:s3cr?et@proxy.example/p",
      "https://user:p@ss/s3cret@proxy.example/p",
      "user:s3cret@proxy.example/p",
      "https://user:12/s3cret@proxy.example/p",
      "https://user:/s3cret@proxy.example/p",
    ]) {
      const safe = redactUrlCredentials(url);
      expect(safe).toEndWith("<redacted>@proxy.example/p");
      expect(safe).not.toMatch(/s3cr|user/);
    }
    for (const url of ["https://h.example/@scope/p", "http://localhost:8080/v1"]) {
      expect(redactUrlCredentials(url)).toBe(url);
    }
  });

  test.skipIf(IS_WIN)("models does not crash when the reader closes the pipe", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ data: CATALOG }),
    });
    try {
      const child = Bun.spawn(["/bin/sh", "-c", '"$0" "$1" models | true', NODE_BIN, DIST_CLI], {
        env: {
          PATH: "/usr/bin:/bin",
          HOME: TMP_DIR,
          COMMAND_CODE_TOKEN: "dummy-token",
          COMMAND_CODE_BASE_URL: `http://127.0.0.1:${server.port}`,
        },
        stderr: "pipe",
      });
      expect(await new Response(child.stderr).text()).toBe("");
      await child.exited;
    } finally {
      server.stop(true);
    }
  });
});

describe("doctor", () => {
  const claudeCheck = async (script: string) => {
    const bin = write(path.join(TMP_DIR, "bin", "claude"), script, 0o755);
    const out: string[] = [];
    const code = await runDoctorCommand({
      offline: true,
      json: true,
      help: false,
      version: "0.0.0",
      baseUrl: DEFAULT_BASE_URL,
      env: { PATH: "/usr/bin:/bin" },
      homeDir: TMP_DIR,
      cwd: TMP_DIR,
      resolveTokenFn: () => ({ token: "dummy-token", source: "env:X" }),
      resolveClaudeFn: () => bin,
      stdout: (t) => out.push(t),
    });
    const report = JSON.parse(out.join("")) as { checks: Array<{ name: string; status: string }> };
    return [report.checks.find((c) => c.name === "claude")?.status, code];
  };

  test.skipIf(IS_WIN)("a binary that cannot run fails; a slow one only warns", async () => {
    expect(await claudeCheck("#!/bin/sh\necho 2.1.357\n")).toEqual(["ok", 0]);
    expect(await claudeCheck("#!/bin/sh\nexit 1\n")).toEqual(["fail", 1]);
    expect(await claudeCheck("#!/nonexistent/interpreter\n")).toEqual(["fail", 1]);
    expect(await claudeCheck("#!/bin/sh\nexec sleep 8\n")).toEqual(["warn", 0]);
  }, 15_000);

  test.skipIf(IS_WIN)("the settings scan covers the files Claude Code loads", () => {
    const home = path.join(TMP_DIR, "scan-home");
    const repo = path.join(TMP_DIR, "scan-repo");
    const sub = path.join(repo, "pkg", "deep");
    const worktree = path.join(TMP_DIR, "scan-worktree");
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    const gitDir = path.join(repo, ".git", "worktrees", "wt");
    write(path.join(gitDir, "commondir"), "../..\n");
    write(path.join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    const conflict = JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://x.example" } });
    const scan = (cwd: string) =>
      scanClaudeSettingsConflicts(home, cwd, {}, "linux").map((l) => l.split(" (")[0]);

    // settings.json applies only in the directory that holds it.
    const shared = write(path.join(repo, ".claude", "settings.json"), conflict);
    expect(scan(repo)).toEqual([shared]);
    expect(scan(sub)).toEqual([]);
    fs.rmSync(shared);

    // settings.local.json applies from the main checkout's root, worktrees included.
    const local = write(path.join(repo, ".claude", "settings.local.json"), conflict);
    for (const cwd of [repo, sub, worktree]) {
      expect(scan(cwd)).toEqual([local]);
    }
    fs.rmSync(local);

    // Claude Code does not read a local file in the user config directory.
    write(path.join(home, ".claude", "settings.local.json"), conflict);
    expect(scan(repo)).toEqual([]);

    // Files that start with a UTF-8 byte-order mark count.
    const user = write(path.join(home, ".claude", "settings.json"), `\uFEFF${conflict}`);
    expect(scan(repo)).toEqual([user]);
  });
});

describe("auth", () => {
  const typeSecret = (keys: string) => {
    const tty = Object.assign(new EventEmitter(), {
      isTTY: true,
      isRaw: false,
      setRawMode() {},
      resume() {},
      pause() {},
      setEncoding() {},
    });
    const result = readSecretFromStream(
      tty as unknown as NodeJS.ReadStream,
      { isTTY: true, write: () => true } as unknown as NodeJS.WriteStream,
    );
    tty.emit("data", keys);
    return result;
  };

  test("the hidden prompt never stores a token that differs from what was typed", async () => {
    expect(await typeSecret("wrong\u0015tok-123\r")).toBe("tok-123");
    expect(await typeSecret("\u{1F600}\u007ftok-1\r")).toBe("tok-1");
    const typed = await typeSecret("sk\u2013abc\r");
    expect(typed).toBe("sk\u2013abc");
    const calls: string[] = [];
    const code = await runAuthCommand("set", {
      platform: "linux",
      env: {},
      username: "bob",
      isInteractive: false,
      readSecret: async () => typed,
      runCommand: (cmd) => {
        calls.push(cmd);
        return { status: 0, stdout: "" };
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(1);
    expect(calls).toEqual([]);
  });

  test("Linux clear reports an unreachable keyring", () => {
    const clear = (stderr: string, homeDir: string) =>
      clearToken({
        platform: "linux",
        env: {},
        username: "bob",
        homeDir,
        runCommand: (cmd) =>
          cmd === "pass" ? { status: 0, stdout: "" } : { status: 1, stdout: "", stderr },
      });
    const reason = "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY\n";
    const empty = path.join(TMP_DIR, "no-pass");
    expect(clear(reason, empty)).toMatchObject({ ok: false, message: expect.stringContaining("D-Bus") });
    expect(clear("(process:1): GLib-WARNING: x\n", empty).ok).toBe(true);
    // Headless machines that use pass must still be able to clear it.
    const withPass = path.join(TMP_DIR, "with-pass");
    write(path.join(withPass, ".password-store", "ccmd", "token.gpg"), "enc");
    expect(clear(reason, withPass)).toMatchObject({ ok: true, message: expect.stringContaining("D-Bus") });
  });

  test("Linux set notes that an older secret-tool entry may win over pass", () => {
    const store = (error?: Error) =>
      storeToken("tok", {
        platform: "linux",
        env: {},
        username: "bob",
        runCommand: (cmd) =>
          cmd === "pass" ? { status: 0, stdout: "" } : { status: error ? null : 1, stdout: "", error },
      });
    expect(store()).toMatchObject({ ok: true, note: expect.stringContaining("precedence") });
    const missing = Object.assign(new Error("spawnSync secret-tool ENOENT"), { code: "ENOENT" });
    expect(store(missing)).toEqual({ ok: true, source: "pass(ccmd/token)" });
  });

  test.skipIf(IS_WIN)("an xdg-open that stays in the foreground counts as opened", () => {
    const bin = path.join(TMP_DIR, "xdg");
    const open = (script: string) => {
      write(path.join(bin, "xdg-open"), script, 0o755);
      return openBrowserUrl("https://example.com/", "linux", { PATH: `${bin}:/usr/bin:/bin` });
    };
    expect(open("#!/bin/sh\nexec sleep 10\n")).toBe(true);
    expect(open("#!/bin/sh\nexit 3\n")).toBe(false);
  }, 15_000);
});

describe.skipIf(IS_WIN)("install.sh", () => {
  const bin = path.join(TMP_DIR, "install-bin");
  const asset = write(path.join(TMP_DIR, "assets", "ccmd-darwin-arm64"), "#!/bin/sh\necho ccmd\n");
  const sha = createHash("sha256").update(fs.readFileSync(asset)).digest("hex");
  write(path.join(TMP_DIR, "assets", "SHA256SUMS.txt"), `${sha}  ccmd-darwin-arm64\n`);
  write(path.join(bin, "uname"), '#!/bin/sh\nif [ "$1" = -m ]; then echo arm64; else echo Darwin; fi\n', 0o755);
  write(
    path.join(bin, "curl"),
    `#!/bin/sh\nwhile [ "$#" -gt 1 ]; do if [ "$1" = -o ]; then out="$2"; fi; shift; done\necho "$1" >> "$URLS"\ncp "${TMP_DIR}/assets/\${1##*/}" "$out"\n`,
    0o755,
  );
  let count = 0;
  const install = (shell: string, files: Record<string, string>, ...args: string[]) => {
    const home = path.join(TMP_DIR, `install-home-${count++}`);
    fs.mkdirSync(home);
    for (const [name, content] of Object.entries(files)) {
      write(path.join(home, name), content);
    }
    const urls = path.join(home, "urls");
    const run = () => {
      const res = spawnSync("sh", [INSTALL_SH, ...args], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: shell, URLS: urls },
        encoding: "utf8",
      });
      expect(res.stderr).toBe("");
      expect(res.status).toBe(0);
    };
    run();
    run();
    const added = fs
      .readdirSync(home)
      .filter((f) => f.startsWith(".") && fs.statSync(path.join(home, f)).isFile())
      .filter((f) => fs.readFileSync(path.join(home, f), "utf8").includes("# ccmd (ccmd / cxmd)"));
    return { home, added, urls: fs.readFileSync(urls, "utf8") };
  };

  test("macOS bash: uses the login file bash already reads", () => {
    const keep = "export KEEP=yes\n";
    expect(install("/bin/bash", {}).added).toEqual([".bash_profile"]);
    expect(install("/bin/bash", { ".bashrc": keep }).added).toEqual([".bash_profile"]);
    expect(install("/bin/bash", { ".bash_login": keep, ".profile": keep }).added).toEqual([".bash_login"]);
    const { home, added } = install("/bin/bash", { ".profile": keep, ".bashrc": keep });
    expect(added).toEqual([".profile"]);
    expect(fs.existsSync(path.join(home, ".bash_profile"))).toBe(false);
  }, 30_000);

  test("only a PATH line that lists the directory counts as configured", () => {
    for (const line of [
      'export XDG_BIN_HOME="$HOME/.local/bin"',
      'MANPATH="$HOME/.local/bin:$MANPATH"',
      'export PATH="$HOME/.local/bin/foo:$PATH"',
      '# export PATH="$HOME/.local/bin:$PATH"',
    ]) {
      expect([line, install("/bin/zsh", { ".zshrc": `${line}\n` }).added]).toEqual([line, [".zshrc"]]);
    }
    for (const line of [
      'export PATH="$HOME/.local/bin:$PATH"',
      "export PATH=$PATH:$HOME/.local/bin",
      'PATH="${HOME}/.local/bin/:$PATH"',
      'path=("$HOME/.local/bin" $path)',
    ]) {
      expect([line, install("/bin/zsh", { ".zshrc": `${line}\n` }).added]).toEqual([line, []]);
    }
  }, 30_000);

  test("--version latest downloads the latest release", () => {
    const { urls } = install("/bin/zsh", {}, "--version", "latest");
    expect(urls).toContain("/releases/latest/download/ccmd-darwin-arm64");
    expect(urls).not.toContain("vlatest");
  });
});

test("install.ps1 stages a file PowerShell can execute", () => {
  const ps1 = fs.readFileSync(path.join(ROOT_DIR, "scripts", "install.ps1"), "utf8");
  expect(ps1).toMatch(/\$stagedExe = Join-Path \$InstallDir "[^"]+\.exe"/);
});
