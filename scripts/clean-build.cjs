/** Remove previous Vite bundles so builds cannot retain stale asset files. */
const fs = require('node:fs');
const path = require('node:path');

for (const name of ['dist', 'dist-electron']) {
  fs.rmSync(path.join(__dirname, '..', name), { recursive: true, force: true });
}
