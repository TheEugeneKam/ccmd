# Changelog

All notable changes to this project will be documented in this file.

## [0.1.0] - 2026-12-22

Initial release.

### Added
- Claude Code launcher (`ccmd` / `ccmd claude`) with host-managed isolation, isolated `CLAUDE_SECURESTORAGE_CONFIG_DIR`, cleared competing auth/provider env vars, automatic tier pinning for non-Claude models, and interactive `/model` picker injection.
- OpenAI Codex CLI launcher (`cxmd` / `ccmd codex`) routing to `/v1/responses` via in-memory `-c` overrides and temporary `/model` catalog injection without modifying `~/.codex`.
- Secret management (`auth set [--open]`, `auth import`, `auth status`, `auth clear`) supporting env vars, macOS Keychain, Linux `secret-tool` and `pass`, Windows Credential Manager, and read-only `~/.commandcode/auth.json` fallback.
- `doctor`, `models`, `completions` (Bash, Zsh, Fish, PowerShell), `--zdr`, `--effort`, `--context-window`, `--pin-tiers`, and redacted `--dry-run`.
- Zero-dependency `dist/ccmd.mjs` and `dist/cxmd.mjs` bundles (Node >= 22), cross-platform standalone release binaries with SHA256 checksums and GitHub provenance attestations, and `install.sh` / `install.ps1` installers.
