#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/opt/openssl@3/bin:/usr/local/opt/openssl@3/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
node --no-warnings lab9/demo.mjs --live --open
