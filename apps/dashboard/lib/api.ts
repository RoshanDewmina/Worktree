export function worktreeBaseUrl() {
  return (
    process.env.NEXT_PUBLIC_WORKTREE_URL ??
    process.env.NEXT_PUBLIC_BROKER_URL ??
    'http://127.0.0.1:4318'
  )
}
