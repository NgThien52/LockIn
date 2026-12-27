const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'www');

const assets = [
  'index.html',
  'style.css',
  'app.js',
  'sync.js',
  'notifications.js',
  'ota-updater.js',
  'quotes.js',
  'logo.png'
];

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const file of assets) {
  const src = path.join(rootDir, file);
  const dest = path.join(outDir, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dest);
    console.log(`Copied ${file} -> www/${file}`);
  } else {
    console.warn(`Warning: ${file} not found, skipping.`);
  }
}

console.log('Web build complete -> www/');
