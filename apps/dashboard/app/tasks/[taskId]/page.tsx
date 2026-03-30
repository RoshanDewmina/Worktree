import { notFound } from 'next/navigation'
import { TaskShell } from '../../../components/task-shell'
import { brokerBaseUrl, getTaskDetail } from '../../../lib/api'

export default async function TaskPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params

  try {
    const detail = await getTaskDetail(taskId)
    return <TaskShell brokerUrl={brokerBaseUrl()} initialDetail={detail} />
  } catch {
    notFound()
  }
}
