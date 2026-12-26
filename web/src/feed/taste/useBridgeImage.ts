// A taste card's picture is served by the bridge behind sign-in. A browser signed in
// with the session cookie loads it as a plain <img>; one unlocked with the bearer
// secret sends no header on an <img>, so it is fetched with the header and shown
// from a blob URL instead.
import { useEffect, useState } from 'react'
import { authHeaders, getSecret } from '../../api'

/** The URL to draw, and whether fetching it failed (bearer mode; an <img> reports its own). */
export function useBridgeImage(src: string | null | undefined): { url: string | null; failed: boolean } {
  const bearer = Boolean(getSecret())
  const [blob, setBlob] = useState<{ for: string; url: string | null; failed: boolean } | null>(null)
  useEffect(() => {
    if (!src || !bearer) return
    let url: string | null = null
    let live = true
    setBlob(null)
    fetch(src, { headers: authHeaders() })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!live) return
        if (b) { url = URL.createObjectURL(b); setBlob({ for: src, url, failed: false }) } else setBlob({ for: src, url: null, failed: true })
      })
      .catch(() => { if (live) setBlob({ for: src, url: null, failed: true }) })
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [src, bearer])
  if (!src) return { url: null, failed: false }
  if (!bearer) return { url: src, failed: false }
  // Only an answer for this src counts, so a changed src never shows a revoked URL.
  return blob && blob.for === src ? { url: blob.url, failed: blob.failed } : { url: null, failed: false }
}
