import { TaskShell } from '../../../components/task-shell'
import { worktreeBaseUrl } from '../../../lib/api'

export default async function TaskPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params

  return <TaskShell defaultBrokerUrl={worktreeBaseUrl()} taskId={taskId} />
}
