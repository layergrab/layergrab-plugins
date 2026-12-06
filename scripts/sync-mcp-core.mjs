// Copies the shared hub client into packages/mcp/lib/hub.js before testing or publishing @layergrab/mcp.
// Edit packages/core/hub.js, never the synced copy.
import fs from 'node:fs'

fs.mkdirSync('packages/mcp/lib', { recursive: true })
fs.copyFileSync('packages/core/hub.js', 'packages/mcp/lib/hub.js')
console.log('synced packages/core/hub.js → packages/mcp/lib/hub.js')
