/// <reference lib="webworker" />
import type { ShareChallenge } from './shareChallenge'

self.onmessage = async ({ data }: MessageEvent<ShareChallenge>) => {
 const { algorithm, salt, signature, challenge, maxnumber } = data
 try {
  if (algorithm === 'SHA-256' && Number.isSafeInteger(maxnumber)) {
   const encoder = new TextEncoder()
   const target = Uint8Array.from(challenge.match(/../g) ?? [], byte => Number.parseInt(byte, 16))
   for (let number = 0; number <= maxnumber; number++) {
    const digest = await crypto.subtle.digest(algorithm, encoder.encode(salt + number))
    if (target.length === digest.byteLength && new Uint8Array(digest).every((byte, i) => byte === target[i])) {
     self.postMessage(btoa(JSON.stringify({ algorithm, challenge, number, salt, signature })))
     return
    }
   }
  }
 } catch {
  // 浏览器不支持所需 API 时按求解失败处理，由页面提供重试入口。
 }
 self.postMessage(null)
}
