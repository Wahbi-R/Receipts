// receipts.wabble.ca/connect/ is the app too (src/screens/ConnectScreen.tsx):
// give it its own copy of index.html so any static host serves it.
import { mkdirSync, copyFileSync } from 'node:fs'
mkdirSync('dist/connect', { recursive: true })
copyFileSync('dist/index.html', 'dist/connect/index.html')
