// What the app adds to the shared list of notes (lib/brain/notes.ts): the sheet's params, and
// telling a deleted note from a failed read.
export * from '../../lib/brain/notes.ts'

/**
 * The note sheet's params. expo-router decodes a param twice (from the URL, then in
 * useLocalSearchParams), so each is encoded once here: `50%25.md` is a file's own name.
 */
export const noteParams = (path: string, title?: string): { path: string; title?: string } =>
  ({ path: encodeURIComponent(path), ...(title ? { title: encodeURIComponent(title) } : {}) })

/** The note was deleted or moved. A bridge from before it answered 404 sends the file system's own error. */
export const noteGone = (e: any): boolean => e?.status === 404 || /\b(ENOENT|ENOTDIR)\b/.test(String(e?.message ?? ''))
