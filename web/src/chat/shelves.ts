// Which of the chats panel's shelves are open, per scope, per device (ThreadList.tsx
// ShelfSection writes it). Working starts open and is stored as `<scope>:working:closed`
// once folded; Snoozed and Settled start folded and are stored as `<scope>:<kind>` once
// opened. Read here too by settleOpen.ts, which moves only onto rows he can see.
export const SHELVES_KEY = 'totem.chats.openShelves'

export const readOpenShelves = () => { try { return new Set<string>(JSON.parse(localStorage.getItem(SHELVES_KEY) || '[]')) } catch { return new Set<string>() } }

export type ShelfKind = 'working' | 'snoozed' | 'settled'

/** What is stored for a shelf that is not in its starting state: Working folded, the others opened. */
const storedKey = (scope: string, kind: ShelfKind) => (kind === 'working' ? `${scope}:working:closed` : `${scope}:${kind}`)

/** Is this shelf open in this scope ('all', 'home' or a project id)? */
export function shelfOpen(scope: string, kind: ShelfKind, stored = readOpenShelves()): boolean {
  return kind === 'working' ? !stored.has(storedKey(scope, kind)) : stored.has(storedKey(scope, kind))
}

/** Open or fold this shelf in this scope, for this device. */
export function setShelfOpen(scope: string, kind: ShelfKind, open: boolean) {
  const stored = readOpenShelves()
  if (open === (kind !== 'working')) stored.add(storedKey(scope, kind))
  else stored.delete(storedKey(scope, kind))
  try { localStorage.setItem(SHELVES_KEY, JSON.stringify([...stored])) } catch { /* private window */ }
}
