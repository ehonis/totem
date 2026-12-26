#!/bin/sh
# The Markdown renderer downloads its code-highlighting sources when it is installed, and only
# warns when that fails. They are part of the app's native fingerprint (runtimeVersion), so an
# install without them would publish an update no phone can take. Try once more, then fail.
lib=node_modules/react-native-enriched-markdown
ready() { [ -s "$lib/cpp/highlight/vendor/grammars/.stamp" ] && [ -s "$lib/cpp/highlight/vendor/tree-sitter/.stamp" ]; }
[ -d "$lib" ] || exit 0
ready || INIT_CWD="$PWD" node "$lib/postinstall.mjs"
ready && exit 0
echo "react-native-enriched-markdown: the code-highlighting sources did not download. Run npm ci again." >&2
exit 1
