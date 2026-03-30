#!/usr/bin/env bash
set -euo pipefail

REPO_SLUG="${WORKTREE_REPO_SLUG:-RoshanDewmina/Worktree}"
RELEASE_BASE_URL="${WORKTREE_RELEASE_BASE_URL:-}"
VERSION="${WORKTREE_VERSION:-}"
BIN_DIR="${WORKTREE_BIN_DIR:-$HOME/.local/bin}"
SOURCE_REPO_URL="${WORKTREE_SOURCE_REPO_URL:-https://github.com/${REPO_SLUG}.git}"
SOURCE_INSTALL_DIR="${WORKTREE_SOURCE_INSTALL_DIR:-$HOME/.local/share/worktree}"
INSTALL_FROM_SOURCE="${WORKTREE_INSTALL_FROM_SOURCE:-0}"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

resolve_version() {
  if [ -n "$VERSION" ]; then
    return
  fi

  if [ -n "$RELEASE_BASE_URL" ]; then
    echo "WORKTREE_VERSION is required when WORKTREE_RELEASE_BASE_URL is set." >&2
    return 1
  fi

  require_command curl

  local api_url="https://api.github.com/repos/${REPO_SLUG}/releases/latest"
  local response
  response="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$api_url")"
  VERSION="$(printf '%s\n' "$response" | grep -m1 '"tag_name"' | sed -E 's/.*"([^"]+)".*/\1/')"

  if [ -z "$VERSION" ]; then
    echo "Could not resolve the latest Worktree release tag." >&2
    return 1
  fi
}

resolve_target() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"

  case "$os" in
    Darwin) os="darwin" ;;
    Linux) os="linux" ;;
    *)
      echo "Unsupported operating system: $os" >&2
      return 1
      ;;
  esac

  case "$arch" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64) arch="x64" ;;
    *)
      echo "Unsupported CPU architecture: $arch" >&2
      return 1
      ;;
  esac

  printf 'bun-%s-%s\n' "$os" "$arch"
}

verify_checksum() {
  local checksum_file="$1"
  local asset_name="$2"

  if command -v shasum >/dev/null 2>&1; then
    (cd "$(dirname "$checksum_file")" && shasum -a 256 -c "$(basename "$checksum_file")")
    return
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$(dirname "$checksum_file")" && sha256sum -c "$(basename "$checksum_file")")
    return
  fi

  echo "Checksum tool not found; skipping verification for $asset_name." >&2
}

install_release() {
  require_command curl
  require_command tar

  resolve_version || return 1

  local target asset_name checksum_name asset_url checksum_url
  target="$(resolve_target)" || return 1
  asset_name="worktree-${VERSION}-${target}.tar.gz"
  checksum_name="${asset_name}.sha256"

  if [ -n "$RELEASE_BASE_URL" ]; then
    asset_url="${RELEASE_BASE_URL}/${asset_name}"
    checksum_url="${RELEASE_BASE_URL}/${checksum_name}"
  else
    asset_url="https://github.com/${REPO_SLUG}/releases/download/${VERSION}/${asset_name}"
    checksum_url="https://github.com/${REPO_SLUG}/releases/download/${VERSION}/${checksum_name}"
  fi

  mkdir -p "$BIN_DIR"

  local temp_dir archive_path checksum_path package_dir
  temp_dir="$(mktemp -d)"
  archive_path="${temp_dir}/${asset_name}"
  checksum_path="${temp_dir}/${checksum_name}"
  package_dir="${temp_dir}/worktree-${VERSION}-${target}"

  trap 'rm -rf "'"$temp_dir"'"' EXIT

  curl -fsSL "$asset_url" -o "$archive_path" || return 1

  if curl -fsSL "$checksum_url" -o "$checksum_path"; then
    verify_checksum "$checksum_path" "$asset_name"
  fi

  tar -xzf "$archive_path" -C "$temp_dir"

  install -m 755 "${package_dir}/bin/worktree" "${BIN_DIR}/worktree"
  install -m 755 "${package_dir}/bin/worktreed" "${BIN_DIR}/worktreed"
  ln -sf "${BIN_DIR}/worktree" "${BIN_DIR}/broker"

  echo "Installed Worktree ${VERSION} into ${BIN_DIR}"
  echo
  echo "Next steps:"
  echo "  1. Ensure ${BIN_DIR} is on your PATH"
  echo "  2. cd into a repo you want to use Worktree with"
  echo "  3. run: worktree onboard"
  echo "  4. run: worktree run \"add auth to admin dashboard\" --budget 1.50"
}

install_from_source() {
  require_command git
  require_command bun

  mkdir -p "$(dirname "$SOURCE_INSTALL_DIR")"
  mkdir -p "$BIN_DIR"

  if [ -d "$SOURCE_INSTALL_DIR/.git" ]; then
    CURRENT_BRANCH="$(git -C "$SOURCE_INSTALL_DIR" rev-parse --abbrev-ref HEAD)"
    git -C "$SOURCE_INSTALL_DIR" fetch --tags origin
    git -C "$SOURCE_INSTALL_DIR" pull --ff-only origin "$CURRENT_BRANCH"
  else
    git clone "$SOURCE_REPO_URL" "$SOURCE_INSTALL_DIR"
  fi

  (
    cd "$SOURCE_INSTALL_DIR"
    bun install --frozen-lockfile
  )

  cat >"$BIN_DIR/worktree" <<EOF
#!/usr/bin/env bash
exec bun "$SOURCE_INSTALL_DIR/apps/cli/src/index.ts" "\$@"
EOF

  cat >"$BIN_DIR/broker" <<EOF
#!/usr/bin/env bash
exec bun "$SOURCE_INSTALL_DIR/apps/cli/src/index.ts" "\$@"
EOF

  chmod +x "$BIN_DIR/worktree" "$BIN_DIR/broker"

  echo "Installed Worktree source checkout into $SOURCE_INSTALL_DIR"
  echo "Linked CLI into $BIN_DIR/worktree"
  echo
  echo "Next steps:"
  echo "  1. Ensure $BIN_DIR is on your PATH"
  echo "  2. cd into a repo you want to use Worktree with"
  echo "  3. run: worktree onboard"
  echo "  4. run: worktree run \"add auth to admin dashboard\" --budget 1.50"
}

if [ "$INSTALL_FROM_SOURCE" = "1" ]; then
  install_from_source
  exit 0
fi

if ! install_release; then
  echo "Falling back to source install because a release binary could not be installed." >&2
  install_from_source
fi
