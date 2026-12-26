// Links iOS opens the app with, before the router reads them. One saved when the app
// still had that page opens where it went, not the router's "unmatched route".
import { currentPath } from '../shell/routes'

export const redirectSystemPath = ({ path }: { path: string; initial: boolean }) => currentPath(path)
