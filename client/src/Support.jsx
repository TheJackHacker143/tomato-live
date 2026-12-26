import React, { useState } from 'react'
import { createApi } from './api.js'

export default function Support({ account, log, latest }) {
  const [busy, setBusy] = useState(false)
  const [reply, setReply] = useState(null)
  const questions = ['Where is my order?', 'Why is it late?']
  // A reply is a snapshot. A later delivery event can reach us before the reply does.
  const newerStatus = latest && reply?.tracking && latest.version > reply.tracking.version
  const message = newerStatus
    ? 'Order status is ' + latest.status + '. Ask again for an updated answer.'
    : reply?.answer

  async function ask(question) {
    setBusy(true)
    try {
      const request = createApi(log)
      const body = { order_id: account.orderId, question }
      setReply(await request('support/ask', account.customer, body))
    } catch (error) {
      setReply({ answer: error.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <div className="head">
        <h2>Order support</h2>
        <span className="badge">Stop B</span>
      </div>
      <div className="answer">
        <p aria-live="polite">
          {message ||
            'Ask about the second order during a run. Each answer uses the latest order and rider data.'}
        </p>
        <div className="buttons">
          {questions.map((question) => (
            <button key={question} disabled={!account || busy} onClick={() => ask(question)}>
              {question}
            </button>
          ))}
        </div>
        {newerStatus && <div className="evidence">Order v{latest.version} · Live tracking</div>}
        {!newerStatus && reply?.tool_calls && (
          <div className="evidence">
            Order v{reply.evidence.order_version} ·{' '}
            {reply.tool_calls.map((call) => call.name).join(' → ')}
          </div>
        )}
      </div>
    </section>
  )
}
