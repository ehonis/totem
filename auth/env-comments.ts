// A setting whose whole value is a comment is a setting left empty.
//
// `NAME=    # what it is for` reads as empty to Node's --env-file, but Docker Compose
// hands the process the comment itself. An empty setting often means "off", so the
// comment must not count as a value, least of all for a credential.
//
// Importing this file cleans the environment, and bridge.ts imports it first: several
// modules read their settings as they load. Only `#`, a space and some text is a
// comment; `#abc` stays a value.

/** Remove settings whose value is only a comment from `env`; returns their names. */
export function dropCommentValues(env: Record<string, string | undefined>): string[] {
  const names = Object.keys(env).filter((name) => /^\s*#\s+\S/.test(env[name] || ''))
  for (const name of names) delete env[name]
  return names
}

/** The settings dropped from this process's environment. */
export const ignoredSettings = dropCommentValues(process.env)
