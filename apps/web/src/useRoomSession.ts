import { useEffect, useRef, useState } from 'react'
import type { Meeting, Snapshot } from '../../../packages/shared/src/index'
import { api, ApiError, isSessionError, meetingPath } from './api'
import { messageFrom } from './format'

export function useRoomSession(id: string, initialSnapshot?: Snapshot) {
  const [snapshot, setSnapshot] = useState(initialSnapshot)
  const [connection, setConnection] = useState('连接中')
  const [ended, setEnded] = useState('')
  const [error, setError] = useState('')
  const path = meetingPath(id)
  const receive = useRef<(next: Snapshot) => void>(() => undefined)

  useEffect(() => {
    let active = true
    let connected = false
    let terminal = false
    let socket: WebSocket | undefined
    let retry: number | undefined
    let reconnectAfter = 1000
    let checking = false

    function accept(next: Snapshot) {
      if (!active || terminal) return
      setSnapshot(next)
      setError('')
      if (next.meeting.state === 'ended') terminate('会议已结束。')
      else if (next.self.status === 'denied') terminate('主持人拒绝了入会申请。')
      else if (next.self.status === 'removed') terminate('你已被主持人移出会议。')
      else if (next.self.status === 'left') terminate('你已退出会议。')
    }

    function terminate(message: string) {
      terminal = true
      window.clearTimeout(retry)
      socket?.close()
      setEnded(message)
      setConnection('已断开')
    }

    function report(error: unknown) {
      if (!active || terminal) return
      const ended = error instanceof ApiError && ['MEETING_ENDED', 'MEETING_NOT_LIVE'].includes(error.code ?? '')
      if (ended || isSessionError(error)) terminate(messageFrom(error))
      else setError(messageFrom(error))
    }

    async function check(heartbeat: boolean) {
      if (checking || terminal || !active) return
      checking = true
      try {
        const result = await api<{ snapshot: Snapshot }>(path + (heartbeat ? '/heartbeat' : '/session'), heartbeat ? {} : undefined)
        if (!connected && result?.snapshot) accept(result.snapshot)
      } catch (error) {
        report(error)
      } finally {
        checking = false
      }
    }

    function connect() {
      if (!active || terminal) return
      const url = new URL(path + '/events', window.location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      socket = new WebSocket(url)
      socket.onopen = () => {
        if (!active || terminal) return
        connected = true
        reconnectAfter = 1000
        setConnection('已连接')
        setError('')
      }
      socket.onmessage = (event) => {
        if (!active || terminal) return
        try {
          const message = JSON.parse(String(event.data))
          if (message.type === 'snapshot' && message.snapshot) accept(message.snapshot)
        } catch {
          setError('无法读取实时会议状态。')
        }
      }
      socket.onclose = () => {
        if (!active || terminal) return
        connected = false
        setConnection('重连中')
        void check(false)
        retry = window.setTimeout(connect, reconnectAfter)
        reconnectAfter = Math.min(reconnectAfter * 2, 10000)
      }
    }

    receive.current = accept
    if (initialSnapshot) accept(initialSnapshot)
    void check(false)
    connect()
    const interval = window.setInterval(() => void check(true), 15000)
    window.addEventListener('online', reconnect)

    function reconnect() {
      if (terminal || connected || !active) return
      window.clearTimeout(retry)
      if (socket?.readyState === WebSocket.CONNECTING) return
      connect()
    }

    return () => {
      active = false
      window.clearInterval(interval)
      window.clearTimeout(retry)
      window.removeEventListener('online', reconnect)
      if (socket?.readyState === WebSocket.CONNECTING) socket.addEventListener('open', () => socket?.close(), { once: true })
      else socket?.close()
    }
  }, [path, initialSnapshot])

  async function act(action: string, data = {}) {
    const result = await api<{ snapshot?: Snapshot; meeting?: Meeting }>(path + '/' + action, data)
    if (result?.snapshot) receive.current(result.snapshot)
    else if (snapshot && result?.meeting?.state === 'ended') receive.current({ ...snapshot, meeting: result.meeting })
  }

  return { snapshot, connection, ended, error, act }
}
