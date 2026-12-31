import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { readClaudeSettings } from "./claude-settings";
import { fetchJson, getEnvValue, hasEnvKey, resolveStateDir } from "./env";
import { VERSION, isOlderSemver } from "./version";

/**
 * npm cannot tell people about a new release, so ccmd does, the way other npm tools do:
 * while a session runs it asks npm for the latest version, at most once a day, and the next
 * launch prints the answer. No launch waits for it.
 */
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;
const CHECK_TIMEOUT_MS = 10_000;
const LATEST_VERSION_URL = "https://registry.npmjs.org/-/package/useccmd/dist-tags";
const SCRIPTS_URL = "https://raw.githubusercontent.com/TheEugeneKam/ccmd/main/scripts";
const DOWNLOAD_URL = "https://github.com/TheEugeneKam/ccmd/releases/latest";

/** Where each package manager puts ccmd, and the command that updates it there. */
const PACKAGE_MANAGERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\/_npx\//, "npx useccmd@latest"],
  // Not `bun update -g` or `pnpm update -g`: below 1.0 those skip minor versions.
  [/\/install\/global\/node_modules\//, "bun add -g useccmd@latest"],
  [/\.pnpm\/|store\/v\d+\/links\//, "pnpm add -g useccmd@latest"],
  [/\/yarn\/(data\/)?global\//i, "yarn global add useccmd@latest"],
  [/\/node_modules\/useccmd\//, "npm install -g useccmd@latest"],
];

/** How to update this copy of ccmd, or null for a git checkout and for `bunx`, which updates daily. */
export function describeUpdate(
  moduleUrl: string = import.meta.url,
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
): string | null {
  // A standalone binary runs from a virtual folder.
  if (/^file:\/\/\/(\$bunfs|[a-z]:\/~BUN)\//i.test(moduleUrl)) {
    if (!/[/\\]\.local[/\\]bin[/\\][^/\\]+$/i.test(execPath)) {
      return `Download it from ${DOWNLOAD_URL}`;
    }
    return platform === "win32"
      ? `To update, run: powershell -c "irm ${SCRIPTS_URL}/install.ps1 | iex"`
      : `To update, run: curl -fsSL ${SCRIPTS_URL}/install.sh | sh`;
  }
  if (/\/\.?bunx-/.test(moduleUrl)) {
    return null;
  }
  const command = PACKAGE_MANAGERS.find(([location]) => location.test(moduleUrl))?.[1];
  return command === undefined ? null : `To update, run: ${command}`;
}

function isUpdateCheckDisabled(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  return (
    // The switch that npm tools share.
    hasEnvKey(env, "NO_UPDATE_NOTIFIER", platform) ||
    /^(1|true|yes)$/i.test(getEnvValue(env, "CCMD_NO_UPDATE_CHECK", platform)?.trim() ?? "")
  );
}

export interface UpdateCheck {
  /** What to tell the user, or null. */
  notice: string | null;
  /** Stop waiting for npm. */
  cancel: () => void;
}

export function checkForUpdate(
  options: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    howToUpdate?: string | null;
    fetchFn?: typeof fetch;
    now?: number;
  } = {},
): UpdateCheck {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? Date.now();
  const howToUpdate =
    options.howToUpdate === undefined ? describeUpdate() : options.howToUpdate;
  const dir = resolveStateDir(env, platform);
  const controller = new AbortController();
  const check: UpdateCheck = { notice: null, cancel: () => controller.abort() };
  if (howToUpdate === null || dir === null || isUpdateCheckDisabled(env, platform)) {
    return check;
  }

  const file = path.join(dir, "update.json");
  const save = (state: { checkedAt: unknown; latest: string; announced: boolean }): void => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
    } catch {}
  };
  const isRelease = (version: unknown): version is string =>
    typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version);

  const { checkedAt, latest, announced } = readClaudeSettings(file) ?? {};
  if (isRelease(latest) && announced !== true && isOlderSemver(VERSION, latest)) {
    check.notice = `version ${latest} is available (you have ${VERSION}). ${howToUpdate}`;
    save({ checkedAt, latest, announced: true });
  }
  if (typeof checkedAt === "number" && Math.abs(now - checkedAt) < CHECK_INTERVAL_MS) {
    return check;
  }
  void fetchJson({
    url: LATEST_VERSION_URL,
    headers: { Accept: "application/json" },
    timeoutMs: CHECK_TIMEOUT_MS,
    maxBytes: 64 * 1024,
    fetchFn: options.fetchFn,
    signal: controller.signal,
  }).then((result) => {
    const found = result.kind === "ok" && (result.payload as { latest?: unknown } | null)?.latest;
    if (isRelease(found)) {
      save({ checkedAt: now, latest: found, announced: false });
    }
  });
  return check;
}
