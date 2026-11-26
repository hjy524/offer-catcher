import { createBackend } from '../../server/backend.js'

const backend = createBackend(process.env)

export default function handler(req, res) {
  return backend(req, res, req.query.action)
}
