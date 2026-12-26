import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { OfflineBanner } from '../../components/ui/offline-banner'
import { api } from '../../services/api'
import type { Principal } from '../../services/api'

const usernameKey = 'folio.lastUsername'

export function Login({ onLogin, expired, notice = '' }: { onLogin: (principal: Principal) => void; expired: boolean; notice?: string }) {
  const [username, setUsername] = useState(() => {
    try { return localStorage.getItem(usernameKey) ?? '' }
    catch { return '' }
  })
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <main className="login-page"><OfflineBanner /><form className="login-form" onSubmit={async (event) => {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const principal = await api.login(username, password)
      try { localStorage.setItem(usernameKey, principal.username) }
      catch { console.warn('浏览器无法保存上次登录的账号') }
      setPassword('')
      onLogin(principal)
    }
    catch (problem) { setError(problem instanceof Error ? problem.message : '登录失败') }
    finally { setBusy(false) }
  }}><div className="login-brand"><span className="brand-mark">f</span> Folio</div>
    <h1>{expired || notice ? '重新登录' : '登录'}</h1>
    {notice && <p role="status">{notice}</p>}
    {expired && <p>当前页面的草稿与待确认附件仍保留。</p>}
    <label htmlFor="username">账号</label><input id="username" name="username" value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={64} autoComplete="username" autoFocus={!username} />
    <label htmlFor="password">密码</label><input id="password" name="password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required autoFocus={!!username} maxLength={1024} />
    {error && <p className="form-error" role="alert">{error}</p>}
    <Button variant="primary" className="login-submit" type="submit" disabled={busy}>{busy ? '正在登录…' : '进入工作区'}</Button>
  </form></main>
}
