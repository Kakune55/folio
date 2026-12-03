import { useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { DialogContent } from '../../components/ui/dialog-content'
import { Button } from '../../components/ui/button'
import { useAppearance } from '../../stores/appearance'
import { festivals, type FestivalSetting } from '../festive/festivals'

export function AppearanceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { width, fontSize, comfortScroll, festival, update, reset, storageError } = useAppearance()
  // 隐藏功能：短时间内连续切换 5 次开关，改为可手动选择节日。
  const [advanced, setAdvanced] = useState(() => festival !== 'auto' && festival !== 'off')
  const toggles = useRef<number[]>([])
  const toggleFestival = (on: boolean) => {
    update({ festival: on ? 'auto' : 'off' })
    const now = Date.now()
    toggles.current = [...toggles.current.filter(time => now - time < 3000), now]
    if (toggles.current.length >= 5) setAdvanced(true)
  }
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal>
    <Dialog.Overlay className="dialog-overlay" />
    <DialogContent className="dialog-content appearance-dialog" aria-describedby={undefined}>
      <Dialog.Title>个性化</Dialog.Title>
      <fieldset><legend>Markdown 正文宽度</legend>
        <div className="appearance-options">{([[800, '窄'], [1200, '中'], [1600, '宽']] as const).map(([value, label]) => <label key={value}>
          <input type="radio" name="editor-width" value={value} checked={width === value} onChange={() => update({ width: value })} />
          <span>{label}<small>{value} px</small></span>
        </label>)}</div>
      </fieldset>
      <fieldset><legend>编辑器字号</legend>
        <div className="appearance-options">{([[14, '小'], [16, '标准'], [18, '大']] as const).map(([value, label]) => <label key={value}>
          <input type="radio" name="editor-font" value={value} checked={fontSize === value} onChange={() => update({ fontSize: value })} />
          <span>{label}<small>{value} px</small></span>
        </label>)}</div>
      </fieldset>
      <fieldset><legend>输入时滚动</legend>
        <div className="appearance-options">{([['3/4', '3/4 处', '舒适区'], ['2/3', '2/3 处', '更靠上'], ['off', '默认', '到底部才滚动']] as const).map(([value, label, hint]) => <label key={value}>
          <input type="radio" name="editor-comfort-scroll" checked={comfortScroll === value} onChange={() => update({ comfortScroll: value })} />
          <span>{label}<small>{hint}</small></span>
        </label>)}</div>
      </fieldset>
      {advanced ? <fieldset><legend>节日装饰</legend>
        <select className="appearance-select" aria-label="节日装饰" value={festival} onChange={e => update({ festival: e.target.value as FestivalSetting })}>
          <option value="auto">跟随节日</option><option value="off">关闭</option>
          {festivals.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </fieldset> : <label className="appearance-switch"><span>自动节日主题效果</span><input type="checkbox" role="switch" checked={festival !== 'off'} onChange={e => toggleFestival(e.target.checked)} /></label>}
      {storageError && <p className="form-error" role="alert">{storageError}</p>}
      <div className="appearance-footer"><Button variant="outline" onClick={reset}>恢复默认</Button><Dialog.Close asChild><Button variant="outline">完成</Button></Dialog.Close></div>
      <Dialog.Close asChild><Button className="dialog-close" size="icon" aria-label="关闭个性化"><X size={16} /></Button></Dialog.Close>
    </DialogContent>
  </Dialog.Portal></Dialog.Root>
}
