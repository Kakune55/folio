import { formatTrafficReset } from '../../services/traffic'
import { SettingsHeader } from './SettingsHeader'
import { useRef, useState, useSyncExternalStore } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, UserRound, HardDrive, ArrowDownUp, ShieldCheck, Database, AppWindow, Copy, Trash2, RefreshCw, Search, X } from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import { DialogContent, DialogExitSnapshot } from '../../components/ui/dialog-content'
import { Button } from '../../components/ui/button'
import { api } from '../../services/api'
import type { AccessToken, Principal, TokenPermissions, TrafficUsage } from '../../services/api'
import { formatBytes } from '../../services/format'
import { notify } from '../../stores/notifications'
import type { createImageTrust } from '../../stores/image-trust'
import { DataPanel } from './DataPanel'

const sections = [{ key: 'account', name: '账号', icon: UserRound }, { key: 'storage', name: '存储', icon: HardDrive }, { key: 'traffic', name: '流量', icon: ArrowDownUp }, { key: 'privacy', name: '隐私', icon: ShieldCheck }, { key: 'data', name: '数据', icon: Database }, { key: 'applications', name: '应用', icon: AppWindow }]
export function UserSettings({ principal, imageTrust }: { principal: Principal; imageTrust: ReturnType<typeof createImageTrust> }) {
  const [params, setParams] = useSearchParams()
  const usage = useQuery({ queryKey: ['usage', principal.workspaceId], queryFn: api.usage, retry: false })
  const traffic = usage.data?.traffic?.quota ? usage.data.traffic : undefined
  const visible = sections.filter(s => s.key !== 'traffic' || traffic)
  const page = params.get('tab') === 'traffic' && usage.isPending ? 'traffic' : visible.some(s => s.key === params.get('tab')) ? params.get('tab') : 'account'
  return <main className="settings-page user-settings">
    <SettingsHeader principal={principal} page="user" />
    <div className="settings-layout"><aside className="settings-nav"><h1>用户设置</h1><nav aria-label="用户设置">{visible.map(({ key, name, icon: Icon }) => <button key={key} aria-current={page === key ? 'page' : undefined} onClick={() => setParams({ tab: key })}><Icon size={17} />{name}</button>)}</nav></aside>
      <div className="user-settings-body">{page === 'account' ? <AccountPanel principal={principal} /> : page === 'storage' ? <StoragePanel workspaceId={principal.workspaceId} /> : page === 'traffic' ? traffic && <TrafficPanel traffic={traffic} refresh={() => void usage.refetch()} busy={usage.isFetching} /> : page === 'privacy' ? <PrivacyPanel imageTrust={imageTrust} /> : page === 'data' ? <DataPanel principal={principal} /> : <ApplicationsPanel />}</div>
    </div>
  </main>
}
function AccountPanel({ principal }: { principal: Principal }) {
  const [oldPassword, setOld] = useState(''), [password, setPassword] = useState(''), [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const lock = useRef(false)
  return <section className="setting-panel" aria-labelledby="account-heading"><h2 id="account-heading">账号</h2><div className="setting-panel-content"><p className="account-identity">{principal.username}<span>{principal.admin ? '管理员' : '用户'}</span></p><h3>修改密码</h3><p className="setting-description">修改后将退出所有登录，并撤销全部 Access Token。</p>
    <form className="account-password-form" onSubmit={async e => {
      e.preventDefault(); if (lock.current) return; setError(''); if (new TextEncoder().encode(password).length < 8 || new TextEncoder().encode(password).length > 1024) { setError(new TextEncoder().encode(password).length < 8 ? '密码至少 8 位' : '密码过长'); return }; if (password !== confirm) { setError('两次输入的新密码不一致'); return }
      lock.current = true; setBusy(true)
      try { await api.changePassword(oldPassword, password); setOld(''); setPassword(''); setConfirm(''); window.dispatchEvent(new CustomEvent('folio:unauthenticated', { detail: { reason: 'password_changed' } })) }
      catch (e) { setError(e instanceof Error ? e.message : '修改失败，请重试') } finally { lock.current = false; setBusy(false) }
    }}><label htmlFor="account-old">原密码</label><input id="account-old" type="password" autoComplete="current-password" value={oldPassword} onChange={e => setOld(e.target.value)} required maxLength={1024} disabled={busy} />
      <label htmlFor="account-new">新密码</label><input id="account-new" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required maxLength={1024} disabled={busy} />
      <label htmlFor="account-confirm">确认新密码</label><input id="account-confirm" type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} required maxLength={1024} disabled={busy} />
      {error && <p role="alert" className="form-error">{error}</p>}<Button variant="primary" type="submit" disabled={busy}>{busy ? '正在修改…' : '修改密码'}</Button>
    </form>
  </div></section>
}
const categories: Record<string, string> = { documents: '文档', images: '图片', media: '音视频', other: '其他文件', trash: '回收站', shares: '分享快照', index: '搜索索引', history: '历史快照' }
function StoragePanel({ workspaceId }: { workspaceId: string }) {
  const details = useQuery({ queryKey: ['storage-details'], queryFn: api.storageDetails, retry: false, staleTime: 0 })
  const usage = useQuery({ queryKey: ['usage', workspaceId], queryFn: api.usage, retry: false })
  const refresh = () => Promise.all([details.refetch(), usage.refetch()])
  const value = details.data
  const quotaCategories = value?.categories.filter(c => c.key !== 'history') ?? []
  return <section className="setting-panel" aria-labelledby="storage-heading"><div className="setting-panel-heading"><h2 id="storage-heading">存储</h2><Button aria-label="刷新存储统计" disabled={details.isFetching || usage.isFetching} onClick={() => void refresh()}><RefreshCw size={16} />刷新</Button></div><div className="setting-panel-content">
    {details.isPending && <p role="status">正在统计存储用量…</p>}{(details.error || usage.error) && <p role="alert" className="form-error">统计失败：{(details.error ?? usage.error)?.message} <Button onClick={() => void refresh()}>重试</Button></p>}
    {value && <><div className="storage-total"><strong>{formatBytes(value.used)}</strong><span>已使用，共 {formatBytes(value.quota)}</span></div>{value.used >= value.quota && <p className="form-error">{value.used > value.quota ? '已超出配额' : '配额已用满'}</p>}
      <div className="storage-composition" role="img" aria-label={`存储构成（计入配额）：${quotaCategories.map(c => `${categories[c.key]} ${formatBytes(c.bytes)}`).join('，')}，可用 ${formatBytes(Math.max(0, value.quota - value.used))}`}>{quotaCategories.filter(c => c.bytes > 0).map(c => <span key={c.key} className={`storage-color-${c.key}`} style={{ width: `${c.bytes / Math.max(value.quota, value.used, 1) * 100}%` }} />)}</div>
      <p className="setting-description">可用 {formatBytes(Math.max(0, value.quota - value.used))}{details.isFetching ? ' · 正在更新…' : ''}</p>
      <ul className="storage-categories">{value.categories.map(c => <li key={c.key}><span><i className={`storage-color-${c.key}`} />{categories[c.key]}</span><strong>{formatBytes(c.bytes)}</strong></li>)}</ul>
    </>}
  </div></section>
}

const trafficCategories = [ ['notes', '笔记', 'documents'], ['attachments', '附件', 'images'], ['shares', '分享', 'shares'], ['exports', '导出', 'other'], ['api', 'API', 'index'] ] as const
function TrafficPanel({ traffic, refresh, busy }: { traffic: TrafficUsage; refresh: () => void; busy: boolean }) {
  const total = Math.max(traffic.quota, traffic.used, 1)
  return <section className="setting-panel" aria-labelledby="traffic-heading"><div className="setting-panel-heading"><h2 id="traffic-heading">本周流量</h2><Button aria-label="刷新流量统计" disabled={busy} onClick={refresh}><RefreshCw size={16} />刷新</Button></div><div className="setting-panel-content">
    <div className="storage-total"><strong>{formatBytes(traffic.used)}</strong><span>已使用，共 {formatBytes(traffic.quota)}</span></div>
    <div className="storage-composition" role="progressbar" aria-label="本周流量使用率" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(100, traffic.used / traffic.quota * 100) * 10) / 10}>{trafficCategories.filter(([key]) => traffic.categories[key] > 0).map(([key, , color]) => <span key={key} className={`storage-color-${color}`} style={{ width: `${traffic.categories[key] / total * 100}%` }} />)}</div>
    <p className="setting-description">可用 {formatBytes(Math.max(0, traffic.quota - traffic.used))} · 于 {formatTrafficReset(traffic.resetAt)} 后重置</p>
    <ul className="storage-categories">{trafficCategories.map(([key, label, color]) => <li key={key}><span><i className={`storage-color-${color}`} />{label}</span><strong>{formatBytes(traffic.categories[key])}</strong></li>)}</ul>
  </div></section>
}
function PrivacyPanel({ imageTrust }: { imageTrust: ReturnType<typeof createImageTrust> }) {
  const hosts = useSyncExternalStore(imageTrust.subscribe, imageTrust.snapshot)
  const [filter, setFilter] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const showFilter = hosts.length >= 6
  const visibleHosts = showFilter ? hosts.filter(host => host.includes(filter.trim().toLowerCase())) : hosts
  return <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
    <section className="setting-panel" aria-labelledby="privacy-heading">
      <h2 id="privacy-heading" ref={heading} tabIndex={-1}>隐私</h2>
      <div className="setting-panel-content privacy-panel-content">
        <h3 id="image-hosts-heading">自动加载外部图片的域名</h3>
        {showFilter && <div className="user-search"><Search size={17} /><input type="search" aria-label="筛选域名" placeholder="筛选域名" value={filter} onChange={event => setFilter(event.target.value)} /></div>}
        {visibleHosts.length ? <ul className="image-host-list" aria-labelledby="image-hosts-heading">{visibleHosts.map(host => <li key={host}>
          <code title={host}>{host}</code><Button size="icon" aria-label={`移除 ${host}`} onClick={() => imageTrust.remove(host)}><X size={16} /></Button>
        </li>)}</ul> : <p className="muted">暂无</p>}
        {hosts.length > 0 && <div className="dialog-actions"><Dialog.Trigger asChild><Button variant="outline" className="destructive">全部移除</Button></Dialog.Trigger></div>}
      </div>
    </section>
    <Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content" onCloseAutoFocus={event => {
      if (imageTrust.snapshot().length === 0) { event.preventDefault(); heading.current?.focus({ preventScroll: true }) }
    }}>
      <Dialog.Title>全部移除</Dialog.Title>
      <DialogExitSnapshot open={confirmOpen}><Dialog.Description>将移除 {hosts.length} 个域名。</Dialog.Description></DialogExitSnapshot>
      <div className="dialog-actions">
        <Dialog.Close asChild><Button variant="outline">取消</Button></Dialog.Close>
        <Dialog.Close asChild><Button variant="outline" className="destructive" onClick={imageTrust.clear}>移除</Button></Dialog.Close>
      </div>
    </DialogContent></Dialog.Portal>
  </Dialog.Root>
}
const permissionNames = { files: '文件', search: '搜索', trash: '回收站' }
const permissionText = { none: '无权限', read: '只读', write: '读写' }
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString('zh-CN')
function ApplicationsPanel() {
  const client = useQueryClient()
  const tokens = useQuery({ queryKey: ['access-tokens'], queryFn: api.tokens, retry: false, refetchOnWindowFocus: false, refetchInterval: 60_000 })
  const [name, setName] = useState(''), [days, setDays] = useState('30')
  const [customDays, setCustomDays] = useState('')
  const [permissions, setPermissions] = useState<TokenPermissions>({ files: 'read', search: 'read', trash: 'none' })
  const [secret, setSecret] = useState(''), [copied, setCopied] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [remove, setRemove] = useState<AccessToken | null>(null)
  const secretInput = useRef<HTMLInputElement>(null), lock = useRef(false)
  const refresh = () => client.invalidateQueries({ queryKey: ['access-tokens'] })
  return <><section className="setting-panel" aria-labelledby="applications-heading"><div className="setting-panel-heading token-panel-heading"><h2 id="applications-heading">管理 Access Token</h2><div className="token-guide-actions"><MCPGuide /><Link className="button button-ghost" to="/api-docs">API 文档</Link></div></div><div className="setting-panel-content">
    {tokens.isPending && <p role="status">正在读取令牌…</p>}{tokens.error && <p role="alert" className="form-error">{tokens.error.message} <Button onClick={() => void tokens.refetch()}>重试</Button></p>}
    <ul className="access-token-list">{tokens.data?.entries.map(t => <li key={t.id}><KeyRound size={23} /><div className="access-token-info"><strong>{t.name}</strong><p><code>{t.prefix}…</code> · 创建于 {date(t.createdAt)}</p><p>{t.lastUsedAt ? `最近使用 ${date(t.lastUsedAt)}` : '尚未使用'} · {t.expiresAt ? `${date(t.expiresAt)} 到期${t.expiresAt <= tokens.dataUpdatedAt / 1000 ? '（已过期）' : ''}` : '永不过期'}</p><p>{(Object.keys(permissionNames) as (keyof TokenPermissions)[]).map(k => `${permissionNames[k]}：${permissionText[t.permissions[k]]}`).join(' · ')}</p></div><Button className="token-delete" aria-label={`删除令牌 ${t.name}`} onClick={() => { setError(''); setRemove(t) }}><Trash2 size={15} />删除</Button></li>)}</ul>
    {tokens.data?.entries.length === 0 && <p className="token-empty">尚未创建访问令牌。</p>}
  </div></section>
  <section className="setting-panel" aria-labelledby="token-create-heading"><h2 id="token-create-heading">生成新的令牌</h2><div className="setting-panel-content">
    {secret ? <div className="token-result"><p role="status">令牌已生成。完整令牌仅在此显示，请立即保存。</p><label htmlFor="token-secret">Access Token</label><div className="token-secret-row"><input ref={secretInput} id="token-secret" value={secret} readOnly autoComplete="off" spellCheck={false} onFocus={e => e.target.select()} /><Button aria-label="复制令牌" onClick={async () => { try { await navigator.clipboard.writeText(secret); setCopied(true); setError('') } catch { secretInput.current?.focus(); secretInput.current?.select(); setError('复制失败，请手动复制上方令牌。') } }}><Copy size={16} />{copied ? '已复制' : '复制'}</Button></div><p className="setting-description">请求头：<code>Authorization: Bearer &lt;Access Token&gt;</code></p><Button variant="outline" onClick={() => { setSecret(''); setCopied(false); setError('') }}>我已保存</Button></div> : <form onSubmit={async e => {
      e.preventDefault(); if (lock.current) return; setError('')
      const duration = Number(days === 'custom' ? customDays : days)
      if (days !== '0' && (!Number.isInteger(duration) || duration < 1 || duration > 366)) { setError('有效期须为 1–366 天的整数。'); return }
      lock.current = true; setBusy(true)
      try { const result = await api.createToken(name, days === '0' ? 0 : Math.floor(Date.now() / 1000) + duration * 86400, permissions); setSecret(result.token); setName(''); await refresh() }
      catch (e) { setError(`${e instanceof Error ? e.message : '生成失败'}。若响应中断，请刷新令牌列表核对；无法取回的令牌可删除后重新生成。`) } finally { lock.current = false; setBusy(false) }
    }}><label htmlFor="token-name">令牌名称</label><input id="token-name" placeholder="例如：笔记归档脚本" value={name} onChange={e => setName(e.target.value)} maxLength={80} required disabled={busy} /><label htmlFor="token-expiry">有效期</label><select id="token-expiry" value={days} onChange={e => setDays(e.target.value)} disabled={busy}><option value="1">1 天</option><option value="7">7 天</option><option value="14">14 天</option><option value="30">30 天</option><option value="90">90 天</option><option value="180">180 天</option><option value="365">365 天</option><option value="0">永不过期</option><option value="custom">自定义</option></select>
      {days === 'custom' && <><label htmlFor="token-custom-days">自定义天数</label><input id="token-custom-days" type="number" inputMode="numeric" min={1} max={366} step={1} value={customDays} onChange={e => setCustomDays(e.target.value)} placeholder="例如：45" aria-describedby="token-custom-days-hint" required disabled={busy} /><p id="token-custom-days-hint" className="setting-description">1–366 天，从生成时起按每 24 小时计算。</p></>}
      <fieldset className="token-permissions" disabled={busy}><legend>API 访问权限</legend><div className="token-permission-head" aria-hidden="true"><span>资源</span><span>无权限</span><span>只读</span><span>读写</span></div>{(Object.keys(permissionNames) as (keyof TokenPermissions)[]).map(k => <div className="token-permission-row" key={k} role="group" aria-label={`${permissionNames[k]}权限`}><span>{permissionNames[k]}</span>{(['none', 'read', 'write'] as const).map(v => <label key={v}><input type="radio" name={`permission-${k}`} aria-label={`${permissionNames[k]}${permissionText[v]}`} checked={permissions[k] === v} onChange={() => setPermissions({ ...permissions, [k]: v })} /><span className="sr-only">{permissionText[v]}</span></label>)}</div>)}</fieldset>
      <p className="setting-description">令牌不能管理账号、系统设置、其他令牌或公开分享，也不能永久删除回收站文件。</p><Button variant="primary" type="submit" disabled={busy || Object.values(permissions).every(p => p === 'none')}>{busy ? '正在生成…' : '生成令牌'}</Button>
    </form>}
    {error && !remove && <p className="form-error" role="alert">{error}</p>}
  </div></section>
  <Dialog.Root open={!!remove} onOpenChange={open => { if (!open && !busy) { setRemove(null); setError('') } }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content"><Dialog.Title>删除访问令牌</Dialog.Title><Dialog.Description>删除“{remove?.name}”后，使用此令牌的应用将无法继续访问 API。</Dialog.Description>{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={() => { setRemove(null); setError('') }}>取消</Button><Button variant="outline" className="token-delete" disabled={busy} onClick={async () => { if (!remove || lock.current) return; lock.current = true; setBusy(true); setError(''); try { await api.deleteToken(remove.id); setRemove(null); await refresh() } catch (e) { setError(e instanceof Error ? e.message : '删除失败，请重试') } finally { lock.current = false; setBusy(false) } }}>{busy ? '正在删除…' : '确认删除'}</Button></div></DialogContent></Dialog.Portal></Dialog.Root>
  </>
}

function MCPGuide() {
  const endpoint = new URL('/mcp', window.location.origin).href
  const prompt = `请按 ${new URL('/api/v1/agent.md', window.location.origin).href} 为当前客户端接入 Folio MCP，并指引用户配置认证信息。`
  const configuration = JSON.stringify({ mcpServers: { folio: { type: 'http', url: endpoint, headers: { Authorization: 'Bearer <Access Token>' } } } }, null, 2)
  const [error, setError] = useState('')
  const address = useRef<HTMLInputElement>(null)
  const configurationBlock = useRef<HTMLPreElement>(null)
  const promptBlock = useRef<HTMLPreElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const copyBlock = async (kind: 'config' | 'prompt') => {
    try { await navigator.clipboard.writeText(kind === 'config' ? configuration : prompt); notify.success(kind === 'config' ? 'JSON 配置已复制，请替换令牌占位符。' : '接入指引已复制，不含令牌。'); setError('') }
    catch {
      const block = kind === 'config' ? configurationBlock.current : promptBlock.current
      if (block) {
        block.focus()
        const range = document.createRange()
        range.selectNodeContents(block)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
      setError(kind === 'config' ? '复制失败，请手动复制已选中的 JSON 配置。' : '复制失败，请手动复制已选中的接入指引。')
    }
  }
  return <Dialog.Root onOpenChange={() => { setError('') }}>
    <Dialog.Trigger asChild><Button>MCP 指南</Button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><DialogContent className="dialog-content mcp-guide" onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus({ preventScroll: true }) }}>
      <Dialog.Title ref={heading} tabIndex={-1}>MCP 快速配置</Dialog.Title>
      <h3>一句话接入</h3>
      <pre ref={promptBlock} tabIndex={0} aria-label="一句话接入指引"><code>{prompt}</code></pre>
      <Button variant="outline" onClick={() => void copyBlock('prompt')}><Copy size={16} />复制接入指引</Button>
      <details><summary>手动配置与 JSON 导入</summary>
      <ol className="mcp-guide-steps">
        <li><h3>生成专用令牌</h3><p>在本页为客户端单独生成令牌并配置相关权限。</p></li>
        <li><h3>添加远程 MCP 服务</h3><p>协议 <code>Streamable HTTP</code>，连接地址：</p>
          <label className="sr-only" htmlFor="mcp-endpoint">MCP 连接地址</label><div className="token-secret-row"><input ref={address} id="mcp-endpoint" readOnly value={endpoint} spellCheck={false} onFocus={e => e.target.select()} /><Button aria-label="复制 MCP 地址" onClick={async () => { try { await navigator.clipboard.writeText(endpoint); notify.success('MCP 地址已复制。'); setError('') } catch { address.current?.focus(); address.current?.select(); setError('复制失败，请手动复制上方地址。') } }}><Copy size={16} />复制</Button></div>
        </li>
        <li><h3>配置认证请求头</h3><pre><code>{'Authorization: Bearer <Access Token>'}</code></pre><p>将 <code>&lt;Access Token&gt;</code> 替换为刚生成的完整令牌，<code>Bearer</code> 后保留一个空格。填在客户端的请求头或安全凭据配置中，不要放入 URL、聊天或工具参数。各客户端配置字段可能不同。</p></li>
        <li><h3>连接并发现工具</h3><p>保存后连接或刷新工具列表，即可发现当前权限允许的工具。</p></li>
      </ol>
      <h3>JSON 快速配置</h3>
      <p>适用于 mcpServers 格式的客户端；导入前替换 &lt;Access Token&gt;，具体字段以客户端要求为准，合并 folio 条目，不覆盖其他服务。</p>
      <pre ref={configurationBlock} tabIndex={0} aria-label="MCP JSON 配置"><code>{configuration}</code></pre>
      <Button variant="outline" onClick={() => void copyBlock('config')}><Copy size={16} />复制 JSON 配置</Button>
      </details>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions"><Dialog.Close asChild><Button variant="outline">关闭</Button></Dialog.Close></div>
    </DialogContent></Dialog.Portal>
  </Dialog.Root>
}
