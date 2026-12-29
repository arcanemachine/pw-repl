#!/bin/sh
# This clone's code, not npx: here npx skips releases younger than .npmrc's min-release-age.
exec node "$(dirname "$0")/bin/pw-repl.js" "$@"
