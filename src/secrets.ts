import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CliProgram } from "./args";
import {
  deleteEnvKeyCaseAware,
  getEnvValue,
  hasEnvKey,
  resolveExecutable,
  resolveWindowsPowerShellCandidates,
  setEnvCaseAware,
} from "./env";

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr?: string;
  error?: Error;
  timedOut?: boolean;
}

export type CommandRunner = (
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  stdin?: string,
) => CommandResult;

export interface SecretResolution {
  token: string;
  source: string;
}

export interface ResolveTokenOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  username?: string;
  homeDir?: string;
  runCommand?: CommandRunner;
}

export type StoreTokenResult =
  | { ok: true; source: string; note?: string }
  | { ok: false; message: string };

export type ClearTokenResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

export const COMMAND_CODE_STUDIO_URL = "https://commandcode.ai/studio";

export const TOKEN_ENV_VARS = [
  "COMMAND_CODE_TOKEN",
  "COMMAND_CODE_API_KEY",
  "COMMANDCODE_API_KEY",
  "CMD_API_KEY",
] as const;

export const DEFAULT_SERVICE = "ccmd";
export const LEGACY_SERVICE = "command-code";
export const DEFAULT_PASS_ENTRY = "ccmd/token";
export const LEGACY_PASS_ENTRY = "command-code/token";
export const SECRET_APP_ATTR = "ccmd";
export const SECRET_CMD_TIMEOUT_MS = 10_000;

const WINDOWS_CRED_HELPER_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class CcmdWinCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, uint type, int reservedFlag, out IntPtr credentialPtr);

  [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWrite([In] ref CREDENTIAL userCredential, uint flags);

  [DllImport("Advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDelete(string target, uint type, int flags);

  [DllImport("Advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
  private static extern void CredFree(IntPtr cred);

  public static string Read(string target) {
    IntPtr ptr;
    if (!CredRead(target, 1, 0, out ptr)) return null;
    try {
      var cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return null;
      var bytes = new byte[cred.CredentialBlobSize];
      Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
      return Encoding.UTF8.GetString(bytes);
    } finally {
      CredFree(ptr);
    }
  }

  public static bool Write(string target, string user, string secret) {
    var bytes = Encoding.UTF8.GetBytes(secret);
    var blob = Marshal.AllocCoTaskMem(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      var cred = new CREDENTIAL {
        Type = 1,
        TargetName = target,
        CredentialBlobSize = (uint)bytes.Length,
        CredentialBlob = blob,
        Persist = 2,
        UserName = string.IsNullOrEmpty(user) ? "ccmd" : user
      };
      return CredWrite(ref cred, 0);
    } finally {
      for (int i = 0; i < bytes.Length; i++) {
        Marshal.WriteByte(blob, i, 0);
        bytes[i] = 0;
      }
      Marshal.FreeCoTaskMem(blob);
    }
  }

  public static int Delete(string target) {
    if (CredDelete(target, 1, 0)) return 0;
    int err = Marshal.GetLastWin32Error();
    return err == 1168 ? 3 : 1;
  }
}
`;

// Exit codes: 0 = Windows Credential Manager hit, 4 = SecretManagement read fallback hit, 1 = not found.
const WINDOWS_GET_SECRET_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "try {",
  `  Add-Type -TypeDefinition @'\n${WINDOWS_CRED_HELPER_CS}\n'@`,
  "  $cm = [CcmdWinCred]::Read($env:__CCMD_CRED_TARGET)",
  "  if ($null -ne $cm) { [Console]::Out.Write($cm); exit 0 }",
  "} catch {",
  "  # Continue to SecretManagement fallback (e.g. Constrained Language Mode blocks Add-Type).",
  "}",
  "if (Get-Command Get-Secret -ErrorAction SilentlyContinue) {",
  "  $params = @{ Name = $env:__CCMD_SECRET_NAME; AsPlainText = $true; ErrorAction = 'Stop' }",
  "  if (-not [string]::IsNullOrEmpty($env:__CCMD_SECRET_VAULT)) { $params['Vault'] = $env:__CCMD_SECRET_VAULT }",
  "  $secret = Get-Secret @params",
  "  if ($null -ne $secret) { [Console]::Out.Write([string]$secret); exit 4 }",
  "}",
  "exit 1",
].join("\n");

// Exit codes: 0 = stored in Credential Manager, 2 = empty stdin, 1 = error.
const WINDOWS_SET_SECRET_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$raw = [Console]::In.ReadToEnd()",
  "if ([string]::IsNullOrWhiteSpace($raw)) { exit 2 }",
  `Add-Type -TypeDefinition @'\n${WINDOWS_CRED_HELPER_CS}\n'@`,
  "if ([CcmdWinCred]::Write($env:__CCMD_CRED_TARGET, $env:USERNAME, $raw)) { exit 0 }",
  "exit 1",
].join("\n");

// Exit codes: 0 = deleted from Credential Manager, 3 = not found (ERROR_NOT_FOUND), 1 = error.
const WINDOWS_REMOVE_SECRET_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `Add-Type -TypeDefinition @'\n${WINDOWS_CRED_HELPER_CS}\n'@`,
  "exit ([CcmdWinCred]::Delete($env:__CCMD_CRED_TARGET))",
].join("\n");

export function isValidPassEntry(entry: string): boolean {
  if (entry.length === 0 || entry.startsWith("-") || entry.startsWith("/")) {
    return false;
  }
  if (/[\x00-\x1f\x7f\\]/.test(entry)) {
    return false;
  }
  return !entry.split("/").includes("..");
}

function makeEnoentResult(cmd: string): CommandResult {
  const err = Object.assign(new Error(`spawnSync ${cmd} ENOENT`), {
    code: "ENOENT",
  });
  return { status: null, stdout: "", error: err, timedOut: false };
}

export function defaultRunCommand(
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  stdin?: string,
): CommandResult {
  let resolvedCmd = cmd;
  if (process.platform === "darwin" && cmd === "security") {
    resolvedCmd = "/usr/bin/security";
  } else if (
    process.platform === "linux" &&
    (cmd === "secret-tool" || cmd === "pass")
  ) {
    const found = resolveExecutable(cmd, env, "linux");
    if (found === null) {
      return makeEnoentResult(cmd);
    }
    resolvedCmd = found;
  }
  const result = spawnSync(resolvedCmd, [...args], {
    env: { ...env },
    input: stdin,
    encoding: "utf8",
    stdio: [
      stdin !== undefined ? "pipe" : "ignore",
      "pipe",
      cmd === "secret-tool" ? "pipe" : "ignore",
    ],
    timeout: SECRET_CMD_TIMEOUT_MS,
    windowsHide: true,
  });
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
    timedOut: code === "ETIMEDOUT",
  };
}

export function sanitizeToken(raw: string | undefined | null): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const newlineIndex = raw.indexOf("\n");
  let line = newlineIndex === -1 ? raw : raw.slice(0, newlineIndex);
  if (line.endsWith("\r")) {
    line = line.slice(0, -1);
  }
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/[^\x20-\x7e]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function detectUsername(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const fromUser = getEnvValue(env, "USER", platform);
  if (fromUser && fromUser.length > 0) {
    return fromUser;
  }
  const fromUsername = getEnvValue(env, "USERNAME", platform);
  if (fromUsername && fromUsername.length > 0) {
    return fromUsername;
  }
  try {
    return os.userInfo().username;
  } catch {
    return "";
  }
}

export function getActiveTokenEnvVar(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  for (const key of TOKEN_ENV_VARS) {
    const clean = sanitizeToken(getEnvValue(env, key, platform));
    if (clean !== null) {
      return key;
    }
  }
  return null;
}

export function escapeSecurityInteractiveArg(val: string): string {
  if (/[\x00-\x1f\x7f]/.test(val)) {
    throw new Error("keychain service/account values cannot contain control characters");
  }
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildWindowsSecretEnv(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): {
  psEnv: NodeJS.ProcessEnv;
  secretName: string;
  credTarget: string;
  secretVault: string;
} {
  const secretName =
    getEnvValue(env, "COMMAND_CODE_SECRET_NAME", platform) || LEGACY_SERVICE;
  const credTarget = `${DEFAULT_SERVICE}:${secretName}`;
  const secretVault = getEnvValue(env, "COMMAND_CODE_SECRET_VAULT", platform) ?? "";
  const psEnv: NodeJS.ProcessEnv = { ...env };
  setEnvCaseAware(psEnv, "__CCMD_SECRET_NAME", secretName, platform);
  setEnvCaseAware(psEnv, "__CCMD_CRED_TARGET", credTarget, platform);
  if (secretVault.length > 0) {
    setEnvCaseAware(psEnv, "__CCMD_SECRET_VAULT", secretVault, platform);
  } else {
    deleteEnvKeyCaseAware(psEnv, "__CCMD_SECRET_VAULT", platform);
  }
  return { psEnv, secretName, credTarget, secretVault };
}

function isEnoent(err: Error | undefined): boolean {
  if (err === undefined) {
    return false;
  }
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" || err.message.includes("ENOENT");
}

function lookupMacosService(
  service: string,
  hasExplicitAccount: boolean,
  explicitAccount: string,
  defaultAccount: string,
  env: NodeJS.ProcessEnv,
  runCommand: CommandRunner,
): SecretResolution | null {
  if (hasExplicitAccount) {
    const res = runCommand(
      "security",
      ["find-generic-password", "-s", service, "-a", explicitAccount, "-w"],
      env,
    );
    if (res.status === 0) {
      const clean = sanitizeToken(res.stdout);
      if (clean !== null) {
        return {
          token: clean,
          source: `macos-keychain(service=${service},account=${explicitAccount})`,
        };
      }
    }
    return null;
  }

  if (defaultAccount.length > 0) {
    const res = runCommand(
      "security",
      ["find-generic-password", "-s", service, "-a", defaultAccount, "-w"],
      env,
    );
    if (res.status === 0) {
      const clean = sanitizeToken(res.stdout);
      if (clean !== null) {
        return {
          token: clean,
          source: `macos-keychain(service=${service},account=${defaultAccount})`,
        };
      }
    }
  }
  const fallback = runCommand(
    "security",
    ["find-generic-password", "-s", service, "-w"],
    env,
  );
  if (fallback.status === 0) {
    const clean = sanitizeToken(fallback.stdout);
    if (clean !== null) {
      return {
        token: clean,
        source: `macos-keychain(service=${service},account=(any))`,
      };
    }
  }
  return null;
}

function lookupSecretTool(
  attrs: readonly string[],
  label: string,
  env: NodeJS.ProcessEnv,
  runCommand: CommandRunner,
): SecretResolution | null {
  const res = runCommand("secret-tool", ["lookup", "--", ...attrs], env);
  if (res.status === 0) {
    const clean = sanitizeToken(res.stdout);
    if (clean !== null) {
      return { token: clean, source: label };
    }
  }
  return null;
}

export function resolveCmdAuthFilePath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir?: string,
): string | null {
  const explicitFile = getEnvValue(env, "COMMAND_CODE_AUTH_FILE", platform);
  if (explicitFile && explicitFile.length > 0) {
    return explicitFile;
  }
  const home =
    homeDir ??
    getEnvValue(env, "HOME", platform) ??
    (platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : undefined) ??
    os.homedir();
  if (!home) {
    return null;
  }
  return path.join(home, ".commandcode", "auth.json");
}

export function readCmdCliAuthToken(
  options: ResolveTokenOptions & { ignoreOptOut?: boolean } = {},
): SecretResolution | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (!options.ignoreOptOut) {
    const optOut = (getEnvValue(env, "COMMAND_CODE_NO_CMD_AUTH", platform) ?? "")
      .trim()
      .toLowerCase();
    if (optOut === "1" || optOut === "true" || optOut === "yes") {
      return null;
    }
  }

  const explicitFile = getEnvValue(env, "COMMAND_CODE_AUTH_FILE", platform);
  const filePath = resolveCmdAuthFilePath(env, platform, options.homeDir);
  if (filePath === null) {
    return null;
  }

  let raw: string;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 64 * 1024) {
      return null;
    }
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const apiKey = (parsed as Record<string, unknown>).apiKey;
  if (typeof apiKey !== "string") {
    return null;
  }

  const clean = sanitizeToken(apiKey);
  if (clean === null) {
    return null;
  }

  const displayPath =
    explicitFile && explicitFile.length > 0
      ? explicitFile
      : "~/.commandcode/auth.json";
  return { token: clean, source: `cmd-cli-auth(${displayPath})` };
}

export function resolveToken(options: ResolveTokenOptions = {}): SecretResolution | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const baseRunner = options.runCommand ?? defaultRunCommand;
  // Circuit-break once any OS secret store command times out so startup never
  // compounds multiple 10s timeouts across fallback services/entries.
  let timedOut = false;
  const runCommand: CommandRunner = (cmd, args, cmdEnv, stdin) => {
    if (timedOut) {
      return { status: null, stdout: "", timedOut: true };
    }
    const res = baseRunner(cmd, args, cmdEnv, stdin);
    if (res.timedOut) {
      timedOut = true;
    }
    return res;
  };

  for (const key of TOKEN_ENV_VARS) {
    const direct = sanitizeToken(getEnvValue(env, key, platform));
    if (direct !== null) {
      return { token: direct, source: `env:${key}` };
    }
  }

  const defaultAccount =
    options.username !== undefined
      ? options.username
      : detectUsername(env, platform) || "default";

  if (platform === "darwin") {
    const explicitService = getEnvValue(env, "COMMAND_CODE_KEYCHAIN_SERVICE", platform);
    const hasExplicitAccount = hasEnvKey(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform);
    const explicitAccount = hasExplicitAccount
      ? (getEnvValue(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) ?? "")
      : "";
    const services =
      explicitService && explicitService.length > 0
        ? [explicitService]
        : [DEFAULT_SERVICE, LEGACY_SERVICE];

    for (const service of services) {
      const hit = lookupMacosService(
        service,
        hasExplicitAccount,
        explicitAccount,
        defaultAccount,
        env,
        runCommand,
      );
      if (hit !== null) {
        return hit;
      }
    }
  } else if (platform === "linux") {
    const explicitService = getEnvValue(env, "COMMAND_CODE_SECRET_SERVICE", platform);
    const hasExplicitAccount = hasEnvKey(env, "COMMAND_CODE_SECRET_ACCOUNT", platform);
    const explicitAccount = hasExplicitAccount
      ? (getEnvValue(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) ?? "")
      : "";
    const services =
      explicitService && explicitService.length > 0
        ? [explicitService]
        : [DEFAULT_SERVICE, LEGACY_SERVICE];

    for (const service of services) {
      // 1. Prefer entries tagged with application=ccmd.
      if (hasExplicitAccount) {
        const scoped = lookupSecretTool(
          ["application", SECRET_APP_ATTR, "service", service, "account", explicitAccount],
          `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${explicitAccount})`,
          env,
          runCommand,
        );
        if (scoped !== null) return scoped;
      } else {
        if (defaultAccount.length > 0) {
          const scoped = lookupSecretTool(
            ["application", SECRET_APP_ATTR, "service", service, "account", defaultAccount],
            `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${defaultAccount})`,
            env,
            runCommand,
          );
          if (scoped !== null) return scoped;
        }
        const scopedAny = lookupSecretTool(
          ["application", SECRET_APP_ATTR, "service", service],
          `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=(any))`,
          env,
          runCommand,
        );
        if (scopedAny !== null) return scopedAny;
      }

      // 2. Read-only fallback for legacy entries without application=ccmd.
      if (hasExplicitAccount) {
        const legacy = lookupSecretTool(
          ["service", service, "account", explicitAccount],
          `secret-tool(service=${service},account=${explicitAccount})`,
          env,
          runCommand,
        );
        if (legacy !== null) return legacy;
      } else {
        if (defaultAccount.length > 0) {
          const legacy = lookupSecretTool(
            ["service", service, "account", defaultAccount],
            `secret-tool(service=${service},account=${defaultAccount})`,
            env,
            runCommand,
          );
          if (legacy !== null) return legacy;
        }
        const legacyAny = lookupSecretTool(
          ["service", service],
          `secret-tool(service=${service},account=(any))`,
          env,
          runCommand,
        );
        if (legacyAny !== null) return legacyAny;
      }
    }

    const explicitPass = getEnvValue(env, "COMMAND_CODE_PASS_ENTRY", platform);
    const passEntries =
      explicitPass && explicitPass.length > 0
        ? [explicitPass]
        : [DEFAULT_PASS_ENTRY, LEGACY_PASS_ENTRY];
    for (const passEntry of passEntries) {
      if (!isValidPassEntry(passEntry)) {
        continue;
      }
      const passRes = runCommand("pass", ["show", "--", passEntry], env);
      if (passRes.status === 0) {
        const clean = sanitizeToken(passRes.stdout);
        if (clean !== null) {
          return { token: clean, source: `pass(${passEntry})` };
        }
      }
    }
  } else if (platform === "win32") {
    const { psEnv, secretName, credTarget, secretVault } = buildWindowsSecretEnv(
      env,
      platform,
    );
    const psArgs = [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_GET_SECRET_SCRIPT,
    ];
    for (const shell of resolveWindowsPowerShellCandidates(env)) {
      const res = runCommand(shell, psArgs, psEnv);
      if (res.timedOut) {
        break;
      }
      if (res.error !== undefined) {
        continue;
      }
      if (res.status === 0) {
        const clean = sanitizeToken(res.stdout);
        if (clean !== null) {
          return {
            token: clean,
            source: `windows-credential-manager(target=${credTarget})`,
          };
        }
        break;
      }
      if (res.status === 4) {
        const clean = sanitizeToken(res.stdout);
        if (clean !== null) {
          const vaultLabel = secretVault.length > 0 ? secretVault : "(default)";
          return {
            token: clean,
            source: `secret-management(name=${secretName},vault=${vaultLabel})`,
          };
        }
        break;
      }
      // First shell that actually ran returned not-found or error; avoid spawning PowerShell twice.
      break;
    }
  }

  return readCmdCliAuthToken(options);
}

export function storeToken(
  rawToken: string,
  options: ResolveTokenOptions = {},
): StoreTokenResult {
  const clean = sanitizeToken(rawToken);
  if (clean === null) {
    return {
      ok: false,
      message: "token must be non-empty printable ASCII without control characters",
    };
  }

  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const defaultAccount = options.username ?? (detectUsername(env, platform) || "default");

  if (platform === "darwin") {
    const service =
      getEnvValue(env, "COMMAND_CODE_KEYCHAIN_SERVICE", platform) || DEFAULT_SERVICE;
    const account = hasEnvKey(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform)
      ? (getEnvValue(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) ?? "")
      : defaultAccount;

    let escSvc: string;
    let escAcct: string;
    try {
      escSvc = escapeSecurityInteractiveArg(service);
      escAcct = escapeSecurityInteractiveArg(account);
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }

    const hex = Buffer.from(clean, "utf8").toString("hex");
    const stdinCmd = `add-generic-password -U -s "${escSvc}" -a "${escAcct}" -X ${hex}\n`;
    const res = runCommand("security", ["-i"], env, stdinCmd);
    if (res.timedOut) {
      return {
        ok: false,
        message: "timed out waiting for macOS Keychain (unlock Keychain Access and retry)",
      };
    }
    if (res.error === undefined && res.status === 0) {
      const verify = runCommand(
        "security",
        ["find-generic-password", "-s", service, "-a", account, "-w"],
        env,
      );
      if (verify.timedOut) {
        return {
          ok: false,
          message: "timed out verifying token in macOS Keychain",
        };
      }
      if (verify.error !== undefined || verify.status !== 0 || sanitizeToken(verify.stdout) !== clean) {
        return {
          ok: false,
          message: `failed to verify stored token in macOS Keychain (service=${service}, account=${account})`,
        };
      }
      return {
        ok: true,
        source: `macos-keychain(service=${service},account=${account})`,
      };
    }
    return {
      ok: false,
      message: `failed to store token in macOS Keychain (service=${service}, account=${account})`,
    };
  }

  if (platform === "linux") {
    const service =
      getEnvValue(env, "COMMAND_CODE_SECRET_SERVICE", platform) || DEFAULT_SERVICE;
    const account = hasEnvKey(env, "COMMAND_CODE_SECRET_ACCOUNT", platform)
      ? (getEnvValue(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) ?? "")
      : defaultAccount;

    const stRes = runCommand(
      "secret-tool",
      [
        "store",
        "--label=ccmd (Command Code)",
        "--",
        "application",
        SECRET_APP_ATTR,
        "service",
        service,
        "account",
        account,
      ],
      env,
      `${clean}\n`,
    );
    if (stRes.error === undefined && stRes.status === 0) {
      return {
        ok: true,
        source: `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${account})`,
      };
    }

    const passEntry =
      getEnvValue(env, "COMMAND_CODE_PASS_ENTRY", platform) || DEFAULT_PASS_ENTRY;
    if (!isValidPassEntry(passEntry)) {
      return {
        ok: false,
        message: `invalid COMMAND_CODE_PASS_ENTRY '${passEntry}'`,
      };
    }
    const passRes = runCommand(
      "pass",
      ["insert", "-f", "-e", "--", passEntry],
      env,
      `${clean}\n`,
    );
    if (passRes.error === undefined && passRes.status === 0) {
      return {
        ok: true,
        source: `pass(${passEntry})`,
        ...(isEnoent(stRes.error)
          ? {}
          : {
              note: "secret-tool did not accept the token; if an older one is stored there it takes precedence over pass (check with `auth status`).",
            }),
      };
    }

    if (stRes.timedOut || passRes.timedOut) {
      return {
        ok: false,
        message:
          "timed out waiting for Linux secret store (check keyring unlock / gpg pinentry)",
      };
    }
    const stMissing = isEnoent(stRes.error);
    const passMissing = isEnoent(passRes.error);
    if (stMissing && passMissing) {
      return {
        ok: false,
        message:
          "neither 'secret-tool' nor 'pass' is installed; install one or export COMMAND_CODE_TOKEN",
      };
    }
    if (stMissing) {
      return { ok: false, message: `failed to store token with pass (${passEntry})` };
    }
    if (passMissing) {
      return {
        ok: false,
        message: `failed to store token with secret-tool (application=${SECRET_APP_ATTR}, service=${service}, account=${account})`,
      };
    }
    return {
      ok: false,
      message: `failed to store token with secret-tool (application=${SECRET_APP_ATTR}, service=${service}, account=${account}) or pass (${passEntry})`,
    };
  }

  if (platform === "win32") {
    const { psEnv, credTarget } = buildWindowsSecretEnv(env, platform);
    const psArgs = [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_SET_SECRET_SCRIPT,
    ];
    for (const shell of resolveWindowsPowerShellCandidates(env)) {
      const res = runCommand(shell, psArgs, psEnv, clean);
      if (res.timedOut) {
        return {
          ok: false,
          message: "timed out storing token in Windows Credential Manager",
        };
      }
      if (res.error !== undefined) {
        continue;
      }
      if (res.status === 0) {
        return {
          ok: true,
          source: `windows-credential-manager(target=${credTarget})`,
        };
      }
      break;
    }
    return {
      ok: false,
      message:
        "failed to store token in Windows Credential Manager (PowerShell Constrained Language Mode blocks Add-Type; export COMMAND_CODE_API_KEY instead)",
    };
  }

  return {
    ok: false,
    message: `no OS secret store backend supported on ${platform}; export COMMAND_CODE_TOKEN instead`,
  };
}

export function clearToken(options: ResolveTokenOptions = {}): ClearTokenResult {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const defaultAccount =
    options.username !== undefined
      ? options.username
      : detectUsername(env, platform) || "default";

  if (platform === "darwin") {
    const service =
      getEnvValue(env, "COMMAND_CODE_KEYCHAIN_SERVICE", platform) || DEFAULT_SERVICE;
    const hasExplicitAccount = hasEnvKey(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform);
    const account = hasExplicitAccount
      ? (getEnvValue(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) ?? "")
      : defaultAccount;

    if (!hasExplicitAccount && account.length === 0) {
      return {
        ok: false,
        message: "cannot determine keychain account; set COMMAND_CODE_KEYCHAIN_ACCOUNT",
      };
    }

    // Never call delete-generic-password without -a <account>, so unrelated items
    // under the same service name are never deleted.
    const res = runCommand(
      "security",
      ["delete-generic-password", "-s", service, "-a", account],
      env,
    );
    if (res.timedOut) {
      return { ok: false, message: "timed out invoking macOS 'security' command" };
    }
    if (res.error !== undefined) {
      return { ok: false, message: "failed to invoke macOS 'security' command" };
    }
    if (res.status === 0) {
      return {
        ok: true,
        message: `removed token from macOS Keychain (service=${service}, account=${account})`,
      };
    }
    if (res.status === 44) {
      return {
        ok: true,
        message: `no stored macOS Keychain entry found (service=${service}, account=${account})`,
      };
    }
    return {
      ok: false,
      message: `failed to remove token from macOS Keychain (service=${service}, account=${account}, status=${res.status ?? "null"})`,
    };
  }

  if (platform === "linux") {
    const service =
      getEnvValue(env, "COMMAND_CODE_SECRET_SERVICE", platform) || DEFAULT_SERVICE;
    const hasExplicitAccount = hasEnvKey(env, "COMMAND_CODE_SECRET_ACCOUNT", platform);
    const account = hasExplicitAccount
      ? (getEnvValue(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) ?? "")
      : defaultAccount;
    const passEntry =
      getEnvValue(env, "COMMAND_CODE_PASS_ENTRY", platform) || DEFAULT_PASS_ENTRY;
    const removed: string[] = [];
    const errors: string[] = [];
    let unchecked = "";

    if (hasExplicitAccount || account.length > 0) {
      const scopedAttrs = [
        "application",
        SECRET_APP_ATTR,
        "service",
        service,
        "account",
        account,
      ];
      const existing = runCommand("secret-tool", ["lookup", "--", ...scopedAttrs], env);
      if (existing.timedOut) {
        errors.push("timed out checking secret-tool entry");
      } else if (existing.error === undefined && existing.status === 0) {
        const res = runCommand("secret-tool", ["clear", "--", ...scopedAttrs], env);
        if (res.timedOut) {
          errors.push("timed out clearing secret-tool entry");
        } else if (res.error === undefined && res.status === 0) {
          removed.push(
            `secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${account})`,
          );
        } else {
          errors.push(
            `failed to clear secret-tool(application=${SECRET_APP_ATTR},service=${service},account=${account})`,
          );
        }
      } else {
        // Both "not found" and "keyring unreachable" exit 1; only the latter
        // prints "secret-tool: <reason>".
        const reason = /^secret-tool: (.+)$/m.exec(existing.stderr ?? "")?.[1];
        if (reason !== undefined) {
          unchecked = `could not check secret-tool: ${reason}`;
        }
      }
    }

    if (!isValidPassEntry(passEntry)) {
      return {
        ok: false,
        message: `invalid COMMAND_CODE_PASS_ENTRY '${passEntry}'`,
      };
    }

    const home =
      options.homeDir ||
      getEnvValue(env, "HOME", platform) ||
      os.homedir();
    const passStoreDir =
      getEnvValue(env, "PASSWORD_STORE_DIR", platform) ||
      (home ? path.join(home, ".password-store") : "");
    const resolvedStore = passStoreDir.length > 0 ? path.resolve(passStoreDir) : "";
    const passGpgPath =
      resolvedStore.length > 0 ? path.resolve(resolvedStore, `${passEntry}.gpg`) : "";
    const insideStore =
      resolvedStore.length > 0 &&
      passGpgPath.startsWith(resolvedStore + path.sep);
    // Check for the encrypted entry file directly to avoid triggering GPG pinentry during clear.
    if (insideStore && fs.existsSync(passGpgPath)) {
      const passRes = runCommand("pass", ["rm", "-f", "--", passEntry], env);
      if (passRes.timedOut) {
        errors.push(`timed out removing pass(${passEntry})`);
      } else if (passRes.error === undefined && passRes.status === 0) {
        removed.push(`pass(${passEntry})`);
      } else {
        errors.push(`failed to remove pass(${passEntry})`);
      }
    }

    if (errors.length > 0) {
      return { ok: false, message: errors.join("; ") };
    }
    if (removed.length > 0) {
      return {
        ok: true,
        message: `removed token from ${removed.join(", ")}${unchecked ? ` (${unchecked})` : ""}`,
      };
    }
    if (unchecked) {
      return { ok: false, message: unchecked };
    }
    return { ok: true, message: "no stored Linux secret entry found" };
  }

  if (platform === "win32") {
    const { psEnv, credTarget } = buildWindowsSecretEnv(env, platform);
    const psArgs = [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_REMOVE_SECRET_SCRIPT,
    ];
    for (const shell of resolveWindowsPowerShellCandidates(env)) {
      const res = runCommand(shell, psArgs, psEnv);
      if (res.timedOut) {
        return {
          ok: false,
          message: "timed out removing token from Windows Credential Manager",
        };
      }
      if (res.error !== undefined) {
        continue;
      }
      if (res.status === 0) {
        return {
          ok: true,
          message: `removed token from Windows Credential Manager (target=${credTarget})`,
        };
      }
      if (res.status === 3) {
        return {
          ok: true,
          message: `no stored Windows Credential Manager entry found (target=${credTarget})`,
        };
      }
      break;
    }
    return {
      ok: false,
      message:
        "failed to remove token from Windows Credential Manager (PowerShell Constrained Language Mode may block Add-Type)",
    };
  }

  return {
    ok: false,
    message: `no OS secret store backend supported on ${platform}`,
  };
}

export function formatMissingTokenError(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  username?: string,
  program: CliProgram = "ccmd",
): string {
  const userLabel = username ?? (detectUsername(env, platform) || "<user>");
  const explicitKeychainService = getEnvValue(env, "COMMAND_CODE_KEYCHAIN_SERVICE", platform);
  const explicitSecretService = getEnvValue(env, "COMMAND_CODE_SECRET_SERVICE", platform);
  const explicitPassEntry = getEnvValue(env, "COMMAND_CODE_PASS_ENTRY", platform);
  const keychainService = explicitKeychainService || DEFAULT_SERVICE;
  const keychainAccount =
    getEnvValue(env, "COMMAND_CODE_KEYCHAIN_ACCOUNT", platform) || userLabel;
  const secretService = explicitSecretService || DEFAULT_SERVICE;
  const secretAccount =
    getEnvValue(env, "COMMAND_CODE_SECRET_ACCOUNT", platform) || userLabel;
  const passEntry = explicitPassEntry || DEFAULT_PASS_ENTRY;
  const secretName =
    getEnvValue(env, "COMMAND_CODE_SECRET_NAME", platform) || LEGACY_SERVICE;

  const lines: string[] = [
    `${program}: no Command Code token found.`,
    "",
    `Checked sources (OS: ${platform}):`,
    `  - env: ${TOKEN_ENV_VARS.join(", ")}`,
  ];

  if (platform === "darwin") {
    const fallbackNote = explicitKeychainService ? "" : ` (fallback: ${LEGACY_SERVICE})`;
    lines.push(
      `  - macOS Keychain: service=${keychainService}${fallbackNote}, account=${keychainAccount}`,
    );
  } else if (platform === "linux") {
    const stFallbackNote = explicitSecretService ? "" : ` (fallback: ${LEGACY_SERVICE})`;
    const passFallbackNote = explicitPassEntry ? "" : ` (fallback: ${LEGACY_PASS_ENTRY})`;
    lines.push(
      `  - Linux secret-tool: application=${SECRET_APP_ATTR}, service=${secretService}${stFallbackNote}, account=${secretAccount}`,
    );
    lines.push(`  - Linux pass: ${passEntry}${passFallbackNote}`);
  } else if (platform === "win32") {
    lines.push(
      `  - Windows Credential Manager: target=${DEFAULT_SERVICE}:${secretName} (fallback: SecretManagement ${secretName})`,
    );
  } else {
    lines.push(`  - No OS keychain backend configured for ${platform}`);
  }

  const noCmdAuth = (getEnvValue(env, "COMMAND_CODE_NO_CMD_AUTH", platform) ?? "")
    .trim()
    .toLowerCase();
  if (noCmdAuth !== "1" && noCmdAuth !== "true" && noCmdAuth !== "yes") {
    const authFile =
      getEnvValue(env, "COMMAND_CODE_AUTH_FILE", platform) ||
      "~/.commandcode/auth.json";
    lines.push(
      `  - Command Code CLI auth file: ${authFile} (from \`cmd login\`)`,
    );
  }
  lines.push(
    "",
    `Run \`${program} auth set --open\` (opens ${COMMAND_CODE_STUDIO_URL}), run \`cmd login\`, or:`,
    '  export COMMAND_CODE_API_KEY="<your-token>"',
    "Note: OS secret store lookups time out after 10s (and short-circuit on timeout).",
  );
  if (platform === "win32") {
    lines.push(
      "Note: Credentials added manually via Windows Control Panel use UTF-16LE and may not decode properly; use `auth set` or COMMAND_CODE_API_KEY.",
    );
  }

  return lines.join("\n") + "\n";
}
