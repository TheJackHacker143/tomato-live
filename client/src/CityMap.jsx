import React from 'react'
import { points } from './demo.js'

// This illustrated map is for the demo. The step comes from live rider coordinates.
export default function CityMap({ step }) {
  const [x, y] = points[step]
  const path =
    'M' +
    points
      .slice(0, step + 1)
      .map((point) => point.join(' '))
      .join(' L')
  return (
    <svg
      className="city"
      viewBox="0 0 800 414"
      role="img"
      aria-label="Illustrated delivery route in Bhubaneswar from the rider to a kitchen, then stops A and B"
    >
      <defs>
        <pattern
          id="blocks"
          width="138"
          height="93"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(-11)"
        >
          <path d="M0 0H138V93H0Z" fill="#f0efe9" />
          <g fill="#e5e3da" stroke="#f7f6f1" strokeWidth="3">
            <rect x="5" y="5" width="41" height="38" rx="5" />
            <rect x="50" y="5" width="44" height="38" rx="5" />
            <rect x="98" y="5" width="36" height="83" rx="5" />
            <rect x="5" y="47" width="89" height="41" rx="5" />
          </g>
          <path d="M0 0H138M0 0V93" stroke="#fff" strokeWidth="7" />
        </pattern>
        <pattern id="trees" width="34" height="28" patternUnits="userSpaceOnUse">
          <rect width="34" height="28" fill="#ccdfbd" />
          <circle cx="8" cy="9" r="4" fill="#b5d2aa" />
          <circle cx="24" cy="22" r="5" fill="#bcd6af" />
        </pattern>
        <path
          id="roads"
          d="M-40 292H244L325 211H466L574 103H850M-40 66L129 211L325 211L459 445M-30 388L146 211L146 -30M244 460V292L152 200M0 138H250L388 0M244 292H457L593 428M400 -15L550 135L800 135M685 0V103L850 268M466 211L665 410M250 -10L250 138L325 211M460 292H620L820 95M615 -20V103M37 414L115 292V188M660 366L820 366"
        />
        <path id="routeLine" d="M115 292H244L325 211H466L574 103H685" />
        <filter id="lift" x="-40%" y="-40%" width="180%" height="195%">
          <feDropShadow dx="0" dy="3" stdDeviation="3" floodColor="#193832" floodOpacity=".18" />
        </filter>
      </defs>
      <rect width="800" height="414" fill="url(#blocks)" />
      <path
        fill="url(#trees)"
        d="M-30 2L101 -14L134 36L134 110L78 125L-20 52ZM287 319L396 300L435 368L399 415L298 430ZM566 156L636 139L674 214L632 263L597 248L557 201Z"
      />
      <path fill="#b7d9e3" d="M447 440Q595 345 689 341T872 236V500H455Z" />
      <path fill="none" stroke="#f9faf7" strokeWidth="5" d="M427 438Q593 333 688 330T873 219" />
      <g fill="none" strokeLinejoin="round">
        <use href="#roads" stroke="#deddd3" strokeWidth="15" />
        <use href="#roads" stroke="white" strokeWidth="12" />
        <path d="M-10 382L370 1M369 0L780 417" stroke="white" strokeWidth="18" />
        <path d="M-10 382L370 1M369 0L780 417" stroke="#f3d9ad" strokeWidth="7" />
      </g>
      <g
        fill="#6d7770"
        fontFamily="system-ui,sans-serif"
        fontWeight="650"
        fontSize="13"
        letterSpacing="1.8"
      >
        <text x="42" y="194">
          UNIT 6
        </text>
        <text x="286" y="96">
          FOREST PARK
        </text>
        <text x="369" y="360">
          UNIT 2
        </text>
        <text x="635" y="282">
          BAPUJI NAGAR
        </text>
      </g>
      <g fill="none" strokeLinejoin="round" strokeLinecap="round">
        <use href="#routeLine" stroke="#fff" strokeWidth="14" />
        <use href="#routeLine" stroke="#ee5838" strokeWidth="6" strokeDasharray="7 10" />
        <path id="progressLine" d={path} stroke="#df4121" strokeWidth="7" />
      </g>
      <g stroke="white" strokeWidth="4" filter="url(#lift)">
        <circle cx="244" cy="292" r="22" fill="#df4323" />
        <circle cx="466" cy="211" r="20" fill={step >= 3 ? '#167555' : '#1d3833'} />
        <circle cx="685" cy="103" r="20" fill={step >= 5 ? '#167555' : '#1d3833'} />
      </g>
      <g stroke="#fff" strokeWidth="2.2" fill="none" strokeLinejoin="round">
        <path d="M233 291L237 283H251L255 291Q253 297 248 292Q244 297 241 292Q237 297 233 291ZM235 294V302H253V294M242 302V297H247V302" />
      </g>
      <g fontFamily="system-ui,sans-serif" textAnchor="middle" fontSize="17" fontWeight="750">
        <g fill="#fff">
          <text x="466" y="217">
            A
          </text>
          <text x="685" y="109">
            B
          </text>
        </g>
        <g fill="#243d36" stroke="#fff" strokeWidth="6" paintOrder="stroke">
          <text x="244" y="337">
            Kitchen
          </text>
          <text x="466" y="177">
            Stop A
          </text>
          <text x="685" y="68">
            Stop B
          </text>
        </g>
      </g>
      <g id="bike" style={{ transform: 'translate(' + x + 'px, ' + y + 'px)' }}>
        <circle r="37" fill="#438c69" opacity=".15" />
        <circle r="26" fill="#167555" stroke="#fff" strokeWidth="4" filter="url(#lift)" />
        <g stroke="white" fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <circle cx="-10" cy="5" r="5" />
          <circle cx="10" cy="5" r="5" />
          <path d="M-10 5L-4 -5L2 5H-10M2 5L7 -5H-4M10 5L6 -10H2M-6 -8H-1" />
        </g>
      </g>
    </svg>
  )
}
