# ccmd

A small, zero-dependency CLI wrapper that routes [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`ccmd` / `ccmd claude`) and [OpenAI Codex CLI](https://github.com/openai/codex) (`cxmd` / `ccmd codex`) through a [Command Code](https://commandcode.ai) subscription without touching your saved `~/.claude` or `~/.codex` logins.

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
cxmd --model gpt-5.3-codex --effort high       # Codex CLI with model + reasoning effort
```

## Usage

All four launch forms share the same CLI:

- `ccmd` or `ccmd claude` — launch Claude Code
- `cxmd` or `ccmd codex` — launch OpenAI Codex CLI

Common commands:

```bash
ccmd models                    # list /messages models (Claude Code)
cxmd models                    # list /responses models (Codex CLI)
ccmd doctor                    # check Claude Code setup & connectivity
cxmd doctor                    # check Codex CLI setup & connectivity
ccmd --dry-run                 # print resolved env & command (token redacted)
cxmd --dry-run                 # print resolved -c overrides & command (token redacted)
ccmd completions zsh           # bash | zsh | fish | powershell (zsh needs compinit)
ccmd -- auth status            # forward subcommands/flags to claude
cxmd -- doctor                 # forward subcommands/flags to codex
```

Place `ccmd` / `cxmd` flags (`--model`, `--effort`, `--context-window`, `--zdr`, `--pin-tiers`, `--dry-run`) **before** upstream CLI arguments. Use `--` to pass everything after it verbatim. Run `ccmd --help` or `cxmd --help` for the full flag list.

## How Isolation Works

- **Claude Code (`ccmd`)**: Sets `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`, isolates `CLAUDE_SECURESTORAGE_CONFIG_DIR` from your active Claude login, clears competing Anthropic/cloud/OAuth env vars, and populates `/model` on interactive TTY sessions with Command Code's `/messages` models (disable with `CCMD_NO_MODEL_PICKER=1`). Inside `/model`, press `s` to switch for the current session without writing to `~/.claude/settings.json`.
- **Codex CLI (`cxmd`)**: Routes via in-memory `-c` overrides (`model_provider="ccmd"`, `wire_api="responses"`, ephemeral credentials store, first-party telemetry/features off), clears competing OpenAI/Codex/Azure env vars, and loads Command Code's `/responses` models via a temporary `model_catalog_json` deleted on exit. Enter in `/model` makes Codex save the choice to `~/.codex/config.toml`, where plain `codex` uses it too; press `s` on the reasoning-level screen to switch for this session only.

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
| `CCMD_NO_MODEL_PICKER` | _(unset)_ | Set to `1` to disable interactive `/model` catalog injection |
| `CCMD_ALLOW_INSECURE_HTTP` | _(unset)_ | Set to `1` to allow non-localhost `http://` base URLs |
| `CCMD_ALLOW_DOTENV` | _(unset)_ | Set to `1` in shell to allow Bun script mode in directories with `.env*` files |

Keyring service/account overrides (`COMMAND_CODE_KEYCHAIN_*`, `COMMAND_CODE_SECRET_*`, `COMMAND_CODE_PASS_ENTRY`, `COMMAND_CODE_AUTH_FILE`) are listed in `ccmd --help`.

## Notes

- **Compatibility**: Tested with Claude Code `2.1.355` (`>= 2.1.0`) and Codex CLI `0.179.0`. Run `ccmd doctor` or `cxmd doctor` after major upstream CLI updates.
- **Child process env**: ccmd never prints the token or saves it in a plain-text file. Claude Code subprocesses inherit `ANTHROPIC_AUTH_TOKEN`. For Codex, ccmd blanks its own variables (`CCMD_CODEX_API_KEY`, `CCMD_CODEX_SECRET_HEADER_*`) in the shell commands Codex runs, but Codex hooks and `notify` programs still receive them. Codex does not filter your other `*KEY*`/`*SECRET*`/`*TOKEN*` variables unless you set `shell_environment_policy.ignore_default_excludes = false`, and a key exported in your shell startup files stays visible to those commands. Use only in trusted workspaces.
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
