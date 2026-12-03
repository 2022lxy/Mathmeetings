import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'
import { api } from './api'
import { navigate } from './navigation'

// Remove the one-time host ticket before mounting the meeting UI or loading the RTC SDK.
async function openMeeting() {
  const ticket = new URLSearchParams(window.location.hash.slice(1)).get('host-entry')
  if (ticket) {
    window.history.replaceState(null, '', window.location.pathname)
    const { room } = await api<{ room: string }>('/api/launcher/enter', { ticket })
    navigate('room', room, true)
  }
  createRoot(document.getElementById('root')!).render(<App />)
}
void openMeeting().catch((error) => {
  document.getElementById('root')!.textContent = error instanceof Error ? error.message : '打开会议失败。'
})
