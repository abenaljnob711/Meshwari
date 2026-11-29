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

(async () => {
  for (const [density, size] of Object.entries(densities)) {
    const dir = path.join(res, 'mipmap-' + density);
    fs.mkdirSync(dir, { recursive: true });
    await sharp(source).resize(size, size, { fit: 'cover' }).png()
      .toFile(path.join(dir, 'ic_launcher.png'));
    await sharp(source).resize(size, size, { fit: 'cover' }).png()
      .toFile(path.join(dir, 'ic_launcher_round.png'));
    const inner = Math.round(size * 0.70);
    const offset = Math.floor((size - inner) / 2);
    await sharp(source).resize(inner, inner, { fit: 'contain' }).extend({
      top: offset, bottom: size - inner - offset,
      left: offset, right: size - inner - offset,
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    }).png().toFile(path.join(dir, 'ic_launcher_foreground.png'));
  }
  console.log('Generated all Android launcher icons from public/icon-512.png');
})().catch(error => { console.error(error); process.exitCode = 1; });
