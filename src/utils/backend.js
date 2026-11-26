import { reactive } from 'vue'

export const backendConfig = reactive({ cloud: false, ai: false })

export async function apiRequest(action, { method = 'GET', data, timeout = 23000 } = {}) {
  const response = await fetch('/api/offer/' + action, {
    method, signal: AbortSignal.timeout(timeout),
    ...(data === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    })
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.message || '服务暂不可用，请稍后重试')
  return body
}

export async function loadBackendConfig() {
  try {
    const { cloud, ai } = await apiRequest('config', { timeout: 3000 })
    backendConfig.cloud = cloud === true
    backendConfig.ai = ai === true
  } catch {
    // Pure static hosting serves the local demo.
  }
}
