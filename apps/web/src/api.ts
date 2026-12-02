export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function api<T>(url: string, data?: object, method = 'POST'): Promise<T> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 12000)
  try {
    const response = await fetch(url, {
      method: data === undefined ? 'GET' : method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: data === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: controller.signal,
    })
    const type = response.headers.get('content-type')
    const body = type?.includes('application/json') ? await response.json() : undefined
    if (!response.ok) {
      throw new ApiError(body?.error ?? `请求失败（${response.status}）`, response.status, body?.code)
    }
    return body as T
  } catch (error) {
    if (controller.signal.aborted) throw new Error('连接超时，请稍后重试。')
    throw error
  } finally {
    window.clearTimeout(timeout)
  }
}

export const meetingPath = (id: string) => '/api/meetings/' + encodeURIComponent(id)

export function isSessionError(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
}
