// Which chats have a reply running, for lists that only care whether one is.
//
// `state.runs` is a new object with every streamed word (each event touches its run),
// so a list that subscribes to it redraws at the stream's rate. These read it as a
// string of ids, which only changes when a run starts or ends.
import { useMemo } from 'react'
import { useChat } from './store'

const SEP = '\u0000'

/** The ids of the chats with a reply running, the same Set until one starts or ends. */
export function useLiveIds(): ReadonlySet<string> {
  const key = useChat((s) => Object.keys(s.runs).join(SEP))
  return useMemo(() => new Set(key ? key.split(SEP) : []), [key])
}
