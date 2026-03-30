export function brokerBaseUrl() {
  return process.env.NEXT_PUBLIC_BROKER_URL ?? 'http://127.0.0.1:4318'
}
