import type { SearchTarget, SearchLocated } from '../features/search/location'
import { lazy } from 'react'
import type { Session, WorkspaceSessions } from '../sessions/workspace'
import type { EditorBridge } from './bridge'
import type { EditorFeedback } from './codemirror/SourceEditor'
const SourceEditor = lazy(() => import('./codemirror/SourceEditor'))
const AttachmentViewer = lazy(() => import('../viewers/AttachmentViewer'))

export function DocumentEditor({ session, sessions, onBlocked, bridge, searchTarget, onSearchLocated, navigationTarget, formatbarVisible = true, workspaceId, positionKey, onWordCount }: EditorFeedback & { navigationTarget?: HTMLElement | null; formatbarVisible?: boolean; session: Session; sessions: WorkspaceSessions; onBlocked: (message: string) => void; bridge?: EditorBridge; searchTarget?: SearchTarget; onSearchLocated?: SearchLocated }) {
  if (session.metadata && ['image', 'pdf', 'audio', 'video', 'binary'].includes(session.viewer)) return <AttachmentViewer metadata={session.metadata} />
  return <SourceEditor navigationTarget={navigationTarget} formatbarVisible={formatbarVisible} session={session} sessions={sessions} onBlocked={onBlocked} bridge={bridge} searchTarget={searchTarget} onSearchLocated={onSearchLocated} workspaceId={workspaceId} positionKey={positionKey} onWordCount={onWordCount} />
}
