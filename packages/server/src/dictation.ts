import type { DictationEngine, DictationProvider, DictationState } from "@atac/shared";
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import type { Subprocess } from "bun";
import { arch, availableParallelism, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { UserError } from "./errors.ts";

const MODELS = [
  { id: "base", file: "ggml-base.bin", name: "Base", size: 147_951_465, note: "Fastest. The one to use on a server with few cores." },
  { id: "small", file: "ggml-small.bin", name: "Small", size: 487_601_967, note: "More accurate. Needs 8 or more cores to keep up on a server." },
  { id: "large-v3-turbo", file: "ggml-large-v3-turbo-q5_0.bin", name: "Large v3 Turbo", size: 574_041_195, note: "Best quality. Quick on a Mac, a few seconds per clip on a server CPU." },
];
const MODEL_URL = process.env.ATAC_WHISPER_MODEL_URL ?? "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
const RUNTIME_RELEASE = "b5907";

const CLOUD = {
  groq: { url: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", env: "GROQ_API_KEY" },
  openai: { url: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe", env: "OPENAI_API_KEY" },
} as const;

const ENGINES: DictationEngine[] = ["auto", "local", "groq", "openai", "custom"];
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const IDLE_MS = 15 * 60_000;
const MIN_CORES_FOR_SMALL = 8;

/**
 * Whisper encodes a 30-second window (1500 frames, 50 per second) however short the clip is.
 */
export function audioContext(wav: Uint8Array): number {
  if (wav.length < 44 || String.fromCharCode(...wav.subarray(0, 4)) !== "RIFF") return 0;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const rate = view.getUint32(24, true);
  const bytesPerSecond = view.getUint32(28, true);
  if (rate !== 16_000 || !bytesPerSecond) return 0;
  const seconds = (wav.length - 44) / bytesPerSecond;
  return Math.min(1500, Math.max(384, Math.ceil(seconds * 50) + 150));
}

type Settings = {
  engine: DictationEngine;
  language: string;
  model?: string;
  custom: { url: string; model: string };
  keys: Partial<Record<"groq" | "openai" | "custom", string>>;
};

const DEFAULTS: Settings = { engine: "auto", language: "auto", custom: { url: "", model: "whisper-1" }, keys: {} };

type Warm = { proc: Subprocess; model: string; socket: string; ready: Promise<void>; idle?: Timer };

export class Dictation {
  private progress = new Map<string, number>();
  private warm: Warm | null = null;
  private installingRuntime = false;
  private error: string | null = null;

  constructor(
    private db: Database,
    private dir: string,
  ) {}

  private settings(): Settings {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("dictation");
    const saved = row ? (JSON.parse(row.value) as Partial<Settings>) : {};
    return { ...DEFAULTS, ...saved, custom: { ...DEFAULTS.custom, ...saved.custom }, keys: { ...saved.keys } };
  }

  private save(s: Settings) {
    this.db.run("INSERT INTO settings (key, value) VALUES ('dictation', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [JSON.stringify(s)]);
  }

  private key(provider: "groq" | "openai" | "custom", s = this.settings()): string | undefined {
    return s.keys[provider] || (provider === "custom" ? undefined : process.env[CLOUD[provider].env]) || undefined;
  }

  private modelPath(id: string) {
    return join(this.dir, "models", MODELS.find((m) => m.id === id)!.file);
  }

  private suggestedModel() {
    if (platform() === "darwin" && arch() === "arm64") return "large-v3-turbo";
    return availableParallelism() >= MIN_CORES_FOR_SMALL ? "small" : "base";
  }

  private localModel(s = this.settings()): string {
    if (s.model && existsSync(this.modelPath(s.model))) return s.model;
    const installed = MODELS.filter((m) => existsSync(this.modelPath(m.id)));
    return (installed.find((m) => m.id === this.suggestedModel()) ?? installed[0])?.id ?? s.model ?? this.suggestedModel();
  }

  private runtime(): string | null {
    const candidates = [process.env.ATAC_WHISPER, join(this.dir, "bin", "whisper-cli"), Bun.which("whisper-cli"), Bun.which("whisper-cpp")];
    return candidates.find((c): c is string => !!c && existsSync(c)) ?? null;
  }

  private serverBinary(): string | null {
    const cli = this.runtime();
    const candidates = [cli && join(cli, "..", "whisper-server"), process.env.ATAC_WHISPER ? null : Bun.which("whisper-server")];
    return candidates.find((c): c is string => !!c && existsSync(c)) ?? null;
  }

  private localReady(s = this.settings()) {
    return !!this.runtime() && existsSync(this.modelPath(this.localModel(s)));
  }

  private active(s = this.settings()): DictationProvider | null {
    switch (s.engine) {
      case "auto":
        if (this.key("groq", s)) return "groq";
        if (this.key("openai", s)) return "openai";
        return this.localReady(s) ? "local" : null;
      case "local":
        return this.localReady(s) ? "local" : null;
      case "custom":
        return s.custom.url ? "custom" : null;
      default:
        return this.key(s.engine, s) ? s.engine : null;
    }
  }

  state(): DictationState {
    const s = this.settings();
    const source = (p: "groq" | "openai" | "custom") => (s.keys[p] ? "saved" : p !== "custom" && process.env[CLOUD[p].env] ? "env" : null);
    return {
      engine: s.engine,
      active: this.active(s),
      language: s.language,
      model: this.localModel(s),
      models: MODELS.map((m) => ({
        id: m.id,
        name: m.name,
        size: m.size,
        note: m.note,
        installed: existsSync(this.modelPath(m.id)),
        progress: this.progress.get(m.id) ?? null,
      })),
      runtime: this.installingRuntime ? "installing" : this.runtime() ? "installed" : "missing",
      keys: { groq: source("groq"), openai: source("openai"), custom: source("custom") },
      custom: s.custom,
      error: this.error,
    };
  }

  update(body: Record<string, any>): DictationState {
    const s = this.settings();
    if (body.engine !== undefined) {
      if (!ENGINES.includes(body.engine)) throw new UserError("Unknown dictation engine");
      s.engine = body.engine;
    }
    if (body.language !== undefined) {
      if (typeof body.language !== "string" || !/^(auto|[a-z]{2,3})$/.test(body.language)) throw new UserError("Language must be auto or a code such as nl");
      s.language = body.language;
    }
    if (body.model !== undefined) {
      if (!MODELS.some((m) => m.id === body.model)) throw new UserError("Unknown model");
      s.model = body.model;
    }
    if (body.custom !== undefined) {
      const url = String(body.custom.url ?? s.custom.url).trim().replace(/\/+$/, "");
      if (url && !/^https?:\/\/[^\s]+$/.test(url)) throw new UserError("The URL must start with http:// or https://");
      s.custom = { url, model: String(body.custom.model ?? s.custom.model).trim() || DEFAULTS.custom.model };
    }
    for (const p of ["groq", "openai", "custom"] as const) {
      const k = body.keys?.[p];
      if (typeof k !== "string") continue;
      if (k.trim()) s.keys[p] = k.trim();
      else delete s.keys[p];
    }
    this.save(s);
    return this.state();
  }

  install(modelId: string): DictationState {
    if (!MODELS.some((m) => m.id === modelId)) throw new UserError("Unknown model");
    if (this.progress.has(modelId)) return this.state();
    this.progress.set(modelId, 0);
    this.error = null;
    void (async () => {
      try {
        if (!this.runtime()) await this.installRuntime();
        if (!existsSync(this.modelPath(modelId))) await this.download(`${MODEL_URL}/${MODELS.find((m) => m.id === modelId)!.file}`, this.modelPath(modelId), modelId);
        const s = this.settings();
        if (!s.model || !existsSync(this.modelPath(s.model))) this.save({ ...s, model: modelId });
      } catch (e) {
        this.error = e instanceof Error ? e.message : String(e);
      } finally {
        this.progress.delete(modelId);
      }
    })();
    return this.state();
  }

  removeModel(modelId: string): DictationState {
    if (!MODELS.some((m) => m.id === modelId)) throw new UserError("Unknown model");
    if (this.progress.has(modelId)) throw new UserError("This model is still downloading");
    if (this.warm?.model === modelId) this.shutdown();
    rmSync(this.modelPath(modelId), { force: true });
    return this.state();
  }

  private async installRuntime() {
    this.installingRuntime = true;
    try {
      if (platform() === "darwin") {
        if (!Bun.which("brew")) throw new UserError("Install whisper.cpp with Homebrew (brew install whisper-cpp), or set ATAC_WHISPER to its whisper-cli");
        const proc = Bun.spawn(["brew", "install", "whisper-cpp"], { stdout: "pipe", stderr: "pipe" });
        const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
        if (code !== 0 || !this.runtime()) throw new UserError(`brew install whisper-cpp failed: ${err.trim().split("\n").slice(-2).join(" ")}`);
        return;
      }
      const cpu = { x64: "x64", arm64: "arm64" }[arch() as string];
      if (platform() !== "linux" || !cpu) throw new UserError("ATAC can't install whisper.cpp on this system. Install it yourself and set ATAC_WHISPER to its whisper-cli.");
      const tmp = join(this.dir, "bin-download");
      rmSync(tmp, { recursive: true, force: true });
      mkdirSync(tmp, { recursive: true });
      const archive = join(tmp, "whisper.tar.gz");
      await this.download(`https://github.com/ggml-org/whisper.cpp/releases/download/${RUNTIME_RELEASE}/whisper-bin-ubuntu-${cpu}.tar.gz`, archive);
      const tar = Bun.spawnSync(["tar", "xzf", archive, "-C", tmp]);
      if (tar.exitCode !== 0) throw new UserError(`Could not unpack whisper.cpp: ${tar.stderr.toString().trim()}`);
      const unpacked = readdirSync(tmp).find((d) => d.startsWith("whisper-bin-"));
      if (!unpacked || !existsSync(join(tmp, unpacked, "whisper-cli"))) throw new UserError("The whisper.cpp download has no whisper-cli");
      rmSync(join(this.dir, "bin"), { recursive: true, force: true });
      renameSync(join(tmp, unpacked), join(this.dir, "bin"));
      rmSync(tmp, { recursive: true, force: true });
      // The prebuilt binary links system libraries a minimal server may lack, such as OpenMP's libgomp.
      const bin = join(this.dir, "bin");
      const check = Bun.spawnSync([join(bin, "whisper-cli"), "--help"], { stdout: "ignore", stderr: "pipe", env: { ...process.env, LD_LIBRARY_PATH: [bin, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });
      const missing = check.exitCode === 0 ? null : missingLibrary(check.stderr.toString());
      if (missing) throw new UserError(missing);
    } finally {
      this.installingRuntime = false;
    }
  }

  private async download(url: string, dest: string, progressId?: string) {
    mkdirSync(join(dest, ".."), { recursive: true });
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new UserError(`Download failed (${res.status}) from ${new URL(url).host}`);
    const total = Number(res.headers.get("content-length")) || 0;
    const part = `${dest}.part`;
    const writer = Bun.file(part).writer();
    let done = 0;
    try {
      for await (const chunk of res.body) {
        writer.write(chunk);
        done += chunk.length;
        if (progressId && total) this.progress.set(progressId, done / total);
      }
      await writer.end();
    } catch (e) {
      await writer.end();
      rmSync(part, { force: true });
      throw e;
    }
    renameSync(part, dest);
  }

  async transcribe(audio: Uint8Array, hint?: string): Promise<{ text: string; provider: DictationProvider }> {
    if (!audio.length) throw new UserError("The recording is empty");
    if (audio.length > MAX_AUDIO_BYTES) throw new UserError("Recordings over 25 MB can't be transcribed");
    const s = this.settings();
    const provider = this.active(s);
    if (!provider) throw new UserError("Dictation isn't set up yet. Open Settings, then Dictation, to download a speech model.");
    const prompt = hint?.trim().slice(0, 200) || undefined;
    const text = provider === "local" ? await this.local(audio, s, prompt) : await this.cloud(provider, audio, s, prompt);
    // Whisper marks silence and noise with tags such as [BLANK_AUDIO], or a clip of only "(wind blowing)".
    const clean = text.replace(/\[[A-Z _]+\]/g, "").replace(/\s+/g, " ").trim();
    return { text: /^\([^)]*\)$/.test(clean) ? "" : clean, provider };
  }

  warmUp() {
    const s = this.settings();
    const server = this.serverBinary();
    if (this.active(s) !== "local" || !server) return;
    const warm = this.startServer(server, this.localModel(s));
    clearTimeout(warm.idle);
    warm.idle = setTimeout(() => this.shutdown(), IDLE_MS);
  }

  private async local(audio: Uint8Array, s: Settings, prompt?: string): Promise<string> {
    const model = this.localModel(s);
    const ctx = audioContext(audio);
    const server = this.serverBinary();
    if (!server) return this.cli(audio, s, model, ctx, prompt);
    const warm = this.startServer(server, model);
    await warm.ready;
    clearTimeout(warm.idle);
    try {
      const form = new FormData();
      form.append("file", new Blob([audio as Uint8Array<ArrayBuffer>], { type: "audio/wav" }), "clip.wav");
      form.append("language", s.language);
      form.append("response_format", "json");
      if (ctx) form.append("audio_ctx", String(ctx));
      if (prompt) form.append("prompt", prompt);
      let res: Response;
      try {
        res = await fetch("http://whisper/inference", { method: "POST", body: form, unix: warm.socket, signal: AbortSignal.timeout(180_000) });
      } catch (e) {
        this.shutdown();
        throw new UserError(`Whisper stopped while transcribing: ${e instanceof Error ? e.message : String(e)}`);
      }
      const data = (await res.json().catch(() => null)) as { text?: string; error?: string } | null;
      if (!res.ok || data?.error) throw new UserError(`Whisper failed: ${data?.error ?? res.status}`);
      return data?.text ?? "";
    } finally {
      if (this.warm === warm) warm.idle = setTimeout(() => this.shutdown(), IDLE_MS);
    }
  }

  private startServer(bin: string, model: string) {
    if (this.warm?.model === model && this.warm.proc.exitCode === null) return this.warm;
    this.shutdown();
    const socket = join(tmpdir(), `atac-whisper-${process.pid}.sock`);
    rmSync(socket, { force: true });
    const threads = String(Math.max(1, Math.min(8, availableParallelism())));
    const proc = Bun.spawn([bin, "-m", this.modelPath(model), "-t", threads, "-nt", "--host", socket], {
      stdout: "ignore",
      stderr: "pipe",
      env: { ...process.env, LD_LIBRARY_PATH: [join(bin, ".."), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") },
    });
    // Keep the end of stderr to explain a failed start; reading it also keeps the pipe from filling.
    let log = "";
    void (async () => {
      for await (const chunk of proc.stderr) log = (log + new TextDecoder().decode(chunk)).slice(-4000);
    })().catch(() => {});
    const ready = (async () => {
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        if (proc.exitCode !== null) {
          await proc.exited;
          throw new UserError(missingLibrary(log) ?? `Whisper didn't start (exit ${proc.exitCode}): ${log.trim().split("\n").slice(-2).join(" ")}`);
        }
        if (await fetch("http://whisper/", { unix: socket }).then((r) => r.ok, () => false)) {
          // The first inference after loading runs about 8 s slower on a small server; pay that on a second of silence.
          const form = new FormData();
          form.append("file", new Blob([silentWav(1)], { type: "audio/wav" }), "warmup.wav");
          form.append("language", "en");
          form.append("audio_ctx", "384");
          await fetch("http://whisper/inference", { method: "POST", body: form, unix: socket }).catch(() => {});
          return;
        }
        await Bun.sleep(100);
      }
      throw new UserError("Whisper took over two minutes to load the model");
    })();
    const warm: Warm = { proc, model, socket, ready };
    this.warm = warm;
    ready.catch(() => this.warm === warm && this.shutdown());
    return warm;
  }

  shutdown() {
    const warm = this.warm;
    if (!warm) return;
    this.warm = null;
    clearTimeout(warm.idle);
    warm.proc.kill();
    rmSync(warm.socket, { force: true });
  }

  private async cli(audio: Uint8Array, s: Settings, model: string, ctx: number, prompt?: string): Promise<string> {
    const bin = this.runtime()!;
    const dir = join(tmpdir(), `atac-dictation-${crypto.randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const wav = join(dir, "clip.wav");
      await Bun.write(wav, audio);
      const threads = String(Math.max(1, Math.min(8, availableParallelism())));
      const args = ["-m", this.modelPath(model), "-f", wav, "-l", s.language, "-nt", "-np", "-t", threads, ...(ctx ? ["-ac", String(ctx)] : []), ...(prompt ? ["--prompt", prompt] : [])];
      const binDir = join(bin, "..");
      const proc = Bun.spawn([bin, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, LD_LIBRARY_PATH: [binDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });
      const timer = setTimeout(() => proc.kill(), 180_000);
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      clearTimeout(timer);
      if (code !== 0) throw new UserError(missingLibrary(err) ?? `Whisper failed (exit ${code}): ${err.trim().split("\n").slice(-2).join(" ")}`);
      return out;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private async cloud(provider: Exclude<DictationProvider, "local">, audio: Uint8Array, s: Settings, prompt?: string): Promise<string> {
    const { url, model } = provider === "custom" ? s.custom : CLOUD[provider];
    const form = new FormData();
    form.append("file", new Blob([audio as Uint8Array<ArrayBuffer>], { type: "audio/wav" }), "clip.wav");
    form.append("model", model);
    form.append("response_format", "json");
    if (s.language !== "auto") form.append("language", s.language);
    if (prompt) form.append("prompt", prompt);
    const key = this.key(provider, s);
    let res: Response;
    try {
      res = await fetch(`${url}/audio/transcriptions`, { method: "POST", headers: key ? { authorization: `Bearer ${key}` } : {}, body: form, signal: AbortSignal.timeout(120_000) });
    } catch (e) {
      throw new UserError(`Could not reach ${new URL(url).host}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const data = (await res.json().catch(() => null)) as { text?: string; error?: { message?: string } | string } | null;
    if (!res.ok) {
      const message = typeof data?.error === "string" ? data.error : data?.error?.message;
      throw new UserError(`${new URL(url).host} answered ${res.status}${message ? `: ${message}` : ""}`);
    }
    return data?.text ?? "";
  }
}

function silentWav(seconds: number): Uint8Array<ArrayBuffer> {
  const bytes = seconds * 16_000 * 2;
  const wav = new Uint8Array(44 + bytes);
  const view = new DataView(wav.buffer);
  wav.set(new TextEncoder().encode("RIFF"), 0);
  view.setUint32(4, 36 + bytes, true);
  wav.set(new TextEncoder().encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set(new TextEncoder().encode("data"), 36);
  view.setUint32(40, bytes, true);
  return wav;
}

export function missingLibrary(stderr: string): string | null {
  const lib = stderr.match(/error while loading shared libraries: ([^:\s]+)/)?.[1];
  if (!lib) return null;
  const how =
    lib === "libgomp.so.1"
      ? "Install it with sudo apt-get install libgomp1 (libgomp on Fedora and Alpine), or run ATAC's installer again"
      : "Install the package that provides it with your package manager";
  return `whisper.cpp needs ${lib}, which isn't on this server. ${how}, then try again.`;
}
