import React from 'react'

const steps = [
  ['Payment verified', 'Two orders, two signed events'],
  ['Rider selected', 'Nearest available rider in range'],
  ['Parallel acceptance', 'Four requests for one offer'],
  ['Shared pickup', 'Two stops on one route'],
  ['Delivery confirmed', 'Verify both order histories']
]

export default function Timeline({ stage, running, connected, error }) {
  let state = 'Ready to run'
  if (running) state = 'In progress'
  if (stage === steps.length) state = 'Passed'
  if (error) state = 'Stopped'
  const complete = state === 'Passed'
  return (
    <section className="card audit">
      <div className="head">
        <h2>Dispatch timeline</h2>
        <span role="status" className={'badge ' + (complete ? 'pass' : '')}>
          {state}
        </span>
      </div>
      <ol className="steps">
        {steps.map(([title, detail], index) => {
          const done = stage > index
          const working = running && stage === index
          if (done && index === 2) detail = '1 accepted · 3 conflicts rejected'
          if (done && index === 4) detail = 'Both histories verified'
          return (
            <li key={title} className={'step ' + (done ? 'done' : working ? 'working' : '')}>
              <i>{done ? '✓' : index + 1}</i>
              <div>
                <strong>{title}</strong>
                <small>{detail}</small>
              </div>
            </li>
          )
        })}
      </ol>
      <div className="row">
        <div className="place">
          <span className={'lamp ' + (connected ? 'ok' : '')}></span>
          {connected ? 'Socket.IO live' : complete ? 'Stream closed' : 'Tracking idle'}
        </div>
        <span>{stage} of 5 checks</span>
      </div>
    </section>
  )
}
