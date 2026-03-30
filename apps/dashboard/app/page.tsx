import { HomeShell } from '../components/home-shell'
import { worktreeBaseUrl } from '../lib/api'

export default function HomePage() {
  return <HomeShell defaultBrokerUrl={worktreeBaseUrl()} />
}
