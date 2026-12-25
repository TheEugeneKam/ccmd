#!/usr/bin/env sh
set -eu

TMP_DIR=""
STAGED=""
STAGED_CX=""

cleanup() {
  if [ -n "${TMP_DIR:-}" ]; then
    rm -rf "$TMP_DIR"
  fi
  if [ -n "${STAGED:-}" ]; then
    rm -f "$STAGED"
  fi
  if [ -n "${STAGED_CX:-}" ]; then
    rm -f "$STAGED_CX"
  fi
}

trap cleanup EXIT
trap 'cleanup; exit 129' HUP
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Install the SHA256-verified `ccmd` (Claude Code) and `cxmd` (Codex CLI)
binaries from GitHub Releases and configure PATH automatically.

Options:
  --dir <path>         Install directory (default: ~/.local/bin)
  --version <tag>      Release tag (default: latest; accepts 0.1.0 or v0.1.0)
  --repo <owner/name>  GitHub repository (default: TheEugeneKam/ccmd)
  --no-modify-path     Do not edit shell profile files; print PATH instructions
  -h, --help           Show this help message and exit

Environment overrides:
  CCMD_INSTALL_DIR, CCMD_VERSION, CCMD_REPO, CCMD_NO_MODIFY_PATH

Examples:
  curl -fsSL https://raw.githubusercontent.com/TheEugeneKam/ccmd/main/scripts/install.sh | sh
  curl -fsSL https://raw.githubusercontent.com/TheEugeneKam/ccmd/main/scripts/install.sh | sh -s -- --version v0.1.0
  curl -fsSL https://raw.githubusercontent.com/TheEugeneKam/ccmd/main/scripts/install.sh | sh -s -- --no-modify-path
EOF
}

die() {
  printf 'install.sh: %s\n' "$1" >&2
  exit 1
}

need_value() {
  if [ "$1" -lt 2 ] || [ -z "${2:-}" ]; then
    die "missing value for $3"
  fi
}

is_valid_repo() {
  case "$1" in
    *[!A-Za-z0-9._/-]*|*..*|/*|*/|*/*/*) return 1 ;;
    */*) return 0 ;;
    *) return 1 ;;
  esac
}

is_valid_version() {
  case "$1" in
    ""|*[!A-Za-z0-9._+-]*|*..*) return 1 ;;
    *) return 0 ;;
  esac
}

download_to() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 -o "$dest" -- "$url"
  elif command -v wget >/dev/null 2>&1; then
    printf 'install.sh: note: curl not found; falling back to wget (install curl for strict HTTPS/TLS 1.2 enforcement)\n' >&2
    wget -qO "$dest" -- "$url" || die "failed to download $url"
  else
    die "neither curl nor wget is installed"
  fi
}

compute_sha256() {
  file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}' | sed 's/^\\//' | tr 'A-F' 'a-f'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}' | sed 's/^\\//' | tr 'A-F' 'a-f'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$file" | awk '{print $NF}' | tr 'A-F' 'a-f'
  else
    die "neither sha256sum, shasum, nor openssl is available to verify binary integrity"
  fi
}

is_musl_linux() {
  if command -v ldd >/dev/null 2>&1; then
    _ldd_out="$(ldd --version 2>&1 || true)"
    if printf '%s\n' "$_ldd_out" | grep -qi musl; then
      return 0
    fi
    if printf '%s\n' "$_ldd_out" | grep -qiE 'glibc|gnu libc|eglibc'; then
      return 1
    fi
  fi
  if ls /lib/ld-musl-* >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

escape_double_quoted() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/`/\\`/g; s/\$/\\$/g'
}

escape_fish_double_quoted() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/\$/\\$/g'
}

has_newline() {
  case "$1" in
    *'
'*) return 0 ;;
    *) return 1 ;;
  esac
}

# True when an uncommented line of $1 that sets PATH lists $2 (or its shell-quoted
# form $3) as a whole entry. Other mentions (XDG_BIN_HOME, aliases) do not count.
profile_has_dir() {
  [ -f "$1" ] || return 1
  CCMD_ABS="$2" CCMD_EXPR="$3" awk '
    function has(s, d,   i, prev, before, after) {
      prev = " "
      while (d != "" && (i = index(s, d)) > 0) {
        before = (i == 1) ? prev : substr(s, i - 1, 1)
        prev = substr(d, length(d))
        s = substr(s, i + length(d))
        after = s
        sub(/^\//, "", after)
        after = (after == "") ? " " : substr(after, 1, 1)
        if (index(" \t=:(\"\047", before) && index(" \t:;)\"\047", after)) return 1
      }
      return 0
    }
    /^[ \t]*#/ { next }
    match($0, /(^|[^A-Za-z0-9_])(PATH[+]?=|path[+]?=[(]|fish_add_path[ \t])/) {
      v = substr($0, RSTART + RLENGTH - 1)
      gsub(/[$][{]HOME[}]/, "$HOME", v)
      if (has(v, ENVIRON["CCMD_ABS"]) || has(v, ENVIRON["CCMD_EXPR"])) { found = 1; exit }
    }
    END { exit !found }
  ' "$1"
}

warn_if_shadowed() {
  _name="$1"
  _expected="$2"
  _found="$(command -v "$_name" 2>/dev/null || true)"
  if [ -n "$_found" ] && [ "$_found" != "$_expected" ]; then
    printf '\nNote: another '\''%s'\'' earlier on PATH currently shadows this install: %s\n' "$_name" "$_found"
  fi
}

ensure_path_configured() {
  _path_val="${PATH:-}"
  case ":${_path_val}:" in
    *":$INSTALL_DIR:"*|*":$INSTALL_DIR/:"*)
      return 0
      ;;
  esac

  escaped_dir="$(escape_double_quoted "$INSTALL_DIR")"
  if [ "$INSTALL_DIR" = "${HOME:-}/.local/bin" ]; then
    path_expr='$HOME/.local/bin'
  else
    path_expr="$escaped_dir"
  fi

  _no_mod="$(printf '%s' "$NO_MODIFY_PATH" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  case "$_no_mod" in
    1|true|yes)
      printf '\nNote: %s is not currently on your PATH.\n' "$INSTALL_DIR"
      printf 'Add this to your shell profile (~/.zshrc, ~/.bashrc, or ~/.profile):\n'
      printf '  export PATH="%s:$PATH"\n' "$path_expr"
      return 0
      ;;
  esac

  if [ -z "${HOME:-}" ] || has_newline "$INSTALL_DIR"; then
    printf '\nNote: %s is not currently on your PATH.\n' "$INSTALL_DIR"
    printf 'Add this to your shell profile (~/.zshrc, ~/.bashrc, or ~/.profile):\n'
    printf '  export PATH="%s:$PATH"\n' "$path_expr"
    return 0
  fi

  shell_name="$(basename "${SHELL:-sh}")"
  if [ "$shell_name" = "fish" ]; then
    fish_conf_dir="${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d"
    profile="$fish_conf_dir/ccmd.fish"
    escaped_fish_dir="$(escape_fish_double_quoted "$INSTALL_DIR")"
    _esc_profile="$(escape_double_quoted "$profile")"
    if profile_has_dir "$profile" "$INSTALL_DIR" "$escaped_fish_dir"; then
      printf '\nPATH is already configured in %s.\n' "$profile"
      printf 'Restart your shell or run:\n'
      printf '  source "%s"\n' "$_esc_profile"
      return 0
    fi
    mkdir -p -- "$fish_conf_dir"
    printf '# ccmd (ccmd / cxmd)\nfish_add_path -p "%s"\n' "$escaped_fish_dir" >> "$profile"
    printf '\nAdded %s to PATH in %s.\n' "$INSTALL_DIR" "$profile"
    printf 'Restart your shell or run:\n'
    printf '  source "%s"\n' "$_esc_profile"
    return 0
  fi

  _source_cmd="source"
  case "$shell_name" in
    zsh)
      profile="${ZDOTDIR:-$HOME}/.zshrc"
      ;;
    bash)
      if [ "$UNAME_S" = "Darwin" ]; then
        # Terminal opens login shells: bash reads only the first of these that
        # exists, so never create one that would hide another.
        profile="$HOME/.bash_profile"
        for _f in .bash_profile .bash_login .profile; do
          if [ -f "$HOME/$_f" ]; then
            profile="$HOME/$_f"
            break
          fi
        done
      else
        if [ -f "$HOME/.bashrc" ] || [ ! -f "$HOME/.profile" ]; then
          profile="$HOME/.bashrc"
        else
          profile="$HOME/.profile"
          _source_cmd="."
        fi
      fi
      ;;
    *)
      profile="$HOME/.profile"
      _source_cmd="."
      ;;
  esac

  _esc_profile="$(escape_double_quoted "$profile")"
  if profile_has_dir "$profile" "$INSTALL_DIR" "$path_expr"; then
    printf '\nPATH is already configured in %s.\n' "$profile"
    printf 'Restart your shell or run:\n'
    printf '  %s "%s"\n' "$_source_cmd" "$_esc_profile"
    return 0
  fi

  mkdir -p -- "$(dirname "$profile")"
  printf '\n# ccmd (ccmd / cxmd)\nexport PATH="%s:$PATH"\n' "$path_expr" >> "$profile"
  printf '\nAdded %s to PATH in %s.\n' "$INSTALL_DIR" "$profile"
  printf 'Restart your shell or run:\n'
  printf '  %s "%s"\n' "$_source_cmd" "$_esc_profile"
}

main() {
  INSTALL_DIR="${CCMD_INSTALL_DIR:-${HOME:+${HOME}/.local/bin}}"
  VERSION="${CCMD_VERSION:-}"
  REPO="${CCMD_REPO:-TheEugeneKam/ccmd}"
  NO_MODIFY_PATH="${CCMD_NO_MODIFY_PATH:-0}"

  while [ "$#" -gt 0 ]; do
    case "$1" in
      -h|--help)
        usage
        exit 0
        ;;
      --dir)
        need_value "$#" "${2:-}" "--dir"
        INSTALL_DIR="$2"
        shift 2
        ;;
      --dir=*)
        INSTALL_DIR="${1#--dir=}"
        [ -n "$INSTALL_DIR" ] || die "empty value for --dir="
        shift
        ;;
      --version)
        need_value "$#" "${2:-}" "--version"
        VERSION="$2"
        shift 2
        ;;
      --version=*)
        VERSION="${1#--version=}"
        [ -n "$VERSION" ] || die "empty value for --version="
        shift
        ;;
      --repo)
        need_value "$#" "${2:-}" "--repo"
        REPO="$2"
        shift 2
        ;;
      --repo=*)
        REPO="${1#--repo=}"
        [ -n "$REPO" ] || die "empty value for --repo="
        shift
        ;;
      --no-modify-path)
        NO_MODIFY_PATH="1"
        shift
        ;;
      *)
        die "unknown option: $1 (see --help)"
        ;;
    esac
  done

  [ -n "$INSTALL_DIR" ] || die "HOME is unset; pass --dir <path>"
  case "$INSTALL_DIR" in
    '~'|'~/'*)
      die "literal '~' is not expanded in --dir; pass an absolute path such as \$HOME/.local/bin"
      ;;
  esac

  is_valid_repo "$REPO" || die "invalid --repo value '$REPO' (expected owner/name)"
  if [ -n "$VERSION" ]; then
    is_valid_version "$VERSION" || die "invalid --version value '$VERSION'"
    case "$VERSION" in
      latest) VERSION="" ;;
      v*) ;;
      *) VERSION="v${VERSION}" ;;
    esac
  fi

  UNAME_S="$(uname -s 2>/dev/null || printf 'unknown')"
  UNAME_M="$(uname -m 2>/dev/null || printf 'unknown')"
  case "$UNAME_S" in
    Darwin)
      OS="darwin"
      LIBC_SUFFIX=""
      ;;
    Linux)
      OS="linux"
      if is_musl_linux; then
        LIBC_SUFFIX="-musl"
      else
        LIBC_SUFFIX=""
      fi
      ;;
    *)
      die "unsupported OS: $UNAME_S (install via 'npm install -g useccmd' or 'bun add -g useccmd' instead)"
      ;;
  esac

  case "$UNAME_M" in
    arm64|aarch64) ARCH="arm64" ;;
    x86_64|amd64)
      if [ "$OS" = "darwin" ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || printf '0')" = "1" ]; then
        ARCH="arm64"
      else
        ARCH="x64"
      fi
      ;;
    *) die "unsupported architecture: $UNAME_M (install via 'npm install -g useccmd' or 'bun add -g useccmd' instead)" ;;
  esac

  ASSET="ccmd-${OS}-${ARCH}${LIBC_SUFFIX}"
  if [ -n "$VERSION" ]; then
    BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
  else
    BASE_URL="https://github.com/${REPO}/releases/latest/download"
  fi

  mkdir -p -- "$INSTALL_DIR"
  INSTALL_DIR="$(CDPATH= cd -- "$INSTALL_DIR" && pwd)"

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ccmd-install.XXXXXX")"
  TARGET="$INSTALL_DIR/ccmd"
  TARGET_CX="$INSTALL_DIR/cxmd"
  TMP_BIN="$TMP_DIR/$ASSET"
  TMP_SUMS="$TMP_DIR/SHA256SUMS.txt"

  printf 'Downloading %s/%s\n' "$BASE_URL" "$ASSET"
  download_to "${BASE_URL}/${ASSET}" "$TMP_BIN"
  download_to "${BASE_URL}/SHA256SUMS.txt" "$TMP_SUMS"

  EXPECTED="$(awk -v name="$ASSET" '{ sub(/\r$/, ""); if ($2 == name || $2 == "*" name) { print $1; exit } }' "$TMP_SUMS" | tr 'A-F' 'a-f')"
  [ -n "$EXPECTED" ] || die "checksum entry for $ASSET not found in SHA256SUMS.txt"
  case "$EXPECTED" in
    *[!0-9a-f]*) die "invalid SHA256 checksum entry for $ASSET" ;;
  esac
  [ "${#EXPECTED}" -eq 64 ] || die "invalid SHA256 checksum length for $ASSET"

  ACTUAL="$(compute_sha256 "$TMP_BIN")"
  if [ "$ACTUAL" != "$EXPECTED" ]; then
    die "SHA256 mismatch for $ASSET (expected $EXPECTED, got $ACTUAL)"
  fi

  STAGED="$(mktemp "$INSTALL_DIR/.ccmd.install.XXXXXX")"
  cp "$TMP_BIN" "$STAGED"
  chmod 0755 "$STAGED"

  # Verify the staged binary runs BEFORE replacing any existing working install.
  if ! "$STAGED" --version >/dev/null 2>&1; then
    if [ "$LIBC_SUFFIX" = "-musl" ]; then
      printf 'install.sh: downloaded binary failed to run on musl Linux (Alpine requires runtime libs):\n' >&2
      printf '  apk add libstdc++ libgcc\n' >&2
    else
      printf 'install.sh: downloaded binary (%s) failed its --version sanity check\n' "$ASSET" >&2
    fi
    exit 1
  fi

  # Stage cxmd from STAGED BEFORE swapping either target to avoid partial upgrades on ENOSPC.
  STAGED_CX="$(mktemp "$INSTALL_DIR/.cxmd.install.XXXXXX")"
  if ! ln -f "$STAGED" "$STAGED_CX" 2>/dev/null; then
    cp "$STAGED" "$STAGED_CX"
    chmod 0755 "$STAGED_CX"
  fi

  mv -f "$STAGED" "$TARGET"
  STAGED=""
  mv -f "$STAGED_CX" "$TARGET_CX"
  STAGED_CX=""

  printf 'Installed verified ccmd (Claude Code) and cxmd (Codex CLI) binaries (%s) to %s\n' "$ASSET" "$INSTALL_DIR"

  warn_if_shadowed "ccmd" "$TARGET"
  warn_if_shadowed "cxmd" "$TARGET_CX"

  ensure_path_configured

  printf '\nYou can now run:\n'
  printf '  ccmd          (or `ccmd claude`)  — Claude Code via Command Code\n'
  printf '  cxmd          (or `ccmd codex`)   — OpenAI Codex CLI via Command Code\n'
  printf '  ccmd auth set --open              — open Studio & store your token\n'
}

main "$@"
