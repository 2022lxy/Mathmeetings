import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { AuditEvent, Host, Meeting, RtcApp } from '../../../packages/shared/src/index'
import { api } from './api'
import { displayDate, displayNumber, messageFrom } from './format'
import { Check, Field, Notice } from './ui'

const actionLabels: Record<string, string> = {
  'rtc_app.create': '新增 RTC 应用',
  'rtc_app.update': '修改 RTC 应用',
  'host.create': '新增主持人',
  'host.update': '修改主持人',
  'meeting.create': '创建会议',
  'meeting.start': '开始会议',
  'meeting.end': '结束会议',
  'settings.update': '修改系统设置',
}

export function AdminConsole() {
  const [apps, setApps] = useState<RtcApp[]>([])
  const [hosts, setHosts] = useState<Host[]>([])
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [maxDurationMinutes, setMaxDurationMinutes] = useState(180)
  const [selection, setSelection] = useState<string>()
  const [hostSelection, setHostSelection] = useState<string>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)

  async function refresh() {
    const [apps, hosts, meetings, audit, settings] = await Promise.all([
      api<{ apps: RtcApp[] }>('/api/admin/apps'),
      api<{ hosts: Host[] }>('/api/admin/hosts'),
      api<{ meetings: Meeting[] }>('/api/meetings'),
      api<{ events: AuditEvent[] }>('/api/admin/audit'),
      api<{ maxDurationMinutes: number }>('/api/admin/settings'),
    ])
    setApps(apps.apps)
    setHosts(hosts.hosts)
    setMeetings(meetings.meetings.sort((a, b) => b.startsAt - a.startsAt))
    setEvents(audit.events)
    setMaxDurationMinutes(settings.maxDurationMinutes)
  }

  useEffect(() => {
    refresh().catch((error) => setError(messageFrom(error)))
  }, [])

  const selected = apps.find((item) => item.id === selection)

  async function perform(action: () => Promise<void>, success: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(success)
      await refresh()
    } catch (error) {
      setError(messageFrom(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveApp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const freeMinutes = Number(form.get('freeMinutes'))
    const budgetMinutes = Number(form.get('budgetMinutes'))
    const allowOverage = form.has('allowOverage')
    const risk = budgetMinutes > (selected?.billing.budgetMinutes ?? 8000) || freeMinutes > (selected?.billing.freeMinutes ?? 10000)
      || (allowOverage && !selected?.allowOverage)
    if (risk && !window.confirm('此次调整可能增加费用风险。是否确认修改？')) return
    const accessKeyId = String(form.get('accessKeyId') ?? '').trim()
    const secretAccessKey = String(form.get('secretAccessKey') ?? '')
    const sessionToken = String(form.get('sessionToken') ?? '')
    const clearManagement = form.has('clearManagement')
    if (clearManagement && (accessKeyId || secretAccessKey || sessionToken)) {
      setError('请只选择清除管理凭证，或填写一组新的凭证。')
      return
    }
    if (!clearManagement && (accessKeyId || secretAccessKey || sessionToken) && (!accessKeyId || !secretAccessKey)) {
      setError('更新管理凭证需要同时填写 Access Key ID 和 Secret Access Key。')
      return
    }
    await perform(async () => {
      await api(selected ? '/api/admin/apps/' + encodeURIComponent(selected.id) : '/api/admin/apps', {
        name: String(form.get('name')).trim(),
        providerAppId: String(form.get('providerAppId')).trim(),
        appKey: String(form.get('appKey')) || undefined,
        owner: String(form.get('owner')).trim(),
        freeMinutes,
        warningMinutes: Number(form.get('warningMinutes')),
        budgetMinutes,
        enabled: form.has('enabled'),
        allowOverage,
        isDefault: form.has('enabled') && form.has('isDefault'),
        confirmBudget: risk,
        hostIds: form.getAll('hostIds').map(String),
        managementCredentials: clearManagement ? null
          : accessKeyId ? { accessKeyId, secretAccessKey, sessionToken: sessionToken || undefined } : undefined,
      }, selected ? 'PATCH' : 'POST')
      setSelection(undefined)
      setRevision((value) => value + 1)
    }, 'RTC 应用已保存。')
  }

  async function createHost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const element = event.currentTarget
    const form = new FormData(element)
    await perform(async () => {
      await api('/api/admin/hosts', {
        username: String(form.get('username')).trim(),
        password: String(form.get('password')),
      })
      element.reset()
    }, '主持人账号已创建。')
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    await perform(async () => {
      await api('/api/admin/settings', { maxDurationMinutes: Number(form.get('maxDurationMinutes')) }, 'PATCH')
    }, '系统设置已保存。')
  }

  return <>
    <div className="page-heading"><div><p className="eyebrow">系统设置</p><h1>管理后台</h1></div>
      <button className="button secondary" disabled={busy} onClick={() => void perform(async () => {}, '已刷新。')}>刷新数据</button>
    </div>
    <Notice error>{error}</Notice>
    <Notice>{notice}</Notice>
    <div className="console-grid admin-apps">
      <section className="panel console-panel">
        <h2>RTC 应用与预算</h2>
        <p className="muted">统计月份按北京时间计算，单位为人分钟。官方剩余额度未核实。火山引擎公布的 RTC 通话免费包标准为每个 AppID 每月 10,000 分钟。请在费用中心核对本应用权益。</p>
        <ul className="meeting-list">
          {!apps.length && <li className="muted">暂无 RTC 应用。</li>}
          {apps.map((app) => <li key={app.id}>
            <div className="list-heading">
              <div><h3>{app.name}</h3><p>{app.owner} · {app.providerAppId}</p></div>
              <span className={app.enabled ? 'state live' : 'state'}>{app.isDefault ? '默认 · ' : ''}{app.enabled ? '已启用' : '已停用'}</span>
            </div>
            <dl className="diagnostics">
              <div><dt>{app.billing.month} 本地估计</dt><dd>{displayNumber(app.billing.estimatedMinutes, 1)}</dd></div>
              <div><dt>配置免费额度</dt><dd>{app.billing.freeMinutes}</dd></div>
              <div><dt>月度安全预算</dt><dd>{app.billing.budgetMinutes}</dd></div>
              <div><dt>已签发且尚未到期的授权余量</dt><dd>{app.billing.outstandingGrantMinutes}</dd></div>
              <div><dt>会议预留</dt><dd>{displayNumber(app.billing.reservedMinutes, 1)}</dd></div>
              <div><dt>本地可用预算</dt><dd>{displayNumber(app.billing.availableMinutes, 1)}</dd></div>
              <div><dt>供应商确认</dt><dd>{displayNumber(app.billing.providerConfirmedMinutes, 1)}</dd></div>
              <div><dt>最终结算</dt><dd>{displayNumber(app.billing.settledMinutes, 1)}</dd></div>
            </dl>
            {app.billing.providerThrough != null && <p>供应商数据覆盖至 {displayDate(app.billing.providerThrough)}（不含该时刻）。</p>}
            {app.managementConfigured && <button disabled={busy} onClick={() => void perform(async () => {
              await api('/api/admin/apps/' + encodeURIComponent(app.id) + '/test-usage', {})
            }, '火山引擎已接受该 AppID 的 IAM 用量查询。媒体入会需另外实测。')}>测试官方用量查询权限</button>}
            <p>运行模式 {app.mode} · 最近一次官方用量同步 {app.lastSync ? displayDate(app.lastSync) : '暂无成功记录'}</p>
            <p>已结束、授权均已到期且尚未关闭预留的会议：{app.repairableCount ?? 0} 场，本月可释放 {app.billing.repairableMinutes ?? 0} 人分钟。</p>
            {Boolean(app.repairableCount) && <button disabled={busy} onClick={() => {
              if (window.confirm('备份数据库并关闭这些无效预留？已签发的用量记录会保留。')) void perform(async () => {
                await api('/api/admin/apps/' + encodeURIComponent(app.id) + '/repair', {confirm:true})
              }, '已重新核对预留。')
            }}>备份并修复无效预留</button>}
            <p>{app.managementConfigured ? '已配置供应商管理凭证' : '未配置供应商管理凭证'} · 更新于 {displayDate(app.updatedAt)}</p>
            {app.billing.warning && <p className="danger-text">已达到用量预警阈值。</p>}
            <button className="button small secondary" onClick={() => setSelection(app.id)}>编辑应用</button>
          </li>)}
        </ul>
      </section>
      <section className="panel console-panel">
        <div className="list-heading">
          <h2>{selected ? '编辑 RTC 应用' : '新增 RTC 应用'}</h2>
          {selected && <button className="text-button" onClick={() => setSelection(undefined)}>返回新增</button>}
        </div>
        <form key={selection ?? revision} className="form" onSubmit={saveApp}>
          <Field label="应用名称"><input name="name" defaultValue={selected?.name} required maxLength={100} /></Field>
          <Field label="AppID"><input name="providerAppId" defaultValue={selected?.providerAppId} required readOnly={Boolean(selected)} maxLength={64} /></Field>
          <Field label="RTC AppKey" hint={selected ? '保留现有密钥时留空。' : '只在服务端保存。'}><input type="password" name="appKey" autoComplete="new-password" required={!selected} maxLength={256} /></Field>
          <Field label="所属人或授权人"><input name="owner" defaultValue={selected?.owner} required maxLength={100} /></Field>
          <div className="columns three">
            <Field label="免费额度（分钟）"><input type="number" min={0} max={10000000} name="freeMinutes" defaultValue={selected?.billing.freeMinutes ?? 10000} required /></Field>
            <Field label="预警阈值（分钟）"><input type="number" min={0} max={10000000} name="warningMinutes" defaultValue={selected?.billing.warningMinutes ?? 7000} required /></Field>
            <Field label="安全预算（分钟）"><input type="number" min={0} max={10000000} name="budgetMinutes" defaultValue={selected?.billing.budgetMinutes ?? 8000} required /></Field>
          </div>
          <div className="check-row">
            <Check label="启用应用" name="enabled" defaultChecked={selected?.enabled ?? true} />
            <Check label="设为默认" name="isDefault" defaultChecked={selected?.isDefault} />
            <Check label="允许超免费额度" name="allowOverage" defaultChecked={selected?.allowOverage} />
          </div>
          <fieldset className="authorization-group">
            <legend>授权主持人</legend>
            {!hosts.length && <span className="muted">请先添加主持人。</span>}
            {hosts.map((host) => <label className="check" key={host.id}>
              <input type="checkbox" name="hostIds" value={host.id} defaultChecked={selected?.hostIds?.includes(host.id)} />{host.username}{!host.enabled && '（停用）'}
            </label>)}
          </fieldset>
          {selected?.providerAppId !== 'mock' && <details className="credential-details">
            <summary>供应商管理凭证</summary>
            <p className="muted">使用具有房间管理和用量查询权限的子账号。留空保留现有凭证。</p>
            <div className="form">
              <Field label="Access Key ID"><input name="accessKeyId" autoComplete="off" maxLength={256} /></Field>
              <Field label="Secret Access Key"><input type="password" name="secretAccessKey" autoComplete="new-password" maxLength={256} /></Field>
              <Field label="临时会话 Token"><input type="password" name="sessionToken" autoComplete="new-password" maxLength={4096} /></Field>
              {selected?.managementConfigured && <Check label="清除现有管理凭证" name="clearManagement" />}
            </div>
          </details>}
          <button type="submit" className="button primary" disabled={busy}>保存 RTC 应用</button>
        </form>
      </section>
    </div>
    <div className="console-grid">
      <section className="panel console-panel">
        <h2>主持人账号</h2>
        <form className="form" onSubmit={createHost}>
          <div className="columns">
            <Field label="新主持人账号"><input name="username" autoComplete="off" required /></Field>
            <Field label="初始密码"><input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></Field>
          </div>
          <button className="button primary" type="submit" disabled={busy}>添加主持人</button>
        </form>
        <ul className="meeting-list">
          {hosts.map((host) => <li key={host.id}>
            <div className="list-heading">
              <div><h3>{host.username}</h3><p>{host.enabled ? '已启用' : '已停用'}</p></div>
              <div className="button-row">
                <button className="button small secondary" disabled={busy} onClick={() => setHostSelection(hostSelection === host.id ? undefined : host.id)}>{hostSelection === host.id ? '取消' : '重设密码'}</button>
                <button className="button small secondary" disabled={busy} onClick={() => void perform(async () => {
                  await api('/api/admin/hosts/' + encodeURIComponent(host.id), { enabled: !host.enabled }, 'PATCH')
                }, '主持人状态已更新。')}>{host.enabled ? '停用' : '启用'}</button>
              </div>
            </div>
            {hostSelection === host.id && <form className="form" onSubmit={(event) => {
              event.preventDefault()
              const form = new FormData(event.currentTarget)
              void perform(async () => {
                await api('/api/admin/hosts/' + encodeURIComponent(host.id), { password: String(form.get('password')) }, 'PATCH')
                setHostSelection(undefined)
              }, '主持人密码已更新。')
            }}>
              <Field label={host.username + ' 的新密码'}><input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></Field>
              <button type="submit" className="button small primary" disabled={busy}>保存密码</button>
            </form>}
          </li>)}
        </ul>
      </section>
      <section className="panel console-panel">
        <h2>系统配置与备份</h2>
        <form className="form" onSubmit={saveSettings}>
          <Field label="单场最长分钟数"><input name="maxDurationMinutes" type="number" min={1} max={360} value={maxDurationMinutes || ''} onChange={(event) => setMaxDurationMinutes(Number(event.target.value))} required /></Field>
          <button className="button primary" type="submit" disabled={busy}>保存系统配置</button>
        </form>
        <p className="muted">备份、恢复和交接由管理员在部署服务器执行。</p>
        <a className="text-button" href="https://github.com/2022lxy/Mathmeetings/blob/main/docs/OPERATIONS.md" target="_blank" rel="noreferrer">查看运维手册</a>
      </section>
    </div>
    <div className="console-grid">
      <section className="panel console-panel">
        <h2>运行与历史会议</h2>
        {!meetings.length && <p className="muted">暂无会议记录。</p>}
        <ul className="meeting-list">
          {meetings.map((meeting) => <li className="list-heading" key={meeting.id}>
            <div><h3>{meeting.name}</h3><p>{displayDate(meeting.startedAt ?? meeting.startsAt)}</p></div>
            <span className={meeting.state === 'live' ? 'state live' : 'state'}>{meeting.state === 'live' ? '进行中' : meeting.state === 'ended' ? '已结束' : '待开始'}</span>
          </li>)}
        </ul>
      </section>
      <section className="panel console-panel">
        <h2>安全审计</h2>
        {!events.length && <p className="muted">暂无审计事件。</p>}
        <ul className="meeting-list audit-list">
          {events.map((event) => <li key={event.id}>
            <div className="list-heading"><strong>{actionLabels[event.action] ?? event.action}</strong><small>{displayDate(event.at)}</small></div>
            <p>{event.actor} · {event.target}</p>
          </li>)}
        </ul>
      </section>
    </div>
  </>
}
