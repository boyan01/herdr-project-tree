#!/bin/sh
# scaled.sh <picture> <height>: prints "<width> <height> <what image() draws>": the picture's own
# size, and a copy made <height> points tall (two pixels each, for a Retina screen). The app
# drops pixels when it draws a big picture small, so fine detail breaks up and flickers as it
# scrolls. Copies are kept in ~/Library/Caches/herdr-chat-view, which .pictures links to.
set -e # full paths: GNU versions of these may come first
cache="$HOME/Library/Caches/herdr-chat-view" shown=mods/chat-view/.pictures tall=$(($2 * 2))
size=$(/usr/bin/sips -g pixelWidth -g pixelHeight "$1" | awk '/^ *pixel(Width|Height):/ { printf "%s ", $2 }')
[ -n "$size" ]
key=$(printf %s "$1" | /sbin/md5 -q)-$(/usr/bin/stat -Lf %m "$1")
if [ "$(echo "$size" | cut -d' ' -f2)" -gt "$tall" ]; then
  out="scaled/$key-$tall.png"
  [ -s "$cache/$out" ] || {
    /usr/bin/sips -s format png --resampleHeight "$tall" "$1" --out "$cache/$out.$$.png" >/dev/null
    mv "$cache/$out.$$.png" "$cache/$out"
  }
else
  out="links/$key.${1##*.}"
  ln -sfn "$1" "$cache/$out"
fi
echo "$size$shown/$out"
