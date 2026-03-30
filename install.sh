#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${WORKTREE_REPO_URL:-https://github.com/RoshanDewmina/Worktree.git}"
INSTALL_DIR="${WORKTREE_INSTALL_DIR:-$HOME/.local/share/worktree}"
BIN_DIR="${WORKTREE_BIN_DIR:-$HOME/.local/bin}"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_command git
require_command bun

mkdir -p "$(dirname "$INSTALL_DIR")"
mkdir -p "$BIN_DIR"

if [ -d "$INSTALL_DIR/.git" ]; then
  CURRENT_BRANCH="$(git -C "$INSTALL_DIR" rev-parse --abbrev-ref HEAD)"
  git -C "$INSTALL_DIR" fetch --tags origin
  git -C "$INSTALL_DIR" pull --ff-only origin "$CURRENT_BRANCH"
else
  git clone "$REPO_URL" "$INSTALL_DIR"
fi

(
  cd "$INSTALL_DIR"
  bun install --frozen-lockfile
)

cat >"$BIN_DIR/worktree" <<EOF
#!/usr/bin/env bash
exec bun "$INSTALL_DIR/apps/cli/src/index.ts" "\$@"
EOF

cat >"$BIN_DIR/broker" <<EOF
#!/usr/bin/env bash
exec bun "$INSTALL_DIR/apps/cli/src/index.ts" "\$@"
EOF

chmod +x "$BIN_DIR/worktree" "$BIN_DIR/broker"

echo "Installed Worktree into $INSTALL_DIR"
echo "Linked CLI into $BIN_DIR/worktree"
echo
echo "Next steps:"
echo "  1. Ensure $BIN_DIR is on your PATH"
echo "  2. cd into a repo you want to use Worktree with"
echo "  3. run: worktree onboard"
echo "  4. run: worktree run \"add auth to admin dashboard\" --budget 1.50"
