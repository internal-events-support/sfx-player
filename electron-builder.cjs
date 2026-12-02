// Packaging, from the settings every neriftafu app shares: an installer on Windows, an AppImage and a .deb on Linux.
const { builderConfig } = require('@neriftafu/app-core/build');

module.exports = builderConfig({
  appId: 'com.neriftafu.audio-player', // from when it was Audio Player: installed copies know it by this
  productName: 'SFX Player',
  repo: 'sfx-player',
  artifact: 'SFX-Player-Setup',
  linuxName: 'sfx-player',
  category: 'AudioVideo',
});
