import fs from "node:fs";
import path from "node:path";
import { getEnvValue } from "./env";

function findMainGitRoot(cwd: string): string | null {
  let dir = path.resolve(cwd);
  while (!fs.existsSync(path.join(dir, ".git"))) {
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
  try {
    // In a worktree .git is a file: "gitdir: <main>/.git/worktrees/<name>".
    const link = fs.readFileSync(path.join(dir, ".git"), "utf8");
    const gitDir = path.resolve(dir, link.replace(/^gitdir:\s*/, "").trim());
    const common = path.resolve(
      gitDir,
      fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim(),
    );
    if (path.basename(common) === ".git") {
      return path.dirname(common);
    }
  } catch {}
  return dir;
}

function resolveClaudeConfigDir(
  homeDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  return getEnvValue(env, "CLAUDE_CONFIG_DIR", platform) || path.join(homeDir, ".claude");
}

const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

/**
 * The model a conversation last ran on, from the end of its transcript, or null when it
 * cannot be found. `session` is a session ID or "latest". Claude Code would keep the
 * model by itself, but not once ANTHROPIC_DEFAULT_*_MODEL variables are set.
 */
export function readConversationModel(
  session: string,
  homeDir: string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const dir = path.join(
    resolveClaudeConfigDir(homeDir, env, platform),
    "projects",
    cwd.replace(/[^A-Za-z0-9]/g, "-"),
  );
  try {
    const names = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
    const modified = (name: string): number => fs.statSync(path.join(dir, name)).mtimeMs;
    const name =
      session === "latest"
        ? names.sort((a, b) => modified(b) - modified(a))[0]
        : names.find((candidate) => candidate === `${session}.jsonl`);
    if (name === undefined) {
      return null;
    }
    const fd = fs.openSync(path.join(dir, name), "r");
    try {
      const { size } = fs.fstatSync(fd);
      const tail = Buffer.alloc(Math.min(size, TRANSCRIPT_TAIL_BYTES));
      fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      for (const line of tail.toString("utf8").split("\n").reverse()) {
        const entry = parseClaudeSettings(line);
        const model = (entry?.message as { model?: unknown } | undefined)?.model;
        // Claude Code writes "<synthetic>" for messages of its own, such as API errors.
        if (entry?.isSidechain !== true && typeof model === "string" && !model.startsWith("<")) {
          return model;
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {}
  return null;
}

/** The settings files Claude Code loads, lowest precedence first, managed ones aside. */
export function listClaudeSettingsFiles(
  homeDir: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  const userConfigDir = resolveClaudeConfigDir(homeDir, env, platform);
  // Claude Code reads settings.json from the working directory only, but keeps
  // settings.local.json at the git root (the main checkout's root in a worktree).
  const files = [
    path.join(userConfigDir, "settings.json"),
    path.join(cwd, ".claude", "settings.json"),
    path.join(cwd, ".claude", "settings.local.json"),
  ];
  const gitRoot = platform === "win32" ? null : findMainGitRoot(cwd);
  if (gitRoot !== null && gitRoot !== path.resolve(homeDir)) {
    files.push(path.join(gitRoot, ".claude", "settings.local.json"));
  }
  return files;
}

export function parseClaudeSettings(text: string | null): Record<string, unknown> | null {
  try {
    // Claude Code accepts a leading UTF-8 BOM.
    const parsed: unknown = JSON.parse((text ?? "").replace(/^\uFEFF/, ""));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function readClaudeSettings(filePath: string): Record<string, unknown> | null {
  try {
    return parseClaudeSettings(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

/** The `model` a session starts on unless a flag or variable says otherwise. */
export function readSavedClaudeModel(files: readonly string[]): string | null {
  const saved = files
    .map((file) => readClaudeSettings(file)?.model)
    .filter((model) => typeof model === "string" && model.trim().length > 0);
  return (saved.at(-1) as string | undefined)?.trim() ?? null;
}

/** Whether the user has set up a status line, which a `--settings` flag would replace. */
export function hasClaudeStatusLine(files: readonly string[]): boolean {
  return files.some((file) => readClaudeSettings(file)?.statusLine !== undefined);
}
