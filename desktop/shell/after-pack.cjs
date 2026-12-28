'use strict';
// Copied here rather than with extraResources, which filters out node_modules folders.
const fs = require('fs');
const path = require('path');

// The resources folder is inside the .app bundle on macOS. Signing happens after this, so the copied files are covered.
module.exports = async ({ appOutDir, packager }) => {
  const resources = packager.getResourcesDir(appOutDir);
  fs.cpSync(path.join(__dirname, '..', '.build', 'stage'), path.join(resources, 'pmis'), { recursive: true, verbatimSymlinks: true });
  // What root runs to install a .deb update: kept outside app.asar, with the key and version of this very package.
  if (packager.platform.name === 'linux') {
    for (const file of ['update-helper.cjs', 'update.cjs', 'update-key.pub']) {
      if (fs.existsSync(path.join(__dirname, file))) fs.copyFileSync(path.join(__dirname, file), path.join(resources, file));
    }
    fs.writeFileSync(path.join(resources, 'version'), packager.appInfo.version);
  }
};
