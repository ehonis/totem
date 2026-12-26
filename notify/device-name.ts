// notify/device-name.ts — what Settings → Notifications calls a registered device.
//
// Worked out from what the device sent when it registered: the app's model and version,
// or the browser's user agent. Devices from before the app sent its model keep the name
// they registered with.

const clean = (value: unknown, max = 60) => String(value ?? '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, max)

function hardware(ua: string, label: string): string {
  if (/iPhone|iPod/.test(ua)) return 'iPhone'
  // An iPad's Safari says it is a Mac; the page could tell, and labelled it as iOS.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && /^i(Phone|Pad)$/.test(label))) return 'iPad'
  if (/Macintosh/.test(ua)) return 'Mac'
  if (/Windows/.test(ua)) return 'Windows PC'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/CrOS/.test(ua)) return 'Chromebook'
  if (/Linux/.test(ua)) return 'Linux PC'
  return ''
}

function browser(ua: string, on: string): string {
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge'
  if (/OPR\//.test(ua)) return 'Opera'
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet'
  if (/(Firefox|FxiOS)\//.test(ua)) return 'Firefox'
  if (/(Chrome|CriOS)\//.test(ua)) return 'Chrome'
  // iOS leaves "Safari" out of the user agent of a page opened from the Home Screen.
  if (/^i(Phone|Pad)$/.test(on) && !/Safari\//.test(ua)) return 'Home Screen'
  if (/Safari\//.test(ua)) return 'Safari'
  return ''
}

/** `name` is the thing itself ("iPhone 17 Pro"), `via` what on it gets the notifications. */
export function describeDevice(sub: Record<string, any>): { name: string, via: string } {
  const label = clean(sub.label)
  if (sub.transport === 'apns') {
    const own = label.replace(/\s*\(app\)$/, '')
    const model = clean(sub.model)
    // iOS gives an app the owner's own name for the phone only sometimes; mostly "iPhone".
    const personal = own && !/^(iPhone|iPad|iPod touch)$/.test(own) && own !== model ? own : ''
    const version = clean(sub.appVersion, 20)
    return { name: [personal, model].filter(Boolean).join(', ') || own || 'iPhone', via: version ? `Totem app ${version}` : 'Totem app' }
  }
  const ua = String(sub.userAgent || '')
  const on = hardware(ua, label)
  return { name: on || label || 'Unknown device', via: browser(ua, on) }
}

/**
 * Dropped: the push service itself said this registration is gone (404 or 410; for APNs
 * that is Unregistered). Never a guess from how long it has been quiet, and not a device
 * that was refused for another reason, which a re-register can put right.
 */
export const isDropped = (sub: Record<string, any>): boolean =>
  sub.state === 'expired' && /^http (404|410)$/.test(String(sub.lastError || ''))
