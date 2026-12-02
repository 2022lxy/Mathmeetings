(() => {
  'use strict'

  const byId = (id) => document.getElementById(id)
  const stage = byId('stage')
  const status = byId('meeting-status')
  const clock = byId('clock')
  const microphone = byId('microphone')
  const hand = byId('hand')
  const share = byId('share')
  const end = byId('end')
  const restart = byId('restart')
  const fullscreen = byId('fullscreen')
  const membersTab = byId('members-tab')
  const chatTab = byId('chat-tab')
  const messages = byId('messages')
  const chatInput = byId('chat-input')
  const send = byId('send')
  const feedback = byId('feedback')
  const theme = byId('theme')
  let started = Date.now()
  let active = true
  let muted = true
  let raised = false
  let sharing = false
  let selectedTab = 'members'

  function writeMessage(author, message) {
    const item = document.createElement('li')
    const name = document.createElement('strong')
    const text = document.createElement('p')
    name.textContent = author
    text.textContent = message
    item.append(name, text)
    messages.append(item)
    messages.scrollTop = messages.scrollHeight
  }

  function updateClock() {
    if (!active) return
    const elapsed = Math.floor((Date.now() - started) / 1000)
    const minutes = String(Math.floor(elapsed / 60)).padStart(2, '0')
    const seconds = String(elapsed % 60).padStart(2, '0')
    clock.textContent = minutes + ':' + seconds
    clock.dateTime = 'PT' + elapsed + 'S'
  }

  function render() {
    status.classList.toggle('ended', !active)
    status.lastElementChild.textContent = active ? '模拟会议进行中' : '演示已结束'
    for (const control of [microphone, hand, share, end, send, chatInput]) control.disabled = !active
    microphone.textContent = muted ? '打开麦克风' : '关闭麦克风'
    microphone.setAttribute('aria-pressed', String(!muted))
    hand.textContent = raised ? '放下手' : '举手'
    hand.setAttribute('aria-pressed', String(raised))
    share.textContent = sharing ? '停止共享' : '共享示例文档'
    share.setAttribute('aria-pressed', String(sharing))

    byId('self-status').textContent = active
      ? [muted ? '麦克风已关闭' : '麦克风已打开', raised ? '已举手' : '', sharing ? '共享中' : ''].filter(Boolean).join(' · ')
      : '已退出演示'
    byId('stage-empty').hidden = sharing
    byId('document').hidden = !sharing
    byId('stage-title').textContent = active ? '当前没有共享画面' : '演示已结束'
    byId('stage-hint').textContent = active
      ? '选择「共享示例文档」可查看模拟报告画面。'
      : '重新开始会开启一场新的模拟会议。'
    restart.hidden = active
    fullscreen.hidden = !sharing || !document.fullscreenEnabled

    membersTab.setAttribute('aria-pressed', String(selectedTab === 'members'))
    chatTab.setAttribute('aria-pressed', String(selectedTab === 'chat'))
    byId('members-panel').hidden = selectedTab !== 'members'
    byId('chat-panel').hidden = selectedTab !== 'chat'
    updateClock()
  }

  function reset() {
    active = true
    started = Date.now()
    muted = true
    raised = false
    sharing = false
    selectedTab = 'members'
    chatInput.value = ''
    messages.replaceChildren()
    writeMessage('林同学（模拟）', '讨论班开始了，大家好。')
    render()
  }

  function chooseTab(tab) {
    selectedTab = tab
    render()
    if (tab === 'chat') messages.scrollTop = messages.scrollHeight
  }

  function applyTheme(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    theme.textContent = dark ? '切换浅色主题' : '切换深色主题'
  }

  function leaveFullscreen() {
    if (document.fullscreenElement === stage) return document.exitFullscreen()
    return Promise.resolve()
  }

  theme.addEventListener('click', () => applyTheme(document.documentElement.dataset.theme !== 'dark'))
  membersTab.addEventListener('click', () => chooseTab('members'))
  chatTab.addEventListener('click', () => chooseTab('chat'))
  microphone.addEventListener('click', () => {
    muted = !muted
    feedback.textContent = muted ? '模拟麦克风已关闭。' : '已模拟打开麦克风。'
    render()
  })
  hand.addEventListener('click', () => {
    raised = !raised
    feedback.textContent = raised ? '你已举手。' : '你已放下手。'
    render()
  })
  share.addEventListener('click', () => {
    sharing = !sharing
    if (!sharing) void leaveFullscreen().catch(() => undefined)
    feedback.textContent = sharing ? '正在模拟共享示例讲义。' : '已停止模拟共享。'
    render()
  })
  end.addEventListener('click', () => {
    updateClock()
    active = false
    sharing = false
    raised = false
    muted = true
    void leaveFullscreen().catch(() => undefined)
    feedback.textContent = '已结束当前浏览器中的演示。'
    render()
    restart.focus()
  })
  restart.addEventListener('click', () => {
    reset()
    feedback.textContent = '已开始新的模拟会议。'
    microphone.focus()
  })
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await leaveFullscreen()
      else await stage.requestFullscreen()
    } catch {
      feedback.textContent = '当前浏览器无法开启全屏。'
    }
  })
  document.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = document.fullscreenElement === stage ? '退出全屏' : '全屏'
  })
  byId('chat-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const message = chatInput.value.trim()
    if (!active || !message) return
    writeMessage('你', message)
    chatInput.value = ''
    chatInput.focus()
  })

  applyTheme(window.matchMedia('(prefers-color-scheme: dark)').matches)
  reset()
  window.setInterval(updateClock, 1000)
})()
