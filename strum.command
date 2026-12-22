#!/bin/bash
# Double-click on a Mac, or run it on Linux, to start Strum.
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Strum needs Node.js. Get it from https://nodejs.org"; read -r -p "Press Enter to close."; exit 1; }
node bin/strum.mjs
