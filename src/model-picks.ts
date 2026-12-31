import fs from "node:fs";
import path from "node:path";
import { parseClaudeSettings, readClaudeSettings } from "./claude-settings";
import { resolveStateDir } from "./env";

/**
 * Picking a model in `/model` saves it to ~/.claude/settings.json or ~/.codex/config.toml,
 * where a plain `claude` or `codex` would start on it too, although it may only exist at
 * Command Code. After a session, ccmd therefore puts the user's own value back and
 * remembers the pick itself, for the next ccmd launch.
 */
type Cli = "claude" | "codex";

function picksFile(): string | null {
  const dir = resolveStateDir();
  return dir && path.join(dir, "models.json");
}

function readPicks(): Record<string, unknown> {
  const file = picksFile();
  return (file && readClaudeSettings(file)) || {};
}

export function readModelPick(cli: Cli): string | null {
  const pick = readPicks()[cli];
  return typeof pick === "string" && pick.length > 0 ? pick : null;
}

export function saveModelPick(cli: Cli, model: string | null): void {
  const file = picksFile();
  if (file === null) {
    return;
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ ...readPicks(), [cli]: model }, null, 2)}\n`);
  } catch {}
}

/** The text of a file, or null when it does not exist or cannot be read. */
export function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Put `model` in a Claude settings file back to what it was in `before`, the file's text
 * at launch. Returns the model that was picked, null for "Default", or undefined when the
 * session saved nothing. `isOurs` keeps this from undoing a pick made meanwhile in a plain
 * `claude`.
 */
export function reclaimClaudePick(
  file: string,
  before: string | null,
  isOurs: (model: string) => boolean,
): string | null | undefined {
  const settings = parseClaudeSettings(readText(file));
  if (settings === null) {
    return undefined;
  }
  const { model: picked, ...rest } = settings;
  const { model, ...oldRest } = parseClaudeSettings(before) ?? {};
  if (picked === model || (picked !== undefined && !(typeof picked === "string" && isOurs(picked)))) {
    return undefined;
  }
  const restored = model === undefined ? rest : { ...settings, model };
  const text =
    before !== null && JSON.stringify(rest) === JSON.stringify(oldRest)
      ? before
      : `${JSON.stringify(restored, null, 2)}\n`;
  try {
    fs.writeFileSync(file, text);
  } catch {
    return undefined;
  }
  return picked ?? null;
}

const CODEX_PICK_KEYS = ["model", "model_reasoning_effort"];

/** The line that sets a top-level key, which TOML only allows before the first table. */
function findTopLevelLine(lines: readonly string[], key: string): number {
  const firstTable = lines.findIndex((line) => /^\s*\[/.test(line));
  const top = firstTable === -1 ? lines : lines.slice(0, firstTable);
  return top.findIndex((line) => new RegExp(`^\\s*${key}\\s*=`).test(line));
}

/** The same for Codex's config.toml, edited line by line to keep the rest untouched. */
export function reclaimCodexPick(
  file: string,
  before: string | null,
  isOurs: (model: string) => boolean,
): string | undefined {
  const oldLines = (before ?? "").split("\n");
  const lines = (readText(file) ?? "").split("\n");
  const modelLine = lines[findTopLevelLine(lines, "model")];
  const picked = /=\s*"([^"]+)"/.exec(modelLine ?? "")?.[1];
  if (
    picked === undefined ||
    modelLine === oldLines[findTopLevelLine(oldLines, "model")] ||
    !isOurs(picked)
  ) {
    return undefined;
  }
  for (const key of CODEX_PICK_KEYS) {
    const at = findTopLevelLine(lines, key);
    const oldLine = oldLines[findTopLevelLine(oldLines, key)];
    if (at !== -1) {
      lines.splice(at, 1, ...(oldLine === undefined ? [] : [oldLine]));
    }
  }
  try {
    fs.writeFileSync(file, lines.join("\n"));
  } catch {
    return undefined;
  }
  return picked;
}
