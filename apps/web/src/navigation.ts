export type Page = 'home' | 'host' | 'admin' | 'room'
export interface LocationState {
  page: Page
  room: string
}

export function currentLocation(): LocationState {
  const url = new URL(window.location.href)
  const room = url.searchParams.get('meeting') ?? ''
  const page = url.searchParams.get('page')
  if (page === 'host' || page === 'admin') return { page, room: '' }
  if (page === 'room' && room) return { page, room }
  return { page: 'home', room }
}

export function navigate(page: Page, room?: string, replace = false) {
  const url = new URL(window.location.pathname, window.location.origin)
  if (page !== 'home') url.searchParams.set('page', page)
  if (room) url.searchParams.set('meeting', room)
  if (replace) window.history.replaceState(null, '', url)
  else window.history.pushState(null, '', url)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function inviteLink(room: string) {
  const url = new URL(window.location.pathname, window.location.origin)
  url.searchParams.set('meeting', room)
  return url.toString()
}

export function meetingCode(value: string) {
  const raw = value.trim()
  if (!raw) return ''
  try {
    const url = new URL(raw)
    const room = url.searchParams.get('meeting')
    if (room) return room.trim()
    return url.pathname.split('/').filter(Boolean).at(-1) ?? ''
  } catch {
    return raw
  }
}
