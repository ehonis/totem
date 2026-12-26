// JSON with comments and trailing commas, as OpenCode's config allows.

// Strings are matched first and kept as they are, so a glob in one ("src/**") is no comment.
const COMMENTS = /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g
const TRAILING_COMMAS = /"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g

export function parseJsonc(text: string): any {
  const bare = text.replace(/^\uFEFF/, '').replace(COMMENTS, (m) => (m[0] === '"' ? m : ' '))
  return JSON.parse(bare.replace(TRAILING_COMMAS, (m) => (m[0] === '"' ? m : '')))
}
