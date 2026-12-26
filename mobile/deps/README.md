# Dependencies kept in the repository

## `react-native-enriched-markdown`

Draws a reply's Markdown as native text (`src/ui/Markdown.tsx`). This is the archive T3 Code ships
in its own iPhone app, copied unchanged from
[`apps/mobile/deps`](https://github.com/pingdotgg/t3code/tree/main/apps/mobile/deps): their
[fork](https://github.com/pingdotgg/enriched-markdown) of Software Mansion's
[library](https://github.com/software-mansion/enriched-markdown), with fixes that are not in a
release on npm yet. `t3-fork.json` inside it records the source commit and the upstream base.

Licence: MIT, © 2025 Software Mansion (`LICENSE` in the archive). It includes an Apache-2.0 port of
remend (`cpp/repair/LICENSE.remend`), and its install step downloads tree-sitter grammars, each
with its own licence beside it.

To update: copy the newer archive from T3 Code, change the path in `package.json`, run
`npm install`, and make a new App Store build; an over-the-air update cannot carry native code. If
Software Mansion's npm release has caught up with the fork, use that instead and delete this folder.

That download only warns when it fails, and its files are part of the app's native fingerprint, so
`npm ci` runs `scripts/check-markdown-sources.sh` after it: it tries once more, then fails the
install. Without it, one dropped connection on the deploy runner would publish an update to a
runtime no phone has.

`package.json` → `enriched-markdown` leaves out the maths and video parts, which Totem does not use.
