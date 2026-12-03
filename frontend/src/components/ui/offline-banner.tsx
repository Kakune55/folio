import { useSyncExternalStore } from 'react'
import { isOffline, subscribeConnectivity } from '../../services/connectivity'

export function OfflineBanner() {
  const offline = useSyncExternalStore(subscribeConnectivity, isOffline)
  return offline ? <div className="notice offline-banner" role="status">离线，无法连接服务器</div> : null
}
