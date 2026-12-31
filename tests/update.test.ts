import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkForUpdate, describeUpdate } from "../src/update";
import { VERSION, isOlderSemver } from "../src/version";

const TMP_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccmd-update-test-")));
afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

describe("isOlderSemver", () => {
  test("compares numbers, not text", () => {
    expect(isOlderSemver("0.9.0", "0.10.0")).toBe(true);
    expect(isOlderSemver("0.10.0", "0.9.9")).toBe(false);
    expect(isOlderSemver("1.0.0", "1.0.0")).toBe(false);
  });
});

describe("describeUpdate", () => {
  const MODULE = "node_modules/useccmd/dist/ccmd.mjs";
  test.each([
    // Paths of real installs, on macOS unless noted.
    [`file:///Users/x/.local/lib/${MODULE}`, "npm install -g useccmd@latest"],
    [`file:///C:/Users/x/AppData/Roaming/npm/${MODULE}`, "npm install -g useccmd@latest"],
    [`file:///Users/x/.npm/_npx/2bba0cd3e226d2c9/${MODULE}`, "npx useccmd@latest"],
    [`file:///Users/x/.bun/install/global/${MODULE}`, "bun add -g useccmd@latest"],
    [`file:///Users/x/Library/pnpm/global/5/.pnpm/useccmd@0.2.0/${MODULE}`, "pnpm add -g useccmd@latest"],
    [`file:///Users/x/Library/pnpm/store/v11/links/@/useccmd/0.2.0/818e/${MODULE}`, "pnpm add -g useccmd@latest"],
    [`file:///Users/x/.config/yarn/global/${MODULE}`, "yarn global add useccmd@latest"],
    [`file:///C:/Users/x/AppData/Local/Yarn/Data/global/${MODULE}`, "yarn global add useccmd@latest"],
  ])("%s", (moduleUrl, command) => {
    expect(describeUpdate(moduleUrl, "/usr/local/bin/node")).toBe(`To update, run: ${command}`);
  });

  test("a standalone binary updates through its installer, or by hand from another folder", () => {
    const onUnix = "file:///$bunfs/root/ccmd";
    expect(describeUpdate(onUnix, "/Users/x/.local/bin/ccmd", "darwin")).toBe(
      "To update, run: curl -fsSL https://raw.githubusercontent.com/TheEugeneKam/ccmd/main/scripts/install.sh | sh",
    );
    expect(describeUpdate("file:///B:/~BUN/root/ccmd.exe", "C:\\Users\\x\\.local\\bin\\cxmd.exe", "win32")).toBe(
      'To update, run: powershell -c "irm https://raw.githubusercontent.com/TheEugeneKam/ccmd/main/scripts/install.ps1 | iex"',
    );
    expect(describeUpdate(onUnix, "/opt/tools/ccmd", "linux")).toBe(
      "Download it from https://github.com/TheEugeneKam/ccmd/releases/latest",
    );
  });

  test("a checkout and bunx get no advice", () => {
    expect(describeUpdate("file:///Users/x/ccmd/dist/ccmd.mjs")).toBeNull();
    expect(describeUpdate(`file:///tmp/bunx-501-useccmd@latest/${MODULE}`)).toBeNull();
    expect(
      describeUpdate(`file:///Users/x/.bun/install/cache/.bunx-501/useccmd@latest/${MODULE}`),
    ).toBeNull();
    expect(describeUpdate()).toBeNull();
  });
});

describe("checkForUpdate", () => {
  const DAY = 24 * 60 * 60 * 1_000;
  const NEWER = "99.0.0";
  const startUser = (name: string, extraEnv: NodeJS.ProcessEnv = {}) => {
    const dir = path.join(TMP_DIR, name);
    const file = path.join(dir, "ccmd", "update.json");
    let requests = 0;
    /** One launch; `answer` is what npm says. */
    const launch = async (now: number, answer: unknown, howToUpdate: string | null = "Do this.") => {
      const { notice } = checkForUpdate({
        env: { XDG_STATE_HOME: dir, LOCALAPPDATA: dir, ...extraEnv },
        howToUpdate,
        now,
        fetchFn: (async (url: string) => {
          requests++;
          expect(url).toBe("https://registry.npmjs.org/-/package/useccmd/dist-tags");
          return typeof answer === "number"
            ? new Response("no", { status: answer })
            : Response.json(answer);
        }) as unknown as typeof fetch,
      });
      await Bun.sleep(5);
      return notice;
    };
    return { launch, file, countRequests: () => requests };
  };

  test("asks npm once a day, and announces what it found once per answer", async () => {
    const user = startUser("daily");
    const notice = `version ${NEWER} is available (you have ${VERSION}). Do this.`;
    expect(await user.launch(DAY, { latest: NEWER })).toBeNull();
    expect(await user.launch(DAY + 1, { latest: NEWER })).toBe(notice);
    expect(await user.launch(DAY + 2, { latest: NEWER })).toBeNull();
    expect(user.countRequests()).toBe(1);
    // The next day it asks again, and reminds someone who has not updated.
    expect(await user.launch(2 * DAY, { latest: NEWER })).toBeNull();
    expect(user.countRequests()).toBe(2);
    expect(await user.launch(3 * DAY, { latest: NEWER })).toBe(notice);
    expect(user.countRequests()).toBe(3);
  });

  test("says nothing when this is the latest version, or a newer one", async () => {
    for (const latest of [VERSION, "0.0.1"]) {
      const user = startUser(`current-${latest}`);
      await user.launch(DAY, { latest });
      expect(await user.launch(DAY + 1, { latest })).toBeNull();
    }
  });

  test("ignores failures and answers that are not a version, and asks again next time", async () => {
    const answers = [500, null, {}, { latest: 5 }, { latest: "99.0.0-beta.1" }, { latest: "\x1b[2J99.0.0" }];
    const user = startUser("bad");
    for (const answer of answers) {
      expect(await user.launch(DAY, answer)).toBeNull();
      expect(fs.existsSync(user.file)).toBe(false);
    }
    expect(user.countRequests()).toBe(answers.length);
    fs.mkdirSync(path.dirname(user.file), { recursive: true });
    fs.writeFileSync(user.file, JSON.stringify({ checkedAt: DAY, latest: "\x1b[2J99.0.0" }));
    expect(await user.launch(DAY, null)).toBeNull();
  });

  test("can be turned off, and leaves checkouts alone", async () => {
    for (const env of [{ CCMD_NO_UPDATE_CHECK: "1" }, { NO_UPDATE_NOTIFIER: "" }]) {
      const user = startUser(`off-${Object.keys(env)[0]}`, env);
      await user.launch(DAY, { latest: NEWER });
      expect(await user.launch(DAY + 1, { latest: NEWER })).toBeNull();
      expect(user.countRequests()).toBe(0);
    }
    const checkout = startUser("checkout");
    await checkout.launch(DAY, { latest: NEWER }, null);
    expect(checkout.countRequests()).toBe(0);
  });

  test("stops waiting when the session ends", async () => {
    let signal: AbortSignal | null | undefined;
    const { cancel } = checkForUpdate({
      env: { XDG_STATE_HOME: path.join(TMP_DIR, "cancel"), LOCALAPPDATA: path.join(TMP_DIR, "cancel") },
      howToUpdate: "Do this.",
      fetchFn: ((_: string, init: RequestInit) => {
        signal = init.signal;
        return new Promise(() => {});
      }) as unknown as typeof fetch,
    });
    cancel();
    await Bun.sleep(1);
    expect(signal?.aborted).toBe(true);
  });
});
