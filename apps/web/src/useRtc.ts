import { useEffect, useRef, useState } from 'react'
import {
  createRtcClient,
  type RtcQuality,
} from '../../../packages/rtc-provider/client'
import type { RtcGrant } from '../../../packages/shared/src/index'
import { api, ApiError, isSessionError, meetingPath } from './api'
import { messageFrom } from './format'

type Client = Awaited<ReturnType<typeof createRtcClient>>

const connectionLabels: Record<string, string> = {
  connecting: '正在连接音视频',
  connected: '已连接',
  reconnecting: '音视频重连中',
  disconnected: '音视频已断开',
  'token-expired': '音视频授权已过期',
}

export function useRtc(id: string, active: boolean, onShareEnded: () => void) {
  const [client, setClient] = useState<Client>()
  const [quality, setQuality] = useState<RtcQuality>({})
  const [speaker, setSpeaker] = useState<string | null>(null)
  const [mock, setMock] = useState(false)
  const [state, setState] = useState('未连接')
  const [error, setError] = useState('')
  const [autoplayBlocked, setAutoplayBlocked] = useState(false)
  const release = useRef(onShareEnded)
  release.current = onShareEnded

  useEffect(() => {
    if (!active) {
      setState('未连接')
      setClient(undefined)
      return
    }
    let current = true
    let rtc: Client | undefined
    let renewAt: number | undefined
    let expiresAt: number | undefined
    let inFlight = false
    const path = meetingPath(id) + '/token'

    async function discardClient() {
      const old = rtc
      rtc = undefined
      if (current) setClient(undefined)
      await old?.leave().catch(() => undefined)
    }

    function schedule(action: () => void, delay: number) {
      window.clearTimeout(renewAt)
      renewAt = window.setTimeout(action, delay)
    }

    function expire() {
      setQuality({})
      setSpeaker(null)
      setState('音视频授权已过期')
      void discardClient()
    }

    async function update() {
      if (!current || inFlight) return
      inFlight = true
      try {
        if (!rtc) setState('正在连接音视频')
        const { grant } = await api<{ grant: RtcGrant }>(path, {})
        if (!current) return
        if (rtc) {
          try {
            await rtc.updateToken(grant.token)
          } catch {
            await discardClient()
          }
        }
        if (!current) return
        if (!rtc) {
          const created = await createRtcClient(grant, {
            onShareEnded: () => { if (current && rtc) release.current() },
            onQuality: (value) => { if (current) setQuality(value) },
            onSpeaker: (value) => { if (current) setSpeaker(value) },
            onConnection: (value) => {
              if (!current) return
              setState(connectionLabels[value] ?? value)
              if (value === 'token-expired' && !inFlight && (expiresAt ?? 0) > Date.now()) {
                schedule(() => void update(), 0)
              }
            },
            onAutoplayBlocked: () => { if (current) setAutoplayBlocked(true) },
          })
          if (!current) {
            await created.leave().catch(() => undefined)
            return
          }
          rtc = created
          setClient(created)
        }
        setMock(grant.mock)
        setState('已连接')
        setError('')
        expiresAt = grant.expiresAt
        const remaining = grant.expiresAt - Date.now()
        if (remaining <= 60000) schedule(expire, Math.max(0, remaining))
        else schedule(() => void update(), Math.max(1000, remaining - 60000))
      } catch (error) {
        if (!current) return
        setError(messageFrom(error))
        const refused = error instanceof ApiError &&
          ['MEETING_ENDED', 'MEETING_NOT_LIVE', 'BUDGET_EXCEEDED', 'RTC_HARD_STOP_UNVERIFIED', 'NO_RTC_APP'].includes(error.code ?? '')
        if (refused || isSessionError(error)) {
          setState('已暂停音视频授权')
          await discardClient()
          return
        }
        if (expiresAt !== undefined && expiresAt <= Date.now()) await discardClient()
        if (current) {
          setState('音视频重连中')
          schedule(() => void update(), 8000)
        }
      } finally {
        inFlight = false
      }
    }

    void update()

    return () => {
      current = false
      window.clearTimeout(renewAt)
      void discardClient()
    }
  }, [id, active])

  async function resumeAudio() {
    await client?.resumeAudio()
    setAutoplayBlocked(false)
  }

  return { client, quality, speaker, mock, state, error, autoplayBlocked, resumeAudio }
}
