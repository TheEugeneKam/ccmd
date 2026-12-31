# Changelog

All notable changes to this project will be documented in this file.

## [0.2.1] - 2026-12-31

### Added
- Auto mode keeps working after February 16, 2027, when Claude Code stops checking actions itself and expects the server to do it. Command Code does not, so the relay now asks a model whether each action is safe and wanted: Haiku in sessions with a Claude model, otherwise the model you use, or `CLAUDE_CODE_AUTO_MODE_MODEL`. An action without a clear answer does not run. Claude Code no longer warns that the session isn't using server-side checks, and a check sends 5 to 30 kB instead of about 145 kB.
- `ccmd` and `cxmd` tell you when a new version is out, with the command that updates the way you installed it. They ask npm once a day while a session runs, so launches do not wait for it. Turn it off with `CCMD_NO_UPDATE_CHECK=1` or `NO_UPDATE_NOTIFIER`.

## [0.2.0] - 2026-12-30

### Added
- Claude Code and Codex can use every Command Code model, not only the 18 and 83 that speak their own format. A relay in the `ccmd` process, on `127.0.0.1`, translates for the rest. `/model` lists them all. Turn the relay off with `CCMD_NO_RELAY=1`.
- Models that Command Code lists for Codex but refuses there, such as GLM-5.3 FlashX, are translated too.
- Codex waits for a busy model for about two minutes instead of ending the turn.
- `ccmd usage` and `cxmd usage` show your plan's limits, the credits left and your spending over the last 24 hours. Claude Code's status line shows the limits and credits too (macOS and Linux), unless you have your own. Turn it off with `CCMD_NO_STATUS_LINE=1`.
- `ccmd models`, `cxmd models` and both `/model` menus show each model's list price.
- ccmd looks up your plan. Launches start on the best model it includes, aliases such as `opus` run the closest included one, and `/model` and `ccmd models` mark the models that need a bigger plan.
- `/model` remembers your pick for the next `ccmd` or `cxmd` session.
- `doctor` checks that Command Code accepts your token, and shows what your plan includes.

### Security
- Claude Code and Codex no longer receive your Command Code key, only a one-time token that the relay accepts.

### Fixed
- On plans without Opus or GPT-6.3 Astra, plain `ccmd` and `cxmd` failed on the first message with `403 MODEL_NOT_IN_PLAN`.
- Claude Code sessions no longer start with three rejected requests followed by one that carries every MCP tool definition. Command Code does not accept the messages Claude Code's tool search relies on; the relay adapts them. With large MCP servers this cut the first request from about 940 kB to 75 kB.
- Picking a model in `/model` no longer changes the model that plain `claude` and `codex` start on.
- Non-Claude models with a 1M window are no longer treated as having 200k.
- `cxmd exec` passes model metadata to Codex, which otherwise warned that it was missing and used fallback values.
- Codex no longer warns that `-c model` is deprecated.

### Changed
- Background sessions (`←`, `/background`) are off in `ccmd` sessions: they outlive ccmd and could continue on your Claude login.

## [0.1.2] - 2026-12-25

### Security
- Codex no longer exposes the Command Code token or secret custom headers to the shell commands it runs, or writes them to its shell snapshot file. The README wrongly said Codex hid them by default.
- `doctor`, `auth status` and `--dry-run` redact base-URL passwords that contain an unescaped `/`, `#` or `?`.

### Fixed
- `install.ps1` gives the staged binary an `.exe` name; without one, PowerShell could not run its version check and the install stopped.
- `--context-window` and `--effort xhigh` work for non-Claude models in interactive Claude Code sessions instead of falling back to 200k and `high`.
- `models` and `doctor` time out after 15s when a provider stalls partway through a response, instead of hanging under Node. Launch-time model lookups have the same protection.
- `doctor` reports a `claude` or `codex` binary that cannot run, explains fetch errors, reads `settings.json` files that start with a byte-order mark, and checks the same `.claude` settings files that Claude Code loads, including from git worktrees.
- `install.sh` no longer creates a `~/.bash_profile` that hides an existing `~/.profile` or `~/.bash_login`, writes to a file macOS login shells read, and only treats `PATH` as configured when a `PATH` line lists the directory.
- `--version latest` works in both installers.
- `--model default` uses Claude Code's default model instead of sending the literal name.
- `ccmd daemon`, `remote-control`, `self-hosted-runner` and related subcommands are forwarded instead of starting a chat.
- `auth set` rejects unsupported characters typed at the hidden prompt instead of dropping them, and Ctrl-U clears the line.
- Linux: `auth clear` reports an unreachable keyring, `auth set` warns when an older `secret-tool` entry may take precedence over `pass`, and `auth set --open` no longer claims the browser failed to open.
- `--dry-run` lists every variable `cxmd` clears and an inherited `ANTHROPIC_DEFAULT_MODEL`.
- `ccmd` sends custom headers that have an empty value. A `COMMAND_CODE_CUSTOM_HEADERS` line without a colon is an error, so a mistyped ZDR header cannot be dropped unnoticed.
- `cxmd doctor` finds inline `model_providers.ccmd` tables.
- Zsh completions print a hint when `compinit` has not run, and `models | head` no longer prints a stack trace.

### Changed
- Help text and README say that Codex's `/model` saves to `~/.codex/config.toml` when you press Enter.
- The npm publish job skips versions that are already published, and CI runs both installers for real.

## [0.1.1] - 2026-12-23

### Changed
- The npm package is named `useccmd` (`npm install -g useccmd`), with a matching `useccmd` command so `npx useccmd` works. `ccmd` and `cxmd` are unchanged.

### Fixed
- `COMMAND_CODE_BASE_URL` ending in `/v1` no longer makes Claude Code request `/v1/v1/messages`.
- `--model`, `--haiku`, `--subagent`, and `--review-model` report a missing value instead of consuming the next flag (e.g. `--model --zdr` silently dropped `--zdr`). Use `--model=<id>` for values starting with `-`.
- `best` and `[1m]` aliases such as `opus[1m]` are treated as Claude models, so tiers are no longer pinned to an unresolvable literal alias.
- `/model` picker injection respects `--settings` / `-p` after optional-value flags (`--resume`, `--worktree`, `--from-pr`) and is no longer skipped when a flag value matches a subcommand name (e.g. `-n auth`).
- Zsh completions offer flags after `claude`, `codex`, `models`, and `doctor`.
- `doctor` states that the token is only checked for presence, not validated.
- Context sizes just under 1M display as `1M` instead of `1000k`.

## [0.1.0] - 2026-12-22

Initial release.

### Added
- Claude Code launcher (`ccmd` / `ccmd claude`) with host-managed isolation, isolated `CLAUDE_SECURESTORAGE_CONFIG_DIR`, cleared competing auth/provider env vars, automatic tier pinning for non-Claude models, and interactive `/model` picker injection.
- OpenAI Codex CLI launcher (`cxmd` / `ccmd codex`) routing to `/v1/responses` via in-memory `-c` overrides and temporary `/model` catalog injection without modifying `~/.codex`.
- Secret management (`auth set [--open]`, `auth import`, `auth status`, `auth clear`) supporting env vars, macOS Keychain, Linux `secret-tool` and `pass`, Windows Credential Manager, and read-only `~/.commandcode/auth.json` fallback.
- `doctor`, `models`, `completions` (Bash, Zsh, Fish, PowerShell), `--zdr`, `--effort`, `--context-window`, `--pin-tiers`, and redacted `--dry-run`.
- Zero-dependency `dist/ccmd.mjs` and `dist/cxmd.mjs` bundles (Node >= 22), cross-platform standalone release binaries with SHA256 checksums and GitHub provenance attestations, and `install.sh` / `install.ps1` installers.
