import { HomeShell } from '../components/home-shell'
import { brokerBaseUrl } from '../lib/api'

export default function HomePage() {
  return <HomeShell defaultBrokerUrl={brokerBaseUrl()} />
}
