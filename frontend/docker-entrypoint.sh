#!/bin/sh
set -e

echo "Syncing SQLite database schema..."
node ./node_modules/prisma/build/index.js db push --skip-generate

exec node server.js
