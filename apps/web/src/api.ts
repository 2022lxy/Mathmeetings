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
  const response = await fetch(url, {
    method: data === undefined ? 'GET' : method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: data === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  const type = response.headers.get('content-type')
  const body = type?.includes('application/json') ? await response.json() : undefined
  if (!response.ok) {
    throw new ApiError(body?.error ?? `请求失败（${response.status}）`, response.status, body?.code)
  }
  return body as T
}

export const meetingPath = (id: string) => '/api/meetings/' + encodeURIComponent(id)

export function isSessionError(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
}
