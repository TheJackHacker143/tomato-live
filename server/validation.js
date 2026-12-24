// All API errors have one format, so React can show error.message.
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function check(ok, status, code, message) {
  if (!ok) throw new ApiError(status, code, message)
}

export function validate(ok, message) {
  check(ok, 400, 'INVALID_INPUT', message)
}

export function id(value, name = 'id') {
  validate(typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value), 'Invalid ' + name)
  return value
}

export function integer(value, min, max, name) {
  validate(
    Number.isSafeInteger(value) && value >= min && value <= max,
    name + ' must be an integer between ' + min + ' and ' + max
  )
  return value
}

export function coordinates(value) {
  const lat = value?.lat
  const lng = value?.lng
  validate(Number.isFinite(lat) && Math.abs(lat) <= 90, 'Invalid latitude')
  validate(Number.isFinite(lng) && Math.abs(lng) <= 180, 'Invalid longitude')
  return { lat, lng }
}

export function geoPoint(location) {
  // GeoJSON takes longitude FIRST. The API accepts {lat, lng}.
  return { type: 'Point', coordinates: [location.lng, location.lat] }
}

export function handleError(error, req, res, next) {
  if (res.headersSent) return next(error)
  res.type('application/json')
  if (error.type === 'entity.too.large') {
    error = new ApiError(413, 'TOO_LARGE', 'JSON limit is 32 KiB')
  } else if (error.type === 'entity.parse.failed') {
    error = new ApiError(400, 'INVALID_JSON', 'Use valid JSON')
  } else if (error.status === 415) {
    error = new ApiError(415, 'UNSUPPORTED_MEDIA', 'Expected plain UTF-8 JSON')
  } else if (error instanceof URIError) {
    error = new ApiError(400, 'INVALID_INPUT', 'Bad URL')
  }
  if (!(error instanceof ApiError)) {
    console.error('Request failed', error.name, error.code)
    error = new ApiError(500, 'INTERNAL', 'Server could not complete the request')
  }
  res.status(error.status).json({ error: { code: error.code, message: error.message } })
}
