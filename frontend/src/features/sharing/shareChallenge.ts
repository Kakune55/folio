import { apiFetch } from '../../services/connectivity'

export type ShareChallenge = {
 algorithm: 'SHA-256'; challenge: string; salt: string; signature: string; maxnumber: number
}

export const challengeError = '人机验证失败，请重试'

export async function solveShareChallenge(signal: AbortSignal): Promise<string> {
 const response = await apiFetch('/api/v1/public/challenge', { cache: 'no-store', signal })
 if (!response.ok) throw new Error(challengeError)
 const challenge = await response.json() as ShareChallenge
 signal.throwIfAborted()
 return new Promise((resolve, reject) => {
  const worker = new Worker(new URL('./shareChallenge.worker.ts', import.meta.url), { type: 'module' })
  const finish = (payload?: string) => {
   signal.removeEventListener('abort', abort)
   worker.terminate()
   if (payload) resolve(payload)
   else reject(new Error(challengeError))
  }
  const abort = () => finish()
  signal.addEventListener('abort', abort, { once: true })
  worker.onmessage = (event: MessageEvent<string | null>) => finish(event.data ?? undefined)
  worker.onerror = worker.onmessageerror = abort
  worker.postMessage(challenge)
 })
}
