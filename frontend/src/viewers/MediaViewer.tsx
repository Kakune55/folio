import { useState } from 'react'
import { Button } from '../components/ui/button'

export function MediaViewer({ kind, url, title }: { kind: 'audio' | 'video'; url: string; title: string }) {
  const [failed, setFailed] = useState(false)
  const Player = kind
  return <div className="media-viewer">
    {failed ? <div role="alert">
      <p>播放失败，文件可能已失效或浏览器不支持此编码。可重试或下载原文件。</p>
      <Button variant="outline" onClick={() => setFailed(false)}>重试播放</Button>
    </div> : <Player src={url} aria-label={title} controls playsInline preload="metadata" onError={() => setFailed(true)} />}
  </div>
}
