// AI noise suppression for the microphone (RNNoise, running locally in the browser as an AudioWorklet).
// Used as a LiveKit audio track processor: the original mic goes in, the cleaned signal is what gets sent.
import { RnnoiseWorkletNode, loadRnnoise } from '/vendor/noise/index.js';

let wasm = null;
const KEY = 'om.noise';
export const noisePref = () => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };
export const setNoisePref = (on) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* */ } };
export const noiseSupported = () => typeof AudioWorkletNode !== 'undefined' && typeof WebAssembly !== 'undefined';

async function binary() {
  if (!wasm) wasm = loadRnnoise({ url: '/vendor/noise/rnnoise.wasm', simdUrl: '/vendor/noise/rnnoise_simd.wasm' });
  return wasm;
}

export function createNoiseProcessor() {
  let ctx = null; let src = null; let node = null; let dst = null;
  const proc = {
    name: 'abs-rnnoise',
    processedTrack: undefined,
    async init({ track }) {
      // RNNoise works at 48 kHz; use our own context so the rate is guaranteed
      ctx = new AudioContext({ sampleRate: 48000 });
      await ctx.audioWorklet.addModule('/vendor/noise/rnnoise/workletProcessor.js');
      const bin = await binary();
      src = ctx.createMediaStreamSource(new MediaStream([track]));
      node = new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary: bin.slice(0) });
      dst = ctx.createMediaStreamDestination();
      src.connect(node).connect(dst);
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      proc.processedTrack = dst.stream.getAudioTracks()[0];
    },
    async restart(opts) { await proc.destroy(); await proc.init(opts); },
    async destroy() {
      try { src && src.disconnect(); node && node.disconnect(); node && node.destroy(); } catch { /* */ }
      if (ctx) await ctx.close().catch(() => {});
      ctx = src = node = dst = null; proc.processedTrack = undefined;
    },
  };
  return proc;
}

/** turn suppression on/off for the room's current microphone track */
export async function applyNoise(room, on) {
  const pub = room.localParticipant.getTrackPublication(window.LivekitClient.Track.Source.Microphone);
  const track = pub && pub.track; if (!track) return false;
  const has = track.getProcessor && track.getProcessor();
  if (on && !has) {
    if (!track.audioContext && track.setAudioContext) track.setAudioContext(new AudioContext({ sampleRate: 48000 }));
    await track.setProcessor(createNoiseProcessor());
  } else if (!on && has) await track.stopProcessor();
  return true;
}
