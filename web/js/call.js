import { icon } from './icons.js';
import { t, fmtTime } from './i18n.js';
import { $, $$, esc, h, avatar, toast, startRing, stopRing, blip, linkify } from './ui.js';
import { send, api } from './api.js';
import { startRecording } from './recorder.js';
import { noisePref, setNoisePref, noiseSupported, applyNoise } from './noise.js';

const LK = window.LivekitClient;
const { Room, RoomEvent, Track, VideoPresets, DisconnectReason } = LK;
let active = null; // current session
let FEAT = {};
export function setFeatures(f) { FEAT = f || {}; }
const noiseAvail = () => FEAT.noiseSuppression !== false && noiseSupported();

export const inCall = () => !!active;

function prefs() { try { return JSON.parse(localStorage.getItem('om.devices') || '{}'); } catch { return {}; } }
function savePrefs(p) { localStorage.setItem('om.devices', JSON.stringify({ ...prefs(), ...p })); }

// ------------------------------------------------------------------ prejoin
export function prejoin({ title, subtitle, guest = false, onJoin, onCancel }) {
  const p = prefs();
  let micOn = p.micOn ?? true; let camOn = p.camOn ?? true;
  let stream = null; let meterRaf = null; let audioCtx = null;
  const el = h(`<div class="prejoin"><img class="pj-logo" src="/branding/logo-white" alt=""><div class="prejoin-card">
    <div>
      <div class="preview" id="pv">${avatar(title, { size: 96 })}<video autoplay playsinline muted></video>
        <div class="pv-ctl"><button class="ctl" id="pv-mic"></button><button class="ctl" id="pv-cam"></button></div></div>
      <div class="meter"><i id="pv-meter"></i></div>
    </div>
    <div>
      <div class="muted" style="font-size:13px">${t('readyToJoin')}</div>
      <h2>${esc(title)}</h2>
      <p class="muted" style="margin:0 0 22px">${esc(subtitle || '')}</p>
      ${guest ? `<div class="field"><label>${t('yourName')}</label><input class="input" id="pv-name" maxlength="60" autocomplete="name"></div>` : ''}
      <div class="field"><label>${t('mic')}</label><select class="input" id="pv-ai"></select></div>
      <div class="field"><label>${t('camera')}</label><select class="input" id="pv-vi"></select></div>
      <div class="field"><label>${t('speaker')}</label><select class="input" id="pv-ao"></select></div>
      ${noiseAvail() ? `<label class="pj-noise"><span>${icon('audio-lines', 18)} ${t('noiseCancel')}<small>${t('noiseHint')}</small></span><span class="switch"><input type="checkbox" id="pv-noise" ${noisePref() ? 'checked' : ''}><i></i></span></label>` : ''}
      <div class="row" style="margin-top:20px">
        <button class="btn btn-grad btn-lg grow" id="pv-join">${icon('door-open', 18)} ${t('joinNow')}</button>
        ${onCancel ? `<button class="btn btn-glass btn-lg" id="pv-cancel">${t('cancel')}</button>` : ''}
      </div>
    </div></div></div>`);
  document.body.append(el);
  const video = $('video', el);
  const paint = () => {
    $('#pv-mic', el).className = `ctl ${micOn ? '' : 'off'}`; $('#pv-mic', el).innerHTML = icon(micOn ? 'mic' : 'mic-off');
    $('#pv-cam', el).className = `ctl ${camOn ? '' : 'off'}`; $('#pv-cam', el).innerHTML = icon(camOn ? 'video' : 'video-off');
    video.style.display = camOn && stream && stream.getVideoTracks().length ? 'block' : 'none';
  };
  async function fillDevices() {
    const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const fill = (sel, kind, saved) => {
      const list = devs.filter((d) => d.kind === kind);
      sel.innerHTML = list.length ? list.map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === saved ? 'selected' : ''}>${esc(d.label || `${kind} ${i + 1}`)}</option>`).join('') : `<option value="">${t('noDevices')}</option>`;
    };
    fill($('#pv-ai', el), 'audioinput', prefs().audioinput); fill($('#pv-vi', el), 'videoinput', prefs().videoinput); fill($('#pv-ao', el), 'audiooutput', prefs().audiooutput);
  }
  async function start() {
    stop();
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: micOn ? { deviceId: $('#pv-ai', el).value || undefined } : false,
        video: camOn ? { deviceId: $('#pv-vi', el).value || undefined, width: 1280, height: 720 } : false,
      });
      video.srcObject = stream;
      if (micOn && stream.getAudioTracks().length) {
        audioCtx = new AudioContext(); const an = audioCtx.createAnalyser(); an.fftSize = 256;
        audioCtx.createMediaStreamSource(stream).connect(an); const buf = new Uint8Array(an.frequencyBinCount);
        const loop = () => { an.getByteFrequencyData(buf); const v = Math.min(100, buf.reduce((a, b) => a + b, 0) / buf.length * 2.2); $('#pv-meter', el).style.width = v + '%'; meterRaf = requestAnimationFrame(loop); };
        loop();
      }
    } catch (e) { if (micOn || camOn) toast(t('permissionDenied'), 'err'); }
    await fillDevices(); paint();
  }
  function stop() {
    cancelAnimationFrame(meterRaf); $('#pv-meter', el).style.width = '0';
    if (audioCtx) audioCtx.close().catch(() => {}); audioCtx = null;
    if (stream) stream.getTracks().forEach((tr) => tr.stop()); stream = null;
  }
  $('#pv-mic', el).onclick = () => { micOn = !micOn; start(); };
  $('#pv-cam', el).onclick = () => { camOn = !camOn; start(); };
  $('#pv-ai', el).onchange = start; $('#pv-vi', el).onchange = start;
  const nz = $('#pv-noise', el); if (nz) nz.onchange = () => setNoisePref(nz.checked);
  const finish = () => { stop(); el.remove(); };
  if (onCancel) $('#pv-cancel', el).onclick = () => { finish(); onCancel(); };
  $('#pv-join', el).onclick = async () => {
    const name = guest ? $('#pv-name', el).value.trim() : null;
    if (guest && !name) { $('#pv-name', el).focus(); return; }
    const choice = { micOn, camOn, audioinput: $('#pv-ai', el).value, videoinput: $('#pv-vi', el).value, audiooutput: $('#pv-ao', el).value };
    savePrefs(choice);
    $('#pv-join', el).disabled = true;
    try { finish(); await onJoin({ ...choice, name }); }
    catch (e) { console.error(e); toast(t('err_generic'), 'err'); }
  };
  start();
}

// ------------------------------------------------------------------ session
export async function startSession(opts) {
  // opts: { token, url, title, kind: 'meeting'|'call', code, isHost, callId, outgoing, peerName, video, micOn, camOn, devices, onEnd }
  if (active) { toast('Already in a call'); return; }
  const room = new Room({
    adaptiveStream: true, dynacast: true,
    videoCaptureDefaults: { resolution: VideoPresets.h720.resolution },
    publishDefaults: { simulcast: true, videoCodec: 'vp8', screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: 15 } },
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const s = { ...opts, room, tiles: new Map(), chat: [], unread: 0, side: null, layout: 'grid', started: Date.now(), hands: new Set(), timer: null, ended: false, answered: !opts.outgoing };
  active = s;
  renderShell(s);
  wire(s);
  try {
    await room.connect(opts.url, opts.token, { autoSubscribe: true });
  } catch (e) {
    console.error(e); toast(t('err_generic') + ' (media)', 'err'); return end(s, 'error');
  }
  send(opts.kind === 'call' ? 'presence:set' : 'meeting:joined', opts.kind === 'call' ? 'in-call' : undefined);
  const d = opts.devices || prefs();
  try {
    if (d.audioinput) await room.switchActiveDevice('audioinput', d.audioinput).catch(() => {});
    await room.localParticipant.setMicrophoneEnabled(opts.micOn !== false, d.audioinput ? { deviceId: d.audioinput } : undefined);
  } catch { toast(t('permissionDenied'), 'err'); }
  if (noiseAvail() && noisePref()) applyNoise(room, true).then(() => paintControls(s)).catch((e) => console.warn('noise', e));
  try {
    const wantCam = opts.camOn ?? (opts.video !== false);
    if (wantCam) await room.localParticipant.setCameraEnabled(true, d.videoinput ? { deviceId: d.videoinput } : undefined);
  } catch { toast(t('permissionDenied'), 'err'); }
  if (d.audiooutput) room.switchActiveDevice('audiooutput', d.audiooutput).catch(() => {});
  if (opts.outgoing) startRing(true);
  s.timer = setInterval(() => { const el = $('#call-timer'); if (el) el.textContent = elapsed(s); }, 1000);
  render(s);
}

function elapsed(s) {
  const sec = Math.floor((Date.now() - s.started) / 1000);
  const hh = Math.floor(sec / 3600); const mm = Math.floor((sec % 3600) / 60); const ss = sec % 60;
  return (hh ? hh + ':' : '') + String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
}

function renderShell(s) {
  const el = h(`<div class="call" id="call">
    <div class="call-top">
      <img class="logo" src="/branding/logo-white" alt=""><span class="sep"></span>
      <div class="grow"><h3 class="ellipsis">${esc(s.title)}</h3>
        <div class="row" style="gap:8px"><span class="timer" id="call-timer">00:00</span>${s.code ? `<span class="pill ltr">${icon('lock', 12)} ${esc(s.code)}</span>` : ''}<span class="pill rec hidden" id="call-rec"><i class="rec-dot"></i>REC</span><span class="pill" id="call-count">${icon('users', 12)} 1</span></div></div>
      ${s.code ? `<button class="icon-btn" id="c-info" title="${t('meetingInfo')}">${icon('info')}</button>` : ''}
      <button class="icon-btn" id="c-layout" title="${t('layout')}">${icon('layout-grid')}</button>
      <button class="icon-btn" id="c-full" title="${t('fullscreen')}">${icon('maximize-2')}</button>
    </div>
    <div class="stage" id="stage"></div>
    <div class="controls"><div class="ctl-bar">
      <button class="ctl" id="c-mic"></button>
      ${noiseAvail() ? '<button class="ctl" id="c-noise"></button>' : ''}
      <button class="ctl" id="c-cam"></button>
      <button class="ctl" id="c-share"></button>
      ${s.isHost && s.code && FEAT.recording !== false && window.MediaRecorder ? '<button class="ctl" id="c-rec"></button>' : ''}
      <button class="ctl" id="c-hand">${icon('hand')}<span class="tip">${t('raiseHand')}</span></button>
      <span class="ctl-sep"></span>
      <button class="ctl" id="c-chat">${icon('message-square')}<span class="tip">${t('chat')}</span><span class="badge count hidden" id="c-unread"></span></button>
      <button class="ctl" id="c-people">${icon('users')}<span class="tip">${t('people')}</span></button>
      <span class="ctl-sep"></span>
      <button class="ctl leave" id="c-leave">${icon('phone-off')}<span class="tip">${t('leave')}</span></button>
    </div></div>
  </div>`);
  document.body.append(el);
  if (s.outgoing) {
    $('#stage', el).append(h(`<div class="call-status" id="call-status"><div>${avatar(s.peerName || s.title, { size: 110 })}<h2>${esc(s.peerName || s.title)}</h2><div class="muted">${t('calling')}</div></div></div>`));
  }
  const lp = () => s.room.localParticipant;
  $('#c-mic', el).onclick = async () => { await lp().setMicrophoneEnabled(!lp().isMicrophoneEnabled).catch(() => toast(t('permissionDenied'), 'err')); paintControls(s); };
  $('#c-cam', el).onclick = async () => { await lp().setCameraEnabled(!lp().isCameraEnabled).catch(() => toast(t('permissionDenied'), 'err')); paintControls(s); };
  $('#c-share', el).onclick = async () => {
    try { await lp().setScreenShareEnabled(!lp().isScreenShareEnabled, { audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' }); }
    catch (e) { if (e.name !== 'NotAllowedError') toast(String(e.message || e), 'err'); }
    paintControls(s);
  };
  $('#c-hand', el).onclick = async () => {
    const up = lp().attributes?.hand !== '1';
    await lp().setAttributes({ hand: up ? '1' : '' }).catch(() => {});
    if (up) publish(s, { type: 'hand' });
    paintControls(s); render(s);
  };
  const nb = $('#c-noise', el);
  if (nb) nb.onclick = async () => {
    const on = !noisePref(); setNoisePref(on);
    try { await applyNoise(s.room, on); toast(on ? t('noiseOnToast') : t('noiseOffToast'), on ? 'ok' : ''); } catch (e) { console.warn(e); toast(t('err_generic'), 'err'); }
    paintControls(s);
  };
  const rb = $('#c-rec', el);
  if (rb) rb.onclick = () => toggleRecording(s);
  $('#c-chat', el).onclick = () => toggleSide(s, 'chat');
  $('#c-people', el).onclick = () => toggleSide(s, 'people');
  $('#c-leave', el).onclick = () => leaveMenu(s);
  $('#c-layout', el).onclick = () => { s.layout = s.layout === 'grid' ? 'speaker' : 'grid'; toast(s.layout === 'grid' ? t('gridView') : t('speakerView')); render(s); };
  $('#c-full', el).onclick = () => (document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen()).catch(() => {});
  if (s.code) $('#c-info', el).onclick = () => { const url = `${location.origin}/join/${s.code}`; navigator.clipboard.writeText(url).then(() => toast(`${t('copied')}: ${url}`, 'ok')); };
  window.addEventListener('resize', s.onResize = () => render(s));
  paintControls(s);
}

function paintControls(s) {
  const lp = s.room.localParticipant;
  const set = (id, on, iconOn, iconOff, tipOn, tipOff, offClass = 'off') => {
    const b = $(id); if (!b) return;
    b.className = `ctl ${on ? '' : offClass}`; b.innerHTML = `${icon(on ? iconOn : iconOff)}<span class="tip">${on ? tipOn : tipOff}</span>`;
  };
  set('#c-mic', lp.isMicrophoneEnabled, 'mic', 'mic-off', t('mute'), t('mic'));
  set('#c-cam', lp.isCameraEnabled, 'video', 'video-off', t('camera'), t('camera'));
  const sharing = lp.isScreenShareEnabled;
  const sb = $('#c-share'); if (sb) { sb.className = `ctl ${sharing ? 'on' : ''}`; sb.innerHTML = `${icon(sharing ? 'monitor-x' : 'monitor-up')}<span class="tip">${sharing ? t('stopShare') : t('shareScreen')}</span>`; }
  const nb = $('#c-noise'); if (nb) { const on = noisePref(); nb.className = `ctl ${on ? 'on' : ''}`; nb.innerHTML = `${icon('audio-lines')}<span class="tip">${on ? t('noiseOn') : t('noiseOff')}</span>`; }
  const rb = $('#c-rec'); if (rb) { const on = !!s.recorder; rb.className = `ctl ${on ? 'rec-on' : ''}`; rb.disabled = !!s.recBusy; rb.innerHTML = `${icon(on ? 'square' : 'record')}<span class="tip">${on ? t('stopRecording') : t('startRecording')}</span>`; }
  paintRec(s);
  const hb = $('#c-hand'); if (hb) hb.className = `ctl ${lp.attributes?.hand === '1' ? 'on' : ''}`;
  const cb = $('#c-chat'); if (cb) cb.classList.toggle('on', s.side === 'chat');
  const pb = $('#c-people'); if (pb) pb.classList.toggle('on', s.side === 'people');
  const u = $('#c-unread'); if (u) { u.textContent = s.unread; u.classList.toggle('hidden', !s.unread); }
}

function wire(s) {
  const r = s.room;
  const rr = () => render(s);
  r.on(RoomEvent.ParticipantConnected, (p) => {
    if (s.outgoing && !s.answered) { s.answered = true; stopRing(); $('#call-status')?.remove(); s.started = Date.now(); }
    else toast(t('joined', { name: p.name || p.identity }));
    rr();
  })
    .on(RoomEvent.ParticipantDisconnected, (p) => {
      if (s.kind !== 'call') toast(t('left', { name: p.name || p.identity }));
      rr();
      if (s.kind === 'call' && s.answered && r.remoteParticipants.size === 0) { toast(t('callEnded')); end(s, 'peer-left'); }
    })
    .on(RoomEvent.TrackSubscribed, (track) => { if (track.kind === Track.Kind.Audio) { const a = track.attach(); a.dataset.lk = '1'; a.style.display = 'none'; document.body.append(a); } rr(); })
    .on(RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach((e) => e.remove()); rr(); })
    .on(RoomEvent.LocalTrackPublished, (pub) => {
      rr(); paintControls(s);
      if (pub.source === Track.Source.Microphone && noiseAvail() && noisePref()) applyNoise(r, true).catch(() => {});
    })
    .on(RoomEvent.LocalTrackUnpublished, () => { rr(); paintControls(s); })
    .on(RoomEvent.TrackMuted, rr).on(RoomEvent.TrackUnmuted, rr)
    .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      s.speaking = new Set(speakers.map((p) => p.identity));
      if (speakers[0] && speakers[0].identity !== r.localParticipant.identity) s.lastSpeaker = speakers[0].identity;
      $$('#stage .tile').forEach((tl) => tl.classList.toggle('speaking', s.speaking.has(tl.dataset.id) && tl.dataset.src !== 'screen'));
      if (s.layout === 'speaker') rr();
    })
    .on(RoomEvent.ParticipantAttributesChanged, (changed, p) => {
      if (changed.hand === '1' && p !== r.localParticipant) { toast(t('handRaised', { name: p.name })); blip(); }
      if ('rec' in changed && p !== r.localParticipant) { toast(changed.rec === '1' ? t('recordingStartedBy', { name: p.name }) : t('recordingStopped')); blip(); }
      paintRec(s);
      rr(); if (s.side === 'people') renderSide(s);
    })
    .on(RoomEvent.DataReceived, (payload, p, _k, topic) => {
      if (topic !== 'abs') return;
      let msg; try { msg = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
      if (msg.type === 'chat') {
        s.chat.push({ from: p ? p.name : '?', text: String(msg.text).slice(0, 4000), at: Date.now() });
        if (s.side !== 'chat') { s.unread++; blip(); toast(`${p ? p.name : ''}: ${String(msg.text).slice(0, 80)}`); }
        if (s.side === 'chat') renderSide(s);
        paintControls(s);
      }
    })
    .on(RoomEvent.Reconnecting, () => toast(t('reconnecting')))
    .on(RoomEvent.Reconnected, () => { toast(t('connecting').replace('…', ' ✓'), 'ok'); if (noiseAvail() && noisePref()) applyNoise(r, true).catch(() => {}); })
    .on(RoomEvent.ParticipantDisconnected, () => paintRec(s))
    .on(RoomEvent.MediaDevicesError, () => toast(t('permissionDenied'), 'err'))
    .on(RoomEvent.Disconnected, (reason) => {
      if (s.ended) return;
      const msg = reason === DisconnectReason.PARTICIPANT_REMOVED ? t('removedByHost') : reason === DisconnectReason.ROOM_DELETED ? t('meetingEnded') : t('callEnded');
      toast(msg); end(s, 'disconnected');
    });
}

function publish(s, obj) {
  s.room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(obj)), { reliable: true, topic: 'abs' }).catch(() => {});
}

// call-level socket events (direct calls)
export function onCallEvent(type, data) {
  const s = active; if (!s || s.callId !== data.callId) return;
  if (type === 'declined' || type === 'noanswer' || type === 'unavailable') {
    const msg = type === 'declined' ? t('declined', { name: data.name || '' }) : type === 'noanswer' ? t('noAnswer') : t('unavailable', { name: data.name || '' });
    toast(msg);
    s.pending = (s.pending ?? (s.inviteCount || 1)) - 1;
    if (!s.answered && s.pending <= 0) end(s, 'no-answer');
  }
}

function participants(s) { return [s.room.localParticipant, ...s.room.remoteParticipants.values()]; }

function tileFor(s, p, source) {
  const key = `${p.identity}:${source}`;
  let el = s.tiles.get(key);
  if (!el) {
    el = h(`<div class="tile" data-id="${esc(p.identity)}" data-src="${source}"><video autoplay playsinline muted></video><div class="ph"></div><div class="flags"></div><div class="label"></div></div>`);
    s.tiles.set(key, el);
  }
  const local = p === s.room.localParticipant;
  const pub = p.getTrackPublication(source === 'screen' ? Track.Source.ScreenShare : Track.Source.Camera);
  const track = pub && !pub.isMuted ? pub.track : null;
  const video = $('video', el);
  if (track && el._track !== track) { if (el._track) el._track.detach(video); track.attach(video); el._track = track; }
  if (!track && el._track) { el._track.detach(video); el._track = null; }
  video.style.display = track ? 'block' : 'none';
  video.classList.toggle('contain', source === 'screen');
  el.classList.toggle('mirror', local && source === 'camera');
  $('.ph', el).innerHTML = track ? '' : avatar(p.name || p.identity, { size: 84, key: p.identity });
  const micOff = !p.isMicrophoneEnabled;
  const meta = (() => { try { return JSON.parse(p.metadata || '{}'); } catch { return {}; } })();
  $('.label', el).innerHTML = `${source === 'screen' ? icon('monitor-up', 14) : micOff ? `<span style="color:#FF8A80">${icon('mic-off', 14)}</span>` : ''}
    <span class="ellipsis">${esc(source === 'screen' ? t('presenting', { name: p.name }) : (p.name || p.identity) + (local ? ' ' + t('you_') : ''))}</span>${meta.host ? `<span class="host-tag">${t('host')}</span>` : ''}`;
  $('.flags', el).innerHTML = source === 'camera' && p.attributes?.hand === '1' ? `<span class="flag hand">${icon('hand', 16)}</span>` : '';
  el.classList.toggle('speaking', !!(s.speaking && s.speaking.has(p.identity) && source === 'camera'));
  return el;
}

function fitGrid(n, W, H, gap = 10) {
  let best = { cols: 1, w: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min((W - gap * (cols - 1)) / cols, ((H - gap * (rows - 1)) / rows) * 16 / 9);
    if (w > best.w) best = { cols, w };
  }
  return best;
}

const MAX_TILES = 25;
function render(s) {
  const stage = $('#stage'); if (!stage) return;
  const ps = participants(s);
  $('#call-count') && ($('#call-count').innerHTML = `${icon('users', 12)} ${ps.length}`);
  const screens = ps.filter((p) => p.isScreenShareEnabled);
  const used = new Set();
  const status = $('#call-status');
  [...stage.children].forEach((c) => { if (c !== status) c.remove(); });
  // order: hands, speakers, video on, rest — local always visible
  const score = (p) => (p === s.room.localParticipant ? 1000 : 0) + (p.attributes?.hand === '1' ? 100 : 0) + (s.speaking?.has(p.identity) ? 50 : 0) + (p.isCameraEnabled ? 10 : 0);
  let cams = [...ps].sort((a, b) => score(b) - score(a));
  const hidden = Math.max(0, cams.length - MAX_TILES); cams = cams.slice(0, MAX_TILES);

  const useSpeaker = screens.length > 0 || (s.layout === 'speaker' && ps.length > 1);
  stage.className = `stage ${useSpeaker ? 'speaker' : ''}`;
  if (useSpeaker) {
    const focusP = screens[0] || ps.find((p) => p.identity === s.lastSpeaker) || ps.find((p) => p !== s.room.localParticipant) || ps[0];
    const focusSrc = screens[0] ? 'screen' : 'camera';
    const focus = h('<div class="focus"></div>'); const strip = h('<div class="strip"></div>');
    const ft = tileFor(s, focusP, focusSrc); focus.append(ft); used.add(`${focusP.identity}:${focusSrc}`);
    for (const p of cams) { if (focusSrc === 'camera' && p === focusP) continue; const tl = tileFor(s, p, 'camera'); strip.append(tl); used.add(`${p.identity}:camera`); }
    for (const p of screens.slice(1)) { strip.append(tileFor(s, p, 'screen')); used.add(`${p.identity}:screen`); }
    stage.append(focus); if (strip.children.length) stage.append(strip);
  } else {
    const grid = h('<div class="grid-tiles"></div>');
    stage.append(grid);
    const W = stage.clientWidth - 32 - (s.side ? 0 : 0); const H = stage.clientHeight - 16;
    const n = cams.length + (hidden ? 1 : 0);
    const { cols, w } = fitGrid(n, W, H);
    grid.style.gridTemplateColumns = `repeat(${cols}, ${Math.floor(w)}px)`;
    for (const p of cams) { grid.append(tileFor(s, p, 'camera')); used.add(`${p.identity}:camera`); }
    if (hidden) grid.append(h(`<div class="tile"><div style="font-size:28px;font-weight:600">+${hidden}</div></div>`));
  }
  if (status) stage.append(status);
  for (const [k, el] of s.tiles) if (!used.has(k)) { if (el._track) el._track.detach($('video', el)); s.tiles.delete(k); }
  if (s.side === 'people') renderSide(s);
}

// ------------------------------------------------------------------ side panel
function toggleSide(s, which) {
  s.side = s.side === which ? null : which;
  $('#call .side')?.remove();
  if (s.side) {
    if (s.side === 'chat') s.unread = 0;
    $('#call').append(h('<div class="side" style="grid-row:2;grid-column:2"></div>'));
    renderSide(s);
  }
  paintControls(s); render(s);
}

function renderSide(s) {
  const side = $('#call .side'); if (!side) return;
  if (s.side === 'chat') {
    const had = side.querySelector('.side-body');
    const atBottom = !had || had.scrollHeight - had.scrollTop - had.clientHeight < 40;
    side.innerHTML = `<div class="side-head"><h4>${t('chat')}</h4><button class="icon-btn" data-x>${icon('x')}</button></div>
      <div class="side-body">${s.chat.map((m) => `<div class="cmsg"><b>${esc(m.from)}</b><time>${fmtTime(m.at)}</time><div dir="auto">${linkify(m.text)}</div></div>`).join('') || `<p class="muted" style="text-align:center;opacity:.6">${t('noMessages')}</p>`}</div>
      <form class="side-foot"><input class="input" maxlength="4000" placeholder="${t('typeMessage')}" autocomplete="off"><button class="btn btn-grad">${icon('send', 16)}</button></form>`;
    const body = $('.side-body', side); if (atBottom) body.scrollTop = body.scrollHeight;
    $('form', side).onsubmit = (e) => {
      e.preventDefault(); const inp = $('input', side); const text = inp.value.trim(); if (!text) return;
      publish(s, { type: 'chat', text }); s.chat.push({ from: s.room.localParticipant.name + ' ' + t('you_'), text, at: Date.now() });
      renderSide(s); $('input', side).focus();
    };
    $('input', side).focus();
  } else {
    const ps = participants(s);
    side.innerHTML = `<div class="side-head"><h4>${t('people')} (${ps.length})</h4><div class="row" style="gap:2px">
        ${s.kind === 'call' && s.callId ? `<button class="icon-btn" data-invite title="${t('inviteToCall')}">${icon('user-plus')}</button>` : ''}
        ${s.code ? `<button class="icon-btn" data-copy title="${t('copyLink')}">${icon('link')}</button>` : ''}
        <button class="icon-btn" data-x>${icon('x')}</button></div></div>
      <div class="side-body">${ps.map((p) => {
        const local = p === s.room.localParticipant;
        return `<div class="person">${avatar(p.name || p.identity, { size: 34, key: p.identity })}<div class="grow"><div class="ellipsis">${esc(p.name || p.identity)} ${local ? t('you_') : ''}</div></div>
          ${p.attributes?.hand === '1' ? `<span style="color:#F79009">${icon('hand', 16)}</span>` : ''}
          <span style="opacity:.7">${icon(p.isMicrophoneEnabled ? 'mic' : 'mic-off', 16)}</span>
          ${s.isHost && !local && s.code ? `<div class="acts"><button class="icon-btn" data-mute="${esc(p.identity)}" title="${t('mute')}">${icon('mic-off', 16)}</button><button class="icon-btn" data-kick="${esc(p.identity)}" title="${t('remove')}">${icon('user-x', 16)}</button></div>` : ''}
        </div>`;
      }).join('')}</div>`;
    $$('[data-mute]', side).forEach((b) => (b.onclick = () => api(`/meetings/${s.code}/moderate`, { method: 'POST', body: { action: 'mute', identity: b.dataset.mute } }).catch(() => toast(t('err_generic'), 'err'))));
    $$('[data-kick]', side).forEach((b) => (b.onclick = () => api(`/meetings/${s.code}/moderate`, { method: 'POST', body: { action: 'kick', identity: b.dataset.kick } }).catch(() => toast(t('err_generic'), 'err'))));
    const cp = $('[data-copy]', side); if (cp) cp.onclick = () => navigator.clipboard.writeText(`${location.origin}/join/${s.code}`).then(() => toast(t('copied'), 'ok'));
    const inv = $('[data-invite]', side); if (inv) inv.onclick = () => s.onInvite && s.onInvite(s);
  }
  $('[data-x]', side).onclick = () => toggleSide(s, s.side);
}

function leaveMenu(s) {
  if (!(s.isHost && s.code)) return end(s, 'left');
  const b = $('#c-leave'); const r = b.getBoundingClientRect();
  const m = h(`<div style="position:fixed;bottom:${innerHeight - r.top + 10}px;left:${r.left - 60}px;background:#14223A;border-radius:12px;padding:8px;z-index:60;display:flex;flex-direction:column;gap:6px;box-shadow:0 10px 30px rgba(0,0,0,.4)">
    <button class="btn btn-ghost" style="color:#fff;border-color:#2A3B57" data-l>${t('leave')}</button><button class="btn btn-danger" data-e>${t('endForAll')}</button></div>`);
  document.body.append(m);
  const close = () => { m.remove(); document.removeEventListener('mousedown', off); };
  const off = (e) => { if (!m.contains(e.target) && e.target !== b) close(); };
  setTimeout(() => document.addEventListener('mousedown', off));
  $('[data-l]', m).onclick = () => { close(); end(s, 'left'); };
  $('[data-e]', m).onclick = async () => { close(); await api(`/meetings/${s.code}/moderate`, { method: 'POST', body: { action: 'end' } }).catch(() => {}); end(s, 'ended'); };
}

export function end(s = active, reason = 'left') {
  if (!s || s.ended) return;
  s.ended = true; stopRing(); clearInterval(s.timer);
  if (s.recorder) { const rec = s.recorder; s.recorder = null; rec.stop().then((r) => r && toast(t('recordingSaved'), 'ok')); }
  if (s.outgoing && !s.answered && s.callId) send('call:cancel', { callId: s.callId });
  if (s.callId) send('call:left', { callId: s.callId }); else send('meeting:left');
  try { s.room.disconnect(); } catch { /* ignore */ }
  $$('audio[data-lk]').forEach((a) => a.remove());
  window.removeEventListener('resize', s.onResize);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  $('#call')?.remove();
  active = null;
  s.onEnd && s.onEnd(reason);
}

function paintRec(s) {
  const el = $('#call-rec'); if (!el || !s.room) return;
  const any = !!s.recorder || [...s.room.remoteParticipants.values()].some((p) => p.attributes?.rec === '1');
  el.classList.toggle('hidden', !any);
}

async function toggleRecording(s) {
  if (s.recBusy) return;
  s.recBusy = true; paintControls(s);
  try {
    if (!s.recorder) {
      s.recorder = await startRecording(s.room, { code: s.code, title: s.title, onError: () => toast(t('recordingUploadError'), 'err') });
      await s.room.localParticipant.setAttributes({ rec: '1' }).catch(() => {});
      toast(t('recordingStarted'), 'ok');
    } else {
      const rec = s.recorder; s.recorder = null; paintControls(s);
      await s.room.localParticipant.setAttributes({ rec: '' }).catch(() => {});
      const r = await rec.stop();
      toast(r ? t('recordingSaved') : t('recordingUploadError'), r ? 'ok' : 'err');
    }
  } catch (e) {
    console.error(e);
    toast(e && e.message === 'unsupported' ? t('recordingUnsupported') : t('err_generic'), 'err');
  }
  s.recBusy = false; paintControls(s);
}
