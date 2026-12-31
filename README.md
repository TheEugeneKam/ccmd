# ccmd

A small, zero-dependency CLI wrapper that routes [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`ccmd` / `ccmd claude`) and [OpenAI Codex CLI](https://github.com/openai/codex) (`cxmd` / `ccmd codex`) through a [Command Code](https://commandcode.ai) subscription without touching your saved `~/.claude` or `~/.codex` logins.

Both can use every model Command Code offers: pick one in `/model`, or start with `ccmd --model zai-org/GLM-5.4`.

## Install

### Standalone binary (no Node or Bun required)

**macOS / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/TheEugeneKam/ccmd/main/scripts/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/TheEugeneKam/ccmd/main/scripts/install.ps1 | iex
```

Both installers install `ccmd` and `cxmd`, verify `SHA256SUMS.txt`, and add `~/.local/bin` (Windows: `%USERPROFILE%\.local\bin`) to `PATH`. Pass `--no-modify-path` / `-NoModifyPath` to skip `PATH` edits.

### npm / npx (Node >= 22)

```bash
npm install -g useccmd
# or run without installing:
npx useccmd --dry-run
```

### Bun

```bash
bun add -g useccmd
# or run without installing:
bunx useccmd --dry-run
```

### Updating

ccmd asks npm for the latest version once a day. When there is a newer one, your next launch says so and prints the command that updates it:

- **Standalone binary**: run the installer again.
- **npm**: `npm install -g useccmd@latest`
- **Bun**: `bun add -g useccmd@latest` (a plain `bun update -g` skips minor versions below 1.0)
- **pnpm**: `pnpm add -g useccmd@latest` (recent pnpm versions wait a day before they install a new release)

`npx useccmd` and `bunx useccmd` pick up new versions by themselves.

## Quick Start

```bash
# 1. Configure your Command Code API key (pick one)
ccmd auth set --open      # opens Command Code Studio and stores key in OS keyring
ccmd auth import          # copies key from ~/.commandcode/auth.json (after `cmd login`)
export COMMAND_CODE_API_KEY="your-key"

# 2. Verify setup
ccmd doctor
cxmd doctor

# 3. Launch
ccmd                                           # Claude Code
ccmd --model deepseek/deepseek-v4-flash --zdr  # Claude Code with specific model + ZDR
cxmd                                           # OpenAI Codex CLI
cxmd --model gpt-6-luna --effort high          # Codex CLI with model + reasoning effort
```

## Usage

All four launch forms share the same CLI:

- `ccmd` or `ccmd claude` — launch Claude Code
- `cxmd` or `ccmd codex` — launch OpenAI Codex CLI

Common commands:

```bash
ccmd models                    # models for Claude Code: prices, and which your plan includes
cxmd models                    # the same for Codex CLI
ccmd usage                     # your plan's limits, credits left, spending in the last 24 hours
ccmd doctor                    # check token, plan and Claude Code setup
cxmd doctor                    # check token, plan and Codex CLI setup
ccmd --dry-run                 # print resolved env & command (token redacted)
cxmd --dry-run                 # print resolved -c overrides & command (token redacted)
ccmd completions zsh           # bash | zsh | fish | powershell (zsh needs compinit)
ccmd -- auth status            # forward subcommands/flags to claude
cxmd -- doctor                 # forward subcommands/flags to codex
```

Place `ccmd` / `cxmd` flags (`--model`, `--effort`, `--context-window`, `--zdr`, `--pin-tiers`, `--dry-run`) **before** upstream CLI arguments. Use `--` to pass everything after it verbatim. Run `ccmd --help` or `cxmd --help` for the full flag list.

## Models and Plans

- **Every model in both CLIs.** Claude Code and Codex each speak one API format, and Command Code serves many models only in another. A relay inside the `ccmd` process translates, tool calls, images and reasoning included, so `/model` lists every model in both.
- **Your plan decides the default.** Without `--model`, a launch starts on the best model your plan includes, and aliases such as `opus` run the closest included one; ccmd says so when that differs from what you configured. Models your plan lacks stay in `/model`, at the end, marked with the plan they need.
- **Prices and credits.** `/model` and `ccmd models` show list prices per million input/output tokens. Plans count some models at more than that, so check `ccmd usage`. Claude Code sessions also show your limits and credits in the status line, unless you have one of your own. Command Code counts requests in batches, so new ones appear after a few minutes.
- **Busy models.** When Command Code reports a model as temporarily unavailable, Claude Code tries again by itself. Codex would end the turn, so there the relay keeps trying for about two minutes.
- **`/model` remembers your pick** for the next `ccmd` or `cxmd` session. When the session ends, ccmd puts the model in `~/.claude/settings.json` or `~/.codex/config.toml` back, so plain `claude` and `codex` keep theirs. Press `s` to switch for one session only. `ccmd --model default` forgets the pick.

## Auto Mode

Claude Code starts in auto mode: it runs actions without asking, once a safety check has passed them. From February 16, 2027 it expects the server to do that check. Command Code does not, so the relay does it:

- **What is checked.** Commands, web requests, MCP tools, subagents, and edits outside your project or to files such as Git hooks. Reading and ordinary edits in the project run without a check, as they always did.
- **Who checks.** A model that gets your messages, what the agent did so far and what it wants to do next. In sessions with a Claude model that is Haiku, otherwise the model you use. Set `CLAUDE_CODE_AUTO_MODE_MODEL` to choose another. A check takes a second or two and 1,000 to 8,000 tokens of your credits.
- **What it does.** A blocked action does not run, and Claude Code shows the reason. Neither does one the model gives no clear answer about. Your [`autoMode` rules](https://code.claude.com/docs/en/auto-mode-config) apply.

This is ccmd's own check, not Anthropic's, and it can be wrong in both directions. For sensitive work, switch to Manual mode with Shift+Tab. If Command Code starts to pass on the verdicts of Anthropic's servers, ccmd uses those for Claude models.

## How Isolation Works

- **Claude Code (`ccmd`)**: Points `ANTHROPIC_BASE_URL` at the relay, which listens on `127.0.0.1` for as long as the session runs and accepts only a one-time token, so the commands Claude Code runs never see your Command Code key. Isolates `CLAUDE_SECURESTORAGE_CONFIG_DIR` from your active Claude login, clears competing Anthropic/cloud/OAuth env vars, and turns off background sessions, which outlive ccmd and could continue on your Claude login.
- **Codex CLI (`cxmd`)**: Routes through the same kind of relay via in-memory `-c` overrides (`model_provider="ccmd"`, `wire_api="responses"`, ephemeral credentials store, first-party telemetry/features off), clears competing OpenAI/Codex/Azure env vars, and loads Command Code's models via a temporary `model_catalog_json` deleted on exit.

## Token Resolution Order

1. Environment variables: `COMMAND_CODE_TOKEN`, `COMMAND_CODE_API_KEY`, `COMMANDCODE_API_KEY`, `CMD_API_KEY`
2. OS secret store: macOS Keychain (`ccmd`), Linux `secret-tool` or `pass`, Windows Credential Manager
3. Read-only fallback: `~/.commandcode/auth.json` (created by `cmd login`; disable with `COMMAND_CODE_NO_CMD_AUTH=1`)

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `COMMAND_CODE_API_KEY` | _(unset)_ | API key (also `COMMAND_CODE_TOKEN`, `COMMANDCODE_API_KEY`, `CMD_API_KEY`) |
| `COMMAND_CODE_BASE_URL` | `https://api.commandcode.ai/provider` | Custom provider base URL (HTTPS required except localhost) |
| `COMMAND_CODE_CUSTOM_HEADERS` | _(unset)_ | Newline-separated extra headers (`Name: value`) |
| `COMMAND_CODE_MAX_CONTEXT_TOKENS` | _(unset)_ | Opt-in context window size (e.g. `128k`, `1m`), same as `--context-window`. Set it for non-Claude models whose window is not 200k; `ccmd models` lists the sizes. Claude Code ignores it for Claude models it knows unless `DISABLE_COMPACT` is set |
| `CMD_ZDR` | _(unset)_ | Set to `1` to send `x-cmd-zdr: 1` |
| `CCMD_NO_MODEL_PICKER` | _(unset)_ | Set to `1` to leave `/model` as Claude Code or Codex ships it |
| `CCMD_NO_STATUS_LINE` | _(unset)_ | Set to `1` to leave Claude Code's status line alone |
| `CCMD_NO_UPDATE_CHECK` | _(unset)_ | Set to `1` to stop the daily check for a new version. `NO_UPDATE_NOTIFIER` works too |
| `CLAUDE_CODE_AUTO_MODE_MODEL` | _(unset)_ | Model that checks actions in [auto mode](#auto-mode) |
| `CLAUDE_CODE_AUTO_MODE_SERVER` | `1` | Set to `0` for Claude Code's built-in auto mode check, which ends on February 16, 2027 and uses far more tokens |
| `CCMD_NO_RELAY` | _(unset)_ | Set to `1` to connect Claude Code and Codex to Command Code directly. Claude Code can then only use models with a `/messages` endpoint, sends every MCP tool definition with each session, and has no auto mode check after February 16, 2027; Codex can only use models with a `/responses` endpoint |
| `CCMD_ALLOW_INSECURE_HTTP` | _(unset)_ | Set to `1` to allow non-localhost `http://` base URLs |
| `CCMD_ALLOW_DOTENV` | _(unset)_ | Set to `1` in shell to allow Bun script mode in directories with `.env*` files |

Keyring service/account overrides (`COMMAND_CODE_KEYCHAIN_*`, `COMMAND_CODE_SECRET_*`, `COMMAND_CODE_PASS_ENTRY`, `COMMAND_CODE_AUTH_FILE`) are listed in `ccmd --help`.

## Notes

- **Compatibility**: Tested with Claude Code `2.1.358` (`>= 2.1.0`) and Codex CLI `0.179.0`. Run `ccmd doctor` or `cxmd doctor` after major upstream CLI updates.
- **HTTP proxies**: With `HTTPS_PROXY` or a similar variable set, ccmd skips the relay, and Claude Code and Codex connect through your proxy themselves, as with `CCMD_NO_RELAY=1`.
- **Web search**: Claude Code's WebSearch tool runs on Anthropic's servers, so it needs a Claude model. Codex's runs at OpenAI, so Claude and other translated models go without it.
- **Windows**: ccmd adds no status line there.
- **Child process env**: ccmd never prints the token or saves it in a plain-text file. Claude Code and Codex get a one-time relay token instead. Without the relay they get your real one, and Claude Code passes on a key you exported yourself. For Codex, ccmd blanks its own variables (`CCMD_CODEX_API_KEY`, `CCMD_CODEX_SECRET_HEADER_*`) in the shell commands Codex runs, but Codex hooks and `notify` programs still receive them, the values of custom headers included. Codex does not filter your other `*KEY*`/`*SECRET*`/`*TOKEN*` variables unless you set `shell_environment_policy.ignore_default_excludes = false`, and a key exported in your shell startup files stays visible to those commands. Use only in trusted workspaces.
- **Release binaries**: Built with GitHub Actions attestations (`gh attestation verify ccmd-<os>-<arch> --repo TheEugeneKam/ccmd`). Windows `.exe` builds are currently unsigned. On Alpine/musl Linux, install `libstdc++` and `libgcc` if needed.

## Development

```bash
bun install --frozen-lockfile
bun run test:all       # typecheck, rebuild dist/, run tests
bun run build:binary   # compile local standalone binary
npm pack --dry-run     # inspect npm tarball contents
```

## License

[MIT](LICENSE)
