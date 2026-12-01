export type EditableViewer = 'markdown' | 'text' | 'table'
export type ViewerKind = EditableViewer | 'image' | 'pdf' | 'binary'

export const isEditableViewer = (viewer: unknown): viewer is EditableViewer =>
  viewer === 'markdown' || viewer === 'table' || viewer === 'text'
export const hasRichMode = (viewer: ViewerKind) => viewer === 'markdown' || viewer === 'table'
