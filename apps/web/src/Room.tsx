import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { screenPresets, type RtcDevice, type RtcQuality, type ScreenPresetId } from '../../../packages/rtc-provider/client'
import type { Member, Snapshot } from '../../../packages/shared/src/index'
import { inviteLink } from './navigation'
import { messageFrom, displayNumber, duration } from './format'
import { useRoomSession } from './useRoomSession'
import { useRtc } from './useRtc'
import { Field, Notice } from './ui'

export function Room({ id, initialSnapshot, onLeave }: { id: string; initialSnapshot?: Snapshot; onLeave: () => void }) {
  const session = useRoomSession(id, initialSnapshot)
  const snapshot = session.snapshot
  const self = snapshot?.self
  const meeting = snapshot?.meeting
  const active = self?.status === 'active' && meeting?.state === 'live' && !session.ended
  const rtc = useRtc(id, active, () => {
    if (active && snapshot?.presenterId === self?.id) {
      void session.act('share/release').catch((error) => setError(messageFrom(error)))
    }
  })
  const [microphone, setMicrophone] = useState(false)
  const [microphones, setMicrophones] = useState<RtcDevice[]>([])
  const [speakers, setSpeakers] = useState<RtcDevice[]>([])
  const [micId, setMicId] = useState('')
  const [speakerId, setSpeakerId] = useState('')
  const [sidebar, setSidebar] = useState<'members' | 'chat' | null>('members')
  const [settings, setSettings] = useState(false)
  const [original, setOriginal] = useState(false)
  const [switchingSource, setSwitchingSource] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [preset, setPreset] = useState<ScreenPresetId>('hd')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [clock, setClock] = useState(Date.now)
  const video = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLElement>(null)
  const log = useRef<HTMLUListElement>(null)
  const lastMute = useRef(self?.muteRevision)
  const actionPending = useRef(false)
  const isHost = self?.role === 'host'
  const isPresenter = Boolean(self && snapshot?.presenterId === self.id)
  const screenOwner = snapshot?.sharing || isPresenter ? snapshot?.presenterId ?? null : null
  const presenter = snapshot?.members.find((member) => member.id === snapshot.presenterId)
  const elapsed = meeting?.startedAt ? ((meeting.endedAt ?? clock) - meeting.startedAt) / 1000 : 0
  const selectedPreset = screenPresets.find((item) => item.id === preset)

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    function trackFullscreen() {
      setFullscreen(document.fullscreenElement === stage.current)
    }
    document.addEventListener('fullscreenchange', trackFullscreen)
    return () => document.removeEventListener('fullscreenchange', trackFullscreen)
  }, [])

  useEffect(() => {
    if (!isPresenter) setSwitchingSource(false)
  }, [isPresenter])

  useEffect(() => {
    if (!rtc.client) return
    void rtc.client.setScreenView(screenOwner, video.current).catch((error) => setError(messageFrom(error)))
  }, [rtc.client, screenOwner])

  useEffect(() => {
    let current = true
    setMicrophone(false)
    setSpeakerId('')
    setSwitchingSource(Boolean(rtc.client && isPresenter && snapshot?.sharing))
    if (rtc.client) {
      rtc.client.listDevices().then((devices) => {
        if (!current) return
        setMicrophones(devices.microphones)
        setSpeakers(devices.speakers)
      }).catch(() => {})
    }
    return () => { current = false }
  }, [rtc.client])

  useEffect(() => {
    if (self?.muteRevision === undefined) return
    const changed = lastMute.current !== undefined && lastMute.current !== self.muteRevision
    lastMute.current = self.muteRevision
    if (changed && rtc.client) {
      setMicrophone(false)
      void rtc.client.setMicrophone(false).catch((error) => setError(messageFrom(error)))
    }
  }, [self?.muteRevision, rtc.client])

  useEffect(() => {
    if (sidebar === 'chat' && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [sidebar, snapshot?.messages.length])

  async function attempt(action: () => Promise<void>) {
    if (actionPending.current) return
    actionPending.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await action()
    } catch (error) {
      setError(messageFrom(error))
    } finally {
      actionPending.current = false
      setBusy(false)
    }
  }

  function manage(action: string, memberId?: string) {
    void attempt(() => session.act('manage', { action, memberId }))
  }

  async function setMic(enabled: boolean, deviceId = micId) {
    if (!rtc.client) return
    const revision = lastMute.current
    await rtc.client.setMicrophone(enabled, deviceId || undefined)
    if (revision !== lastMute.current) {
      await rtc.client.setMicrophone(false)
      setMicrophone(false)
      return
    }
    setMicrophone(enabled)
    if (enabled) {
      const devices = await rtc.client.listDevices()
      setMicrophones(devices.microphones)
      setSpeakers(devices.speakers)
    }
  }

  async function stopPublishing() {
    try {
      await rtc.client?.stopShare()
    } finally {
      setSwitchingSource(false)
      await session.act('share/release')
    }
  }

  function share() {
    if (!rtc.client || !snapshot || !self) return
    if (isPresenter && snapshot.sharing && !switchingSource) {
      void attempt(stopPublishing)
      return
    }
    if (isPresenter) {
      void attempt(async () => {
        const client = rtc.client
        if (!client) return
        try {
          await client.startShare(preset)
          await session.act('share/start')
          setSwitchingSource(false)
        } catch (error) {
          await client.stopShare().catch(() => undefined)
          await session.act('share/release').catch(() => undefined)
          setSwitchingSource(false)
          throw error
        }
      })
      return
    }
    if (isHost) {
      manage('grant-share', self.id)
    } else {
      void attempt(() => session.act('share/request'))
    }
  }

  function leave() {
    if (session.ended || !snapshot) {
      onLeave()
      return
    }
    void attempt(async () => {
      // Stop publishing before reporting a normal exit; the server accounts for failed exits.
      await rtc.client?.leave().catch(() => undefined)
      try {
        await session.act('leave')
      } finally {
        onLeave()
      }
    })
  }

  async function sendChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const text = String(new FormData(form).get('text')).trim()
    if (!text) return
    await attempt(async () => {
      await session.act('chat', { text })
      form.reset()
    })
  }

  const shareLabel = isPresenter ? (switchingSource ? '重新共享屏幕' : snapshot?.sharing ? '停止共享' : '共享屏幕')
    : isHost ? '取得报告权限'
      : self?.shareRequested ? '已申请共享' : '申请共享'

  if (session.ended) {
    return <main className="page narrow"><section className="panel console-panel">
      <h1>{meeting?.name ?? '会议已断开'}</h1>
      <Notice>{session.ended}</Notice>
      <button className="button primary" onClick={leave}>返回加入页面</button>
    </section></main>
  }

  if (!snapshot || !meeting) {
    return <main className="page narrow"><section className="panel console-panel">
      <h1>恢复会议会话</h1>
      {session.error ? <Notice error>{session.error}</Notice> : <p role="status">正在连接…</p>}
      <button className="button secondary" onClick={leave}>返回加入页面</button>
    </section></main>
  }

  if (self?.status === 'waiting') {
    return <main className="page narrow"><section className="panel console-panel">
      <p className="eyebrow">{session.connection}</p>
      <h1>{meeting.name}</h1>
      <h2>等候室</h2>
      <p className="muted">请求已发送。主持人允许你入会后，将自动进入会议。</p>
      <Notice error>{error || session.error}</Notice>
      <button className="button secondary" disabled={busy} onClick={leave}>退出等候室</button>
    </section></main>
  }

  return (
    <main className="page room-page">
      <div className="room-heading">
        <div>
          <h1>{meeting.name}</h1>
          <p className="room-details"><span>{duration(elapsed)}</span><span>·</span><span>{snapshot.members.filter((member) => member.status === 'active').length} 人</span></p>
        </div>
        <div className="room-status">
          <span className={session.connection === '已连接' ? 'state live' : 'state'}>信令 · {session.connection}</span>
          <span className="state">音视频 · {rtc.state}</span>
          {rtc.mock && <span className="state">模拟模式</span>}
        </div>
      </div>
      <Notice error>{error || session.error || rtc.error}</Notice>
      <Notice>{message}</Notice>
      {!snapshot.vendorHardStopAvailable && <Notice>供应商强制结束能力尚未配置。部署能力与计费边界请见项目文档。</Notice>}
      {rtc.autoplayBlocked && <Notice><button className="button small secondary" onClick={() => void attempt(rtc.resumeAudio)}>启用声音播放</button></Notice>}
      <div className={sidebar ? 'room-layout with-sidebar' : 'room-layout'}>
        <div className="stage-column">
          <section ref={stage} className={original ? 'stage video-original' : 'stage'} aria-label="共享画面">
            <div ref={video} className="screen-video" />
            {(!snapshot.sharing || rtc.mock || switchingSource) && <div className="stage-empty">
              <div className="stage-icon" aria-hidden="true">▣</div>
              <p>{switchingSource ? '请重新选择共享窗口或屏幕' : snapshot.sharing && rtc.mock ? '正在模拟屏幕共享' : '当前没有共享画面'}</p>
              {presenter && <span>报告人 · {presenter.nickname}</span>}
            </div>}
            <div className="stage-toolbar">
              <button className="button small stage-button" onClick={() => setOriginal((value) => !value)}>{original ? '适应窗口' : '原始大小'}</button>
              {document.fullscreenEnabled && <button className="button small stage-button" onClick={() => void attempt(async () => {
                if (fullscreen) await document.exitFullscreen()
                else await stage.current?.requestFullscreen()
              })}>{fullscreen ? '退出全屏' : '全屏'}</button>}
            </div>
          </section>
          <div className="stage-caption">
            <span>{presenter ? `报告人 · ${presenter.nickname}` : '暂无报告人'}</span>
            {rtc.speaker && <span>正在发言 · {snapshot.members.find((member) => member.id === rtc.speaker)?.nickname ?? '参会者'}</span>}
          </div>
        </div>
        {sidebar && <aside className="panel room-sidebar">
          <div className="tabs">
            <button aria-pressed={sidebar === 'members'} onClick={() => setSidebar('members')}>成员</button>
            <button aria-pressed={sidebar === 'chat'} onClick={() => setSidebar('chat')}>聊天</button>
          </div>
          {sidebar === 'members' ? <div className="member-scroll">
            <ul className="members">
              {snapshot.members.filter((member) => member.status === 'active' || member.status === 'waiting').map((member) => (
                <MemberRow key={member.id} member={member} own={member.id === self?.id} isHost={isHost} presenterId={snapshot.presenterId} speaker={rtc.speaker} manage={manage} disabled={busy} />
              ))}
            </ul>
          </div> : <div className="chat-layout">
            <ul className="messages" ref={log} role="log" aria-label="聊天记录">
              {!snapshot.messages.length && <li className="muted">暂无消息。</li>}
              {snapshot.messages.map((message) => <li key={message.id}>
                <div className="message-meta"><strong>{message.nickname}</strong><time dateTime={new Date(message.sentAt).toISOString()}>{new Date(message.sentAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</time></div>
                <p>{message.text}</p>
              </li>)}
            </ul>
            <form className="chat-form" onSubmit={sendChat}>
              <input name="text" aria-label="聊天消息" placeholder="输入消息" maxLength={1000} required />
              <button className="button small primary" type="submit" disabled={busy}>发送</button>
            </form>
          </div>}
        </aside>}
      </div>
      <div className="panel room-controls" aria-label="会议工具">
        <div className="button-row">
          <button className={microphone ? 'button primary' : 'button secondary'} onClick={() => void attempt(() => setMic(!microphone))} disabled={busy || !rtc.client}>{microphone ? '关闭麦克风' : '打开麦克风'}</button>
          <button className="button secondary" onClick={share} disabled={busy || !rtc.client || (!isHost && !isPresenter && (!meeting.allowShareRequests || self?.shareRequested))}>{shareLabel}</button>
          {switchingSource && <button className="button secondary" onClick={() => void attempt(stopPublishing)} disabled={busy}>结束共享</button>}
          <button className="button secondary" onClick={() => void attempt(() => session.act('hand', { raised: !self?.handRaised }))} disabled={busy}>{self?.handRaised ? '放下手' : '举手'}</button>
          <button className="button secondary" aria-pressed={sidebar === 'members'} onClick={() => setSidebar(sidebar === 'members' ? null : 'members')}>成员</button>
          <button className="button secondary" aria-pressed={sidebar === 'chat'} onClick={() => setSidebar(sidebar === 'chat' ? null : 'chat')}>聊天</button>
          <button className="button secondary" aria-expanded={settings} onClick={() => setSettings(!settings)}>设备与画质</button>
        </div>
        <button className="button danger-outline" disabled={busy} onClick={leave}>退出会议</button>
      </div>
      {settings && <section className="panel room-settings" aria-label="设备与画质">
        <div className="device-fields">
          <Field label="麦克风">
            <select value={micId} onChange={(event) => {
              const id = event.target.value
              setMicId(id)
              if (microphone) void attempt(async () => {
                if (!id) await setMic(false)
                await setMic(true, id)
              })
            }}>
              <option value="">系统默认</option>
              {microphones.map((device, index) => <option key={device.id} value={device.id}>{device.label || `麦克风 ${index + 1}`}</option>)}
            </select>
          </Field>
          <Field label="扬声器">
            <select value={speakerId} disabled={!speakers.length} onChange={(event) => {
              const id = event.target.value
              void attempt(async () => {
                await rtc.client?.setSpeaker(id)
                setSpeakerId(id)
              })
            }}>
              <option value="">浏览器默认</option>
              {speakers.map((device, index) => <option key={device.id} value={device.id}>{device.label || `扬声器 ${index + 1}`}</option>)}
            </select>
          </Field>
          <Field label="共享画质">
            <select value={preset} disabled={isPresenter && snapshot.sharing && !switchingSource} onChange={(event) => setPreset(event.target.value as ScreenPresetId)}>
              {screenPresets.map((item) => <option key={item.id} value={item.id}>{item.label}{item.experimental ? '（实验）' : ''}</option>)}
            </select>
          </Field>
        </div>
        {selectedPreset && <p className="muted">{selectedPreset.width} × {selectedPreset.height} · {selectedPreset.frameRate} FPS · 最高 {selectedPreset.maxBitrateKbps} Kbps。更改画质时需要重新采集。</p>}
        {isPresenter && snapshot.sharing && !switchingSource && rtc.client && <div>
          <button className="button small secondary" disabled={busy} onClick={() => void attempt(async () => {
            await rtc.client?.stopShare()
            setSwitchingSource(true)
          })}>切换共享来源或画质</button>
        </div>}
        <Diagnostics quality={rtc.quality} />
      </section>}
      {isHost && <div className="host-controls button-row" aria-label="主持人工具">
        <button className="button small secondary" disabled={busy} onClick={() => manage('mute-all')}>全体静音</button>
        <button className="button small secondary" disabled={busy} onClick={() => manage(meeting.locked ? 'unlock' : 'lock')}>{meeting.locked ? '解锁会议' : '锁定会议'}</button>
        <button className="button small secondary" disabled={busy} onClick={() => void attempt(async () => {
          await navigator.clipboard.writeText(inviteLink(id))
          setMessage('已复制邀请链接。')
        })}>复制邀请链接</button>
        <button className="button small danger-outline" disabled={busy} onClick={() => {
          if (window.confirm('结束会议？所有成员将退出。')) void attempt(() => session.act('end'))
        }}>结束会议</button>
      </div>}
    </main>
  )
}

function MemberRow({ member, own, isHost, presenterId, speaker, manage, disabled }: {
  member: Member
  own: boolean
  isHost: boolean
  presenterId: string | null
  speaker: string | null
  manage: (action: string, memberId: string) => void
  disabled: boolean
}) {
  return <li className="member">
    <div className="member-heading">
      <span className="avatar" aria-hidden="true">{Array.from(member.nickname)[0]}</span>
      <div className="member-name">
        <strong>{member.nickname}{own ? '（你）' : ''}</strong>
        <small>{[
          member.role === 'host' ? '主持人' : '',
          member.status === 'waiting' ? '等候中' : '',
          !member.online && member.status === 'active' ? '已断线' : '',
          presenterId === member.id ? '报告人' : '',
          speaker === member.id ? '发言中' : '',
          member.handRaised ? '已举手' : '',
          member.shareRequested ? '申请共享' : '',
        ].filter(Boolean).join(' · ')}</small>
      </div>
    </div>
    {isHost && <div className="button-row member-actions">
      {member.status === 'waiting' ? <>
        <button className="text-button" disabled={disabled} onClick={() => manage('admit', member.id)}>允许入会</button>
        <button className="text-button danger-text" disabled={disabled} onClick={() => manage('deny', member.id)}>拒绝入会</button>
      </> : <>
        {presenterId === member.id
          ? <button className="text-button" disabled={disabled} onClick={() => manage('revoke-share', member.id)}>撤销共享</button>
          : <button className="text-button" disabled={disabled} onClick={() => manage('grant-share', member.id)}>授予共享</button>}
        {!own && <>
          <button className="text-button" disabled={disabled} onClick={() => manage('mute', member.id)}>静音</button>
          <button className="text-button" disabled={disabled} onClick={() => {
            if (window.confirm(`将主持人权限交给 ${member.nickname}？`)) manage('transfer', member.id)
          }}>转交主持人</button>
          <button className="text-button danger-text" disabled={disabled} onClick={() => {
            if (window.confirm(`移出 ${member.nickname}？`)) manage('remove', member.id)
          }}>移出</button>
        </>}
      </>}
    </div>}
  </li>
}

function Diagnostics({ quality }: { quality: RtcQuality }) {
  const resolution = (width?: number, height?: number) => width && height ? `${width} × ${height}` : '—'
  return <dl className="diagnostics">
    <div><dt>实际采集</dt><dd>{resolution(quality.captureWidth, quality.captureHeight)}</dd></div>
    <div><dt>实际接收</dt><dd>{resolution(quality.receivedWidth, quality.receivedHeight)}</dd></div>
    <div><dt>实测码率</dt><dd>{displayNumber(quality.bitrateKbps, 1)} Kbps</dd></div>
    <div><dt>实测帧率</dt><dd>{displayNumber(quality.framesPerSecond, 1)} FPS</dd></div>
    <div><dt>RTT</dt><dd>{displayNumber(quality.rttMs, 1)} ms</dd></div>
    <div><dt>丢包率</dt><dd>{displayNumber(quality.packetLossPercent, 2)} %</dd></div>
    <div><dt>网络质量（上行 / 下行）</dt><dd>{displayNumber(quality.uplink)} / {displayNumber(quality.downlink)}</dd></div>
  </dl>
}
