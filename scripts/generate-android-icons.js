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
const foregroundXml = path.join(res, 'drawable-anydpi-v24', 'ic_launcher_foreground.xml');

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

  // Capacitor's adaptive icon XML points to @drawable/ic_launcher_foreground.
  // Replace its default vector artwork so Android 8+ uses Meshwari's generated
  // transparent foreground bitmap instead of the stock Capacitor icon.
  if (fs.existsSync(path.dirname(foregroundXml))) {
    fs.writeFileSync(foregroundXml, `<?xml version="1.0" encoding="utf-8"?>
<bitmap xmlns:android="http://schemas.android.com/apk/res/android"
    android:src="@mipmap/ic_launcher_foreground"
    android:gravity="center" />
`);
  } else {
    throw new Error('Adaptive icon foreground resource directory is missing');
  }

  console.log('Generated Meshwari launcher and adaptive icons for all Android densities');
})().catch(error => { console.error(error); process.exitCode = 1; });
