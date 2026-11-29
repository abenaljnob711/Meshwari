'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const requireFromApp = createRequire(path.resolve(process.cwd(), 'package.json'));
const sharp = requireFromApp('sharp');
const source = path.resolve(process.cwd(), '../../public/icon-512.png');
const res = path.resolve(process.argv[2] || 'android/app/src/main/res');

if (!fs.existsSync(source)) throw new Error('Approved Meshwari icon is missing: ' + source);
if (!fs.existsSync(path.join(res, 'mipmap-mdpi'))) {
  throw new Error('Android mipmap resources are missing; run Capacitor sync first');
}

const densities = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
const adaptiveForeground = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };

function findFiles(directory, filename, found = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) findFiles(full, filename, found);
    else if (entry.name === filename) found.push(full);
  }
  return found;
}

(async () => {
  for (const [density, size] of Object.entries(densities)) {
    const dir = path.join(res, 'mipmap-' + density);
    fs.mkdirSync(dir, { recursive: true });
    await sharp(source).resize(size, size, { fit: 'cover' }).png()
      .toFile(path.join(dir, 'ic_launcher.png'));
    await sharp(source).resize(size, size, { fit: 'cover' }).png()
      .toFile(path.join(dir, 'ic_launcher_round.png'));

    const foregroundSize = adaptiveForeground[density];
    const inner = Math.round(foregroundSize * 0.611);
    const offset = Math.floor((foregroundSize - inner) / 2);
    await sharp(source).resize(inner, inner, { fit: 'contain' }).extend({
      top: offset, bottom: foregroundSize - inner - offset,
      left: offset, right: foregroundSize - inner - offset,
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    }).png().toFile(path.join(dir, 'ic_launcher_foreground.png'));
  }

  // Capacitor templates may place the adaptive foreground vector in different
  // drawable resource qualifiers. Replace every matching vector resource.
  const foregroundVectors = findFiles(res, 'ic_launcher_foreground.xml');
  if (!foregroundVectors.length) {
    throw new Error('Capacitor adaptive foreground XML was not found; refusing to ship a possibly default icon');
  }
  for (const file of foregroundVectors) {
    fs.writeFileSync(file, `<?xml version="1.0" encoding="utf-8"?>
<bitmap xmlns:android="http://schemas.android.com/apk/res/android"
    android:src="@mipmap/ic_launcher_foreground"
    android:gravity="center" />
`);
  }

  const adaptiveIcons = [
    path.join(res, 'mipmap-anydpi-v26', 'ic_launcher.xml'),
    path.join(res, 'mipmap-anydpi-v26', 'ic_launcher_round.xml')
  ];
  for (const file of adaptiveIcons) {
    if (!fs.existsSync(file)) {
      throw new Error('Expected Android adaptive icon resource is missing: ' + file);
    }
    const xml = fs.readFileSync(file, 'utf8');
    if (!xml.includes('ic_launcher_foreground')) {
      throw new Error('Adaptive icon does not reference the Meshwari foreground: ' + file);
    }
  }

  console.log('Generated and verified Meshwari launcher/adaptive icon resources for all Android densities');
})().catch(error => { console.error(error); process.exitCode = 1; });
