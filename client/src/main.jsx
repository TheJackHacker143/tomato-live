import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import CityMap from './CityMap.jsx'
import Timeline from './Timeline.jsx'
import Activity from './Activity.jsx'
import Support from './Support.jsx'
import { runDemo } from './demo.js'
import './styles.css'

const initial = { stage: 0, step: 0, load: 0, eta: null, saved: null, connected: false }

function Header({ health }) {
  return (
    <header>
      <nav>
        <div className="left">
          <a className="brand" href="/">
            <img src="/tomato.svg" alt="" width="35" />
            Tomato Live
          </a>
          <div className="tabs">
            <a href="/" className="active" aria-current="page">
              Dispatch lab
            </a>
            <a href="/docs">API docs</a>
          </div>
        </div>
        <a href="/health" className={'health ' + (health.status === 'ok' ? 'ok' : '')}>
          {health.status === 'ok' ? 'API online' : health.status}
        </a>
      </nav>
    </header>
  )
}

function MapPanel({ data }) {
  let eta = 'Pending'
  if (data.eta !== null) eta = Math.ceil(data.eta / 60) + ' min'
  if (data.stage === 5) eta = 'Delivered'
  return (
    <section className="card map" aria-label="Delivery map">
      <div className="plot">
        <CityMap step={data.step} />
        <div className="overlay place">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 22S4 14 4 9a8 8 0 0116 0c0 5-8 13-8 13Z" />
            <circle cx="12" cy="9" r="3" />
          </svg>
          Bhubaneswar
        </div>
        <div className="key">Illustrated route · Simulated GPS</div>
      </div>
      <div className="stats">
        <div className="stat">
          <span>Rider load</span>
          <b>{data.load} / 2</b>
        </div>
        <div className="stat">
          <span>Stop B ETA</span>
          <b>{eta}</b>
        </div>
        <div className="stat">
          <span>Est. distance saved</span>
          <b>{data.saved === null ? 'Pending' : data.saved + ' m'}</b>
        </div>
      </div>
    </section>
  )
}

function App() {
  const [health, setHealth] = useState({ status: 'Checking API' })
  const [data, setData] = useState(initial)
  const [running, setRunning] = useState(false)
  const [logs, setLogs] = useState([])
  const [error, setError] = useState('')

  async function checkHealth() {
    setHealth({ status: 'Checking API' })
    try {
      const response = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(90000) })
      if (!response.ok) throw Error('API unavailable')
      const result = await response.json()
      if (result.status !== 'ok') throw Error('API is starting')
      setHealth(result)
    } catch {
      setHealth({ status: 'API offline' })
    }
  }

  useEffect(() => {
    checkHealth()
  }, [])

  function log(entry) {
    setLogs((previous) => [entry, ...previous])
  }

  async function start() {
    setData(initial)
    setLogs([])
    setError('')
    setRunning(true)
    // Previous state ko copy karke sirf changed fields replace karo.
    function update(change) {
      setData((previous) => ({ ...previous, ...change }))
    }
    try {
      await runDemo(update, log)
    } catch (error) {
      setError(error.message)
    } finally {
      setRunning(false)
    }
  }

  let button = data.stage === 5 ? 'Run again' : 'Run simulation'
  const retry = health.status === 'API offline'
  if (retry) button = 'Retry connection'
  if (health.status === 'Checking API') button = 'Connecting…'
  if (running) button = 'Running simulation'
  if (health.evaluation === false) button = 'Demo disabled'

  return (
    <>
      <Header health={health} />
      <main>
        <div className="title">
          <div>
            <h1>Dispatch lab</h1>
            <p>Two orders share one ride. Four requests compete for the same offer.</p>
          </div>
          <button
            className="go"
            onClick={retry ? checkHealth : start}
            disabled={running || (!retry && !health.evaluation)}
          >
            <svg viewBox="0 0 16 16" fill="white">
              <path d="M2 2Q2 0 4 1L15 7Q16.5 8 15 9L4 15Q2 16 2 14Z" />
            </svg>
            {button}
          </button>
        </div>
        {error && (
          <p role="alert" id="error">
            {error}
          </p>
        )}
        <div className="grid">
          <MapPanel data={data} />
          <Timeline stage={data.stage} running={running} error={error} connected={data.connected} />
        </div>
        <div className="grid bottom">
          <Activity logs={logs} />
          <Support key={data.support?.orderId} account={data.support} log={log} latest={data.latest} />
        </div>
        <footer>
          <span>Isolated test orders · Simulated GPS · Live backend responses</span>
          <a href="/docs">Explore the API reference</a>
        </footer>
      </main>
    </>
  )
}

createRoot(document.getElementById('root')).render(<App />)
