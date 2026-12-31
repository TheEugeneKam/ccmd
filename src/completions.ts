import process from "node:process";
import type { CliProgram } from "./args";

export type CompletionShell = "bash" | "zsh" | "fish" | "powershell";

export function formatCompletionsUsage(program: CliProgram = "ccmd"): string {
  return `Usage: ${program} completions <bash|zsh|fish|powershell|pwsh>

Print a shell completion script for both \`ccmd\` and \`cxmd\` to stdout.

Examples:
  # Bash:
  eval "$(${program} completions bash)"

  # Zsh (skip the first line if your ~/.zshrc already runs compinit):
  autoload -Uz compinit && compinit
  eval "$(${program} completions zsh)"

  # Fish:
  ${program} completions fish | source

  # PowerShell:
  ${program} completions powershell | Out-String | Invoke-Expression
`;
}

export function generateCompletions(shell: CompletionShell): string {
  switch (shell) {
    case "bash":
      return `# bash completion for ccmd and cxmd
_ccmd_completions() {
  local cur prev sub
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  sub="\${COMP_WORDS[1]:-}"

  case "$prev" in
    --effort|--reasoning-effort)
      if [[ "$sub" == "codex" ]]; then
        COMPREPLY=( $(compgen -W "none minimal low medium high xhigh max ultra persistent" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "low medium high xhigh max" -- "$cur") )
      fi
      return 0
      ;;
    --context-window)
      COMPREPLY=( $(compgen -W "200k 500k 1m" -- "$cur") )
      return 0
      ;;
    --model|--haiku|--subagent|--review-model)
      return 0
      ;;
  esac

  if [[ "$COMP_CWORD" -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "claude codex auth models usage doctor completions --model --haiku --subagent --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
    return 0
  fi

  case "$sub" in
    auth)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "set import status clear help --help -h" -- "$cur") )
      elif [[ "\${COMP_WORDS[2]:-}" == "set" ]]; then
        COMPREPLY=( $(compgen -W "--open --help -h" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--help -h" -- "$cur") )
      fi
      ;;
    models)
      COMPREPLY=( $(compgen -W "--claude --codex --all --json --help -h" -- "$cur") )
      ;;
    usage)
      COMPREPLY=( $(compgen -W "--json --help -h" -- "$cur") )
      ;;
    doctor)
      COMPREPLY=( $(compgen -W "--claude --codex --offline --json --help -h" -- "$cur") )
      ;;
    completions)
      COMPREPLY=( $(compgen -W "bash zsh fish powershell pwsh --help -h" -- "$cur") )
      ;;
    codex)
      COMPREPLY=( $(compgen -W "--model --subagent --review-model --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
      ;;
    *)
      COMPREPLY=( $(compgen -W "--model --haiku --subagent --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
      ;;
  esac
}
complete -F _ccmd_completions ccmd

_cxmd_completions() {
  local cur prev sub
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  sub="\${COMP_WORDS[1]:-}"

  case "$prev" in
    --effort|--reasoning-effort)
      COMPREPLY=( $(compgen -W "none minimal low medium high xhigh max ultra persistent" -- "$cur") )
      return 0
      ;;
    --context-window)
      COMPREPLY=( $(compgen -W "200k 500k 1m" -- "$cur") )
      return 0
      ;;
    --model|--subagent|--review-model)
      return 0
      ;;
  esac

  if [[ "$COMP_CWORD" -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "auth models usage doctor completions --model --subagent --review-model --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
    return 0
  fi

  case "$sub" in
    auth)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "set import status clear help --help -h" -- "$cur") )
      elif [[ "\${COMP_WORDS[2]:-}" == "set" ]]; then
        COMPREPLY=( $(compgen -W "--open --help -h" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--help -h" -- "$cur") )
      fi
      ;;
    models)
      COMPREPLY=( $(compgen -W "--codex --claude --all --json --help -h" -- "$cur") )
      ;;
    usage)
      COMPREPLY=( $(compgen -W "--json --help -h" -- "$cur") )
      ;;
    doctor)
      COMPREPLY=( $(compgen -W "--codex --claude --offline --json --help -h" -- "$cur") )
      ;;
    completions)
      COMPREPLY=( $(compgen -W "bash zsh fish powershell pwsh --help -h" -- "$cur") )
      ;;
    *)
      COMPREPLY=( $(compgen -W "--model --subagent --review-model --pin-tiers --context-window --effort --reasoning-effort --zdr --dry-run --version -V --help -h --" -- "$cur") )
      ;;
  esac
}
complete -F _cxmd_completions cxmd
`;

    case "zsh":
      return `#compdef ccmd cxmd
_ccmd() {
  local -a subcmds opts codex_opts
  subcmds=(
    'claude:Launch Claude Code through Command Code'
    'codex:Launch OpenAI Codex CLI through Command Code (alias: cxmd)'
    'auth:Manage Command Code token in the OS secret store'
    'models:List available models'
    'usage:Show plan limits, credits left and recent spending'
    'doctor:Diagnose token, CLI binary, env/config, and connectivity'
    'completions:Print shell completion script'
  )
  opts=(
    '--model[Set ANTHROPIC_MODEL (auto-pins non-Claude IDs)]:model id:'
    '--haiku[Override ANTHROPIC_DEFAULT_HAIKU_MODEL]:model id:'
    '--subagent[Override CLAUDE_CODE_SUBAGENT_MODEL]:model id:'
    '--pin-tiers[Pin all model tiers and subagents to --model]'
    '--context-window[Set CLAUDE_CODE_MAX_CONTEXT_TOKENS]:size:(200k 500k 1m)'
    '--effort[Set CLAUDE_CODE_EFFORT_LEVEL]:level:(low medium high xhigh max)'
    '--reasoning-effort[Alias for --effort]:level:(low medium high xhigh max)'
    '--zdr[Request Zero Data Retention (x-cmd-zdr: 1)]'
    '--dry-run[Print resolved env and command with token redacted]'
    '(-V --version)'{-V,--version}'[Show version and exit]'
    '(-h --help)'{-h,--help}'[Show help and exit]'
  )
  codex_opts=(
    '--model[Set Codex model]:model id:'
    '--subagent[Set agents.default_subagent_model]:model id:'
    '--review-model[Set review_model]:model id:'
    '--pin-tiers[Pin review_model and default_subagent_model to --model]'
    '--context-window[Set model_context_window]:size:(200k 500k 1m)'
    '--effort[Set model_reasoning_effort]:level:(none minimal low medium high xhigh max ultra persistent)'
    '--reasoning-effort[Alias for --effort]:level:(none minimal low medium high xhigh max ultra persistent)'
    '--zdr[Request Zero Data Retention (x-cmd-zdr: 1)]'
    '--dry-run[Print redacted env and command]'
    '(-V --version)'{-V,--version}'[Show version and exit]'
    '(-h --help)'{-h,--help}'[Show help and exit]'
  )

  if (( CURRENT == 2 )); then
    _describe 'command' subcmds
    _arguments -s : $opts
    return
  fi

  case "$words[2]" in
    auth)
      if (( CURRENT == 3 )); then
        _values 'auth command' set import status clear help --help -h
      elif [[ "$words[3]" == "set" ]]; then
        _values 'auth set option' --open --help -h
      else
        _values 'auth option' --help -h
      fi
      ;;
    models)
      shift words; (( CURRENT-- ))
      _arguments '--claude[Show models for Claude Code]' '--codex[Show models for Codex]' '--all[Show all models]' '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    usage)
      shift words; (( CURRENT-- ))
      _arguments '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    doctor)
      shift words; (( CURRENT-- ))
      _arguments '--claude[Check Claude Code]' '--codex[Check Codex CLI]' '--offline[Skip provider check]' '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    completions)
      _values 'shell' bash zsh fish powershell pwsh --help -h
      ;;
    codex)
      shift words; (( CURRENT-- ))
      _arguments -s : $codex_opts
      ;;
    claude)
      shift words; (( CURRENT-- ))
      _arguments -s : $opts
      ;;
    *)
      _arguments -s : $opts
      ;;
  esac
}

_cxmd() {
  local -a subcmds codex_opts
  subcmds=(
    'auth:Manage Command Code token in the OS secret store'
    'models:List available models'
    'usage:Show plan limits, credits left and recent spending'
    'doctor:Diagnose Codex CLI setup and connectivity (default)'
    'completions:Print shell completion script'
  )
  codex_opts=(
    '--model[Set Codex model]:model id:'
    '--subagent[Set agents.default_subagent_model]:model id:'
    '--review-model[Set review_model]:model id:'
    '--pin-tiers[Pin review_model and default_subagent_model to --model]'
    '--context-window[Set model_context_window]:size:(200k 500k 1m)'
    '--effort[Set model_reasoning_effort]:level:(none minimal low medium high xhigh max ultra persistent)'
    '--reasoning-effort[Alias for --effort]:level:(none minimal low medium high xhigh max ultra persistent)'
    '--zdr[Request Zero Data Retention (x-cmd-zdr: 1)]'
    '--dry-run[Print redacted env and command]'
    '(-V --version)'{-V,--version}'[Show version and exit]'
    '(-h --help)'{-h,--help}'[Show help and exit]'
  )

  if (( CURRENT == 2 )); then
    _describe 'command' subcmds
    _arguments -s : $codex_opts
    return
  fi

  case "$words[2]" in
    auth)
      if (( CURRENT == 3 )); then
        _values 'auth command' set import status clear help --help -h
      elif [[ "$words[3]" == "set" ]]; then
        _values 'auth set option' --open --help -h
      else
        _values 'auth option' --help -h
      fi
      ;;
    models)
      shift words; (( CURRENT-- ))
      _arguments '--codex[Show models for Codex]' '--claude[Show models for Claude Code]' '--all[Show all models]' '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    usage)
      shift words; (( CURRENT-- ))
      _arguments '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    doctor)
      shift words; (( CURRENT-- ))
      _arguments '--codex[Check Codex CLI]' '--claude[Check Claude Code]' '--offline[Skip provider check]' '--json[Output JSON]' '(-h --help)'{-h,--help}'[Show help]'
      ;;
    completions)
      _values 'shell' bash zsh fish powershell pwsh --help -h
      ;;
    *)
      _arguments -s : $codex_opts
      ;;
  esac
}
(( $+functions[compdef] )) && compdef _ccmd ccmd
(( $+functions[compdef] )) && compdef _cxmd cxmd
(( $+functions[compdef] )) || print -u2 "ccmd: zsh completions need compinit; run 'autoload -Uz compinit && compinit' first"
`;

    case "fish":
      return `# fish completion for ccmd and cxmd
set -l subcmds claude codex auth models usage doctor completions
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a claude -d "Launch Claude Code"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a codex -d "Launch Codex CLI (alias: cxmd)"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a auth -d "Manage Command Code token"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a models -d "List available models"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a usage -d "Show plan limits, credits left and recent spending"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a doctor -d "Diagnose setup and connectivity"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $subcmds" -a completions -d "Print shell completions"

set -l non_claude_subcmds codex auth models usage doctor completions
complete -c ccmd -f -n "__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from set import status clear help" -a "set import status clear help"
complete -c ccmd -f -n "__fish_seen_subcommand_from auth; and __fish_seen_subcommand_from set" -l open -d "Open Command Code Studio"
complete -c ccmd -f -n "__fish_seen_subcommand_from models" -l claude -d "Show models for Claude Code"
complete -c ccmd -f -n "__fish_seen_subcommand_from models" -l codex -d "Show models for Codex"
complete -c ccmd -f -n "__fish_seen_subcommand_from models" -l all -d "Show all models"
complete -c ccmd -f -n "__fish_seen_subcommand_from models usage" -l json -d "Output JSON"
complete -c ccmd -f -n "__fish_seen_subcommand_from doctor" -l claude -d "Check Claude Code"
complete -c ccmd -f -n "__fish_seen_subcommand_from doctor" -l codex -d "Check Codex CLI"
complete -c ccmd -f -n "__fish_seen_subcommand_from doctor" -l offline -d "Skip provider check"
complete -c ccmd -f -n "__fish_seen_subcommand_from doctor" -l json -d "Output JSON"
complete -c ccmd -f -n "__fish_seen_subcommand_from completions" -a "bash zsh fish powershell pwsh"

complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l model -r -d "Set Codex model"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l subagent -r -d "Set default subagent model"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l review-model -r -d "Set review_model"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l pin-tiers -d "Pin review and subagent models"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l context-window -r -a "200k 500k 1m" -d "Set model_context_window"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l effort -r -a "none minimal low medium high xhigh max ultra persistent" -d "Set model_reasoning_effort"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l reasoning-effort -r -a "none minimal low medium high xhigh max ultra persistent" -d "Alias for --effort"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l zdr -d "Request Zero Data Retention"
complete -c ccmd -f -n "__fish_seen_subcommand_from codex" -l dry-run -d "Print redacted env and command"

complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l model -r -d "Set ANTHROPIC_MODEL"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l haiku -r -d "Override Haiku model tier"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l subagent -r -d "Override subagent model"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l pin-tiers -d "Pin all tiers to --model"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l context-window -r -a "200k 500k 1m" -d "Set CLAUDE_CODE_MAX_CONTEXT_TOKENS"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l effort -r -a "low medium high xhigh max" -d "Set CLAUDE_CODE_EFFORT_LEVEL"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l reasoning-effort -r -a "low medium high xhigh max" -d "Alias for --effort"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l zdr -d "Request Zero Data Retention"
complete -c ccmd -f -n "not __fish_seen_subcommand_from $non_claude_subcmds" -l dry-run -d "Print resolved env and command"
complete -c ccmd -f -s V -l version -d "Show version"
complete -c ccmd -f -s h -l help -d "Show help"

set -l cxmd_subcmds auth models usage doctor completions
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a auth -d "Manage Command Code token"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a models -d "List available models"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a usage -d "Show plan limits, credits left and recent spending"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a doctor -d "Diagnose Codex CLI setup (default)"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -a completions -d "Print shell completions"

complete -c cxmd -f -n "__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from set import status clear help" -a "set import status clear help"
complete -c cxmd -f -n "__fish_seen_subcommand_from auth; and __fish_seen_subcommand_from set" -l open -d "Open Command Code Studio"
complete -c cxmd -f -n "__fish_seen_subcommand_from models" -l codex -d "Show models for Codex"
complete -c cxmd -f -n "__fish_seen_subcommand_from models" -l claude -d "Show models for Claude Code"
complete -c cxmd -f -n "__fish_seen_subcommand_from models" -l all -d "Show all models"
complete -c cxmd -f -n "__fish_seen_subcommand_from models usage" -l json -d "Output JSON"
complete -c cxmd -f -n "__fish_seen_subcommand_from doctor" -l codex -d "Check Codex CLI"
complete -c cxmd -f -n "__fish_seen_subcommand_from doctor" -l claude -d "Check Claude Code"
complete -c cxmd -f -n "__fish_seen_subcommand_from doctor" -l offline -d "Skip provider check"
complete -c cxmd -f -n "__fish_seen_subcommand_from doctor" -l json -d "Output JSON"
complete -c cxmd -f -n "__fish_seen_subcommand_from completions" -a "bash zsh fish powershell pwsh"

complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l model -r -d "Set Codex model"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l subagent -r -d "Set default subagent model"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l review-model -r -d "Set review_model"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l pin-tiers -d "Pin review and subagent models"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l context-window -r -a "200k 500k 1m" -d "Set model_context_window"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l effort -r -a "none minimal low medium high xhigh max ultra persistent" -d "Set model_reasoning_effort"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l reasoning-effort -r -a "none minimal low medium high xhigh max ultra persistent" -d "Alias for --effort"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l zdr -d "Request Zero Data Retention"
complete -c cxmd -f -n "not __fish_seen_subcommand_from $cxmd_subcmds" -l dry-run -d "Print redacted env and command"
complete -c cxmd -f -s V -l version -d "Show version"
complete -c cxmd -f -s h -l help -d "Show help"
`;

    case "powershell":
      return `# PowerShell completion for ccmd and cxmd
Register-ArgumentCompleter -Native -CommandName ccmd -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $elements = $commandAst.CommandElements
    $prev = if ([string]::IsNullOrEmpty($wordToComplete) -and $elements.Count -ge 1) {
        $elements[$elements.Count - 1].ToString()
    } elseif ($elements.Count -ge 2) {
        $elements[$elements.Count - 2].ToString()
    } else {
        ''
    }
    $sub = if ($elements.Count -ge 2) { $elements[1].ToString() } else { '' }
    $sub2 = if ($elements.Count -ge 3) { $elements[2].ToString() } else { '' }

    $choices = switch ($prev) {
        '--model' { @() }
        '--haiku' { @() }
        '--subagent' { @() }
        '--review-model' { @() }
        '--effort' { if ($sub -eq 'codex') { @('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') } else { @('low', 'medium', 'high', 'xhigh', 'max') } }
        '--reasoning-effort' { if ($sub -eq 'codex') { @('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') } else { @('low', 'medium', 'high', 'xhigh', 'max') } }
        '--context-window' { @('200k', '500k', '1m') }
        default {
            switch ($sub) {
                'auth' { if ($sub2 -eq 'set') { @('--open', '--help', '-h') } else { @('set', 'import', 'status', 'clear', 'help', '--help', '-h') } }
                'models' { @('--claude', '--codex', '--all', '--json', '--help', '-h') }
                'usage' { @('--json', '--help', '-h') }
                'doctor' { @('--claude', '--codex', '--offline', '--json', '--help', '-h') }
                'completions' { @('bash', 'zsh', 'fish', 'powershell', 'pwsh', '--help', '-h') }
                'claude' {
                    @(
                        '--model', '--haiku', '--subagent', '--pin-tiers',
                        '--context-window', '--effort', '--reasoning-effort',
                        '--zdr', '--dry-run', '--version', '-V', '--help', '-h', '--'
                    )
                }
                'codex' {
                    @(
                        '--model', '--subagent', '--review-model', '--pin-tiers',
                        '--context-window', '--effort', '--reasoning-effort',
                        '--zdr', '--dry-run', '--version', '-V', '--help', '-h', '--'
                    )
                }
                default {
                    @(
                        'claude', 'codex', 'auth', 'models', 'usage', 'doctor', 'completions',
                        '--model', '--haiku', '--subagent', '--pin-tiers',
                        '--context-window', '--effort', '--reasoning-effort',
                        '--zdr', '--dry-run', '--version', '-V', '--help', '-h', '--'
                    )
                }
            }
        }
    }

    $choices | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}

Register-ArgumentCompleter -Native -CommandName cxmd -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $elements = $commandAst.CommandElements
    $prev = if ([string]::IsNullOrEmpty($wordToComplete) -and $elements.Count -ge 1) {
        $elements[$elements.Count - 1].ToString()
    } elseif ($elements.Count -ge 2) {
        $elements[$elements.Count - 2].ToString()
    } else {
        ''
    }
    $sub = if ($elements.Count -ge 2) { $elements[1].ToString() } else { '' }
    $sub2 = if ($elements.Count -ge 3) { $elements[2].ToString() } else { '' }

    $choices = switch ($prev) {
        '--model' { @() }
        '--subagent' { @() }
        '--review-model' { @() }
        '--effort' { @('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') }
        '--reasoning-effort' { @('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') }
        '--context-window' { @('200k', '500k', '1m') }
        default {
            switch ($sub) {
                'auth' { if ($sub2 -eq 'set') { @('--open', '--help', '-h') } else { @('set', 'import', 'status', 'clear', 'help', '--help', '-h') } }
                'models' { @('--codex', '--claude', '--all', '--json', '--help', '-h') }
                'usage' { @('--json', '--help', '-h') }
                'doctor' { @('--codex', '--claude', '--offline', '--json', '--help', '-h') }
                'completions' { @('bash', 'zsh', 'fish', 'powershell', 'pwsh', '--help', '-h') }
                default {
                    @(
                        'auth', 'models', 'usage', 'doctor', 'completions',
                        '--model', '--subagent', '--review-model', '--pin-tiers',
                        '--context-window', '--effort', '--reasoning-effort',
                        '--zdr', '--dry-run', '--version', '-V', '--help', '-h', '--'
                    )
                }
            }
        }
    }

    $choices | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}
`;
  }
}

export function runCompletionsCommand(options: {
  program?: CliProgram;
  shell: CompletionShell | null;
  help: boolean;
  stdout?: (text: string) => void;
}): number {
  const stdout = options.stdout ?? ((t: string) => process.stdout.write(t));
  if (options.help || options.shell === null) {
    stdout(formatCompletionsUsage(options.program ?? "ccmd"));
    return 0;
  }
  stdout(generateCompletions(options.shell));
  return 0;
}
