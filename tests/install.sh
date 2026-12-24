#!/bin/sh
# Runs scripts/install.sh unmodified against local files (a stub `curl` copies
# them), then checks that a new terminal finds ccmd. Usage: install.sh <assets>
set -eu
ASSETS="$(cd "$1" && pwd)"
export ASSETS
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/ccmd-test.XXXXXX")" && pwd)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
cat > "$work/bin/curl" <<'EOF'
#!/bin/sh
while [ "$#" -gt 1 ]; do
  if [ "$1" = "-o" ]; then out="$2"; fi
  shift
done
cp "$ASSETS/${1##*/}" "$out"
EOF
chmod +x "$work/bin/curl"

for name in bash zsh; do
  shell="$(command -v "$name")" || continue
  # New terminals are login shells on macOS, plain interactive shells elsewhere.
  if [ "$(uname -s)" = Darwin ]; then flags=-lic rc=.profile; else flags=-ic rc=.bashrc; fi
  if [ "$name" = zsh ]; then rc=.zshrc; fi
  home="$work/$name"
  mkdir "$home"
  printf 'export KEEP=kept\nexport XDG_BIN_HOME="$HOME/.local/bin"\n' > "$home/$rc"
  for round in 1 2; do
    HOME="$home" SHELL="$shell" PATH="$work/bin:$PATH" sh "$root/scripts/install.sh"
  done
  got="$(env -i HOME="$home" TERM=dumb PATH=/usr/bin:/bin "$shell" "$flags" \
    'echo "$KEEP"; command -v ccmd; ccmd --version; cxmd --version' 2>/dev/null | cut -d' ' -f1)"
  want="$(printf 'kept\n%s\nccmd\ncxmd' "$home/.local/bin/ccmd")"
  if [ "$got" != "$want" ]; then
    printf '%s: new terminal printed:\n%s\nexpected:\n%s\n' "$name" "$got" "$want" >&2
    exit 1
  fi
  if [ "$(grep -c '^export PATH=' "$home/$rc")" -ne 1 ]; then
    printf '%s: expected exactly one PATH line in %s\n' "$name" "$rc" >&2
    exit 1
  fi
done
echo "install.sh OK"
