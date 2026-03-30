import type { TaskEvent } from '@worktree/contracts'
import type { Server, ServerWebSocket } from 'bun'

export class RealtimeHub {
  private server?: Server<{ taskId?: string }>

  setServer(server: Server<{ taskId?: string }>) {
    this.server = server
  }

  subscribe(socket: ServerWebSocket<{ taskId?: string }>, taskId?: string) {
    if (taskId) {
      socket.subscribe(`task:${taskId}`)
    } else {
      socket.subscribe('tasks')
    }
  }

  publish(event: TaskEvent) {
    const message = JSON.stringify(event)
    this.server?.publish('tasks', message)
    this.server?.publish(`task:${event.taskId}`, message)
  }
}
