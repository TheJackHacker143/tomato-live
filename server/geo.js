// Haversine formula. Estimate straight-line distance between two GPS points.
export function distanceKm(a, b) {
  const radians = (degrees) => (degrees * Math.PI) / 180
  const deltaLat = radians(b.lat - a.lat)
  const deltaLng = radians(b.lng - a.lng)
  const h =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(deltaLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(h, 1)))
}

export function riderLocation(rider) {
  const [lng, lat] = rider.point.coordinates
  return { lat, lng, seen_at: rider.seenAt.getTime() }
}
