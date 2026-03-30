import Link from 'next/link'
import { listTasks } from '../lib/api'

export default async function HomePage() {
  const payload = await listTasks()

  return (
    <main className="dashboard-home">
      <section className="masthead">
        <div>
          <p className="eyebrow">Broker</p>
          <h1>Budget-aware orchestration for repo-native coding work.</h1>
        </div>
        <p className="lede">
          Premium models decide, local models execute, verification governs escalation, and every
          artifact stays explicit.
        </p>
      </section>

      <section className="home-grid">
        <div className="metric-strip">
          <div>
            <span>Tasks</span>
            <strong>{payload.tasks.length}</strong>
          </div>
          <div>
            <span>Active</span>
            <strong>
              {
                payload.tasks.filter(
                  (task) => !['completed', 'failed', 'cancelled'].includes(task.status)
                ).length
              }
            </strong>
          </div>
          <div>
            <span>Paused</span>
            <strong>{payload.tasks.filter((task) => task.status === 'paused').length}</strong>
          </div>
        </div>

        <div className="task-listing">
          <div className="section-head">
            <h2>Recent tasks</h2>
            <span>Live broker state</span>
          </div>
          <div className="stack">
            {payload.tasks.length === 0 ? (
              <article className="line-block">
                <header>
                  <strong>No tasks yet</strong>
                </header>
                <p>Submit one from the CLI with `broker run "..." --budget 1.50`.</p>
              </article>
            ) : (
              payload.tasks.map((task) => (
                <Link href={`/tasks/${task.id}`} key={task.id} className="task-link">
                  <article className="line-block">
                    <header>
                      <strong>{task.status}</strong>
                      <span>{(task.budget.spentCents / 100).toFixed(2)} USD</span>
                    </header>
                    <p>{task.prompt}</p>
                  </article>
                </Link>
              ))
            )}
          </div>
        </div>
      </section>
    </main>
  )
}
