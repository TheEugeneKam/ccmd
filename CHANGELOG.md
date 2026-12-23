# Changelog

All notable changes to this project will be documented in this file.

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
