import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const derive = promisify(scrypt)
const cookieName = 'offer_session'
const sessionAge = 7 * 24 * 60 * 60
const publicAccount = row => ({ id: row.user_id, username: row.username, createdAt: row.created_at })
const fields = new Set([
  'resumes', 'journals', 'myNotes', 'favorites', 'aiChat', 'profile', 'diagnoseHistory',
  'careerTags', 'likedNotes', 'likedArticles', 'favoriteNotes', 'conversationHistory'
])

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function json(res, value, status = 200) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(value))
}

async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail(415, '请求格式不正确')
  if (req.body && typeof req.body === 'object') return req.body
  let buffer = ''
  for await (const chunk of req) {
    buffer += chunk
    if (buffer.length > 4_000_000) fail(413, '内容过长')
  }
  try { return JSON.parse(buffer) } catch { fail(400, '请求格式不正确') }
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const hash = await derive(password, salt, 64)
  return 'scrypt:' + salt + ':' + hash.toString('hex')
}

async function matchesPassword(password, stored = '') {
  if (typeof stored !== 'string') return false
  if (/^[a-f0-9]{64}$/i.test(stored)) {
    return timingSafeEqual(createHash('sha256').update(password).digest(), Buffer.from(stored, 'hex'))
  }
  const [, salt, hash] = stored.split(':')
  if (!/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(stored)) return false
  return timingSafeEqual(await derive(password, salt, 64), Buffer.from(hash, 'hex'))
}

export function createBackend(env) {
  const secret = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY
  const dbUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  const cloud = Boolean(secret && dbUrl)
  function hasAI(req) {
    const local = env.OFFER_LOCAL_AI === 'true' &&
      /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(req.headers.host || '')
    return Boolean(env.AI_API_KEY && (cloud || local))
  }

  async function db(resource, { method = 'GET', query, data } = {}) {
    const url = new URL('/rest/v1/' + resource, dbUrl)
    if (query) url.search = new URLSearchParams(query)
    const headers = { apikey: secret, 'Content-Type': 'application/json' }
    if (!secret.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + secret
    const canRetry = method === 'GET' || resource === 'rpc/offer_save_field' ||
      (resource === 'rpc/offer_apply_note' && ['like', 'edit'].includes(data?.operation))
    const request = () => fetch(url, {
      method, headers, body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(canRetry ? 9000 : 17000)
    })
    let response
    try {
      response = await request()
    } catch (error) {
      if (!canRetry) throw error
    }
    if (!response || (canRetry && [502, 503, 504].includes(response.status))) {
      await response?.body?.cancel()
      response = await request()
    }
    if (response.status === 409) fail(409, '该用户名已被注册')
    if (!response.ok) fail(503, '云端数据库暂不可用，请检查项目状态及迁移配置')
    const text = await response.text()
    return text ? JSON.parse(text) : null
  }

  function sign(value) {
    return createHmac('sha256', env.OFFER_SESSION_SECRET || secret).update('offer-session:' + value).digest('hex')
  }

  function currentUser(req) {
    if (!cloud) return null
    const cookie = req.headers.cookie?.split('; ').find(entry => entry.startsWith(cookieName + '='))
    if (!cookie) return null
    const [value, sig] = cookie.slice(cookieName.length + 1).split('.')
    if (!/^[a-f0-9]{64}$/.test(sig) || !timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(sign(value), 'hex'))) return null
    try {
      const session = JSON.parse(Buffer.from(value, 'base64url'))
      return session.expires > Date.now() ? session.user : null
    } catch {
      return null
    }
  }

  function setSession(req, res, user) {
    const value = Buffer.from(JSON.stringify({ user, expires: Date.now() + sessionAge * 1000 })).toString('base64url')
    const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted
    res.setHeader('Set-Cookie', cookieName + '=' + (user ? value + '.' + sign(value) : '') +
      '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (user ? sessionAge : 0) + (secure ? '; Secure' : ''))
  }

  async function state(user) {
    if (!user) return { user: null, data: {} }
    const [[row], notes] = await Promise.all([
      db('user_data', { query: { user_id: 'eq.' + user.id, select: 'data' } }),
      db('community_notes', { query: { author: 'eq.' + user.username, select: 'id,author,title,content,category,cover,date,likes,comments', order: 'id.desc' } })
    ])
    return { user, data: row?.data || {}, notes }
  }

  async function authenticate(req, res, register) {
    const { username, password } = (await body(req)) || {}
    if (typeof username !== 'string' || !/^[\w一-龥]{3,20}$/.test(username) ||
        username === '体验用户' || typeof password !== 'string' || password.length < 4 || password.length > 128) {
      fail(400, '用户名或密码格式不正确')
    }
    let user
    if (register) {
      const row = { username, user_id: randomUUID(), password_hash: await hashPassword(password), created_at: new Date().toISOString() }
      await db('auth_users', { method: 'POST', data: row })
      user = publicAccount(row)
    } else {
      const [row] = await db('auth_users', { query: { username: 'eq.' + username, select: 'username,user_id,password_hash,created_at' } })
      if (!row || !(await matchesPassword(password, row.password_hash))) fail(401, '用户名或密码不正确')
      user = publicAccount(row)
      if (!row.password_hash.startsWith('scrypt:')) {
        await db('auth_users', { method: 'PATCH', query: { username: 'eq.' + username }, data: { password_hash: await hashPassword(password) } })
      }
    }
    const result = await state(user)
    setSession(req, res, user)
    return result
  }

  async function runAI(req, res, user) {
    if (!hasAI(req)) fail(503, '在线 AI 未配置')
    if (cloud && !user) fail(401, '请登录云端账户后使用在线 AI')
    const { messages, stream } = (await body(req)) || {}
    if (!Array.isArray(messages) || !messages.length || messages.length > 60 ||
        messages.some(item => !item || !['system', 'user', 'assistant'].includes(item.role) ||
          typeof item.content !== 'string' || item.content.length > 32_000) ||
        JSON.stringify(messages).length > 180_000) fail(400, '对话内容无效或过长')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 90_000)
    const cancel = () => controller.abort()
    res.on('close', cancel)
    try {
      const response = await fetch('https://api.siliconflow.cn/v1/chat/completions', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.AI_API_KEY },
        body: JSON.stringify({
          model: env.AI_MODEL || 'deepseek-ai/DeepSeek-V4-Flash',
          messages, max_tokens: 4096, temperature: 0.4, stream: stream === true, enable_thinking: false
        })
      })
      if (!response.ok) {
        if ([401, 403].includes(response.status)) fail(502, 'AI 密钥无效或没有权限')
        if (response.status === 429) fail(429, 'AI 服务限流，请稍后重试')
        fail(502, 'AI 服务暂不可用')
      }
      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
        res.setHeader('X-Accel-Buffering', 'no')
        await pipeline(Readable.fromWeb(response.body), res)
        return
      }
      const result = await response.json()
      const content = result.choices?.[0]?.message?.content
      if (typeof content !== 'string' || !content.trim()) fail(502, 'AI 服务未返回有效内容')
      json(res, { content })
    } finally {
      clearTimeout(timer)
      res.off('close', cancel)
    }
  }

  return async (req, res, action) => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      if (req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET') fail(403, '请求来源无效')
      const user = currentUser(req)
      if (action === 'config' && req.method === 'GET') return json(res, { cloud, ai: hasAI(req) })
      if (action === 'ai' && req.method === 'POST') return await runAI(req, res, user)
      if (!cloud) fail(404, '云端未配置')
      if (req.method === 'GET' && ['heartbeat', 'heartbeat-morning', 'heartbeat-evening'].includes(action)) {
        const expected = Buffer.from('Bearer ' + (env.CRON_SECRET || ''))
        const received = Buffer.from(req.headers.authorization || '')
        if (!env.CRON_SECRET || expected.length !== received.length || !timingSafeEqual(expected, received)) {
          fail(401, '无权执行定时探测')
        }
        if (await db('rpc/offer_health') !== true) fail(503, '数据库健康检查失败')
        return json(res, { ok: true })
      }
      if (action === 'session' && req.method === 'GET') return json(res, await state(user))
      if (action === 'login' && req.method === 'POST') return json(res, await authenticate(req, res, false))
      if (action === 'register' && req.method === 'POST') return json(res, await authenticate(req, res, true), 201)
      if (action === 'logout' && req.method === 'POST') {
        setSession(req, res, null)
        return json(res, {})
      }
      if (action === 'community' && req.method === 'GET') {
        const notes = await db('community_notes', { query: { select: 'id,author,title,content,category,cover,date,likes,comments', order: 'id.desc' } })
        return json(res, notes)
      }
      if (!user) fail(401, '请先登录云端账户')
      if (action === 'data' && req.method === 'PATCH') {
        const { field, value } = (await body(req)) || {}
        if (!fields.has(field) || value === undefined) fail(400, '无效的数据字段')
        await db('rpc/offer_save_field', {
          method: 'POST', data: { account_id: user.id, account_name: user.username, field_name: field, field_value: value }
        })
        return json(res, {})
      }
      if (action === 'note' && req.method === 'POST') {
        const { id, operation, value } = (await body(req)) || {}
        if (!Number.isSafeInteger(id) || id <= 0 || !['publish', 'edit', 'delete', 'like', 'comment'].includes(operation)) fail(400, '无效的笔记操作')
        if (['publish', 'edit'].includes(operation)) {
          if (typeof value?.title !== 'string' || !value.title.trim() || value.title.length > 100 ||
              typeof value.content !== 'string' || !value.content.trim() || value.content.length > 5000 ||
              typeof value.category !== 'string' || value.category.length > 40 ||
              typeof value.cover !== 'string' || (value.cover && !/^https?:\/\/\S{1,2000}$/.test(value.cover))) fail(400, '笔记内容或配图地址无效')
        }
        if (operation === 'comment' && (typeof value !== 'string' || !value.trim() || value.length > 1000)) fail(400, '评论内容无效')
        const notes = await db('rpc/offer_apply_note', {
          method: 'POST',
          data: { account_id: user.id, account_name: user.username, note_id: id, operation, payload: value ?? null }
        })
        if (!notes?.length) fail(404, '笔记不存在或无权操作')
        return json(res, notes[0])
      }
      fail(404, '接口不存在')
    } catch (error) {
      if (!error.status) console.warn('[offer-backend]', action, error.cause?.code || error.name)
      if (!res.headersSent) json(res, { message: error.status ? error.message : '服务暂不可用，请稍后重试' }, error.status || 503)
      else if (!res.writableEnded) res.end()
    }
  }
}
