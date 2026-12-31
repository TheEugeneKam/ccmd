import process from "node:process";
import type { CliProgram } from "./args";
import { parseClaudeSettings } from "./claude-settings";
import { getEnvValue, stripControlChars, validateBaseUrl } from "./env";
import { formatContextLength } from "./models";
import {
  type AccountOptions,
  type Credits,
  type Spending,
  type UsageWindow,
  lookupUsage,
} from "./plan";

const DAY_MS = 24 * 60 * 60 * 1000;

function formatDollars(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

function percentUsed({ used, cap }: UsageWindow): number {
  return Math.min(100, Math.round((used / cap) * 100));
}

/** A local time within the coming week, e.g. "1:46 AM" or "Thu 1:46 AM". */
function formatResetTime(at: number, now: number): string {
  const date = new Date(at);
  // Some versions of Node put a narrow no-break space before AM and PM.
  const time = date
    .toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    .replace(/\u202f/g, " ");
  return date.toDateString() === new Date(now).toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}

export function formatUsageCommandHelp(program: CliProgram = "ccmd"): string {
  return `Usage: ${program} usage [options]

Show your Command Code plan, how much of its 5-hour and weekly limits is used,
the credits left, and what you spent over the last 24 hours. Amounts are in
dollars, the way your plan counts them. It takes Command Code some minutes to
count a request.

Options:
  --json       Output JSON.
  -h, --help   Show this help message and exit.
`;
}

function describeWindow(window: UsageWindow | null, now: number): string {
  if (window === null) {
    return "none reported";
  }
  const { used, cap, resetAt } = window;
  const resets = resetAt !== null && resetAt > now ? `, resets ${formatResetTime(resetAt, now)}` : "";
  return `${formatDollars(used)} of ${formatDollars(cap)} used (${percentUsed(window)}%)${resets}`;
}

function describeSpending(spending: Spending | null): string {
  if (spending === null) {
    return "unavailable";
  }
  const count = (tokens: number): string => (tokens === 0 ? "0" : formatContextLength(tokens));
  const { cost, requests, tokensIn, tokensOut } = spending;
  return [
    formatDollars(cost),
    ...(requests === null ? [] : [`for ${requests} request${requests === 1 ? "" : "s"}`]),
    ...(tokensIn === null || tokensOut === null
      ? []
      : [`(${count(tokensIn)} tokens in, ${count(tokensOut)} out)`]),
  ].join(" ");
}

export async function runUsageCommand(
  options: Omit<AccountOptions, "timeoutMs"> & {
    program: CliProgram;
    json: boolean;
    now?: number;
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
  },
): Promise<number> {
  const { program, now = Date.now() } = options;
  const stdout = options.stdout ?? ((t: string) => process.stdout.write(t));
  const stderr = options.stderr ?? ((t: string) => process.stderr.write(t));

  const urlCheck = validateBaseUrl(options.baseUrl, options.env, options.platform);
  if (!urlCheck.ok) {
    stderr(`${program}: ${stripControlChars(urlCheck.message)}\n`);
    return 1;
  }
  const usage = await lookupUsage({
    ...options,
    timeoutMs: 15_000,
    since: new Date(now - DAY_MS),
  });
  if (usage.kind !== "ok") {
    stderr(
      usage.kind === "token-rejected"
        ? `${program}: Command Code rejected your token; replace it with \`${program} auth set --open\` or \`cmd login\`.\n`
        : `${program}: could not load your usage: ${stripControlChars(usage.message)}\n`,
    );
    return 1;
  }
  const { plan, credits, periodEnd, spending, problems } = usage;
  for (const [what, problem] of [["your plan", problems.plan], ["your spending", problems.spending]]) {
    if (problem) {
      stderr(`${program}: warning: could not load ${what}: ${stripControlChars(problem)}\n`);
    }
  }

  if (options.json) {
    const toJson = (window: UsageWindow | null) =>
      window && {
        used: window.used,
        limit: window.cap,
        percentUsed: percentUsed(window),
        resetsAt: window.resetAt && new Date(window.resetAt).toISOString(),
      };
    const report = {
      plan,
      fiveHour: toJson(credits.fiveHour),
      weekly: toJson(credits.weekly),
      monthlyCreditsLeft: credits.monthly,
      monthlyCreditsUntil: periodEnd && new Date(periodEnd).toISOString(),
      extraCredits: credits.extra,
      last24Hours: spending,
    };
    stdout(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }

  const until =
    periodEnd === null
      ? ""
      : ` until ${new Date(periodEnd).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  const rows: Array<[label: string, value: string]> = [
    ["Plan", problems.plan ? "unavailable" : stripControlChars(plan ?? "none (pay as you go)")],
    ["5-hour window", describeWindow(credits.fiveHour, now)],
    ["Weekly window", describeWindow(credits.weekly, now)],
    [
      "Monthly credits",
      credits.monthly === null ? "not reported" : `${formatDollars(credits.monthly)} left${until}`,
    ],
    ...(credits.extra > 0 ? [["Extra credits", formatDollars(credits.extra)] as [string, string]] : []),
    ["Last 24 hours", describeSpending(spending)],
  ];
  stdout(rows.map(([label, value]) => `${label.padEnd(17)}${value}\n`).join(""));
  return 0;
}

/** From this share of a limit on, the status line draws attention to it. */
const HIGH_PERCENT = 80;
const STAND_OUT = "\x1b[1;31m";
const RESET_STYLE = "\x1b[0m";

/** The text of the status line, or "" when there are no figures to show. */
export function formatStatusLine(options: {
  plan: string | null;
  credits: Credits;
  model: string | null;
  now: number;
}): string {
  const { credits, now } = options;
  const describe = (label: string, window: UsageWindow | null): string[] => {
    // Once a window has started over, the last figure says nothing about the new one.
    if (window === null || (window.resetAt !== null && window.resetAt <= now)) {
      return [];
    }
    const percent = percentUsed(window);
    const text = `${label} ${percent}%`;
    if (percent < HIGH_PERCENT) {
      return [text];
    }
    const resets = window.resetAt === null ? "" : `, resets ${formatResetTime(window.resetAt, now)}`;
    return [`${STAND_OUT}${text}${resets}${RESET_STYLE}`];
  };
  const left = (credits.monthly ?? 0) + credits.extra;
  const figures = [
    ...describe("5h", credits.fiveHour),
    ...describe("week", credits.weekly),
    ...(credits.monthly === null && credits.extra === 0 ? [] : [`${formatDollars(left)} left`]),
  ];
  return figures.length === 0
    ? ""
    : [options.plan, ...figures, options.model].filter((part) => part !== null).join(" · ");
}

function readModelName(session: string): string | null {
  const model = parseClaudeSettings(session)?.model as { display_name?: unknown } | undefined;
  const name = model?.display_name;
  return typeof name === "string" ? stripControlChars(name).trim() || null : null;
}

export const STATUS_URL_ENV = "CCMD_STATUS_URL";

/**
 * Claude Code's `statusLine` setting. The command sends the relay what Claude Code gives it,
 * which names the current model. It carries a secret of its own because Claude Code keeps
 * ANTHROPIC_AUTH_TOKEN from the commands it runs. Any failure leaves the line empty.
 */
export const CLAUDE_STATUS_LINE = {
  type: "command",
  command: `curl -qsf -m 2 --noproxy '*' --data-binary @- "$${STATUS_URL_ENV}"`,
  // In seconds. Shows figures that change after the last reply.
  refreshInterval: 30,
};

export function isStatusLineDisabled(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  // On Windows the command may run in Git Bash or in PowerShell, which do not share a syntax.
  return (
    platform === "win32" ||
    /^(1|true|yes)$/i.test(getEnvValue(env, "CCMD_NO_STATUS_LINE", platform)?.trim() ?? "")
  );
}

export interface StatusLine {
  /** Answer the status line command, given the JSON it got from Claude Code. */
  render: (session: string) => string;
  /** Note that a model has just been used, so that the figures will change. */
  noteUse: () => void;
  close: () => void;
}

// Command Code counts requests in batches of five minutes, which show up two or three
// minutes later, and it refuses to be asked for the figures often.
const REFRESH_MS = 2 * 60_000;
const COUNTING_MS = 10 * 60_000;

/**
 * Answers from memory. While the line is on screen, it asks for new figures in the
 * background now and then, until the last request must have been counted.
 */
export function createStatusLine(options: {
  plan: string | null;
  credits: Credits;
  fetchCredits: (signal: AbortSignal) => Promise<Credits | null>;
  now?: () => number;
}): StatusLine {
  const now = options.now ?? Date.now;
  let credits: Credits | null = options.credits;
  let loadedAt = now();
  let checkedAt = loadedAt;
  let usedAt = Number.NEGATIVE_INFINITY;
  let refresh: AbortController | null = null;

  const refreshIfDue = async (): Promise<void> => {
    const isDue = now() - checkedAt >= REFRESH_MS && usedAt > checkedAt - COUNTING_MS;
    if (!isDue || refresh !== null) {
      return;
    }
    refresh = new AbortController();
    const latest = await options.fetchCredits(refresh.signal).catch(() => null);
    refresh = null;
    checkedAt = now();
    // A refusal passes, and the figures lag anyway, so the last ones stay for a while.
    if (latest !== null || checkedAt - loadedAt > COUNTING_MS) {
      credits = latest;
      loadedAt = checkedAt;
    }
  };

  return {
    render: (session) => {
      void refreshIfDue();
      return credits === null
        ? ""
        : formatStatusLine({
            plan: options.plan,
            credits,
            model: readModelName(session),
            now: now(),
          });
    },
    noteUse: () => {
      usedAt = now();
    },
    close: () => refresh?.abort(),
  };
}
