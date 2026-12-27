export const EARTH = 6371
export function vector({ lat, lng }) {
  const a = (lat * Math.PI) / 180,
    b = (lng * Math.PI) / 180
  return [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), Math.sin(a)]
}
export function km(a, b) {
  const u = vector(a),
    v = vector(b)
  const chord = Math.hypot(...u.map((n, i) => n - v[i]))
  return 2 * EARTH * Math.asin(Math.min(1, chord / 2))
}
