#!/bin/sh
# Everything to pass before a push: tests, the session reader's build, types, and Herdr's own
# check, on a throwaway home so the open window is left alone. Needs bun, go, tsc and python3.
set -e
cd "$(dirname "$0")/.."
app="$HOME/.config/herdr-app" home=$(/usr/bin/mktemp -d)
trap 'rm -rf "$home"' EXIT
mods="chat-view image-view space-tree status-bar top-bar"

bun test tests
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests
(cd mods/chat-view/helper && go vet . && go build -o "$home/chat-helper" .)

mkdir "$home/mods"
for mod in $mods; do rsync -a --exclude helper --exclude bin --exclude .pictures --exclude '*.d.ts' --exclude jsconfig.json "mods/$mod" "$home/mods/"; done
cp "$app/gpui-kit.d.ts" "$home/"
# Herdr declares what these return as unknown or any string, too loosely to pass to gpui-kit.
sed -E 's/^(export function (theme|settings|layout|shared)\(.*\)): .*/\1: any;/' "$app/herdr.d.ts" > "$home/herdr.d.ts"
cat > "$home/tsconfig.json" <<'J'
{ "compilerOptions": { "allowJs": true, "checkJs": true, "noEmit": true, "strict": false, "target": "esnext", "module": "esnext",
    "moduleResolution": "bundler", "skipLibCheck": true, "lib": ["esnext"], "types": [], "paths": { "herdr": ["./herdr.d.ts"] } },
  "include": ["mods/*/*.js", "gpui-kit.d.ts"] }
J
(cd "$home" && tsc -p .)
for mod in $mods; do HERDR_APP_HOME="$home" herdr-app check "$home/mods/$mod"; done
echo "all good"
