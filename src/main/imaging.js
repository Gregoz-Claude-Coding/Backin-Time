'use strict';
/**
 * Traitement d'images (miniatures, décors), délégué à la coque Tauri (crate « image »).
 * info({file|buf}) → {width,height} | null ; resize({file|buf,width,format,quality}) → Buffer | null.
 */
const call = (args) =>
  global.__btHost.call('image', {
    file: args.file,
    b64: args.buf ? args.buf.toString('base64') : undefined,
    info: !!args.info,
    width: args.width,
    format: args.format,
    quality: args.quality,
  });

async function info(src) {
  try {
    const r = await call({ ...src, info: true });
    return { width: r.width, height: r.height };
  } catch {
    return null;
  }
}

async function resize({ file, buf, width, format = 'jpeg', quality = 85 }) {
  try {
    const r = await call({ file, buf, width, format, quality });
    return r && r.b64 ? Buffer.from(r.b64, 'base64') : null;
  } catch {
    return null;
  }
}

module.exports = { info, resize };
