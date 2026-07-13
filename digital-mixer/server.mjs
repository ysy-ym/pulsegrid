import http from "node:http";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, delimiter, extname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { normalizeLiveTakeoverAudit, transitionDurationProfile } from "./transition-policy.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const APP_ROOT = resolve(import.meta.dirname);
const DATA_ROOT = resolve(ROOT, process.env.PULSEGRID_DATA_DIR || join(APP_ROOT, "runtime"));
const RUNTIME_ROOT = join(DATA_ROOT, "jobs");
const MAKER = join(ROOT, "skills", "bass-set-maker", "scripts", "bass_set_maker.py");
const HOME_ROOT = process.env.HOME || process.env.USERPROFILE || "";
const HOST = String(process.env.PULSEGRID_HOST || process.env.HOST || "127.0.0.1").trim() || "127.0.0.1";
const PORT = parsePort(process.env.PULSEGRID_PORT || process.env.PORT || process.argv[2] || 4173);
const MAX_UPLOAD_BYTES = 600 * 1024 * 1024;

function parsePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PulseGrid port "${value}". Set PORT or PULSEGRID_PORT to an integer from 1 to 65535.`);
  }
  return port;
}

function resolvePython() {
  const configured = String(process.env.PULSEGRID_PYTHON || "").trim();
  if (configured) {
    if (isAbsolute(configured)) return configured;
    if (configured.includes("/") || configured.includes("\\")) return resolve(ROOT, configured);
    return configured;
  }
  const executable = process.platform === "win32" ? "python.exe" : "python";
  const candidates = [
    join(ROOT, ".venv", process.platform === "win32" ? "Scripts" : "bin", executable),
    // Keep compatibility with older local checkouts that created the venv here.
    join(APP_ROOT, ".venv", process.platform === "win32" ? "Scripts" : "bin", executable),
  ];
  return candidates.find((candidate) => existsSync(candidate)) || (process.platform === "win32" ? "python" : "python3");
}

const PYTHON = resolvePython();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
};
const SEEKABLE_AUDIO_EXTENSIONS = new Set([".wav", ".mp3", ".aif", ".aiff", ".m4a", ".aac", ".flac", ".ogg", ".opus"]);
const MANUAL_TRANSITION_CLEARANCE_TOKENS = [
  "manual_vocal_ok",
  "manual_listened_ok",
  "vocal_phrase_end",
  "vocal_tail_clear",
  "lyrics_clear",
  "hook_end",
  "post_vocal",
  "allow_vocal_cut",
  "allow_lyric_cut",
  "vocal_safe_exit",
  "allow_unresolved_drop_cut",
  "allow_distant_key",
  "allow_key_clash",
  "harmonic_reset_ok",
  "percussive_cut",
  "no_melodic_overlap",
  "key_clash_accepted",
];

try {
  await mkdir(RUNTIME_ROOT, { recursive: true });
} catch (error) {
  throw new Error(`Unable to create the PulseGrid data directory at ${DATA_ROOT}: ${error.message}`);
}

function json(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": payload.length,
    "cache-control": "no-store",
  });
  res.end(payload);
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function safeName(value, fallback = "track.wav") {
  const decoded = decodeURIComponent(String(value || fallback));
  const clean = basename(decoded).replace(/[^\p{L}\p{N}._()\- ]/gu, "_").slice(0, 160);
  return clean || fallback;
}

function commandEnv(jobRoot) {
  const cacheRoot = join(jobRoot, ".cache");
  const commandPaths = [join(ROOT, "tools", "rubberband", "bin")];
  if (process.platform === "darwin") commandPaths.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin");
  else if (process.platform !== "win32") commandPaths.push("/usr/local/bin", "/usr/bin", "/bin");
  if (HOME_ROOT) commandPaths.push(join(HOME_ROOT, ".local", "bin"));
  if (process.env.PATH) commandPaths.push(process.env.PATH);
  return {
    ...process.env,
    PATH: [...new Set(commandPaths.filter(Boolean))].join(delimiter),
    MPLCONFIGDIR: join(cacheRoot, "matplotlib"),
    XDG_CACHE_HOME: cacheRoot,
    NUMBA_CACHE_DIR: join(cacheRoot, "numba"),
    TORCH_HOME: join(cacheRoot, "torch"),
    HF_HOME: join(cacheRoot, "huggingface"),
  };
}

function runDependencyProbe(command, args, label, env) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${label} check timed out`));
    }, 60 * 1000);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => {
      clearTimeout(timer);
      const advice = label === "Python"
        ? "Set PULSEGRID_PYTHON to a Python executable with the project dependencies installed."
        : "Install FFmpeg and make sure it is available on PATH.";
      reject(new Error(`${label} could not be started (${command}): ${error.message}. ${advice}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const detail = (stderr || stdout || `exit code ${code}`).trim().slice(-3000);
        reject(new Error(`${label} dependency check failed: ${detail}`));
        return;
      }
      resolvePromise(stdout.trim());
    });
  });
}

let engineProbePromise = null;

async function ensureEngineAvailable(jobRoot = RUNTIME_ROOT) {
  if (!engineProbePromise) {
    engineProbePromise = (async () => {
      if (!existsSync(MAKER)) {
        throw new Error(`bass-set-maker was not found at ${MAKER}. Keep skills/bass-set-maker in the PulseGrid repository.`);
      }
      await Promise.all([
        mkdir(join(jobRoot, ".cache", "matplotlib"), { recursive: true }),
        mkdir(join(jobRoot, ".cache", "numba"), { recursive: true }),
        mkdir(join(jobRoot, ".cache", "torch"), { recursive: true }),
        mkdir(join(jobRoot, ".cache", "huggingface"), { recursive: true }),
      ]);
      const env = commandEnv(jobRoot);
      const python = await runDependencyProbe(
        PYTHON,
        ["-c", "import sys, numpy, librosa, soundfile, scipy; print(sys.executable); print(sys.version.split()[0])"],
        "Python",
        env,
      );
      await runDependencyProbe("ffmpeg", ["-version"], "FFmpeg", env);
      const [executable, version] = python.split(/\r?\n/);
      return { executable: executable || PYTHON, version: version || "unknown" };
    })().catch((error) => {
      // Permit a dependency to be installed and checked again without restarting the server.
      engineProbePromise = null;
      throw error;
    });
  }
  return engineProbePromise;
}

async function runMaker(jobRoot, args, timeoutMs = 20 * 60 * 1000) {
  await ensureEngineAvailable(jobRoot);
  await Promise.all([
    mkdir(join(jobRoot, ".cache", "matplotlib"), { recursive: true }),
    mkdir(join(jobRoot, ".cache", "numba"), { recursive: true }),
    mkdir(join(jobRoot, ".cache", "torch"), { recursive: true }),
    mkdir(join(jobRoot, ".cache", "huggingface"), { recursive: true }),
  ]);
  return new Promise((resolvePromise, reject) => {
    const child = spawn(PYTHON, [MAKER, ...args], {
      cwd: ROOT,
      env: commandEnv(jobRoot),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`bass-set-maker timed out during ${args[0]}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error((stderr || stdout || `bass-set-maker exited ${code}`).trim().slice(-6000)));
        return;
      }
      resolvePromise({ stdout, stderr });
    });
  });
}

async function collectBody(req, limit = 12 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Request body is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function receiveAudio(req, outputPath) {
  await mkdir(resolve(outputPath, ".."), { recursive: true });
  const stream = createWriteStream(outputPath, { flags: "wx" });
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) throw new Error("Audio file exceeds the 600 MB local limit");
      if (!stream.write(chunk)) await new Promise((done) => stream.once("drain", done));
    }
    await new Promise((done, reject) => stream.end((error) => error ? reject(error) : done()));
  } catch (error) {
    stream.destroy();
    throw error;
  }
  if (!size) throw new Error("Empty audio upload");
  return size;
}

async function health() {
  try {
    const probe = await ensureEngineAvailable();
    return {
      ok: true,
      engine: "bass-set-maker",
      analyzer: "heuristic",
      python: probe.version,
      pythonExecutable: probe.executable,
      dataDirectory: DATA_ROOT,
      mode: "local",
    };
  } catch (error) {
    return { ok: false, engine: "bass-set-maker", pythonExecutable: PYTHON, dataDirectory: DATA_ROOT, error: error.message };
  }
}

async function analyzeTrack(req, res, url) {
  const jobId = randomUUID();
  const jobRoot = join(RUNTIME_ROOT, jobId);
  const uploadRoot = join(jobRoot, "uploads");
  const originalName = safeName(req.headers["x-file-name"] || url.searchParams.get("filename"));
  const extension = extname(originalName) || ".wav";
  const uploadName = `${safeName(req.headers["x-track-id"] || "track", "track").replace(/\.[^.]+$/, "")}-${jobId.slice(0, 8)}${extension}`;
  const uploadPath = join(uploadRoot, uploadName);

  await receiveAudio(req, uploadPath);
  await runMaker(jobRoot, ["ingest", "--project", jobRoot, uploadPath]);
  await runMaker(jobRoot, ["analyze", "--project", jobRoot, "--genre", "melodic-heavy-bass", "--analyzer", "heuristic"]);

  const files = (await readdir(join(jobRoot, "analysis"))).filter((name) => name.endsWith(".json"));
  if (files.length !== 1) throw new Error(`Expected one analysis result, found ${files.length}`);
  const analysis = JSON.parse(await readFile(join(jobRoot, "analysis", files[0]), "utf8"));
  analysis.original_filename = originalName;
  analysis.ui_track_id = String(req.headers["x-track-id"] || "");
  analysis.analysis_job_id = jobId;
  json(res, 200, { ok: true, analysis });
}

function normalizeAnalysisForPlan(item, index) {
  const copy = structuredClone(item.analysis || item);
  copy.track_id = String(item.id || copy.ui_track_id || copy.track_id || `track-${index + 1}`).replace(/[^a-zA-Z0-9_-]/g, "-");
  copy.title = item.title || copy.title || copy.track_id;
  copy.path = copy.path || `browser://${copy.track_id}`;
  if (item.artist) copy.artist = item.artist;
  return copy;
}

async function createPlan(req, res) {
  const body = JSON.parse((await collectBody(req)).toString("utf8") || "{}");
  if (!Array.isArray(body.tracks) || body.tracks.length < 1) throw new Error("No cue-ready tracks were supplied");
  const jobId = randomUUID();
  const jobRoot = join(RUNTIME_ROOT, jobId);
  const analysisRoot = join(jobRoot, "analysis");
  await mkdir(analysisRoot, { recursive: true });
  const normalized = body.tracks.map(normalizeAnalysisForPlan);
  const normalizedIds = normalized.map((item) => item.track_id);
  if (new Set(normalizedIds).size !== normalizedIds.length) throw new Error("Track IDs collide after normalization");
  await Promise.all(normalized.map((item, index) => writeFile(
    join(analysisRoot, `${String(index + 1).padStart(3, "0")}-${item.track_id}.json`),
    JSON.stringify(item, null, 2),
  )));

  const targetMinutes = Math.min(180, Math.max(5, Number(body.targetMinutes) || 30));
  const toleranceMinutes = Math.min(15, Math.max(1, Number(body.toleranceMinutes) || 5));
  const profile = String(body.profile || "melodic-heavy").slice(0, 80);
  const planArgs = [
    "plan", "--project", jobRoot,
    "--profile", profile,
    "--target-minutes", String(targetMinutes),
    "--duration-tolerance-minutes", String(toleranceMinutes),
    "--max-time-stretch", "0.08",
    "--target-lufs", "-14",
    "--allow-double-drops",
  ];
  if (body.preserveOrder || body.mode === "ordered-rebuild") planArgs.push("--preserve-order");
  await runMaker(jobRoot, planArgs);
  await runMaker(jobRoot, ["audit-transitions", "--project", jobRoot]);
  const plan = JSON.parse(await readFile(join(jobRoot, "setplan", "set_plan.json"), "utf8"));
  const audit = JSON.parse(await readFile(join(jobRoot, "setplan", "transition_audit.json"), "utf8"));
  json(res, 200, {
    ok: true,
    jobId,
    request: String(body.request || ""),
    clientRevision: Number(body.clientRevision) || 0,
    plan,
    audit,
  });
}

function finitePlannerTime(value, label) {
  const time = Number(value);
  if (!Number.isFinite(time) || time < 0) throw new Error(`${label} must be a non-negative number`);
  return time;
}

function cueSectionAt(track, time, side) {
  const bpm = Math.max(60, Number(track?.effective_bpm || track?.bpm) || 140);
  const tolerance = Math.max(0.08, 0.5 * 60 / bpm);
  const duration = Number(track?.render_duration) || 0;
  if (time <= tolerance) return "track_start";
  if (duration && duration - time <= tolerance) return "track_end";
  const cuePoints = track?.cue_points && typeof track.cue_points === "object" ? track.cue_points : {};
  const semanticCues = [
    ["pre_drop_64_sec", "pre_drop_64"],
    ["pre_drop_32_sec", "pre_drop_32"],
    ["pre_drop_16_sec", "pre_drop_16"],
    ["pre_drop_8_sec", "pre_drop_8"],
    ["drop_impact_sec", "drop_impact"],
    ["drop_tail_sec", "drop_tail"],
    ["outro_start_sec", "outro"],
    ["intro_start_sec", "intro"],
  ];
  const exact = semanticCues
    .map(([key, label]) => {
      const value = cuePoints[key];
      const cue = value == null || value === "" ? NaN : Number(value);
      return { label, distance: Math.abs(cue - time) };
    })
    .filter((item) => Number.isFinite(item.distance) && item.distance <= tolerance)
    .sort((a, b) => a.distance - b.distance)[0];
  if (exact) return exact.label;

  const segments = Array.isArray(track?.segments) ? track.segments : [];
  const segment = segments.find((item, index) => {
    const start = Number(item?.start) || 0;
    const end = Number(item?.end) || start;
    return start <= time && (time < end || (index === segments.length - 1 && time <= end));
  });
  if (!segment) return side === "from" ? "unknown_exit" : "unknown_entry";
  const label = String(segment.label || "segment").toLowerCase();
  const start = Number(segment.start) || 0;
  const end = Number(segment.end) || start;
  if (label.includes("drop") || segment.is_drop) {
    if (time - start <= tolerance) return "drop_impact";
    if (end - time <= Math.max(tolerance, 60 / bpm)) return "drop_tail";
    return "drop";
  }
  return label;
}

function stripManualListeningMarkers(transition) {
  MANUAL_TRANSITION_CLEARANCE_TOKENS.forEach((key) => delete transition[key]);
  const markerPattern = new RegExp(MANUAL_TRANSITION_CLEARANCE_TOKENS.join("|"), "gi");
  for (const key of ["notes", "target_alignment"]) {
    if (transition[key] == null) continue;
    const cleaned = String(transition[key])
      .replace(markerPattern, "")
      .replace(/\s*;\s*;+/g, "; ")
      .replace(/^\s*;|;\s*$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    if (cleaned) transition[key] = cleaned;
    else delete transition[key];
  }
}

function canonicalTransitionSignature(fromTrack, toTrack, transition, fromMixout, toMixin) {
  const fromRate = Number(fromTrack.playback_rate) || 1;
  const toRate = Number(toTrack.playback_rate) || 1;
  return [
    fromTrack.track_id,
    Number(fromMixout * fromRate).toFixed(3),
    Number(fromRate).toFixed(6),
    toTrack.track_id,
    Number(toMixin * toRate).toFixed(3),
    Number(toRate).toFixed(6),
    String(transition.type || "transition"),
    Number(transition.duration_beats || 0),
  ].join("|");
}

async function auditTransition(req, res) {
  const body = JSON.parse((await collectBody(req)).toString("utf8") || "{}");
  if (!Array.isArray(body.tracks) || body.tracks.length !== 2) throw httpError(400, "Exactly two planned tracks are required");
  if (!body.transition || typeof body.transition !== "object" || Array.isArray(body.transition)) throw httpError(400, "A transition is required");
  const tracks = structuredClone(body.tracks);
  const transition = structuredClone(body.transition);
  stripManualListeningMarkers(transition);
  const requestSignature = String(body.signature || "");
  const fromMixout = finitePlannerTime(body.fromMixoutSec, "Cue 8 mix-out");
  const toMixin = finitePlannerTime(body.toMixinSec, "Cue 5 mix-in");
  const fromTrack = tracks.find((track) => track.track_id === transition.from) || tracks[0];
  const toTrack = tracks.find((track) => track.track_id === transition.to) || tracks[1];
  if (!fromTrack?.track_id || !toTrack?.track_id || fromTrack.track_id === toTrack.track_id) {
    throw httpError(400, "Transition track IDs are invalid");
  }
  const expectedSignature = canonicalTransitionSignature(fromTrack, toTrack, transition, fromMixout, toMixin);
  if (!requestSignature || requestSignature !== expectedSignature) {
    throw httpError(409, "Transition cue signature does not match the submitted tracks and Cue 8 / Cue 5 pair");
  }
  if (body.approval != null) {
    const approval = body.approval;
    if (!approval || typeof approval !== "object" || Array.isArray(approval) || approval.kind !== "manual_vocal_ok") {
      throw httpError(400, "Manual vocal approval is invalid");
    }
    if (String(approval.signature || "") !== expectedSignature) {
      throw httpError(409, "Manual vocal approval does not match the current cue signature");
    }
    transition.manual_vocal_ok = true;
    const notes = String(transition.notes || "").trim();
    transition.notes = [notes, "manual_vocal_ok manual_listened_ok"].filter(Boolean).join("; ");
  }
  transition.from = fromTrack.track_id;
  transition.to = toTrack.track_id;
  transition.from_mixout_sec = Math.round(fromMixout * 1000) / 1000;
  transition.to_mixin_sec = Math.round(toMixin * 1000) / 1000;
  transition.from_section = cueSectionAt(fromTrack, fromMixout, "from");
  transition.to_section = cueSectionAt(toTrack, toMixin, "to");

  const jobId = randomUUID();
  const jobRoot = join(RUNTIME_ROOT, jobId);
  const setPlanRoot = join(jobRoot, "setplan");
  await mkdir(setPlanRoot, { recursive: true });
  await writeFile(join(setPlanRoot, "set_plan.json"), JSON.stringify({ tracks, transitions: [transition] }, null, 2));
  await runMaker(jobRoot, ["audit-transitions", "--project", jobRoot]);
  const audit = JSON.parse(await readFile(join(setPlanRoot, "transition_audit.json"), "utf8"));
  const rawAuditRecord = audit.transitions?.[0] || null;
  const liveProfile = transitionDurationProfile({
    plannedSec: transition.duration_sec,
    plannedBeats: transition.duration_beats,
    remainingOutgoingSec: Math.max(0, Number(fromTrack.render_duration || 0) - fromMixout),
  });
  const liveAuditRecord = normalizeLiveTakeoverAudit({
    type: transition.type,
    audit: rawAuditRecord,
    profile: liveProfile,
  });
  json(res, 200, {
    ok: true,
    jobId,
    signature: requestSignature,
    clientRevision: Number(body.clientRevision) || 0,
    transition,
    audit: liveAuditRecord,
  });
}

async function serveStatic(req, res, url) {
  if (url.pathname === "/") {
    res.writeHead(302, { location: "/digital-mixer/" });
    res.end();
    return;
  }
  if (!url.pathname.startsWith("/digital-mixer/")) {
    json(res, 404, { ok: false, error: "Not found" });
    return;
  }
  const relative = decodeURIComponent(url.pathname.slice("/digital-mixer/".length)) || "index.html";
  const target = resolve(APP_ROOT, normalize(relative));
  if (target !== APP_ROOT && !target.startsWith(`${APP_ROOT}${sep}`)) {
    json(res, 403, { ok: false, error: "Forbidden" });
    return;
  }
  try {
    const info = await stat(target);
    const file = info.isDirectory() ? join(target, "index.html") : target;
    const fileInfo = info.isDirectory() ? await stat(file) : info;
    const extension = extname(file).toLowerCase();
    const contentType = MIME[extension] || "application/octet-stream";
    const range = req.headers.range;
    if (range && SEEKABLE_AUDIO_EXTENSIONS.has(extension)) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(String(range).trim());
      let start = -1;
      let end = -1;
      if (match?.[1]) {
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), fileInfo.size - 1) : fileInfo.size - 1;
      } else if (match?.[2]) {
        const suffixLength = Number(match[2]);
        if (Number.isSafeInteger(suffixLength) && suffixLength > 0) {
          start = Math.max(0, fileInfo.size - suffixLength);
          end = fileInfo.size - 1;
        }
      }
      if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= fileInfo.size) {
        res.writeHead(416, { "content-range": `bytes */${fileInfo.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "content-type": contentType,
        "content-length": end - start + 1,
        "content-range": `bytes ${start}-${end}/${fileInfo.size}`,
        "accept-ranges": "bytes",
        "cache-control": "no-cache",
      });
      createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, {
      "content-type": contentType,
      "content-length": fileInfo.size,
      ...(SEEKABLE_AUDIO_EXTENSIONS.has(extension) ? { "accept-ranges": "bytes" } : {}),
      "cache-control": "no-cache",
    });
    createReadStream(file).pipe(res);
  } catch {
    json(res, 404, { ok: false, error: "Not found" });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
  try {
    if (req.method === "GET" && url.pathname === "/api/health") {
      json(res, 200, await health());
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/analyze") {
      await analyzeTrack(req, res, url);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/plan") {
      await createPlan(req, res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/audit-transition") {
      await auditTransition(req, res);
      return;
    }
    if (req.method === "GET") {
      await serveStatic(req, res, url);
      return;
    }
    json(res, 405, { ok: false, error: "Method not allowed" });
  } catch (error) {
    console.error(error);
    const statusCode = Number(error?.statusCode);
    json(res, Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500, {
      ok: false,
      error: error.message || String(error),
    });
  }
});

server.listen(PORT, HOST, () => {
  const displayHost = HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST;
  console.log(`PULSEGRID ready at http://${displayHost}:${PORT}/digital-mixer/`);
  console.log(`Data directory: ${DATA_ROOT}`);
  console.log(`Python: ${PYTHON}`);
  console.log("bass-set-maker local analysis bridge is enabled");
});
