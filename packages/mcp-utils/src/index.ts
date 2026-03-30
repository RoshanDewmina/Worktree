export interface McpServerDescriptor {
  id: string
  transport: 'stdio' | 'streamable-http' | 'sse'
  command?: string[]
  url?: string
  enabled: boolean
}

export interface McpCatalog {
  servers: McpServerDescriptor[]
}

export function listEnabledMcpServers(catalog: McpCatalog) {
  return catalog.servers.filter((server) => server.enabled)
}
