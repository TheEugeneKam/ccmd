export function formatUsage(version: string): string {
  return `ccmd ${version} - Route Claude Code and Codex CLI through a Command Code subscription

Usage:
  ccmd [claude] [ccmd-options] [--] [claude-args...]
  cxmd [codex-launcher-options] [--] [codex-args...]
  ccmd codex [codex-launcher-options] [--] [codex-args...]
  ccmd auth <set|import|status|clear|help>
  ccmd models [--claude|--codex|--all] [--json]
  ccmd doctor [--claude|--codex] [--offline] [--json]
  ccmd completions <bash|zsh|fish|powershell|pwsh>

Launch Claude Code (\`ccmd\` / \`ccmd claude\`) or OpenAI Codex CLI (\`cxmd\` /
\`ccmd codex\`) routed through a Command Code subscription. ccmd itself does not
edit ~/.claude or ~/.codex.

Note: ccmd stops parsing its own flags at the first upstream argument, so
place ccmd options before Claude/Codex arguments. A leading \`--\` is stripped;
mid-command \`--\` (e.g., \`ccmd mcp add foo -- npx server\`) passes through.

Subcommands:
  claude           Explicit alias for launching Claude Code (same as bare ccmd).
  codex            Launch OpenAI Codex CLI via /v1/responses (-c overrides only).
                   Direct shorthand: \`cxmd\`. Run \`cxmd --help\` for options.
  auth set [--open]
                   Store your Command Code token in the OS secret store
                   (--open opens https://commandcode.ai/studio in your browser).
  auth import      Copy apiKey from ~/.commandcode/auth.json into OS store.
  auth status      Show whether a token is configured (never prints the token).
  auth clear       Remove ccmd's stored token from the OS secret store.
  models           List /messages (default), /responses (--codex), or --all models.
  doctor           Diagnose token, CLI binary, env/config, and provider.
  completions      Print shell completions for both ccmd and cxmd.
                   Use \`ccmd -- auth ...\` or \`ccmd -- doctor\` for Claude Code.

Claude Code Options:
  --model <id>     Set ANTHROPIC_MODEL for this run. Non-Claude model IDs
                   automatically pin all model tiers and subagents to <id>.
                   \`default\` means Claude Code's own default model.
  --model=<id>     Same as --model <id>.
  --haiku <id>     Override ANTHROPIC_DEFAULT_HAIKU_MODEL for this run.
  --haiku=<id>     Same as --haiku <id>.
  --subagent <id>  Override CLAUDE_CODE_SUBAGENT_MODEL for this run.
  --subagent=<id>  Same as --subagent <id>.
  --pin-tiers      Pin Fable, Opus, Sonnet, Haiku, small-fast, subagent,
                   auto-mode, and background-classifier slots to --model.
  --context-window <size>
                   Explicitly set CLAUDE_CODE_MAX_CONTEXT_TOKENS (e.g., 200k,
                   1m, 1000000). Opt-in; also via COMMAND_CODE_MAX_CONTEXT_TOKENS.
                   Use it for non-Claude models whose window is not 200k.
                   Claude Code ignores it for the Claude models it knows
                   unless DISABLE_COMPACT is set.
  --context-window=<size>
                   Same as --context-window <size>.
  --effort <level> Set CLAUDE_CODE_EFFORT_LEVEL (low, medium, high, xhigh, max).
  --effort=<level> Same as --effort <level>.
  --reasoning-effort <level>
                   Alias for --effort (also accepts --reasoning-effort=<level>).
  --zdr            Request Zero Data Retention (adds x-cmd-zdr: 1 header).
  --dry-run        Print resolved non-secret environment variables and the exact
                   \`exec claude ...\` command (token & custom headers redacted).
  -V, --version    Show version number and exit.
  -h, --help       Show this help message and exit.
  --               Stop parsing ccmd options and forward remaining arguments
                   verbatim to \`claude\` (e.g., \`ccmd -- --help\`).

Environment & Host Isolation (Claude Code):
  ANTHROPIC_BASE_URL      Set from COMMAND_CODE_BASE_URL (default:
                          https://api.commandcode.ai/provider).
  ANTHROPIC_AUTH_TOKEN    Set from the resolved Command Code token (Bearer auth).
                          Note: child processes spawned by Claude Code inherit
                          this environment variable.
  ANTHROPIC_MODEL         Set when --model is supplied (otherwise inherited).
  ANTHROPIC_CUSTOM_HEADERS
                          Cleared from caller env by default; populated only
                          from COMMAND_CODE_CUSTOM_HEADERS and/or \`x-cmd-zdr: 1\`
                          when --zdr or CMD_ZDR=1 is set.
  CLAUDE_CODE_MAX_CONTEXT_TOKENS
                          Set only when --context-window or
                          COMMAND_CODE_MAX_CONTEXT_TOKENS is specified, or to
                          200000 in interactive sessions with xhigh effort
                          (unless DISABLE_COMPACT is set).
  CLAUDE_CODE_AUTO_COMPACT_WINDOW
                          Set to min(maxContextTokens, 1000000) when >= 100k
                          and unset in the caller environment.
  CLAUDE_CODE_EFFORT_LEVEL
                          Set when --effort / --reasoning-effort is supplied.
  Host-managed isolation  Sets CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1,
                          _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL="",
                          CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP=1,
                          CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1,
                          CLAUDE_CODE_TOTAL_TOKENS_REMINDER=off, and
                          CLAUDE_SECURESTORAGE_CONFIG_DIR (isolating active
                          Claude logins unless set by caller); disables
                          claude.ai MCP servers & feedback/error reporting,
                          sets CLAUDE_CODE_AUTO_MODE_SERVER=0 (if unset), and
                          unsets 39 competing env vars.
  Interactive /model      In TTY sessions (unless --settings, -p, --bare, or
                          CCMD_NO_MODEL_PICKER=1 is set), fetches Command Code's
                          /messages models, sets ANTHROPIC_DEFAULT_MODEL (when
                          unset) so Row 1 does not show first-party pricing,
                          and injects inline --settings modelPicker so
                          non-Claude models appear in /model. Press \`s\` in
                          /model to switch for this session only without writing
                          to ~/.claude/settings.json.

Secret Resolution Order:
  1. COMMAND_CODE_TOKEN, COMMAND_CODE_API_KEY, COMMANDCODE_API_KEY, or
     CMD_API_KEY env var.
  2. macOS Keychain (\`security find-generic-password\`):
       COMMAND_CODE_KEYCHAIN_SERVICE (writes/clears: ccmd; reads also fall back
       to legacy command-code)
       COMMAND_CODE_KEYCHAIN_ACCOUNT (default: current user)
  3. Linux Secret Service (\`secret-tool lookup\`):
       COMMAND_CODE_SECRET_SERVICE (writes/clears: ccmd; reads also fall back
       to legacy command-code)
       COMMAND_CODE_SECRET_ACCOUNT (default: current user)
       Writes/clears scoped with application=ccmd.
  4. Linux \`pass\` (\`pass show\`):
       COMMAND_CODE_PASS_ENTRY (writes/clears: ccmd/token; reads also fall back
       to legacy command-code/token)
  5. Windows Credential Manager (native P/Invoke, target ccmd:<name>):
       COMMAND_CODE_SECRET_NAME (default: command-code)
       COMMAND_CODE_SECRET_VAULT (optional PowerShell SecretManagement vault)
       Reads also fall back to PowerShell SecretManagement (Get-Secret).
  6. Read-only fallback to ~/.commandcode/auth.json (top-level \`apiKey\` from
     \`cmd login\`). Override path with COMMAND_CODE_AUTH_FILE or disable with
     COMMAND_CODE_NO_CMD_AUTH=1.

Quick Start:
  ccmd auth set
  ccmd doctor
  ccmd models
  ccmd --model deepseek/deepseek-v4-flash
  ccmd claude --model claude-sonnet-5-6
  cxmd --model gpt-5.3-codex --effort high
  ccmd codex --model gpt-5.3-codex --effort high
`;
}
