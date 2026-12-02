import { QUERY_TIMEOUT, TIMEOUT_MESSAGE } from './evaluate'
import type { QueryOutcome, QueryRequest, WorkerMessage } from './query.worker'

export function executeQuery(request: QueryRequest, onDone: (outcome: QueryOutcome) => void) {
  let worker: Worker | undefined, timer: ReturnType<typeof setTimeout>
  const cancel = () => { clearTimeout(timer); worker?.terminate(); worker = undefined }
  const done = (outcome: QueryOutcome) => { cancel(); onDone(outcome) }
  const unavailable = () => done({ offset: 0, message: '无法启动查询，请重试或刷新页面。' })
  try {
    worker = new Worker(new URL('./query.worker.ts', import.meta.url), { type: 'module' })
    timer = setTimeout(unavailable, 5000)
    worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
      if ('started' in data) {
        clearTimeout(timer)
        // 正则匹配可能卡在单个单元格内；主线程仍能终止 Worker。
        timer = setTimeout(() => done({ offset: 0, message: TIMEOUT_MESSAGE }), QUERY_TIMEOUT)
      } else done(data)
    }
    worker.onerror = unavailable
    worker.onmessageerror = unavailable
    worker.postMessage(request)
  } catch { unavailable() }
  return cancel
}
