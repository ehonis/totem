// The photos people share with the owner through iMessage ("Share Name and
// Photo"), read from Messages' own cache, ~/Library/Messages/NickNameCache.
//
// Two small key-value databases map a phone number or address to an archived
// record whose `ai.imageFilePath` names a picture in that folder: `handled` once
// the owner has answered Messages' "use this photo?", `pending` before that.

import { DatabaseSync } from 'node:sqlite'
import { existsSync, lstatSync } from 'node:fs'
import { basename, join } from 'node:path'
import { unarchive } from './bplist.ts'

const STORES = [['pendingNicknamesKeyStore.db', false], ['handledNicknamesKeyStore.db', true]] as const

export interface SharedPhoto { path: string; answered: boolean }

// The picture a record names, by name inside the folder wherever the record says
// it is. Other people write these records: only a plain file, never a database.
function pictureIn(dir: string, named: unknown) {
  const name = typeof named === 'string' ? basename(named) : ''
  if (!name || /\.db(-wal|-shm)?$/i.test(name)) return null
  const path = join(dir, name)
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ? path : null
}

export function createSharedPhotos({ dir, keyOf, ttlMs = 60_000, now = Date.now }: { dir: string; keyOf: (handle: string) => string; ttlMs?: number; now?: () => number }) {
  let cache: { at: number; photos: Map<string, SharedPhoto> } | null = null

  function read() {
    const photos = new Map<string, SharedPhoto>()
    for (const [name, answered] of STORES) {
      const file = join(dir, name)
      if (!existsSync(file)) continue
      try {
        const db = new DatabaseSync(file, { readOnly: true })
        try {
          for (const row of db.prepare('SELECT key, value FROM kvtable').all() as { key: string; value: Uint8Array }[]) {
            try {
              const key = keyOf(row.key)
              const image = (unarchive(row.value) as any)?.ai
              if (!key || !image) continue
              if (image.contentIsSensitive) { photos.delete(key); continue }
              const path = pictureIn(dir, image.imageFilePath)
              if (path) photos.set(key, { path, answered })
            } catch { /* one record that cannot be read costs only itself */ }
          }
        } finally {
          db.close()
        }
      } catch { /* a store this macOS writes differently: no shared photos, never a broken list */ }
    }
    return photos
  }

  return {
    for(key: string): SharedPhoto | null {
      if (!cache || now() - cache.at >= ttlMs) cache = { at: now(), photos: read() }
      return cache.photos.get(key) || null
    },
  }
}
