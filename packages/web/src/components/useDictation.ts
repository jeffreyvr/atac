import { useCallback, useEffect, useRef, useState } from "react";
import { dictation } from "../api.ts";
import { errorMessage } from "./Alert.tsx";

export type DictationStatus = "idle" | "recording" | "transcribing";

/** Whisper reads 16 kHz mono; resampling in the browser keeps the upload small and the server free of ffmpeg. */
async function toWav(blob: Blob): Promise<Blob> {
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  } finally {
    void ctx.close();
  }
  const rate = 16_000;
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([view], { type: "audio/wav" });
}

export function useDictation(onText: (text: string) => void) {
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [error, setError] = useState("");
  const [level, setLevel] = useState(0);
  const rec = useRef<{ recorder: MediaRecorder; stream: MediaStream; ctx: AudioContext; cancelled: boolean } | null>(null);
  const stopEarly = useRef(false);
  const textRef = useRef(onText);
  textRef.current = onText;

  const release = () => {
    const r = rec.current;
    if (!r) return;
    r.stream.getTracks().forEach((t) => t.stop());
    void r.ctx.close();
    rec.current = null;
    setLevel(0);
  };
  useEffect(() => () => release(), []);

  const start = useCallback(async () => {
    if (rec.current) return;
    stopEarly.current = false;
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) return setError("The microphone needs HTTPS or localhost.");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      return setError(name === "NotAllowedError" ? "Allow the microphone to dictate." : name === "NotFoundError" ? "No microphone found." : errorMessage(e));
    }
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (rec.current?.recorder !== recorder) return;
      analyser.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128) / 128);
      setLevel(Math.min(1, peak * 2.5));
      requestAnimationFrame(tick);
    };
    rec.current = { recorder, stream, ctx, cancelled: false };
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      const cancelled = rec.current?.cancelled;
      release();
      if (cancelled || !chunks.length) return setStatus("idle");
      setStatus("transcribing");
      try {
        const text = await dictation.transcribe(await toWav(new Blob(chunks, { type: recorder.mimeType })));
        if (text) textRef.current(text);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setStatus("idle");
      }
    };
    recorder.start();
    void dictation.warmUp().catch(() => {});
    setStatus("recording");
    tick();
    if (stopEarly.current) recorder.stop();
  }, []);

  const stop = useCallback(() => {
    if (rec.current?.recorder.state === "recording") rec.current.recorder.stop();
    else stopEarly.current = true;
  }, []);

  const cancel = useCallback(() => {
    if (!rec.current) return;
    rec.current.cancelled = true;
    stop();
  }, [stop]);

  return { status, error, level, start, stop, cancel, clearError: () => setError("") };
}
