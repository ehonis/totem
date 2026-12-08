// Opening a T3 Code thread linked to a task (todos/t3-threads.mjs on the bridge gives
// both links; web/src/t3code.ts is the dashboard's side).
//
// T3 Code's phone app registers `t3code://`, so the app link opens the thread straight
// in it. iOS rejects openURL for a scheme no installed app claims, which is the signal
// to fall back (canOpenURL would need the scheme declared in Info.plist, and a native
// build): the hosted link then opens in the in-app browser, a page that offers T3 Code
// on the web or its App Store page.
import { Linking } from 'react-native'
import * as WebBrowser from 'expo-web-browser'
import { colors } from '../theme'

export interface T3ThreadLinks { appUrl: string; webUrl: string }

export const openT3Web = (thread: T3ThreadLinks): Promise<void> =>
  WebBrowser.openBrowserAsync(thread.webUrl, { controlsColor: colors.accent, dismissButtonStyle: 'close' }).then(() => {}, () => {})

/** Open the thread in T3 Code's app, or on the web when the app is not there. */
export async function openT3Thread(thread: T3ThreadLinks): Promise<void> {
  try {
    await Linking.openURL(thread.appUrl)
  } catch {
    await openT3Web(thread)
  }
}

/** The link that opens the thread anywhere, as T3 Code's Copy → Thread gives it. */
export function t3CopyText(thread: T3ThreadLinks & { title?: string }): string {
  const label = (thread.title || '').replace(/[[\]\\\r\n]/g, ' ').replace(/\s+/g, ' ').trim()
  return label ? `[${label}](${thread.webUrl})` : thread.webUrl
}
