// app.json holds the app; this adds the install's own identity from app.local.json,
// which is gitignored: the bundle id and the EAS project the builds and updates
// belong to. Without it the app still runs in a dev client, but cannot build or
// receive updates. See app.local.example.json.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ConfigContext } from 'expo/config'

function local(): { bundleIdentifier?: string; easProjectId?: string } {
  const file = join(__dirname, 'app.local.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
}

export default ({ config }: ConfigContext) => {
  const { bundleIdentifier, easProjectId } = local()
  return {
    ...config,
    ios: { ...config.ios, ...(bundleIdentifier && { bundleIdentifier }) },
    android: { ...config.android, ...(bundleIdentifier && { package: bundleIdentifier }) },
    ...(easProjectId && {
      extra: { ...config.extra, eas: { projectId: easProjectId } },
      updates: { ...config.updates, url: `https://u.expo.dev/${easProjectId}` },
    }),
  }
}
