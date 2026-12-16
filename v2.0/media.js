// Audio and video on the device with ffmpeg compiled to WebAssembly (ffmpeg.wasm, single-thread build,
// bundled under vendor/ffmpeg and loaded only when one of these tools is used: about 31 MB, once).
/* exported Media */
const Media = (() => {
  const BASE = (typeof window !== 'undefined' && window.FFMPEG_BASE) || new URL('vendor/ffmpeg/', document.baseURI).href;
  const MAX = 1.5 * 1024 * 1024 * 1024;
  let ff = null, loading = null, onProgress = null, logTail = [];
  const MIME = { mp4: 'video/mp4', gif: 'image/gif', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', webm: 'video/webm' };

  function script(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('load')); document.head.append(s); });
  }
  async function get(status) {
    if (ff) return ff;
    if (!loading) loading = (async () => {
      try {
        if (!window.FFmpegWASM) await script(BASE + 'ffmpeg.js');
        const f = new window.FFmpegWASM.FFmpeg();
        f.on('progress', ({ progress }) => { if (onProgress && progress >= 0 && progress <= 1) onProgress(progress); });
        f.on('log', ({ message }) => { logTail.push(message); if (logTail.length > 40) logTail.shift(); });
        if (status) status('Loading the audio and video tools (about 31 MB, only the first time)…');
        await f.load({ coreURL: BASE + 'ffmpeg-core.js', wasmURL: BASE + 'ffmpeg-core.wasm' }); // classic worker: the bundled 814.ffmpeg.js beside ffmpeg.js
        ff = f;
        return f;
      } catch (e) {
        loading = null;
        throw new Error('The audio and video tools could not be loaded. Open the app once while online so they can be saved for offline use.');
      }
    })();
    return loading;
  }

  // run one ffmpeg job: input file -> named output
  async function job(file, args, outName, status, label) {
    if (file.size > MAX) throw new Error('This file is too big to convert in the browser (the limit is about 1.5 GB).');
    const f = await get(status);
    const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
    const input = `in.${ext}`;
    await f.writeFile(input, new Uint8Array(await file.arrayBuffer()));
    logTail = [];
    onProgress = (p) => status && status(`${label}… ${Math.round(p * 100)}%`);
    if (status) status(`${label}…`);
    let code;
    try {
      code = await f.exec(['-hide_banner', '-nostdin', '-y', '-i', input, ...args, outName]);
    } finally { onProgress = null; }
    await f.deleteFile(input).catch(() => {});
    if (code !== 0) {
      await f.deleteFile(outName).catch(() => {});
      const why = logTail.reverse().find(l => /Invalid data|does not contain any stream|matches no streams|Unknown|not supported|Error/i.test(l)) || '';
      if (/matches no streams|does not contain any stream|Output file .* does not contain/i.test(why)) throw new Error(`${file.name} has no ${/^-vn$/.test(args[0]) || outName.endsWith('.mp3') ? 'sound' : 'picture'} to convert.`);
      throw new Error(`${file.name} could not be converted. It may be damaged or in a format this browser build can't read.`);
    }
    const data = await f.readFile(outName);
    await f.deleteFile(outName).catch(() => {});
    const oext = outName.split('.').pop();
    return new Blob([data.buffer], { type: MIME[oext] || 'application/octet-stream' });
  }
  const stem = (n) => n.replace(/\.[^.]+$/, '');
  const sizeNote = (a, b) => b < a ? `${Math.round((1 - b / a) * 100)}% smaller.` : '';

  const AUDIO_ARGS = {
    mp3: (q) => ['-vn', '-c:a', 'libmp3lame', '-b:a', `${q}k`],
    m4a: (q) => ['-vn', '-c:a', 'aac', '-b:a', `${q}k`],
    ogg: (q) => ['-vn', '-c:a', 'libvorbis', '-b:a', `${q}k`],
    wav: () => ['-vn', '-c:a', 'pcm_s16le'],
    flac: () => ['-vn', '-c:a', 'flac'],
  };

  const T = {
    async 'video-to-mp4'(file, o, status) {
      const crf = { high: '20', medium: '23', small: '28' }[o.quality] || '23';
      const blob = await job(file, ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', crf, '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'], 'out.mp4', status, 'Converting video');
      return [{ name: `${stem(file.name)}.mp4`, blob }];
    },
    async 'compress-video'(file, o, status) {
      const h = +(o.size || 720);
      const blob = await job(file, ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', o.level === 'high' ? '31' : o.level === 'low' ? '24' : '28', '-pix_fmt', 'yuv420p',
        '-vf', `scale=-2:'min(${h},trunc(ih/2)*2)'`, '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart'], 'out.mp4', status, 'Compressing video');
      if (blob.size >= file.size) return [{ name: file.name, blob: file, note: `${file.name} is already smaller than these settings would make it, so it was kept as it is.` }];
      return [{ name: `${stem(file.name)}-compressed.mp4`, blob, note: sizeNote(file.size, blob.size) }];
    },
    async 'video-to-gif'(file, o, status) {
      const w = +(o.width || 480), fps = +(o.fps || 12);
      const len = o.length && o.length !== 'all' ? ['-t', o.length] : [];
      const blob = await job(file, [...len, '-vf', `fps=${fps},scale=${w}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, '-loop', '0'],
        'out.gif', status, 'Making GIF');
      return [{ name: `${stem(file.name)}.gif`, blob }];
    },
    async 'extract-audio'(file, o, status) {
      const fmt = AUDIO_ARGS[o.format] ? o.format : 'mp3';
      const blob = await job(file, AUDIO_ARGS[fmt](o.bitrate || 192), `out.${fmt}`, status, 'Taking out the sound');
      return [{ name: `${stem(file.name)}.${fmt}`, blob }];
    },
    async 'convert-audio'(file, o, status) {
      const fmt = AUDIO_ARGS[o.format] ? o.format : 'mp3';
      const blob = await job(file, AUDIO_ARGS[fmt](o.bitrate || 192), `out.${fmt}`, status, 'Converting audio');
      return [{ name: `${stem(file.name)}.${fmt}`, blob }];
    },
  };

  // one file at a time: ffmpeg.wasm runs a single job, and memory on phones is tight
  async function run(id, files, opts, status) {
    const out = [];
    for (let i = 0; i < files.length; i++) {
      const s = files.length > 1 ? (t) => status && status(`File ${i + 1} of ${files.length}: ${t}`) : status;
      out.push(...await T[id](files[i], opts, s));
    }
    return out;
  }
  return { run, has: (id) => id in T };
})();
