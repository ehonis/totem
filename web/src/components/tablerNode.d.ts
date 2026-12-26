// Tabler's per-icon modules also export the icon's shapes, for code that draws plain DOM
// (mdChrome.ts) rather than React; the package's types leave that export out.
declare module '@tabler/icons-react/dist/esm/icons/*' {
  import type { FunctionComponent } from 'react'
  export const __iconNode: [string, Record<string, string>][]
  const icon: FunctionComponent<any>
  export default icon
}
