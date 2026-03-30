# Releasing Worktree

## Tagged release flow

1. Update the repo version in [package.json](../package.json).
2. Merge the release branch into `main`.
3. Create and push a semver tag such as `v0.1.0`.
4. GitHub Actions runs `.github/workflows/release.yml`.
5. The workflow validates the repo, builds standalone `worktree` and `worktreed` executables for the supported Bun targets, and publishes them as GitHub release assets.

## Local release build

```bash
bun run build:release
```

Artifacts are written to `dist/release/`:

- `worktree-vX.Y.Z-bun-darwin-arm64.tar.gz`
- `worktree-vX.Y.Z-bun-darwin-x64.tar.gz`
- `worktree-vX.Y.Z-bun-linux-arm64.tar.gz`
- `worktree-vX.Y.Z-bun-linux-x64.tar.gz`
- matching `.sha256` files

## Installer behavior

`install.sh` now prefers the latest GitHub release asset for the current platform. If a release asset cannot be resolved, it falls back to the source-install path.

For local testing against unpublished artifacts, set:

```bash
WORKTREE_VERSION=v0.1.0 \
WORKTREE_RELEASE_BASE_URL=file:///absolute/path/to/dist/release \
./install.sh
```
