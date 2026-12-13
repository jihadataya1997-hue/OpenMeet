// Meeting recorder: draws every camera / screen share onto one canvas, mixes all audio,
// encodes with MediaRecorder and streams the file to the server in ordered chunks.
import { api, getToken } from './api.js';

const LK = window.LivekitClient;
const { Track } = LK;
const W = 1280; const H = 720; const FPS = 25; const SLICE_MS = 4000;

function pickMime() {
  const c = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return c.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

// timers in a worker are not throttled when the tab/window is in the background
function ticker(ms, fn) {
  const src = `let t=setInterval(()=>postMessage(0),${ms});onmessage=()=>clearInterval(t);`;
  const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  w.onmessage = fn;
  return () => { w.postMessage(0); w.terminate(); };
}

const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase();

export async function startRecording(room, { code, title, orgName = 'OpenMeet', onError }) {
  const mime = pickMime();
  if (!mime || !HTMLCanvasElement.prototype.captureStream) throw new Error('unsupported');
  const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
  const { id } = await api('/recordings', { method: 'POST', body: { code, ext } });

  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  const ac = new AudioContext({ sampleRate: 48000 });
  const dest = ac.createMediaStreamDestination();
  // keep the graph alive even when nobody speaks
  const silent = ac.createConstantSource(); const sg = ac.createGain(); sg.gain.value = 0; silent.connect(sg).connect(dest); silent.start();
  const videos = new Map(); // track sid -> <video>
  const audios = new Map(); // mediaStreamTrack id -> source node
  const logo = new Image(); logo.src = '/branding/logo-white';

  function syncTracks() {
    const parts = [room.localParticipant, ...room.remoteParticipants.values()];
    const liveV = new Set(); const liveA = new Set();
    for (const p of parts) {
      for (const pub of p.trackPublications.values()) {
        const tr = pub.track; if (!tr || pub.isMuted) continue;
        if (tr.kind === Track.Kind.Video) {
          liveV.add(tr.sid || tr.mediaStreamTrack.id);
          const key = tr.sid || tr.mediaStreamTrack.id;
          if (!videos.has(key)) { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = new MediaStream([tr.mediaStreamTrack]); v.play().catch(() => {}); videos.set(key, v); }
        } else if (tr.kind === Track.Kind.Audio && tr.mediaStreamTrack) {
          const mt = (tr.processor && tr.processor.processedTrack) || tr.mediaStreamTrack; liveA.add(mt.id);
          if (!audios.has(mt.id)) { try { const n = ac.createMediaStreamSource(new MediaStream([mt])); n.connect(dest); audios.set(mt.id, n); } catch { /* ended track */ } }
        }
      }
    }
    for (const [k, v] of videos) if (!liveV.has(k)) { v.srcObject = null; videos.delete(k); }
    for (const [k, n] of audios) if (!liveA.has(k)) { try { n.disconnect(); } catch { /* */ } audios.delete(k); }
  }

  function tiles() {
    const parts = [room.localParticipant, ...room.remoteParticipants.values()];
    const screens = []; const cams = [];
    for (const p of parts) {
      const sp = p.getTrackPublication(Track.Source.ScreenShare);
      if (sp && sp.track && !sp.isMuted) screens.push({ p, v: videos.get(sp.track.sid || sp.track.mediaStreamTrack.id), screen: true });
      const cp = p.getTrackPublication(Track.Source.Camera);
      cams.push({ p, v: cp && cp.track && !cp.isMuted ? videos.get(cp.track.sid || cp.track.mediaStreamTrack.id) : null, speaking: p.isSpeaking });
    }
    return { screens, cams };
  }

  function drawTile(t, x, y, w, h) {
    g.save(); g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, 10) : g.rect(x, y, w, h); g.clip();
    g.fillStyle = '#15233A'; g.fillRect(x, y, w, h);
    const v = t.v;
    if (v && v.videoWidth) {
      const vr = v.videoWidth / v.videoHeight; const tr = w / h;
      if (t.screen) { // contain
        let dw = w; let dh = w / vr; if (dh > h) { dh = h; dw = h * vr; }
        g.fillStyle = '#000'; g.fillRect(x, y, w, h); g.drawImage(v, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
      } else { // cover
        let sw = v.videoWidth; let sh = v.videoHeight; let sx = 0; let sy = 0;
        if (vr > tr) { sw = sh * tr; sx = (v.videoWidth - sw) / 2; } else { sh = sw / tr; sy = (v.videoHeight - sh) / 2; }
        g.drawImage(v, sx, sy, sw, sh, x, y, w, h);
      }
    } else {
      const r = Math.min(w, h) * 0.18;
      g.fillStyle = '#4F46E5'; g.beginPath(); g.arc(x + w / 2, y + h / 2, r, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = `600 ${Math.round(r * 0.8)}px "IBM Plex Sans Arabic", "Segoe UI", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(initials(t.p.name || t.p.identity), x + w / 2, y + h / 2 + 1);
    }
    if (t.speaking && !t.screen) { g.strokeStyle = '#06B6D4'; g.lineWidth = 4; g.strokeRect(x + 2, y + 2, w - 4, h - 4); }
    const label = t.screen ? `⧉ ${t.p.name || t.p.identity}` : (t.p.name || t.p.identity);
    const fs = Math.max(11, Math.min(16, Math.round(h / 16)));
    g.font = `500 ${fs}px "IBM Plex Sans Arabic", "Segoe UI", sans-serif`; g.textBaseline = 'middle'; g.textAlign = 'left';
    g.direction = 'inherit';
    const tw = Math.min(w - 20, g.measureText(label).width + 20);
    g.fillStyle = 'rgba(6,12,22,.65)'; g.fillRect(x + 8, y + h - fs - 18, tw, fs + 12);
    g.fillStyle = '#fff'; g.fillText(label, x + 18, y + h - fs / 2 - 12, tw - 20);
    g.restore();
  }

  function grid(list, x, y, w, h, gap = 8) {
    if (!list.length) return;
    let best = { cols: 1, tw: 0 };
    for (let cols = 1; cols <= list.length; cols++) {
      const rows = Math.ceil(list.length / cols);
      const tw = Math.min((w - gap * (cols - 1)) / cols, ((h - gap * (rows - 1)) / rows) * 16 / 9);
      if (tw > best.tw) best = { cols, tw };
    }
    const tw = best.tw; const th = tw * 9 / 16; const rows = Math.ceil(list.length / best.cols);
    const oy = y + (h - (rows * th + (rows - 1) * gap)) / 2;
    list.forEach((t, i) => {
      const r = Math.floor(i / best.cols); const inRow = Math.min(best.cols, list.length - r * best.cols);
      const ox = x + (w - (inRow * tw + (inRow - 1) * gap)) / 2;
      drawTile(t, ox + (i % best.cols) * (tw + gap), oy + r * (th + gap), tw, th);
    });
  }

  let started = Date.now();
  function frame() {
    const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, '#0B1A30'); grd.addColorStop(1, '#060C16');
    g.fillStyle = grd; g.fillRect(0, 0, W, H);
    const top = 44;
    if (logo.complete && logo.naturalWidth) { const lh = 26; g.drawImage(logo, 16, 9, lh * logo.naturalWidth / logo.naturalHeight, lh); }
    g.font = '500 15px "IBM Plex Sans Arabic", "Segoe UI", sans-serif'; g.fillStyle = '#C9D4E3'; g.textAlign = 'right'; g.textBaseline = 'middle';
    const sec = Math.floor((Date.now() - started) / 1000);
    const clock = `${String(Math.floor(sec / 3600)).padStart(2, '0')}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    g.fillText(`${title}  ·  ${clock}`, W - 16, 22, W - 260);
    const { screens, cams } = tiles();
    if (screens.length) {
      const sideW = cams.length ? 250 : 0;
      drawTile(screens[0], 12, top, W - 24 - (sideW ? sideW + 10 : 0), H - top - 12);
      if (sideW) { const shown = cams.slice(0, 5); grid(shown, W - 12 - sideW, top, sideW, H - top - 12); }
    } else grid(cams, 12, top, W - 24, H - top - 12);
  }

  let syncCount = 0;
  const stopTick = ticker(1000 / FPS, () => { if (syncCount++ % FPS === 0) syncTracks(); frame(); });
  syncTracks(); frame();

  const stream = new MediaStream([canvas.captureStream(FPS).getVideoTracks()[0], dest.stream.getAudioTracks()[0]]);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 128_000 });
  let seq = 0; let queue = Promise.resolve(); let failed = false;
  const upload = (blob, n) => async () => {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const r = await fetch(`/api/recordings/${id}/chunk?seq=${n}`, { method: 'POST', headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/octet-stream' }, body: blob, credentials: 'same-origin' });
        if (r.ok) return;
        if (r.status === 404 || r.status === 409) break;
      } catch { /* network – retry */ }
      await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
    }
    if (!failed) { failed = true; onError && onError(); }
  };
  rec.ondataavailable = (e) => { if (e.data && e.data.size) { const n = seq++; queue = queue.then(upload(e.data, n)); } };
  started = Date.now();
  rec.start(SLICE_MS);

  const beforeUnload = (e) => { e.preventDefault(); e.returnValue = ''; };
  window.addEventListener('beforeunload', beforeUnload);

  let stopped = null;
  return {
    id, startedAt: started,
    stop() {
      if (stopped) return stopped;
      stopped = new Promise((resolve) => {
        rec.onstop = async () => {
          stopTick();
          stream.getTracks().forEach((t) => t.stop());
          for (const v of videos.values()) v.srcObject = null;
          ac.close().catch(() => {});
          await queue;
          window.removeEventListener('beforeunload', beforeUnload);
          const r = await api(`/recordings/${id}/finish`, { method: 'POST', body: { durationSec: (Date.now() - started) / 1000 } }).catch(() => null);
          resolve(r);
        };
        try { rec.stop(); } catch { rec.onstop(); }
      });
      return stopped;
    },
  };
}
