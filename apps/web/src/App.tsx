import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Account, Meeting, Snapshot } from '../../../packages/shared/src/index'
import { api, meetingPath } from './api'
import { messageFrom } from './format'
import { currentLocation, meetingCode, navigate } from './navigation'
import { Field, Notice } from './ui'
import { HostConsole } from './HostConsole'
import { AdminConsole } from './AdminConsole'
import { Room } from './Room'

export function App() {
  const [location, setLocation] = useState(currentLocation)
  const [registeredOrigin, setRegisteredOrigin] = useState<string>()
  const [account, setAccount] = useState<Account | null | undefined>(undefined)
  const [entry, setEntry] = useState<{ room: string; snapshot: Snapshot }>()
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem('mathmeeting-theme')
    return saved === 'dark' || saved === 'light' ? saved
      : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })

  useEffect(() => {
    const update = () => setLocation(currentLocation())
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('mathmeeting-theme', theme)
  }, [theme])

  useEffect(() => {
    api<{ account: Account | null; origin: string }>('/api/auth/me')
      .then(({ account, origin }) => {
        setRegisteredOrigin(origin)
        setAccount(account)
      })
      .catch(() => setAccount(null))
  }, [])

  const correctOrigin = registeredOrigin === window.location.origin

  const joining = (room: string, initial: Snapshot) => {
    setEntry({ room, snapshot: initial })
    navigate('room', room)
  }

  const leaving = (room: string) => {
    setEntry(undefined)
    navigate('home', room, true)
  }

  return (
    <>
      <header className="site-header">
        <div className="header-inner">
          <button className="brand plain" onClick={() => navigate('home')}>
            <span className="brand-icon" aria-hidden="true">∑</span>
            <span>Math<span className="brand-accent">Meeting</span></span>
          </button>
          <nav aria-label="主导航">
            {location.page !== 'room' && <>
              <button className="nav-button" aria-current={location.page === 'host' ? 'page' : undefined} onClick={() => navigate('host')}>主持人控制台</button>
              <button className="nav-button" aria-current={location.page === 'admin' ? 'page' : undefined} onClick={() => navigate('admin')}>管理后台</button>
            </>}
            <button className="theme-button" aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'} title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'} onClick={() => setTheme((value) => value === 'dark' ? 'light' : 'dark')}>
              <span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
            </button>
          </nav>
        </div>
      </header>
      {location.page === 'home' && <JoinPage key={location.room} room={location.room} onJoin={joining} />}
      {location.page === 'room' && <Room key={location.room} id={location.room} initialSnapshot={entry?.room === location.room ? entry.snapshot : undefined} onLeave={() => leaving(location.room)} />}
      {(location.page === 'host' || location.page === 'admin') && (
        <main className="page console-page">
          {account === undefined && <p role="status">正在加载会话…</p>}
          {registeredOrigin && !correctOrigin && <section className="panel login-panel">
            <h1>请从本次会议地址登录</h1>
            <p>当前打开的是 {window.location.origin}，本次服务登记的地址是 {registeredOrigin}。</p>
            <a className="button primary" href={registeredOrigin + '/?page=' + location.page}>打开正确的登录页</a>
            <p>使用“开始会议.bat”的主持人可直接回到本机启动页，点“进入本次会议”。</p>
          </section>}
          {account === null && !registeredOrigin && <Notice error>无法确认本次会议地址。请检查启动窗口并刷新页面。</Notice>}
          {account === null && correctOrigin && <Login key={location.page} admin={location.page === 'admin'} onLogin={setAccount} />}
          {account && correctOrigin && <>
            <div className="console-toolbar">
              <span className="muted">已登录 · {account.username}</span>
              <button className="button small secondary" onClick={async () => {
                try {
                  await api('/api/auth/logout', {})
                  setAccount(null)
                } catch (error) {
                  window.alert(messageFrom(error))
                }
              }}>退出登录</button>
            </div>
            {location.page === 'host' && <HostConsole onEnter={joining} />}
            {location.page === 'admin' && (account.role === 'admin'
              ? <AdminConsole />
              : <Notice error>当前账号没有管理后台权限。</Notice>)}
          </>}
        </main>
      )}
    </>
  )
}

function JoinPage({ room, onJoin }: { room: string; onJoin: (room: string, snapshot: Snapshot) => void }) {
  const [entry, setEntry] = useState(room)
  const [meeting, setMeeting] = useState<Meeting>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!room) return
    let active = true
    api<{ meeting: Meeting }>(meetingPath(room))
      .then(({ meeting }) => { if (active) setMeeting(meeting) })
      .catch(() => {})
    return () => { active = false }
  }, [room])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const id = meetingCode(entry)
    if (!id) {
      setError('请输入会议号或邀请链接。')
      return
    }
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const { snapshot } = await api<{ snapshot: Snapshot }>(meetingPath(id) + '/join', {
        nickname: String(form.get('nickname')).trim(),
        password: String(form.get('password')) || undefined,
      })
      onJoin(id, snapshot)
    } catch (error) {
      setError(messageFrom(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="page landing">
      <div className="landing-intro">
        <div className="intro-motif" aria-hidden="true">∑</div>
        <p className="eyebrow">MATHMEETING</p>
        <h1>科研讨论班<br /><span>在线会议室</span></h1>
        <p className="intro-description">用浏览器参加学术报告、分享公式与文档，并和同组成员实时讨论。</p>
        <div className="landing-host">
          <button className="button secondary" onClick={() => navigate('host')}>创建会议 <span aria-hidden="true">↗</span></button>
        </div>
      </div>
      <section className="panel join-panel" aria-labelledby="join-heading">
        <h2 id="join-heading">加入会议</h2>
        {meeting && <p className="muted invited-name">邀请你参加「{meeting.name}」</p>}
        <form onSubmit={submit} className="form">
          <Field label="会议号或邀请链接">
            <input name="meeting" value={entry} onChange={(event) => setEntry(event.target.value)} placeholder="粘贴会议号或链接" autoComplete="off" required />
          </Field>
          <Field label="昵称">
            <input name="nickname" placeholder="其他参会者看到的名字" autoComplete="nickname" maxLength={40} required />
          </Field>
          <Field label="会议密码" hint="由会议主持人提供，如会议无密码可留空。">
            <input name="password" type="password" placeholder="输入会议密码" autoComplete="off" maxLength={128} />
          </Field>
          <Notice error>{error}</Notice>
          <button className="button primary" type="submit" disabled={busy}>{busy ? '正在加入…' : '加入会议'}</button>
        </form>
      </section>
      <footer className="landing-footer">参会者直接使用浏览器加入，无需注册。</footer>
    </main>
  )
}

function Login({ admin, onLogin }: { admin: boolean; onLogin: (account: Account) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const { account } = await api<{ account: Account }>('/api/auth/login', {
        username: String(form.get('username')).trim(),
        password: String(form.get('password')),
      })
      onLogin(account)
    } catch (error) {
      setError(messageFrom(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel login-panel">
      <h1>{admin ? '管理员登录' : '主持人登录'}</h1>
      <form className="form" onSubmit={submit}>
        <Field label="账号"><input name="username" autoComplete="username" required /></Field>
        <Field label="密码"><input name="password" type="password" autoComplete="current-password" required /></Field>
        <Notice error>{error}</Notice>
        <button className="button primary" type="submit" disabled={busy}>{busy ? '正在登录…' : '登录'}</button>
      </form>
    </section>
  )
}
