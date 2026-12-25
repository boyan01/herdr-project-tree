#!/bin/sh
# Builds bin/chat-helper, which reads agents' session files for the chat view. Needs Go.
set -e
cd "$(dirname "$0")/helper"
go build -trimpath -ldflags "-s -w" -o ../bin/chat-helper .
echo "built $(cd .. && pwd)/bin/chat-helper"
