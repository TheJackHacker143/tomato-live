import React from 'react'

function saveLog(logs) {
  const content = JSON.stringify([...logs].reverse(), null, 2)
  const file = new Blob([content], { type: 'application/json' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = 'tomato-run.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export default function Activity({ logs }) {
  return (
    <section className="card">
      <div className="head">
        <h2>API activity</h2>
        <div className="links">
          <button onClick={() => saveLog(logs)} disabled={!logs.length}>
            Export JSON
          </button>
          <a href="/openapi.json">OpenAPI</a>
        </div>
      </div>
      {!logs.length && (
        <div className="console-empty">
          <svg viewBox="0 0 42 42" fill="none" stroke="currentColor" strokeWidth="1.7">
            <rect x="2" y="4" width="38" height="34" rx="6" />
            <path d="M2 14H40M10 20L15 25L10 30M19 30H30M8 9H11M14 9H17" />
          </svg>
          <p>Run the simulation to inspect requests, status codes and live tracking events.</p>
        </div>
      )}
      <div className="logs">
        {logs.map((entry, i) => (
          <details key={logs.length - i}>
            <summary className="logitem">
              <b className={entry.code >= 400 ? 'conflict' : ''}>{entry.method}</b>
              <code>{entry.path}</code>
              <span>{entry.code}</span>
            </summary>
            <pre>{JSON.stringify(entry.data, null, 2)}</pre>
          </details>
        ))}
      </div>
    </section>
  )
}
