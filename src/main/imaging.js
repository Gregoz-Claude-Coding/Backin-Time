'use strict';
/**
 * Traitement d'images (miniatures, décors) : natif via Electron (nativeImage) ou via l'hôte Tauri (crate « image »).
 * API commune : info({file|buf}) → {width,height} | null ; resize({file|buf,width,format,quality}) → Buffer | null.
 */
const fs = require('fs');

const host = () => global.__btHost || null;

async function viaHost(args) {
  const r = await host().call('image', {
    file: args.file,
    b64: args.buf ? args.buf.toString('base64') : undefined,
    info: !!args.info,
    width: args.width,
    format: args.format,
    quality: args.quality,
  });
  return r;
}

async function info(src) {
  try {
    if (host()) {
      const r = await viaHost({ ...src, info: true });
      return { width: r.width, height: r.height };
    }
    const { nativeImage } = require('electron');
    const img = src.file ? nativeImage.createFromPath(src.file) : nativeImage.createFromBuffer(src.buf);
    if (img.isEmpty()) return null;
    return img.getSize();
  } catch {
    return null;
  }
}

async function resize({ file, buf, width, format = 'jpeg', quality = 85 }) {
  try {
    if (host()) {
      const r = await viaHost({ file, buf, width, format, quality });
      return r && r.b64 ? Buffer.from(r.b64, 'base64') : null;
    }
    const { nativeImage } = require('electron');
    let img = file ? nativeImage.createFromPath(file) : nativeImage.createFromBuffer(buf || fs.readFileSync(file));
    if (img.isEmpty()) return null;
    if (width && img.getSize().width !== width) img = img.resize({ width, quality: 'best' });
    return format === 'png' ? img.toPNG() : img.toJPEG(quality);
  } catch {
    return null;
  }
}

module.exports = { info, resize };
