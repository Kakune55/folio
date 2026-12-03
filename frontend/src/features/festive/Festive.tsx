import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAppearance } from '../../stores/appearance'
import { resolveFestival, type FestivalId } from './festivals'
import './festive.css'

// 每小时重新判断一次，跨日时自动切换；装饰只在工作台渲染。
export function useFestival() {
  const setting = useAppearance(state => state.festival)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 3_600_000); return () => clearInterval(timer) }, [])
  const festival = resolveFestival(setting, now)
  useEffect(() => {
    if (!festival) return
    document.documentElement.dataset.festival = festival
    return () => { delete document.documentElement.dataset.festival }
  }, [festival])
  return festival
}

/* ---------- 顶栏挂饰 ---------- */

const Bulb = ({ tone }: { tone: number }) => <svg viewBox="0 0 12 20" className={`fx-bulb fx-tone-${tone}`}>
  <rect x="3.5" y="0" width="5" height="5" rx="1" className="fx-socket" />
  <path d="M6 4.5c3.6 0 5 4.6 5 8.2C11 16.6 8.8 19.5 6 19.5S1 16.6 1 12.7C1 9.1 2.4 4.5 6 4.5Z" className="fx-glass" />
  <ellipse cx="4.2" cy="10.5" rx="1.2" ry="2.6" className="fx-shine" />
</svg>

const Lantern = ({ round }: { round?: boolean }) => <svg viewBox="0 0 22 34" className="fx-lantern-svg">
  <path d="M11 0v4" className="fx-cord" />
  <rect x="6" y="3.5" width="10" height="3" rx="1" className="fx-gold" />
  {round
    ? <circle cx="11" cy="15.5" r="9" className="fx-body" />
    : <ellipse cx="11" cy="15.5" rx="10" ry="9" className="fx-body" />}
  <path d={round ? 'M11 6.5v18M6.5 8.2c-2.6 4.6-2.6 10 0 14.6M15.5 8.2c2.6 4.6 2.6 10 0 14.6' : 'M11 6.5v18M6 7.6c-3 5-3 10.8 0 15.8M16 7.6c3 5 3 10.8 0 15.8'} className="fx-rib" />
  <rect x="6" y="24" width="10" height="3" rx="1" className="fx-gold" />
  <path d="M8.5 27v6M11 27v7M13.5 27v6" className="fx-tassel" />
</svg>

const Bat = () => <svg viewBox="0 0 28 14" className="fx-bat-svg">
  <path d="M14 4c-1 0-1.6.7-1.8 1.6L11 4.2C9 6 5.5 5.4 4 3.5c.5 2.2-.4 3.8-2 4.4 2.8.4 4.6 2 5.2 4 .9-1.4 2.8-2 4.4-1.3.4 1.3 1.3 2.4 2.4 3.2 1.1-.8 2-1.9 2.4-3.2 1.6-.7 3.5-.1 4.4 1.3.6-2 2.4-3.6 5.2-4-1.6-.6-2.5-2.2-2-4.4C22.5 5.4 19 6 17 4.2l-1.2 1.4C15.6 4.7 15 4 14 4Z" className="fx-bat-body" />
  <circle cx="13" cy="6.6" r=".55" className="fx-eye" /><circle cx="15" cy="6.6" r=".55" className="fx-eye" />
</svg>

const Pennant = ({ tone }: { tone: number }) => <svg viewBox="0 0 16 20" className={`fx-pennant fx-tone-${tone}`}>
  <path d="M0 0h16L8 19Z" className="fx-flag" />
  <path d="M2.5 3.5h11" className="fx-flag-stripe" />
  <circle cx="8" cy="9" r="1.6" className="fx-flag-dot" />
</svg>

const Pumpkin = ({ glow }: { glow?: boolean }) => <g>
    <path d="M90 46c-1-12 3-22 12-28l6 5c-7 5-10 13-10 23Z" className="fx-stem" />
    <path d="M100 26c10-8 24-6 30 2-10 2-20 4-28 0Z" className="fx-vine-leaf" />
    <path d="M120 30c8 4 10 12 6 18" className="fx-vine" />
    <ellipse cx="54" cy="104" rx="34" ry="46" className="fx-lobe-dark" />
    <ellipse cx="126" cy="104" rx="34" ry="46" className="fx-lobe-dark" />
    <ellipse cx="70" cy="102" rx="34" ry="52" className="fx-lobe" />
    <ellipse cx="110" cy="102" rx="34" ry="52" className="fx-lobe" />
    <ellipse cx="90" cy="100" rx="28" ry="55" className="fx-lobe-light" />
    <path d="M74 54c-8 14-10 62 0 96M106 54c8 14 10 62 0 96" className="fx-groove" />
    <g className={glow ? 'fx-carve fx-flicker' : 'fx-carve'}>
      <path d="M58 86l18 0-9-16Z" /><path d="M104 86l18 0-9-16Z" />
      <path d="M84 100l6-9 6 9Z" />
      <path d="M52 112c10 18 66 18 76 0-4 2-8 3-12 3l-4 8-6-7-8 0-4 8-4-8-8 0-6 7-4-8c-4 0-8-1-12-3Z" />
    </g>
  </g>

const garlandItem: Record<FestivalId, (index: number) => ReactNode> = {
  christmas: index => <Bulb tone={index % 4} />,
  spring: () => <Lantern />,
  midautumn: () => <Lantern round />,
  halloween: index => index % 2 ? <svg viewBox="16 14 148 144" className="fx-mini-pumpkin"><Pumpkin glow /></svg> : <Bat />,
  newyear: index => <Pennant tone={index % 4} />,
}
// 挂点略不规则，避免机械排列；手机端只保留前 5 个。
const hangs = [21, 26.5, 32, 37.5, 43, 48.5, 54, 59.5, 65]
const drops = [0, 3, 1, 4, 0, 2, 4, 1, 3]

export function FestiveGarland({ festival }: { festival?: FestivalId }) {
  if (!festival) return null
  const sag = (from: number, to: number, depth: number) => `M${from * 10} 1 Q ${(from + to) * 5} ${depth} ${to * 10} 1`
  const points = [hangs[0] - 2.75, ...hangs.map(x => x + 2.75)]
  return <div className={`festive-garland festive-${festival}`} aria-hidden="true">
    <svg className="festive-wire" viewBox="0 0 1000 44" preserveAspectRatio="none">
      {hangs.map((x, index) => <path key={x} d={sag(points[index], points[index + 1], 34 + drops[index] * 2)} vectorEffect="non-scaling-stroke" />)}
    </svg>
    {hangs.map((x, index) => <span key={x} className="festive-item" style={{ left: `${x}%`, top: 17 + drops[index], animationDelay: `${index * -0.83}s` }}>{garlandItem[festival](index)}</span>)}
  </div>
}

/* ---------- 侧栏小挂件 ---------- */

const charms: Record<FestivalId, ReactNode> = {
  christmas: <svg viewBox="0 0 48 48">
    <path d="M24 24C17 11 6 14 8 23c4-3 9-1 16 1Z" className="fx-leaf" /><path d="M24 24c7-13 18-10 16-1-4-3-9-1-16 1Z" className="fx-leaf" />
    <path d="M24 24 13 18M24 24l11-6" className="fx-vein" />
    <circle cx="20" cy="28" r="4.6" className="fx-berry" /><circle cx="28.5" cy="28" r="4.6" className="fx-berry" /><circle cx="24.2" cy="33.5" r="4.2" className="fx-berry" />
    <circle cx="18.6" cy="26.6" r="1.2" className="fx-shine" /><circle cx="27.1" cy="26.6" r="1.2" className="fx-shine" />
  </svg>,
  spring: <svg viewBox="0 0 48 48">
    <rect x="12" y="10" width="24" height="24" rx="2" transform="rotate(45 24 22)" className="fx-paper" />
    <text x="24" y="28.5" textAnchor="middle" className="fx-fu">福</text>
    <path d="M24 39v7M21 40l-1 6M27 40l1 6" className="fx-tassel" />
  </svg>,
  midautumn: <svg viewBox="0 0 48 48">
    <circle cx="26" cy="20" r="14" className="fx-moon" />
    <circle cx="21" cy="15" r="2.4" className="fx-crater" /><circle cx="31" cy="24" r="3.2" className="fx-crater" /><circle cx="24" cy="27" r="1.6" className="fx-crater" />
    <path d="M4 44c8-2 14-8 18-16" className="fx-branch" />
    <circle cx="10" cy="40" r="1.6" className="fx-osmanthus" /><circle cx="14" cy="37" r="1.4" className="fx-osmanthus" /><circle cx="17" cy="34" r="1.6" className="fx-osmanthus" /><circle cx="8" cy="43" r="1.2" className="fx-osmanthus" />
  </svg>,
  halloween: <svg viewBox="16 14 148 144"><Pumpkin /></svg>,
  newyear: <svg viewBox="0 0 48 48">
    <g className="fx-burst"><path d="M24 6v8M24 34v8M6 24h8M34 24h8M11 11l5.5 5.5M31.5 31.5 37 37M37 11l-5.5 5.5M16.5 31.5 11 37" className="fx-ray" /></g>
    <circle cx="24" cy="24" r="3.4" className="fx-core" />
    <circle cx="9" cy="8" r="1.4" className="fx-spark" /><circle cx="41" cy="12" r="1.2" className="fx-spark-b" /><circle cx="40" cy="41" r="1.4" className="fx-spark" />
  </svg>,
}

export function FestiveCharm({ festival }: { festival?: FestivalId }) {
  if (!festival) return null
  return <div className={`festive-charm festive-${festival}`} aria-hidden="true">{charms[festival]}</div>
}

/* ---------- 空白工作区插画与飘落 ---------- */

const scenes: Record<FestivalId, ReactNode> = {
  christmas: <svg viewBox="0 0 160 170">
    <path d="M80 18 40 78h16l-26 40h20L18 158h124l-32-40h20L104 78h16Z" className="fx-tree" />
    <rect x="72" y="158" width="16" height="10" rx="2" className="fx-trunk" />
    <path d="M80 6l3.2 6.6 7.2 1-5.2 5 1.2 7.2L80 22.4l-6.4 3.4 1.2-7.2-5.2-5 7.2-1Z" className="fx-star" />
    <path d="M52 76q28 14 56 0M40 116q40 16 80 0M30 154q50 14 100 0" className="fx-tinsel" />
    {[[60, 82], [80, 88], [100, 80], [50, 122], [70, 128], [92, 129], [112, 120], [40, 158], [64, 164], [96, 164], [122, 156]].map(([x, y], index) => <circle key={index} cx={x} cy={y} r="3.6" className={`fx-orn fx-tone-${index % 4}`} style={{ animationDelay: `${index * -0.37}s` }} />)}
  </svg>,
  spring: <svg viewBox="0 0 180 170">
    <path d="M10 6h160" className="fx-beam" />
    {[50, 130].map((x, index) => <g key={x} className="fx-swing" style={{ transformOrigin: `${x}px 6px`, animationDelay: `${index * -1.6}s` }}>
      <path d={`M${x} 6v18`} className="fx-cord" />
      <rect x={x - 20} y="22" width="40" height="8" rx="2" className="fx-gold" />
      <ellipse cx={x} cy="68" rx="42" ry="38" className="fx-body" />
      <path d={`M${x} 30v76M${x - 22} 34c-14 20-14 48 0 68M${x + 22} 34c14 20 14 48 0 68`} className="fx-rib" />
      <text x={x} y="80" textAnchor="middle" className="fx-glyph">{index ? '春' : '福'}</text>
      <rect x={x - 20} y="104" width="40" height="8" rx="2" className="fx-gold" />
      <path d={`M${x - 8} 112v36M${x} 112v44M${x + 8} 112v36`} className="fx-tassel" />
    </g>)}
  </svg>,
  midautumn: <svg viewBox="0 0 180 170">
    <circle cx="96" cy="74" r="64" className="fx-halo" />
    <circle cx="96" cy="74" r="50" className="fx-moon" />
    <circle cx="80" cy="56" r="7" className="fx-crater" /><circle cx="114" cy="86" r="10" className="fx-crater" /><circle cx="96" cy="100" r="5" className="fx-crater" /><circle cx="120" cy="56" r="4" className="fx-crater" />
    <path d="M6 160c26-8 46-28 58-56" className="fx-branch" />
    {[[22, 150], [32, 142], [40, 134], [48, 124], [54, 116], [16, 156], [36, 150], [50, 136]].map(([x, y], index) => <circle key={index} cx={x} cy={y} r="2.6" className="fx-osmanthus" />)}
  </svg>,
  halloween: <svg viewBox="0 0 180 170">
    <Pumpkin glow />
    <g className="fx-fly"><path transform="translate(16 -16)" d="M150 30c-1.4 0-2.2 1-2.5 2.2L146 30c-2.8 2.5-7.7 1.7-9.8-1 .7 3-.6 5.3-2.8 6.1 3.9.6 6.4 2.8 7.2 5.6 1.3-2 3.9-2.8 6.1-1.8.6 1.8 1.8 3.4 3.3 4.4 1.5-1 2.7-2.6 3.3-4.4 2.2-1 4.8-.2 6.1 1.8.8-2.8 3.3-5 7.2-5.6-2.2-.8-3.5-3.1-2.8-6.1-2.1 2.7-7 3.5-9.8 1l-1.5 2.2c-.3-1.2-1.1-2.2-2.5-2.2Z" className="fx-bat-body" /></g>
  </svg>,
  newyear: <svg viewBox="0 0 180 170">
    {[[60, 60, 0], [126, 44, 1], [112, 112, 2], [44, 126, 3]].map(([x, y, tone], index) => <g key={index} className={`fx-firework fx-tone-${tone}`} style={{ transformOrigin: `${x}px ${y}px`, animationDelay: `${index * -0.9}s` }}>
      {Array.from({ length: 12 }, (_, ray) => { const angle = ray * Math.PI / 6; return <path key={ray} d={`M${x + Math.cos(angle) * 8} ${y + Math.sin(angle) * 8}L${x + Math.cos(angle) * 26} ${y + Math.sin(angle) * 26}`} className="fx-ray" /> })}
      <circle cx={x} cy={y} r="3" className="fx-core" />
    </g>)}
  </svg>,
}

const flakes: Record<FestivalId, string> = { christmas: 'flake', spring: 'petal', midautumn: 'osmanthus', halloween: 'leaf', newyear: 'confetti' }
const particles = Array.from({ length: 22 }, (_, index) => ({ left: (index * 37 + 11) % 100, delay: -((index * 1.7) % 14), duration: 10 + (index * 7) % 7, size: 6 + (index * 5) % 7, drift: ((index * 13) % 40) - 20 }))

export function FestiveScene({ festival }: { festival?: FestivalId }) {
  if (!festival) return null
  return <div className={`festive-scene festive-${festival}`} aria-hidden="true">
    <div className="festive-illustration">{scenes[festival]}</div>
    {particles.map((p, index) => <span key={index} className={`fx-particle fx-${flakes[festival]} fx-tone-${index % 4}`} style={{ left: `${p.left}%`, animationDelay: `${p.delay}s`, animationDuration: `${p.duration}s`, width: p.size, height: p.size, ['--drift' as string]: `${p.drift}px` }} />)}
  </div>
}

/* ---------- 编辑区角落：只在正文右侧留白足够时出现 ---------- */

export function FestiveCorner({ festival }: { festival?: FestivalId }) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ right: number } | null>(null)
  useEffect(() => {
    if (!festival) return
    const measure = () => {
      const row = ref.current?.parentElement, scroll = row?.querySelector<HTMLElement>(':scope > .editor-scroll'), content = scroll?.querySelector<HTMLElement>('.cm-content')
      if (!row || !scroll || !content) { setPlace(null); return }
      const rowBox = row.getBoundingClientRect(), scrollBox = scroll.getBoundingClientRect(), contentBox = content.getBoundingClientRect()
      const spare = scrollBox.right - contentBox.right
      setPlace(spare >= 150 ? { right: rowBox.right - scrollBox.right + 24 } : null)
    }
    measure()
    const timer = setInterval(measure, 1000)
    window.addEventListener('resize', measure)
    return () => { clearInterval(timer); window.removeEventListener('resize', measure) }
  }, [festival])
  if (!festival) return null
  return <div ref={ref} className={`festive-corner festive-${festival}`} aria-hidden="true" style={place ? { right: place.right } : { display: 'none' }}>{scenes[festival]}</div>
}

/* ---------- 一阵飘落：每天首次进入，或闲置一段时间后 ---------- */

const showerKey = 'folio.festive.shower'
const idleDelay = 5 * 60_000, showerLength = 4500
const showerParticles = Array.from({ length: 42 }, (_, index) => ({ left: (index * 23 + 7) % 100, delay: ((index * 0.37) % 2.2), duration: 2.6 + (index * 0.13) % 1.4, size: 6 + (index * 5) % 8, drift: ((index * 17) % 60) - 30 }))

export function FestiveShower({ festival }: { festival?: FestivalId }) {
  const [round, setRound] = useState(0)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    if (!festival) return
    const today = `${festival}:${new Date().toDateString()}`
    let first = false
    try { first = localStorage.getItem(showerKey) !== today } catch { first = false }
    let idle: ReturnType<typeof setTimeout> | undefined
    const start = () => {
      try { localStorage.setItem(showerKey, today) } catch { /* 无法记录时只影响当天是否重复播放 */ }
      setLeaving(false); setRound(value => value + 1)
    }
    const arm = () => { clearTimeout(idle); idle = setTimeout(start, idleDelay) }
    // 打字时立刻收起；点击和滚动只重置闲置计时。
    const activity = (event: Event) => { if (event.type === 'keydown') setLeaving(true); arm() }
    const opening = first ? setTimeout(start, 600) : undefined
    arm()
    const events = ['keydown', 'pointerdown', 'wheel'] as const
    events.forEach(name => window.addEventListener(name, activity, { passive: true }))
    return () => { clearTimeout(idle); clearTimeout(opening); events.forEach(name => window.removeEventListener(name, activity)) }
  }, [festival])
  useEffect(() => {
    if (!round) return
    const timer = setTimeout(() => setRound(0), showerLength)
    return () => clearTimeout(timer)
  }, [round])
  if (!festival || !round) return null
  return <div key={round} className={`festive-shower festive-${festival}${leaving ? ' leaving' : ''}`} aria-hidden="true" onAnimationEnd={event => { if (event.target === event.currentTarget) setRound(0) }}>
    {showerParticles.map((p, index) => <span key={index} className={`fx-particle fx-${flakes[festival]} fx-tone-${index % 4}`} style={{ left: `${p.left}%`, animationDelay: `${p.delay}s`, animationDuration: `${p.duration}s`, width: p.size, height: p.size, ['--drift' as string]: `${p.drift}px` }} />)}
  </div>
}
