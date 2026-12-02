import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Meeting, RtcApp, Snapshot } from '../../../packages/shared/src/index'
import { api, meetingPath } from './api'
import { displayDate, displayNumber, messageFrom } from './format'
import { inviteLink } from './navigation'
import { Check, Field, Notice } from './ui'

const meetingState = { scheduled: '待开始', live: '进行中', ended: '已结束' }

export function HostConsole({ onEnter }: { onEnter: (id: string, snapshot: Snapshot) => void }) {
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [apps, setApps] = useState<RtcApp[]>([])
  const [appId, setAppId] = useState('')
  const [size, setSize] = useState(15)
  const [minutes, setMinutes] = useState(150)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [revealedInvite, setRevealedInvite] = useState<string>()
  const isHttps = window.location.protocol === 'https:'
  const app = apps.find((app) => app.id === appId)

  async function refresh() {
    const [meetingData, appData] = await Promise.all([
      api<{ meetings: Meeting[] }>('/api/meetings'),
      api<{ apps: RtcApp[] }>('/api/apps'),
    ])
    setMeetings(meetingData.meetings.sort((a, b) => b.startsAt - a.startsAt))
    const available = appData.apps.filter((item) => item.enabled)
    setApps(available)
    setAppId((previous) => available.some((item) => item.id === previous)
      ? previous : (available.find((item) => item.isDefault) ?? available[0])?.id ?? '')
  }

  useEffect(() => {
    refresh().catch((error) => setError(messageFrom(error)))
  }, [])

  async function perform(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      await action()
    } catch (error) {
      setError(messageFrom(error))
    } finally {
      setBusy(false)
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const element = event.currentTarget
    const form = new FormData(element)
    const date = String(form.get('startsAt'))
    await perform(async () => {
      const { meeting } = await api<{ meeting: Meeting }>('/api/meetings', {
        name: String(form.get('name')).trim(),
        startsAt: date ? new Date(date).getTime() : undefined,
        durationMinutes: minutes,
        maxParticipants: size,
        password: String(form.get('password')) || undefined,
        waitingRoom: form.has('waitingRoom'),
        allowShareRequests: form.has('allowShareRequests'),
        appId,
      })
      setStatus(`已创建「${meeting.name}」。`)
      element.reset()
      setMinutes(150)
      setSize(15)
      await refresh()
    })
  }

  async function copy(id: string) {
    const link = inviteLink(id)
    try {
      await navigator.clipboard.writeText(link)
      setRevealedInvite(undefined)
      setStatus(isHttps ? '已复制 HTTPS 邀请链接。会议密码请另行告知参会者。'
        : '已复制本机邀请链接。同学远程入会需先使用双击启动会议的 HTTPS 地址。')
    } catch {
      setRevealedInvite(link)
      setStatus('可手动复制下方邀请链接。')
    }
  }

  return (
    <>
      <div className="page-heading">
        <div><p className="eyebrow">会议管理</p><h1>主持人控制台</h1></div>
      </div>
      <Notice error>{error}</Notice>
      <Notice>{status}</Notice>
      {revealedInvite && <Field label="邀请链接"><input value={revealedInvite} readOnly onFocus={(event) => event.target.select()} /></Field>}
      <div className="console-grid">
        <section className="panel console-panel">
          <h2>创建会议</h2>
          <form className="form" onSubmit={create}>
            <Field label="会议名称"><input name="name" placeholder="例如：代数几何讨论班" maxLength={100} required /></Field>
            <Field label="预约开始时间" hint="使用你的本地时间。留空可立即创建。">
              <input name="startsAt" type="datetime-local" />
            </Field>
            <div className="columns">
              <Field label="人数上限"><input name="maxParticipants" type="number" min={2} max={100} value={size || ''} onChange={(event) => setSize(Number(event.target.value))} required /></Field>
              <Field label="预计分钟数"><input name="durationMinutes" type="number" min={1} max={360} value={minutes || ''} onChange={(event) => setMinutes(Number(event.target.value))} required /></Field>
            </div>
            <Field label="会议密码"><input name="password" type="password" autoComplete="new-password" maxLength={128} /></Field>
            <Field label="RTC 应用"><select name="appId" value={appId} onChange={(event) => setAppId(event.target.value)} required>
              {!apps.length && <option value="">暂无获授权的应用</option>}
              {apps.map((app) => <option key={app.id} value={app.id}>{app.name}{app.isDefault ? '（默认）' : ''}</option>)}
            </select></Field>
            <div className="check-row">
              <Check label="启用等候室" name="waitingRoom" />
              <Check label="允许参会者申请共享" name="allowShareRequests" defaultChecked />
            </div>
            <div className="budget-box">
              <span>预计最多 <strong>{displayNumber(size * minutes)}</strong> 人分钟</span>
              {app && <span>本月可用估计 <strong>{displayNumber(app.billing.availableMinutes, 1)}</strong> 人分钟</span>}
              {app?.billing.warning && <p>该应用已达到用量预警阈值。</p>}
            </div>
            <button type="submit" className="button primary" disabled={busy || !appId}>创建会议</button>
          </form>
        </section>
        <section className="panel console-panel">
          <h2>会议列表</h2>
          {!meetings.length && <p className="muted">尚未创建会议。</p>}
          <ul className="meeting-list">
            {meetings.map((meeting) => <li key={meeting.id}>
              <div className="list-heading">
                <div><h3>{meeting.name}</h3><p>{displayDate(meeting.startsAt)} · {meeting.maxParticipants} 人 · {meeting.durationMinutes} 分钟</p></div>
                <span className={meeting.state === 'live' ? 'state live' : 'state'}>{meetingState[meeting.state]}</span>
              </div>
              <div className="button-row">
                {meeting.state === 'scheduled' && <button className="button small primary" disabled={busy} onClick={() => void perform(async () => {
                  await api(meetingPath(meeting.id) + '/start', {})
                  await refresh()
                })}>开始会议</button>}
                {meeting.state === 'live' && <>
                  <button className="button small primary" disabled={busy} onClick={() => void perform(async () => {
                    const { snapshot } = await api<{ snapshot: Snapshot }>(meetingPath(meeting.id) + '/join', {})
                    onEnter(meeting.id, snapshot)
                  })}>进入会议</button>
                  <button className="button small danger-outline" disabled={busy} onClick={() => {
                    if (!window.confirm(`结束「${meeting.name}」？所有成员将退出。`)) return
                    void perform(async () => {
                      await api(meetingPath(meeting.id) + '/end', {})
                      await refresh()
                    })
                  }}>结束会议</button>
                </>}
                {meeting.state !== 'ended' && <button className="button small secondary" disabled={busy} onClick={() => void copy(meeting.id)}>{isHttps ? '复制 HTTPS 邀请链接' : '复制邀请链接'}</button>}
              </div>
            </li>)}
          </ul>
        </section>
      </div>
    </>
  )
}
