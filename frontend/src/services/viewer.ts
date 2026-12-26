export type EditableViewer = 'markdown' | 'text' | 'table'
export type ViewerKind = EditableViewer | 'image' | 'pdf' | 'audio' | 'video' | 'binary'

export const isEditableViewer = (viewer: unknown): viewer is EditableViewer =>
  viewer === 'markdown' || viewer === 'table' || viewer === 'text'
export const hasRichMode = (viewer: ViewerKind) => viewer === 'markdown' || viewer === 'table'
export const hasJsonTree = (viewer: ViewerKind, path: string) => viewer === 'text' && /\.json$/i.test(path)
