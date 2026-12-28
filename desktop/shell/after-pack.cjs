'use strict';
// Copied here rather than with extraResources, which filters out node_modules folders.
const fs = require('fs');
const path = require('path');

module.exports = async ({ appOutDir }) => {
  fs.cpSync(path.join(__dirname, '..', '.build', 'stage'), path.join(appOutDir, 'resources', 'pmis'), { recursive: true, verbatimSymlinks: true });
};
