'use strict';
// Copied here rather than with extraResources, which filters out node_modules folders.
const fs = require('fs');
const path = require('path');

// The resources folder is inside the .app bundle on macOS. Signing happens after this, so the copied files are covered.
module.exports = async ({ appOutDir, packager }) => {
  fs.cpSync(path.join(__dirname, '..', '.build', 'stage'), path.join(packager.getResourcesDir(appOutDir), 'pmis'), { recursive: true, verbatimSymlinks: true });
};
