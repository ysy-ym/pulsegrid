import {
  allowsLiveTakeoverListeningConfirmation,
  formatBeatAmount,
  transitionDurationProfile,
} from "./transition-policy.mjs?v=1";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
const CAMELOT_MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];
const HOT_CUE_COLORS = ["#ff6b35", "#48a8ff", "#b8f23a", "#ffc857", "#a47cff", "#47e6d2", "#ff72ba", "#ff465c"];
const SMART_MIX_CUES = Object.freeze({ incoming: 4, outgoing: 7 });
const HOT_CUE_ROLES = Object.freeze([
  "D1 BUILD",
  "DROP 1",
  "D1 OUT",
  "D2 BUILD",
  "AUTO IN",
  "DROP 2",
  "D2 OUT",
  "AUTO OUT",
]);
const TAG_COLORS = {
  "MELODIC RESET": "#47e6d2",
  "HEAVY DROP": "#ff465c",
  "VOCAL ANCHOR": "#ff72ba",
  "ANTHEM": "#ffc857",
  "PEAK TIME": "#ff6b35",
  "GROOVE": "#48a8ff",
  "INSTRUMENTAL": "#a47cff",
};

const state = {
  tracks: [],
  decks: {},
  crates: {},
  selectedList: "all",
  selectedTrackId: null,
  sortMode: "bpm",
  masterDeck: "A",
  crossfaderCurve: "smooth",
  crossfader: 0,
  audioContext: null,
  audioReady: false,
  pitchWorkletReady: false,
  masterInput: null,
  masterGain: null,
  masterLimiter: null,
  recordDestination: null,
  mediaRecorder: null,
  recordChunks: [],
  samplerGain: null,
  samplerVolume: 0.8,
  samplerQuantize: 0.25,
  analysisWorker: null,
  analysisQueue: [],
  analysisJobs: new Map(),
  activeAnalysis: null,
  analyzerReady: false,
  analyzerHealth: null,
  setRequest: "",
  setPlan: null,
  setAudit: null,
  setAuto: {
    active: false,
    transitioning: false,
    index: -1,
    currentDeck: "A",
    transitionStartedAt: null,
    transitionDurationSec: null,
    manual: false,
    runId: 0,
  },
  transitionCheck: {
    index: -1,
    requestId: 0,
    loading: false,
    readySignature: null,
    phase: "idle",
    previewRunId: 0,
    completedSignature: null,
    cue8: null,
    cue5: null,
    previewDurationSec: null,
    previewBlendStartedAt: null,
  },
  setEdit: {
    busy: false,
    replaceIndex: -1,
    query: "",
    requestId: 0,
  },
  persistedTrackMeta: {},
  activeDeck: "A",
  startedAt: performance.now(),
  raf: null,
};

class Deck {
  constructor(id, element) {
    this.id = id;
    this.el = element;
    this.color = id === "A" ? "#ff6b35" : "#48a8ff";
    this.audio = new Audio();
    this.audio.preload = "metadata";
    this.audio.playsInline = true;
    this.audio.preservesPitch = true;
    this.track = null;
    this.bpm = 0;
    this.gridOffset = 0;
    this.tempo = 0;
    this.bend = 0;
    this.keyShift = 0;
    this.masterTempo = true;
    this.quantize = true;
    this.syncEnabled = false;
    this.slipEnabled = false;
    this.mainCue = 0;
    this.hotCues = Array(8).fill(null);
    this.memoryCues = [];
    this.memoryIndex = -1;
    this.loopBeats = 4;
    this.loop = { active: false, start: 0, end: 0, manualIn: null };
    this.slipOperation = null;
    this.fx = { type: "echo", beat: 1, wet: 0.35, on: false };
    this.fxPanelOpen = false;
    this.mixer = { gain: 1, high: 0, mid: 0, low: 0, filter: 0, volume: 0.9 };
    this.nodes = null;
    this.isInitialized = false;
    this.lastSyncCorrection = 0;
    this.tapTimes = [];
    this.scratchState = null;
    this.momentLoadGeneration = 0;
    this.pendingMomentLoad = null;
    this.loadedMomentTrackId = null;
    this.internalMomentLoad = false;
    this.canvasOverview = $("[data-canvas='overview']", element);
    this.canvasZoom = $("[data-canvas='zoom']", element);
    this.bindings = new Map();
    $$('[data-bind]', element).forEach((node) => {
      const key = node.dataset.bind;
      if (!this.bindings.has(key)) this.bindings.set(key, []);
      this.bindings.get(key).push(node);
    });

    this.audio.addEventListener("play", () => {
      this.el.classList.add("playing");
      this.bind("status", "PLAYING / SIGNAL LIVE");
      this.bind("jog-state", "PLAYING");
      state.activeDeck = this.id;
    });
    this.audio.addEventListener("pause", () => {
      this.el.classList.remove("playing");
      if (this.track) this.bind("status", "PAUSED / TRACK READY");
      this.bind("jog-state", "PAUSED");
    });
    this.audio.addEventListener("ended", () => {
      this.el.classList.remove("playing");
      this.bind("status", "END OF TRACK");
    });
    this.audio.addEventListener("loadedmetadata", () => {
      if (!this.track || !Number.isFinite(this.audio.duration)) return;
      this.track.duration = this.audio.duration;
      this.bind("duration", formatClock(this.audio.duration));
      this.renderTrackInfo();
      renderLibrary();
    });
    this.audio.addEventListener("error", () => {
      if (!this.track) return;
      this.bind("status", "SOURCE OFFLINE / UPLOAD FILE");
    });
    this.renderHotCues();
  }

  async initAudio() {
    if (this.isInitialized) return;
    const context = state.audioContext;
    const source = context.createMediaElementSource(this.audio);
    const inputGain = context.createGain();
    const eqLow = context.createBiquadFilter();
    const eqMid = context.createBiquadFilter();
    const eqHigh = context.createBiquadFilter();
    const highPass = context.createBiquadFilter();
    const lowPass = context.createBiquadFilter();
    const fxFilter = context.createBiquadFilter();
    const gateGain = context.createGain();
    const dryGain = context.createGain();
    const analyser = context.createAnalyser();
    const channelGain = context.createGain();
    const crossGain = context.createGain();

    eqLow.type = "lowshelf";
    eqLow.frequency.value = 160;
    eqMid.type = "peaking";
    eqMid.frequency.value = 1100;
    eqMid.Q.value = 0.72;
    eqHigh.type = "highshelf";
    eqHigh.frequency.value = 7200;
    highPass.type = "highpass";
    highPass.frequency.value = 20;
    highPass.Q.value = 0.7;
    lowPass.type = "lowpass";
    lowPass.frequency.value = 22000;
    lowPass.Q.value = 0.7;
    fxFilter.type = "lowpass";
    fxFilter.frequency.value = 22000;
    fxFilter.Q.value = 0.7;
    gateGain.gain.value = 1;
    dryGain.gain.value = 1;
    channelGain.gain.value = this.mixer.volume;
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;

    let pitchNode = null;
    if (state.pitchWorkletReady) {
      try {
        pitchNode = new AudioWorkletNode(context, "pulsegrid-pitch-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        source.connect(pitchNode);
        pitchNode.connect(inputGain);
      } catch (error) {
        console.warn("Pitch worklet unavailable", error);
        source.connect(inputGain);
      }
    } else {
      source.connect(inputGain);
    }

    inputGain.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(highPass);
    highPass.connect(lowPass);
    lowPass.connect(fxFilter);
    fxFilter.connect(gateGain);
    gateGain.connect(dryGain);
    dryGain.connect(analyser);

    const echoDelay = context.createDelay(4);
    const echoFeedback = context.createGain();
    const echoWet = context.createGain();
    echoDelay.delayTime.value = 0.35;
    echoFeedback.gain.value = 0.42;
    echoWet.gain.value = 0;
    fxFilter.connect(echoDelay);
    echoDelay.connect(echoFeedback);
    echoFeedback.connect(echoDelay);
    echoDelay.connect(echoWet);
    echoWet.connect(analyser);

    const convolver = context.createConvolver();
    const reverbWet = context.createGain();
    convolver.buffer = createImpulseResponse(context, 2.35, 2.6);
    reverbWet.gain.value = 0;
    fxFilter.connect(convolver);
    convolver.connect(reverbWet);
    reverbWet.connect(analyser);

    const flangerDelay = context.createDelay(0.05);
    const flangerFeedback = context.createGain();
    const flangerWet = context.createGain();
    const flangerLfo = context.createOscillator();
    const flangerDepth = context.createGain();
    flangerDelay.delayTime.value = 0.004;
    flangerFeedback.gain.value = 0.34;
    flangerWet.gain.value = 0;
    flangerLfo.frequency.value = 0.22;
    flangerDepth.gain.value = 0.0027;
    flangerLfo.connect(flangerDepth);
    flangerDepth.connect(flangerDelay.delayTime);
    flangerLfo.start();
    fxFilter.connect(flangerDelay);
    flangerDelay.connect(flangerFeedback);
    flangerFeedback.connect(flangerDelay);
    flangerDelay.connect(flangerWet);
    flangerWet.connect(analyser);

    analyser.connect(channelGain);
    channelGain.connect(crossGain);
    crossGain.connect(state.masterInput);

    this.nodes = {
      source,
      pitchNode,
      inputGain,
      eqLow,
      eqMid,
      eqHigh,
      highPass,
      lowPass,
      fxFilter,
      gateGain,
      dryGain,
      analyser,
      channelGain,
      crossGain,
      echoDelay,
      echoFeedback,
      echoWet,
      convolver,
      reverbWet,
      flangerDelay,
      flangerFeedback,
      flangerWet,
      flangerLfo,
      meterData: new Uint8Array(analyser.frequencyBinCount),
    };

    this.isInitialized = true;
    this.applyMixerState();
    this.applyTempo();
    this.applyKeyShift();
    this.applyFx();
    updateCrossfader();
  }

  loadTrack(track) {
    if (!track) return;
    if (!this.internalMomentLoad && state.setAuto.active) takeManualControl();
    if (!this.internalMomentLoad && state.transitionCheck.index >= 0) cancelTransitionCheck();
    if (!this.internalMomentLoad) {
      this.momentLoadGeneration += 1;
      this.pendingMomentLoad = null;
    }
    this.loadedMomentTrackId = null;
    const wasPlaying = !this.audio.paused;
    this.audio.pause();
    this.track = track;
    this.bpm = Number(track.bpm) || 0;
    this.gridOffset = Number(track.gridOffset) || 0;
    this.tempo = 0;
    this.keyShift = 0;
    this.mainCue = Number(track.mainCue) || this.gridOffset || 0;
    this.hotCues = [...(track.hotCues || Array(8).fill(null))].slice(0, 8);
    while (this.hotCues.length < 8) this.hotCues.push(null);
    this.memoryCues = [...(track.memoryCues || [])];
    this.memoryIndex = -1;
    this.loop = { active: false, start: 0, end: 0, manualIn: null };
    this.slipOperation = null;
    this.syncEnabled = false;
    this.el.classList.add("has-track");
    this.el.classList.remove("playing", "loop-active");
    this.audio.loop = false;
    this.audio.src = resolveTrackUrl(track.url);
    this.audio.load();
    this.audio.currentTime = 0;
    this.applyTempo();
    this.applyKeyShift();
    this.renderTrackInfo();
    this.renderHotCues();
    this.updateControlStates();
    this.bind("status", track.analyzing ? "BASS-SET-MAKER ANALYZING…" : "PAUSED / TRACK READY");
    this.bind("jog-state", "PAUSED");
    state.activeDeck = this.id;
    renderLibrary();
    toast(`Loaded to Deck ${this.id}`, `${track.artist} — ${track.title}`, this.id === "A" ? "deck-a-toast" : "deck-b-toast");

    if (!track.analyzed && !track.analyzing) queueAnalysis(track);
    if (wasPlaying) this.play();
  }

  async play() {
    this.el.dataset.audioState = "starting";
    if (!this.track) {
      toast(`Deck ${this.id} is empty`, "Load a track from the library or upload audio.", "error");
      return false;
    }
    try {
      const playback = this.audio.play();
      this.el.dataset.audioState = "requested";
      const ready = await ensureAudio();
      if (!ready) {
        playback.catch(() => {});
        this.audio.pause();
        return false;
      }
      await playback;
      this.el.dataset.audioState = "playing";
      return true;
    } catch (error) {
      this.el.dataset.audioState = `error:${error?.name || "unknown"}`;
      this.bind("status", "SOURCE UNAVAILABLE / RELOAD FILE");
      toast("Track source unavailable", "Run the local server from the workspace root, or upload the audio file again.", "error");
      return false;
    }
  }

  togglePlay() {
    this.el.dataset.togglePath = this.audio.paused ? "play" : "pause";
    if (this.audio.paused) this.play();
    else this.audio.pause();
  }

  bind(name, value) {
    for (const node of this.bindings.get(name) || []) node.textContent = value;
  }

  renderTrackInfo() {
    if (!this.track) return;
    this.bind("title", this.track.title);
    this.bind("artist", this.track.artist);
    this.bind("duration", formatClock(this.track.duration || 0));
    this.bind("bpm", this.bpm ? this.effectiveBpm.toFixed(1) : "—");
    this.bind("jog-bpm", this.bpm ? this.effectiveBpm.toFixed(1) : "—");
    this.bind("tempo", `${signed(this.tempo, 2)}%`);
    this.bind("tempo-output", signed(this.tempo, 2));
    this.bind("key-shift", this.keyShift > 0 ? `+${this.keyShift}` : String(this.keyShift));
    const key = this.effectiveKey;
    this.bind("key", key.label);
    this.bind("camelot", key.camelot);
    this.bind("grid-offset", `OFFSET ${signed(this.gridOffset * 1000, 0)}ms`);
    this.bind("grid-state", this.track.analyzed ? "ANALYZED" : this.track.analyzing ? "SCANNING" : "MANUAL");
    const tempoInput = $("[data-control='tempo']", this.el);
    if (tempoInput) tempoInput.value = String(this.tempo);
  }

  renderHotCues() {
    $$('[data-hotcue]', this.el).forEach((button) => {
      const index = Number(button.dataset.hotcue);
      const cue = this.hotCues[index];
      const label = $("span", button);
      const role = HOT_CUE_ROLES[index] || `CUE ${index + 1}`;
      button.style.setProperty("--cue-color", HOT_CUE_COLORS[index]);
      button.classList.toggle("set", cue != null);
      button.classList.toggle("smart-mix-cue", index === SMART_MIX_CUES.incoming || index === SMART_MIX_CUES.outgoing);
      button.dataset.cueRole = role;
      label.textContent = cue == null ? "EMPTY" : formatTime(cue);
      button.title = cue == null
        ? `Set Hot Cue ${index + 1} · ${role}`
        : `${role} · ${formatTime(cue)} · click to jump · Shift-click to overwrite · right-click to clear`;
      button.setAttribute("aria-label", `Hot Cue ${index + 1}, ${role}, ${cue == null ? "empty" : formatTime(cue)}`);
    });
  }

  updateControlStates() {
    $("[data-action='sync']", this.el)?.classList.toggle("active", this.syncEnabled);
    $("[data-action='set-master']", this.el)?.classList.toggle("active", state.masterDeck === this.id);
    const slipButton = $("[data-action='slip']", this.el);
    slipButton?.classList.toggle("active", this.slipEnabled);
    if (slipButton) $("small", slipButton).textContent = this.slipEnabled ? "ON" : "OFF";
    $("[data-action='master-tempo']", this.el)?.classList.toggle("active", this.masterTempo);
    $("[data-action='quantize']", this.el)?.classList.toggle("active", this.quantize);
    const loopButton = $("[data-action='loop-toggle']", this.el);
    loopButton?.classList.toggle("active", this.loop.active);
    if (loopButton) loopButton.textContent = `LOOP ${formatBeatCount(this.loopBeats)}`;
    this.el.classList.toggle("slip-active", this.slipEnabled);
    this.el.classList.toggle("loop-active", this.loop.active);
    const fxButton = $("[data-action='fx-toggle']", this.el);
    fxButton?.classList.toggle("active", this.fx.on);
    const fxPanelButton = $("[data-action='fx-panel-toggle']", this.el);
    const fxRack = $(".fx-rack", this.el);
    this.el.classList.toggle("fx-panel-open", this.fxPanelOpen);
    if (fxRack) fxRack.hidden = !this.fxPanelOpen;
    if (fxPanelButton) {
      fxPanelButton.classList.toggle("active", this.fxPanelOpen);
      fxPanelButton.setAttribute("aria-expanded", String(this.fxPanelOpen));
      fxPanelButton.textContent = this.fxPanelOpen ? "FX ▲" : "FX ▼";
      fxPanelButton.title = `${this.fxPanelOpen ? "Hide" : "Show"} Deck ${this.id} effects`;
    }
    this.bind("fx-state", this.fx.on ? `${this.fx.type.toUpperCase()} / ${formatBeatCount(this.fx.beat)}` : "BYPASS");
  }

  get effectiveBpm() {
    return this.bpm * (1 + this.tempo / 100);
  }

  get beatDuration() {
    return this.bpm ? 60 / this.bpm : 0.5;
  }

  get effectiveKey() {
    if (!this.track || this.track.keyRoot == null) return { label: "NO KEY", camelot: "—" };
    const root = mod(this.track.keyRoot + this.keyShift, 12);
    const mode = this.track.keyMode || "minor";
    return {
      label: `${NOTE_NAMES[root]} ${mode === "major" ? "MAJ" : "MIN"}`,
      camelot: mode === "major" ? CAMELOT_MAJOR[root] : CAMELOT_MINOR[root],
    };
  }

  quantizeTime(time) {
    if (!this.bpm || !this.quantize) return clamp(time, 0, this.duration);
    const beat = this.beatDuration;
    return clamp(this.gridOffset + Math.round((time - this.gridOffset) / beat) * beat, 0, this.duration);
  }

  get duration() {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : this.track?.duration || 0;
  }

  setTempo(value) {
    this.tempo = clamp(Number(value) || 0, -16, 16);
    this.applyTempo();
    this.renderTrackInfo();
    if (this.syncEnabled) alignDeckPhase(this);
  }

  applyTempo() {
    const baseRate = clamp(1 + this.tempo / 100, 0.5, 2);
    const bendMultiplier = 1 + this.bend * 0.04;
    this.audio.playbackRate = clamp(baseRate * bendMultiplier, 0.5, 2);
    this.audio.preservesPitch = this.masterTempo;
    this.audio.mozPreservesPitch = this.masterTempo;
    this.audio.webkitPreservesPitch = this.masterTempo;
    if (this.nodes) this.applyFx();
  }

  setKeyShift(value) {
    this.keyShift = clamp(Math.round(value), -12, 12);
    this.applyKeyShift();
    this.renderTrackInfo();
  }

  applyKeyShift() {
    const parameter = this.nodes?.pitchNode?.parameters?.get("pitchRatio");
    if (!parameter || !state.audioContext) return;
    const ratio = 2 ** (this.keyShift / 12);
    parameter.setTargetAtTime(ratio, state.audioContext.currentTime, 0.025);
  }

  applyMixerState() {
    if (!this.nodes || !state.audioContext) return;
    const now = state.audioContext.currentTime;
    this.nodes.inputGain.gain.setTargetAtTime(this.mixer.gain, now, 0.015);
    this.nodes.eqHigh.gain.setTargetAtTime(this.mixer.high, now, 0.015);
    this.nodes.eqMid.gain.setTargetAtTime(this.mixer.mid, now, 0.015);
    this.nodes.eqLow.gain.setTargetAtTime(this.mixer.low, now, 0.015);
    this.nodes.channelGain.gain.setTargetAtTime(this.mixer.volume, now, 0.012);

    const filterValue = this.mixer.filter;
    const hpFrequency = filterValue > 0 ? 20 * 10 ** (filterValue * 2.7) : 20;
    const lpFrequency = filterValue < 0 ? 22000 / 10 ** (-filterValue * 2.35) : 22000;
    this.nodes.highPass.frequency.setTargetAtTime(clamp(hpFrequency, 20, 12000), now, 0.02);
    this.nodes.lowPass.frequency.setTargetAtTime(clamp(lpFrequency, 80, 22000), now, 0.02);
  }

  setMixerParam(param, value) {
    this.mixer[param] = Number(value);
    this.applyMixerState();
  }

  applyFx() {
    if (!this.nodes || !state.audioContext) return;
    const now = state.audioContext.currentTime;
    const wet = this.fx.on ? this.fx.wet : 0;
    this.nodes.echoWet.gain.setTargetAtTime(this.fx.type === "echo" ? wet * 0.78 : 0, now, 0.018);
    this.nodes.reverbWet.gain.setTargetAtTime(this.fx.type === "reverb" ? wet * 0.9 : 0, now, 0.018);
    this.nodes.flangerWet.gain.setTargetAtTime(this.fx.type === "flanger" ? wet * 0.68 : 0, now, 0.018);
    this.nodes.echoDelay.delayTime.setTargetAtTime(clamp((60 / Math.max(40, this.effectiveBpm || 120)) * this.fx.beat, 0.04, 3.8), now, 0.025);
    this.nodes.flangerLfo.frequency.setTargetAtTime(clamp((this.effectiveBpm || 120) / 60 / Math.max(0.25, this.fx.beat), 0.08, 7), now, 0.08);
    const filterActive = this.fx.on && this.fx.type === "filter";
    const fxCutoff = filterActive ? 18000 / 10 ** (wet * 1.85) : 22000;
    this.nodes.fxFilter.frequency.setTargetAtTime(clamp(fxCutoff, 180, 22000), now, 0.02);
    if (!(this.fx.on && this.fx.type === "gate")) this.nodes.gateGain.gain.setTargetAtTime(1, now, 0.01);
  }

  setFxType(type) {
    this.fx.type = type;
    this.applyFx();
    this.updateControlStates();
  }

  setFxBeat(beat) {
    this.fx.beat = Number(beat);
    this.applyFx();
    this.updateControlStates();
  }

  setFxWet(value) {
    this.fx.wet = clamp(Number(value), 0, 1);
    this.applyFx();
  }

  toggleFx() {
    this.fx.on = !this.fx.on;
    this.applyFx();
    this.updateControlStates();
  }

  beginSlipOperation(type) {
    if (!this.slipEnabled || this.slipOperation) return;
    this.slipOperation = {
      type,
      sourceTime: this.audio.currentTime,
      wallTime: performance.now(),
      wasPlaying: !this.audio.paused,
      playbackRate: this.audio.playbackRate,
    };
  }

  endSlipOperation() {
    if (!this.slipOperation) return;
    const elapsed = Math.max(0, (performance.now() - this.slipOperation.wallTime) / 1000);
    const hiddenTime = this.slipOperation.sourceTime + (this.slipOperation.wasPlaying ? elapsed * this.slipOperation.playbackRate : 0);
    this.audio.currentTime = clamp(hiddenTime, 0, this.duration);
    this.slipOperation = null;
  }

  activateLoop(start = null, end = null) {
    if (!this.track || !this.bpm) {
      toast("Loop unavailable", "Analyze or set BPM before creating beat loops.", "error");
      return;
    }
    if (this.loop.active) {
      this.deactivateLoop();
      return;
    }
    const loopStart = start == null ? this.quantizeTime(this.audio.currentTime) : start;
    const loopEnd = end == null ? loopStart + this.loopBeats * this.beatDuration : end;
    if (loopEnd <= loopStart + 0.02) return;
    this.beginSlipOperation("loop");
    this.loop = {
      active: true,
      start: clamp(loopStart, 0, this.duration),
      end: clamp(loopEnd, 0, this.duration),
      manualIn: null,
    };
    this.audio.currentTime = this.loop.start;
    this.updateControlStates();
  }

  deactivateLoop() {
    this.loop.active = false;
    if (this.slipEnabled) this.endSlipOperation();
    this.updateControlStates();
  }

  enforceLoop() {
    if (!this.loop.active || this.loop.end <= this.loop.start) return;
    if (this.audio.currentTime >= this.loop.end || this.audio.currentTime < this.loop.start - 0.05) {
      const length = this.loop.end - this.loop.start;
      const overflow = Math.max(0, this.audio.currentTime - this.loop.end);
      this.audio.currentTime = this.loop.start + (overflow % length);
    }
  }

  setHotCue(index, { replace = false } = {}) {
    if (!this.track) return;
    if (state.setAuto.active) takeManualControl();
    const current = this.quantizeTime(this.audio.currentTime);
    if (this.hotCues[index] == null || replace) {
      this.hotCues[index] = current;
      markHotCueOverride(this.track, index);
      this.saveTrackState({ affectsSetPlan: index === SMART_MIX_CUES.incoming || index === SMART_MIX_CUES.outgoing });
      this.renderHotCues();
      const role = HOT_CUE_ROLES[index] || `CUE ${index + 1}`;
      toast(`Hot Cue ${index + 1} ${replace ? "updated" : "set"}`, `${role} · Deck ${this.id} · ${formatTime(current)}`, this.id === "A" ? "deck-a-toast" : "deck-b-toast");
    } else {
      this.audio.currentTime = this.hotCues[index];
      const button = $(`[data-hotcue='${index}']`, this.el);
      button?.classList.add("triggered");
      setTimeout(() => button?.classList.remove("triggered"), 130);
    }
  }

  clearHotCue(index) {
    if (this.hotCues[index] == null) return;
    if (state.setAuto.active) takeManualControl();
    this.hotCues[index] = null;
    markHotCueOverride(this.track, index);
    this.saveTrackState({ affectsSetPlan: index === SMART_MIX_CUES.incoming || index === SMART_MIX_CUES.outgoing });
    this.renderHotCues();
    toast(`Hot Cue ${index + 1} cleared`, `${HOT_CUE_ROLES[index] || "USER CUE"} · Auto Play will not fall back to an old point.`, this.id === "A" ? "deck-a-toast" : "deck-b-toast");
  }

  addMemoryCue() {
    if (!this.track) return;
    const cue = this.quantizeTime(this.audio.currentTime);
    if (!this.memoryCues.some((value) => Math.abs(value - cue) < 0.02)) this.memoryCues.push(cue);
    this.memoryCues.sort((a, b) => a - b);
    this.memoryIndex = this.memoryCues.indexOf(cue);
    this.saveTrackState();
    toast("Memory Cue stored", `Deck ${this.id} · ${formatTime(cue)}`, this.id === "A" ? "deck-a-toast" : "deck-b-toast");
  }

  navigateMemory(direction) {
    if (!this.memoryCues.length) return;
    this.memoryIndex = mod(this.memoryIndex + direction, this.memoryCues.length);
    this.audio.currentTime = this.memoryCues[this.memoryIndex];
  }

  beatJump(beats) {
    if (!this.track) return;
    const delta = Number(beats) * this.beatDuration;
    this.audio.currentTime = clamp(this.audio.currentTime + delta, 0, this.duration);
    if (this.loop.active) {
      this.loop.start = clamp(this.loop.start + delta, 0, this.duration);
      this.loop.end = clamp(this.loop.end + delta, 0, this.duration);
    }
  }

  handleMainCue() {
    if (!this.track) return;
    if (!this.audio.paused) {
      this.audio.pause();
      this.audio.currentTime = this.mainCue;
    } else {
      this.mainCue = this.quantizeTime(this.audio.currentTime);
      this.saveTrackState();
      toast("Main cue updated", `Deck ${this.id} · ${formatTime(this.mainCue)}`, this.id === "A" ? "deck-a-toast" : "deck-b-toast");
    }
  }

  saveTrackState({ affectsSetPlan = false } = {}) {
    if (!this.track) return;
    const previousGridOffset = Number(this.track.gridOffset) || 0;
    this.track.hotCues = [...this.hotCues];
    this.track.memoryCues = [...this.memoryCues];
    this.track.mainCue = this.mainCue;
    this.track.gridOffset = this.gridOffset;
    this.track.bpm = this.bpm;
    if (this.track.bassAnalysis) {
      const shift = this.gridOffset - previousGridOffset;
      this.track.bassAnalysis.bpm = this.bpm;
      if (shift && Array.isArray(this.track.bassAnalysis.beats)) {
        this.track.bassAnalysis.beats = this.track.bassAnalysis.beats.map((time) => Math.max(0, Number(time) + shift));
      }
      if (shift && Array.isArray(this.track.bassAnalysis.downbeats)) {
        this.track.bassAnalysis.downbeats = this.track.bassAnalysis.downbeats.map((time) => Math.max(0, Number(time) + shift));
      }
      const cueMap = this.track.bassAnalysis.cue_points || (this.track.bassAnalysis.cue_points = {});
      const mixIn = finiteCue(this.hotCues[SMART_MIX_CUES.incoming], this.track.duration);
      const mixOut = finiteCue(this.hotCues[SMART_MIX_CUES.outgoing], this.track.duration);
      if (mixIn == null) {
        delete cueMap.auto_mix_in_sec;
        delete cueMap.mix_in_sec;
      } else {
        cueMap.auto_mix_in_sec = mixIn;
        cueMap.mix_in_sec = mixIn;
      }
      if (mixOut == null) {
        delete cueMap.auto_mix_out_sec;
        delete cueMap.mix_out_sec;
      } else {
        cueMap.auto_mix_out_sec = mixOut;
        cueMap.mix_out_sec = mixOut;
      }
      cueMap.hot_cues = this.hotCues.map((value, index) => ({
        number: index + 1,
        role: HOT_CUE_ROLES[index],
        sec: finiteCue(value, this.track.duration),
        user_override: Boolean(this.track.hotCueOverrides?.[index]),
      }));
      this.track.cuePoints = cueMap;
    }
    updateTrackCueReadiness(this.track);
    syncTrackCuesToLoadedDecks(this.track, this.id);
    if (affectsSetPlan) refreshSetPlanFromLiveCues(this.track.id);
    savePersistentState();
    renderLibrary();
    renderSetCreationReadiness();
    if (affectsSetPlan) renderSetlist();
  }

  tick(now) {
    if (!this.track) {
      drawEmptyWave(this.canvasOverview, this.color, 0.28);
      drawEmptyWave(this.canvasZoom, this.color, 0.42);
      return;
    }

    this.enforceLoop();
    this.applyGate(now);
    this.correctSync(now);

    const time = this.audio.currentTime || 0;
    const duration = this.duration || 0;
    this.bind("elapsed", formatTime(time));
    this.bind("remaining", `−${formatTime(Math.max(0, duration - time))}`);

    if (this.bpm) {
      const absoluteBeat = Math.floor((time - this.gridOffset) / this.beatDuration);
      const beat = mod(absoluteBeat, 4) + 1;
      const bar = Math.max(1, Math.floor(absoluteBeat / 4) + 1);
      this.bind("phrase", `BAR ${String(bar).padStart(2, "0")} · BEAT ${beat}`);
    }

    drawOverview(this);
    drawZoom(this);
    this.updateSlipGhost();
    this.updateMeter();
  }

  applyGate() {
    if (!this.nodes || !this.fx.on || this.fx.type !== "gate" || !state.audioContext) return;
    const beat = (this.audio.currentTime - this.gridOffset) / this.beatDuration;
    const divisions = Math.max(1, Math.round(1 / this.fx.beat));
    const phase = mod(beat * divisions, 1);
    const open = phase < 0.58;
    const target = open ? 1 : Math.max(0.015, 1 - this.fx.wet * 0.98);
    this.nodes.gateGain.gain.setTargetAtTime(target, state.audioContext.currentTime, 0.006);
  }

  correctSync(now) {
    if (!this.syncEnabled || now - this.lastSyncCorrection < 850) return;
    const master = state.decks[state.masterDeck];
    if (!master || master === this || !master.track || !this.track || master.audio.paused || this.audio.paused) return;
    this.lastSyncCorrection = now;
    const delta = phaseDeltaSeconds(this, master);
    if (Math.abs(delta) > 0.018 && Math.abs(delta) < this.beatDuration * 0.45) {
      this.audio.currentTime = clamp(this.audio.currentTime + delta * 0.28, 0, this.duration);
    }
  }

  updateSlipGhost() {
    const node = $("[data-bind='slip-ghost']", this.el);
    if (!node || !this.slipOperation || !this.slipEnabled) {
      if (node) node.style.display = "none";
      return;
    }
    const elapsed = (performance.now() - this.slipOperation.wallTime) / 1000;
    const hiddenTime = this.slipOperation.sourceTime + elapsed * this.slipOperation.playbackRate;
    const windowSeconds = this.beatDuration * 32;
    const relative = 0.5 + (hiddenTime - this.audio.currentTime) / windowSeconds;
    node.style.display = "block";
    node.style.left = `${clamp(relative * 100, 0, 100)}%`;
  }

  updateMeter() {
    const meter = $(`[data-meter='${this.id}']`);
    if (!meter) return;
    let level = this.audio.paused ? 0.025 : 0.12;
    if (this.nodes) {
      this.nodes.analyser.getByteFrequencyData(this.nodes.meterData);
      let sum = 0;
      for (const value of this.nodes.meterData) sum += value * value;
      level = Math.sqrt(sum / Math.max(1, this.nodes.meterData.length)) / 255;
    }
    const bars = $$('i', meter);
    bars[0]?.style.setProperty("--meter-height", `${clamp(level * 125, 3, 100)}%`);
    bars[1]?.style.setProperty("--meter-height", `${clamp(level * 116 + Math.sin(performance.now() / 73) * 3, 3, 100)}%`);
    return level;
  }
}

async function initializeAudioEngine() {
  if (state.audioContext) return state.audioContext;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error("Web Audio API is not supported in this browser.");

  const context = new AudioContextClass({ latencyHint: "interactive" });
  state.audioContext = context;
  state.masterInput = context.createGain();
  state.masterLimiter = context.createDynamicsCompressor();
  state.masterAnalyser = context.createAnalyser();
  state.masterGain = context.createGain();
  state.recordDestination = context.createMediaStreamDestination();
  state.samplerGain = context.createGain();

  state.masterLimiter.threshold.value = -5;
  state.masterLimiter.knee.value = 5;
  state.masterLimiter.ratio.value = 9;
  state.masterLimiter.attack.value = 0.0025;
  state.masterLimiter.release.value = 0.12;
  state.masterAnalyser.fftSize = 256;
  state.masterAnalyser.smoothingTimeConstant = 0.76;
  state.masterMeterData = new Uint8Array(state.masterAnalyser.frequencyBinCount);
  state.masterGain.gain.value = Number($("#masterVolume")?.value || 0.88);
  state.samplerGain.gain.value = state.samplerVolume;

  state.masterInput.connect(state.masterLimiter);
  state.masterLimiter.connect(state.masterAnalyser);
  state.masterAnalyser.connect(state.masterGain);
  state.masterGain.connect(context.destination);
  state.masterGain.connect(state.recordDestination);
  state.samplerGain.connect(state.masterInput);

  try {
    await context.audioWorklet.addModule(new URL("./pitch-processor.js", import.meta.url));
    state.pitchWorkletReady = true;
  } catch (error) {
    state.pitchWorkletReady = false;
    console.warn("Granular pitch shifter could not be loaded; using browser pitch preservation only.", error);
  }

  await Promise.all(Object.values(state.decks).map((deck) => deck.initAudio()));
  state.audioReady = true;
  document.documentElement.dataset.audioEngine = "armed";
  updateCrossfader();
  return context;
}

async function ensureAudio() {
  try {
    const context = await initializeAudioEngine();
    if (context.state !== "running") {
      await Promise.race([
        context.resume().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 900)),
      ]);
    }
    const running = context.state === "running";
    document.documentElement.dataset.audioEngine = context.state;
    $("#audioGate")?.classList.toggle("visible", !running);
    if (running) {
      $("#audioGate")?.setAttribute("aria-hidden", "true");
      return true;
    }
    $("#audioGate")?.setAttribute("aria-hidden", "false");
    return false;
  } catch (error) {
    console.error(error);
    toast("Audio engine failed", error.message || String(error), "error");
    $("#audioGate")?.classList.add("visible");
    return false;
  }
}

function createImpulseResponse(context, seconds = 2, decay = 2) {
  const length = Math.floor(context.sampleRate * seconds);
  const impulse = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < impulse.numberOfChannels; channel += 1) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** decay;
    }
  }
  return impulse;
}

function initializeApp() {
  loadPersistentState();
  state.decks.A = new Deck("A", $(".deck-a"));
  state.decks.B = new Deck("B", $(".deck-b"));

  bindDeckControls(state.decks.A);
  bindDeckControls(state.decks.B);
  bindMixerControls();
  bindLibraryControls();
  bindSetCreationControls();
  bindGlobalControls();
  initializeKnobs();
  renderCustomCrates();
  renderLibrary();
  renderSetlist();
  renderSetCreationReadiness();
  setMasterDeck("A", false);
  updateCrossfader();
  checkAnalyzerHealth();

  initializeAudioEngine().catch((error) => {
    document.documentElement.dataset.audioEngine = `error:${error?.name || "unknown"}`;
    console.warn("Audio engine will retry on first interaction.", error);
  });

  setTimeout(() => $("#bootScreen")?.classList.add("hidden"), 720);
  animationLoop(performance.now());
}

function toggleDeckPlayback(deck) {
  if (!deck) return;
  if (state.setAuto.active) takeManualControl();
  if (transitionPreviewIsPlaying()) stopTransitionPreview({ completed: false, resetToCues: false });
  deck.togglePlay();
}

function bindDeckControls(deck) {
  deck.el.addEventListener("click", (event) => {
    const fxPanelToggle = event.target.closest("[data-action='fx-panel-toggle']");
    if (transitionPreviewIsPlaying() && !fxPanelToggle) stopTransitionPreview({ completed: false, resetToCues: false });
    const hotCue = event.target.closest("[data-hotcue]");
    if (hotCue) {
      deck.setHotCue(Number(hotCue.dataset.hotcue), { replace: event.shiftKey });
      return;
    }

    const padMode = event.target.closest("[data-pad-mode]");
    if (padMode) {
      const mode = padMode.dataset.padMode;
      $$('[data-pad-mode]', deck.el).forEach((button) => button.classList.toggle("active", button === padMode));
      $$('[data-pad-panel]', deck.el).forEach((panel) => {
        panel.style.display = panel.dataset.padPanel === mode ? "grid" : "none";
      });
      return;
    }

    const loopSize = event.target.closest("[data-loop-beats]");
    if (loopSize) {
      deck.loopBeats = Number(loopSize.dataset.loopBeats);
      $$('[data-loop-beats]', deck.el).forEach((button) => button.classList.toggle("selected", button === loopSize));
      if (deck.loop.active) deck.loop.end = Math.min(deck.duration, deck.loop.start + deck.loopBeats * deck.beatDuration);
      deck.updateControlStates();
      return;
    }

    const fxType = event.target.closest("[data-fx]");
    if (fxType) {
      $$('[data-fx]', deck.el).forEach((button) => button.classList.toggle("active", button === fxType));
      deck.setFxType(fxType.dataset.fx);
      return;
    }

    const fxBeat = event.target.closest("[data-fx-beat]");
    if (fxBeat) {
      $$('[data-fx-beat]', deck.el).forEach((button) => button.classList.toggle("active", button === fxBeat));
      deck.setFxBeat(Number(fxBeat.dataset.fxBeat));
      return;
    }

    const actionNode = event.target.closest("[data-action]");
    if (!actionNode) return;
    const action = actionNode.dataset.action;
    const value = Number(actionNode.dataset.value);

    switch (action) {
      case "play":
        toggleDeckPlayback(deck);
        break;
      case "cue-main":
        deck.handleMainCue();
        break;
      case "set-master":
        setMasterDeck(deck.id);
        break;
      case "sync":
        toggleSync(deck);
        break;
      case "key-sync":
        syncKey(deck);
        break;
      case "slip":
        deck.slipEnabled = !deck.slipEnabled;
        if (!deck.slipEnabled && deck.slipOperation) deck.endSlipOperation();
        deck.updateControlStates();
        break;
      case "grid-nudge":
        deck.gridOffset += value;
        deck.saveTrackState();
        deck.renderTrackInfo();
        break;
      case "set-downbeat":
        deck.gridOffset = deck.audio.currentTime;
        deck.saveTrackState();
        deck.renderTrackInfo();
        toast("Downbeat set", `Deck ${deck.id} · ${formatTime(deck.gridOffset)}`, deck.id === "A" ? "deck-a-toast" : "deck-b-toast");
        break;
      case "bpm-adjust":
        deck.bpm = clamp(deck.bpm + value, 30, 300);
        deck.saveTrackState();
        deck.renderTrackInfo();
        break;
      case "bpm-scale":
        deck.bpm = clamp(deck.bpm * value, 30, 300);
        deck.saveTrackState();
        deck.renderTrackInfo();
        break;
      case "tap-bpm":
        tapBpm(deck);
        break;
      case "memory-add":
        deck.addMemoryCue();
        break;
      case "memory-prev":
        deck.navigateMemory(-1);
        break;
      case "memory-next":
        deck.navigateMemory(1);
        break;
      case "beat-jump":
        deck.beatJump(value);
        break;
      case "quantize":
        deck.quantize = !deck.quantize;
        deck.updateControlStates();
        break;
      case "loop-toggle":
        deck.loop.active ? deck.deactivateLoop() : deck.activateLoop();
        break;
      case "loop-in":
        deck.loop.manualIn = deck.quantizeTime(deck.audio.currentTime);
        toast("Manual Loop IN", `Deck ${deck.id} · ${formatTime(deck.loop.manualIn)}`, deck.id === "A" ? "deck-a-toast" : "deck-b-toast");
        break;
      case "loop-out": {
        const start = deck.loop.manualIn;
        const end = deck.quantizeTime(deck.audio.currentTime);
        if (start == null || end <= start) {
          toast("Loop OUT rejected", "Set an IN point before the OUT point.", "error");
        } else {
          deck.activateLoop(start, end);
        }
        break;
      }
      case "master-tempo":
        deck.masterTempo = !deck.masterTempo;
        deck.applyTempo();
        deck.updateControlStates();
        break;
      case "key-shift":
        deck.setKeyShift(deck.keyShift + value);
        break;
      case "fx-toggle":
        deck.toggleFx();
        ensureAudio();
        break;
      case "fx-panel-toggle":
        deck.fxPanelOpen = !deck.fxPanelOpen;
        deck.updateControlStates();
        break;
      default:
        break;
    }
  });

  $$('[data-hotcue]', deck.el).forEach((button) => {
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      deck.clearHotCue(Number(button.dataset.hotcue));
    });
  });

  const tempo = $("[data-control='tempo']", deck.el);
  tempo?.addEventListener("input", () => deck.setTempo(tempo.value));
  tempo?.addEventListener("dblclick", () => deck.setTempo(0));

  $$('[data-action="pitch-bend"]', deck.el).forEach((button) => {
    const engage = (event) => {
      event.preventDefault();
      deck.bend = Number(button.dataset.value);
      deck.applyTempo();
    };
    const release = () => {
      deck.bend = 0;
      deck.applyTempo();
    };
    button.addEventListener("pointerdown", engage);
    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", release);
    button.addEventListener("pointerleave", release);
  });

  deck.canvasOverview.addEventListener("pointerdown", (event) => {
    if (!deck.track) return;
    if (transitionPreviewIsPlaying()) stopTransitionPreview({ completed: false, resetToCues: false });
    const rect = deck.canvasOverview.getBoundingClientRect();
    deck.audio.currentTime = clamp(((event.clientX - rect.left) / rect.width) * deck.duration, 0, deck.duration);
  });

  bindScratchSurface(deck, $(".zoom-wrap", deck.el), 0.032);
  bindScratchSurface(deck, $(".jog", deck.el), 0.018);

  deck.el.addEventListener("dragover", (event) => {
    if ([...event.dataTransfer.types].includes("application/x-pulsegrid-track")) event.preventDefault();
  });
  deck.el.addEventListener("drop", (event) => {
    const id = event.dataTransfer.getData("application/x-pulsegrid-track");
    if (!id) return;
    event.preventDefault();
    deck.loadTrack(state.tracks.find((track) => track.id === id));
  });
}

function bindScratchSurface(deck, surface, sensitivity) {
  if (!surface) return;
  surface.addEventListener("pointerdown", (event) => {
    if (!deck.track || event.button !== 0) return;
    if (transitionPreviewIsPlaying()) stopTransitionPreview({ completed: false, resetToCues: false });
    event.preventDefault();
    surface.setPointerCapture?.(event.pointerId);
    deck.scratchState = {
      x: event.clientX,
      startTime: deck.audio.currentTime,
      wasPlaying: !deck.audio.paused,
      pointerId: event.pointerId,
    };
    deck.beginSlipOperation("scratch");
    deck.audio.pause();
    deck.bind("jog-state", "SCRATCH");
  });

  surface.addEventListener("pointermove", (event) => {
    if (!deck.scratchState || deck.scratchState.pointerId !== event.pointerId) return;
    const delta = (deck.scratchState.x - event.clientX) * sensitivity;
    deck.audio.currentTime = clamp(deck.scratchState.startTime + delta, 0, deck.duration);
  });

  const finish = (event) => {
    if (!deck.scratchState || (event.pointerId != null && deck.scratchState.pointerId !== event.pointerId)) return;
    const resume = deck.scratchState.wasPlaying;
    if (deck.slipEnabled) deck.endSlipOperation();
    deck.scratchState = null;
    deck.bind("jog-state", resume ? "PLAYING" : "PAUSED");
    if (resume) deck.play();
  };
  surface.addEventListener("pointerup", finish);
  surface.addEventListener("pointercancel", finish);
}

function tapBpm(deck) {
  const now = performance.now();
  deck.tapTimes = deck.tapTimes.filter((time) => now - time < 2600);
  deck.tapTimes.push(now);
  if (deck.tapTimes.length < 2) {
    deck.bind("grid-state", "TAP AGAIN");
    return;
  }
  const intervals = deck.tapTimes.slice(1).map((time, index) => time - deck.tapTimes[index]);
  const average = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
  let bpm = 60000 / average;
  while (bpm < 70) bpm *= 2;
  while (bpm > 190) bpm /= 2;
  deck.bpm = Math.round(bpm * 10) / 10;
  deck.saveTrackState();
  deck.renderTrackInfo();
}

function setMasterDeck(id, notify = true) {
  state.masterDeck = id;
  Object.values(state.decks).forEach((deck) => deck.updateControlStates());
  if (notify) toast(`Deck ${id} is tempo master`, "Sync followers will lock BPM and beat phase to this deck.", id === "A" ? "deck-a-toast" : "deck-b-toast");
}

function toggleSync(deck) {
  if (deck.syncEnabled) {
    deck.syncEnabled = false;
    deck.updateControlStates();
    updatePhaseLockState();
    return;
  }

  const other = state.decks[deck.id === "A" ? "B" : "A"];
  if (!deck.track || !other?.track || !deck.bpm || !other.bpm) {
    toast("Sync needs two analyzed tracks", "Load tracks with BPM on both decks first.", "error");
    return;
  }

  if (state.masterDeck === deck.id) setMasterDeck(other.id, false);
  const master = state.decks[state.masterDeck];
  const requestedTempo = (master.effectiveBpm / deck.bpm - 1) * 100;
  if (Math.abs(requestedTempo) > 16) {
    toast("Tempo range limit", `Required shift is ${signed(requestedTempo, 1)}%; clamped to ±16%.`, "error");
  }
  deck.setTempo(clamp(requestedTempo, -16, 16));
  alignDeckPhase(deck);
  deck.syncEnabled = true;
  deck.updateControlStates();
  updatePhaseLockState();
  toast(`Deck ${deck.id} phase locked`, `${deck.effectiveBpm.toFixed(1)} BPM · aligned to Deck ${master.id}`, deck.id === "A" ? "deck-a-toast" : "deck-b-toast");
}

function alignDeckPhase(deck) {
  const master = state.decks[state.masterDeck];
  if (!master || master === deck || !master.track || !deck.track) return;
  const delta = phaseDeltaSeconds(deck, master);
  deck.audio.currentTime = clamp(deck.audio.currentTime + delta, 0, deck.duration);
}

function phaseDeltaSeconds(follower, master) {
  const followerPhase = mod((follower.audio.currentTime - follower.gridOffset) / follower.beatDuration, 1);
  const masterPhase = mod((master.audio.currentTime - master.gridOffset) / master.beatDuration, 1);
  let deltaPhase = masterPhase - followerPhase;
  if (deltaPhase > 0.5) deltaPhase -= 1;
  if (deltaPhase < -0.5) deltaPhase += 1;
  return deltaPhase * follower.beatDuration;
}

function syncKey(deck) {
  const other = state.decks[deck.id === "A" ? "B" : "A"];
  if (!deck.track || !other?.track || deck.track.keyRoot == null || other.track.keyRoot == null) {
    toast("Key Sync unavailable", "Analyze key on both tracks first.", "error");
    return;
  }
  const sourceRoot = mod(deck.track.keyRoot + deck.keyShift, 12);
  const targetRoot = mod(other.track.keyRoot + other.keyShift, 12);
  let shift = targetRoot - sourceRoot;
  if (shift > 6) shift -= 12;
  if (shift < -6) shift += 12;
  deck.setKeyShift(deck.keyShift + shift);
  $("[data-action='key-sync']", deck.el)?.classList.add("active");
  setTimeout(() => $("[data-action='key-sync']", deck.el)?.classList.remove("active"), 750);
  toast(`Deck ${deck.id} key synced`, `${deck.effectiveKey.camelot} · ${deck.effectiveKey.label} · ${signed(deck.keyShift, 0)} semitones`, deck.id === "A" ? "deck-a-toast" : "deck-b-toast");
}

function updatePhaseLockState() {
  const locked = Object.values(state.decks).some((deck) => deck.syncEnabled);
  const node = $("#phaseLock");
  node?.classList.toggle("locked", locked);
  const label = $("strong", node);
  if (label) label.textContent = locked ? "LOCKED" : "FREE";
}

function bindMixerControls() {
  $("#crossfader")?.addEventListener("input", (event) => {
    if (transitionPreviewIsPlaying()) stopTransitionPreview({ completed: false, resetToCues: false });
    state.crossfader = Number(event.target.value);
    updateCrossfader();
  });

  $$('[data-curve]').forEach((button) => {
    button.addEventListener("click", () => {
      state.crossfaderCurve = button.dataset.curve;
      $$('[data-curve]').forEach((item) => item.classList.toggle("active", item === button));
      updateCrossfader();
    });
  });

  $$('[data-control="channel-volume"]').forEach((input) => {
    const id = input.closest("[data-channel]").dataset.channel;
    input.addEventListener("input", () => {
      if (transitionPreviewIsPlaying()) stopTransitionPreview({ completed: false, resetToCues: false });
      state.decks[id].setMixerParam("volume", input.value);
    });
  });

  $$('[data-action="channel-cue"]').forEach((button) => {
    button.addEventListener("click", () => {
      button.classList.toggle("active");
      toast(button.classList.contains("active") ? "Headphone cue enabled" : "Headphone cue disabled", `${button.textContent.trim()} monitor state (browser output preview).`);
    });
  });

  $("#masterVolume")?.addEventListener("input", (event) => {
    if (state.masterGain && state.audioContext) state.masterGain.gain.setTargetAtTime(Number(event.target.value), state.audioContext.currentTime, 0.01);
  });
}

function updateCrossfader() {
  const x = clamp(state.crossfader, -1, 1);
  let gainA;
  let gainB;
  if (state.crossfaderCurve === "cut") {
    gainA = x < 0.78 ? 1 : Math.max(0, (1 - x) / 0.22);
    gainB = x > -0.78 ? 1 : Math.max(0, (x + 1) / 0.22);
  } else {
    const angle = ((x + 1) * Math.PI) / 4;
    gainA = Math.cos(angle);
    gainB = Math.sin(angle);
  }

  const now = state.audioContext?.currentTime || 0;
  if (state.decks.A?.nodes) state.decks.A.nodes.crossGain.gain.setTargetAtTime(gainA, now, 0.008);
  if (state.decks.B?.nodes) state.decks.B.nodes.crossGain.gain.setTargetAtTime(gainB, now, 0.008);
}

function initializeKnobs() {
  $$('[role="slider"][data-param]').forEach((control) => {
    const min = Number(control.dataset.min);
    const max = Number(control.dataset.max);
    const defaultValue = Number(control.dataset.value);
    control.dataset.default = String(defaultValue);
    updateKnobVisual(control, defaultValue);

    let drag = null;
    control.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      control.setPointerCapture?.(event.pointerId);
      drag = { y: event.clientY, value: Number(control.dataset.value), pointerId: event.pointerId };
    });
    control.addEventListener("pointermove", (event) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const range = max - min;
      const next = clamp(drag.value + ((drag.y - event.clientY) / 120) * range, min, max);
      setKnobValue(control, next);
    });
    const finish = () => { drag = null; };
    control.addEventListener("pointerup", finish);
    control.addEventListener("pointercancel", finish);
    control.addEventListener("wheel", (event) => {
      event.preventDefault();
      const step = (max - min) / 80;
      setKnobValue(control, Number(control.dataset.value) + (event.deltaY < 0 ? step : -step));
    }, { passive: false });
    control.addEventListener("keydown", (event) => {
      if (!["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"].includes(event.key)) return;
      event.preventDefault();
      const step = (max - min) / 60;
      const direction = ["ArrowUp", "ArrowRight"].includes(event.key) ? 1 : -1;
      setKnobValue(control, Number(control.dataset.value) + step * direction);
    });
    control.addEventListener("dblclick", () => setKnobValue(control, Number(control.dataset.default)));
  });
}

function setKnobValue(control, value) {
  if (transitionPreviewIsPlaying()) stopTransitionPreview({ completed: false, resetToCues: false });
  const min = Number(control.dataset.min);
  const max = Number(control.dataset.max);
  const next = clamp(value, min, max);
  updateKnobVisual(control, next);
  const param = control.dataset.param;
  const deckElement = control.closest("[data-deck]");
  const channelElement = control.closest("[data-channel]");
  const id = deckElement?.dataset.deck || channelElement?.dataset.channel;
  const deck = state.decks[id];
  if (!deck) return;
  if (param === "fxWet") deck.setFxWet(next);
  else deck.setMixerParam(param, next);
}

function updateKnobVisual(control, value) {
  const min = Number(control.dataset.min);
  const max = Number(control.dataset.max);
  const normalized = (value - min) / Math.max(0.0001, max - min);
  control.dataset.value = String(value);
  control.style.setProperty("--angle", `${-135 + normalized * 270}deg`);
  const face = $(".knob-face", control);
  face?.style.setProperty("--angle", `${-135 + normalized * 270}deg`);
  const output = $("output", control);
  if (output) {
    if (control.dataset.param === "gain") output.textContent = `${signed((value - 1) * 12, 1)}`;
    else if (control.dataset.param === "filter") output.textContent = `${signed(value * 100, 0)}`;
    else output.textContent = `${signed(value, 1)}`;
  }
  control.setAttribute("aria-valuenow", String(Math.round(value * 100) / 100));
}

function bindGlobalControls() {
  $("#enableAudioButton")?.addEventListener("click", ensureAudio);
  $("#fullscreenButton")?.addEventListener("click", () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  });
  $("#sessionName")?.addEventListener("click", () => {
    const current = $("#sessionName").textContent.trim();
    const next = window.prompt("Session name", current)?.trim();
    if (next) $("#sessionName").textContent = next.toUpperCase();
  });
  $("#recordButton")?.addEventListener("click", toggleRecording);

  let dragDepth = 0;
  window.addEventListener("dragenter", (event) => {
    if (![...event.dataTransfer.types].includes("Files")) return;
    dragDepth += 1;
    $("#dropOverlay")?.classList.add("visible");
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $("#dropOverlay")?.classList.remove("visible");
  });
  window.addEventListener("dragover", (event) => {
    if ([...event.dataTransfer.types].includes("Files")) event.preventDefault();
  });
  window.addEventListener("drop", (event) => {
    dragDepth = 0;
    $("#dropOverlay")?.classList.remove("visible");
    if (!event.dataTransfer.files?.length) return;
    event.preventDefault();
    handleFiles(event.dataTransfer.files);
  });

  const shiftDeckShortcuts = {
    ShiftLeft: { deckId: "A", armed: false, consumed: false },
    ShiftRight: { deckId: "B", armed: false, consumed: false },
  };
  const isTextEntryTarget = (target) => {
    const tag = target?.tagName?.toLowerCase();
    return ["input", "textarea", "select"].includes(tag)
      || Boolean(target?.isContentEditable)
      || target?.getAttribute?.("role") === "textbox";
  };
  const shortcutPlayButton = (deckId) => $(`[data-deck='${deckId}'] [data-action='play']`);
  const consumeArmedShiftShortcuts = () => {
    Object.values(shiftDeckShortcuts).forEach((shortcut) => {
      if (shortcut.armed) shortcut.consumed = true;
    });
  };
  const clearShiftShortcutState = () => {
    Object.values(shiftDeckShortcuts).forEach((shortcut) => {
      shortcut.armed = false;
      shortcut.consumed = false;
      shortcutPlayButton(shortcut.deckId)?.classList.remove("shortcut-held");
    });
  };

  window.addEventListener("pointerdown", consumeArmedShiftShortcuts, true);
  window.addEventListener("wheel", consumeArmedShiftShortcuts, { capture: true, passive: true });
  window.addEventListener("blur", clearShiftShortcutState);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearShiftShortcutState();
  });

  window.addEventListener("keydown", (event) => {
    const shiftShortcut = shiftDeckShortcuts[event.code];
    if (shiftShortcut) {
      if (event.repeat || isTextEntryTarget(event.target)) return;
      const alreadyArmed = Object.values(shiftDeckShortcuts).some((shortcut) => shortcut.armed);
      if (alreadyArmed) consumeArmedShiftShortcuts();
      shiftShortcut.armed = true;
      shiftShortcut.consumed = alreadyArmed;
      shortcutPlayButton(shiftShortcut.deckId)?.classList.add("shortcut-held");
      event.preventDefault();
      return;
    }

    const shiftChord = event.shiftKey || Object.values(shiftDeckShortcuts).some((shortcut) => shortcut.armed);
    consumeArmedShiftShortcuts();
    if (isTextEntryTarget(event.target)) return;
    if (shiftChord) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      $("#librarySearch")?.focus();
      return;
    }
    if (event.code === "Space") {
      event.preventDefault();
      toggleDeckPlayback(state.decks[state.activeDeck]);
    }
  });

  window.addEventListener("keyup", (event) => {
    const shortcut = shiftDeckShortcuts[event.code];
    if (!shortcut || !shortcut.armed) return;
    const shouldToggle = !shortcut.consumed && !isTextEntryTarget(event.target);
    shortcut.armed = false;
    shortcut.consumed = false;
    const playButton = shortcutPlayButton(shortcut.deckId);
    playButton?.classList.remove("shortcut-held");
    if (!shouldToggle) return;
    event.preventDefault();
    toggleDeckPlayback(state.decks[shortcut.deckId]);
    playButton?.classList.add("shortcut-triggered");
    setTimeout(() => playButton?.classList.remove("shortcut-triggered"), 160);
  });
}

async function toggleRecording() {
  const button = $("#recordButton");
  if (state.mediaRecorder?.state === "recording") {
    state.mediaRecorder.stop();
    button?.classList.remove("active");
    return;
  }
  const ready = await ensureAudio();
  if (!ready || !window.MediaRecorder) {
    toast("Recording unavailable", "This browser does not expose MediaRecorder for the master bus.", "error");
    return;
  }
  state.recordChunks = [];
  state.mediaRecorder = new MediaRecorder(state.recordDestination.stream, { mimeType: preferredRecordingType() });
  state.mediaRecorder.addEventListener("dataavailable", (event) => {
    if (event.data.size) state.recordChunks.push(event.data);
  });
  state.mediaRecorder.addEventListener("stop", () => {
    const blob = new Blob(state.recordChunks, { type: state.mediaRecorder.mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pulsegrid-session-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Recording captured", "Master output was saved as a WebM audio file.");
  });
  state.mediaRecorder.start(500);
  button?.classList.add("active");
  toast("Recording started", "Capturing the post-limiter master output.");
}

function preferredRecordingType() {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
  return options.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function bindLibraryControls() {
  for (const input of [$("#fileInput"), $("#miniFileInput")]) {
    input?.addEventListener("change", () => {
      if (input.files?.length) handleFiles(input.files);
      input.value = "";
    });
  }

  $("#librarySearch")?.addEventListener("input", renderLibrary);
  $("#analyzeAllButton")?.addEventListener("click", () => {
    const pending = state.tracks.filter((track) => !track.analyzed && !track.analyzing);
    if (!pending.length) {
      toast("Library analysis complete", "Every available track has BPM, key, structure and a cue map from bass-set-maker.");
      return;
    }
    pending.forEach(queueAnalysis);
  });
  $("#sortButton")?.addEventListener("click", (event) => {
    const modes = ["bpm", "key", "title", "rating"];
    state.sortMode = modes[(modes.indexOf(state.sortMode) + 1) % modes.length];
    event.currentTarget.textContent = `SORT: ${state.sortMode.toUpperCase()}`;
    renderLibrary();
  });

  $("#crateNav")?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-list]");
    if (!button) return;
    state.selectedList = button.dataset.list;
    renderLibrary();
  });

  $("#newCrateButton")?.addEventListener("click", () => {
    const name = window.prompt("New crate name")?.trim();
    if (!name || state.crates[name]) return;
    state.crates[name] = state.selectedTrackId ? [state.selectedTrackId] : [];
    savePersistentState();
    renderCustomCrates();
    state.selectedList = `crate:${name}`;
    renderLibrary();
    toast("Crate created", state.selectedTrackId ? `${name} · selected track added` : name);
  });

  $("#trackRows")?.addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-track-id]");
    if (!row) return;
    const track = state.tracks.find((item) => item.id === row.dataset.trackId);
    if (!track) return;
    state.selectedTrackId = track.id;

    const loadButton = event.target.closest("button[data-load-deck]");
    if (loadButton) {
      state.decks[loadButton.dataset.loadDeck]?.loadTrack(track);
      return;
    }

    const rating = event.target.closest("button[data-rating]");
    if (rating) {
      track.rating = Number(rating.dataset.rating);
      savePersistentState();
      renderLibrary();
      return;
    }

    renderLibrary();
  });

  $("#trackRows")?.addEventListener("dblclick", (event) => {
    const tag = event.target.closest(".tag-chip");
    const row = event.target.closest("tr[data-track-id]");
    if (!row) return;
    const track = state.tracks.find((item) => item.id === row.dataset.trackId);
    if (!track) return;

    if (tag) {
      const next = window.prompt("Track tag", track.tag || "")?.trim().toUpperCase();
      if (next) {
        track.tag = next;
        savePersistentState();
        renderLibrary();
      }
      return;
    }

    state.decks[state.activeDeck]?.loadTrack(track);
  });

  $("#trackRows")?.addEventListener("dragstart", (event) => {
    const row = event.target.closest("tr[data-track-id]");
    if (!row) return;
    event.dataTransfer.setData("application/x-pulsegrid-track", row.dataset.trackId);
    event.dataTransfer.effectAllowed = "copy";
  });
}

function renderLibrary() {
  const search = $("#librarySearch")?.value.trim().toLowerCase() || "";
  const selectedList = state.selectedList;
  const masterTrack = state.decks[state.masterDeck]?.track;
  let tracks = [...state.tracks];

  if (selectedList === "recent") {
    tracks = tracks.filter((track) => Date.now() - track.dateAdded < 1000 * 60 * 60 * 24 * 5);
  } else if (selectedList === "analyzing") {
    tracks = tracks.filter((track) => !track.analyzed || track.analyzing);
  } else if (selectedList === "harmonic") {
    tracks = masterTrack
      ? tracks.filter((track) => isHarmonicMatch(track.camelot, masterTrack.camelot))
      : tracks.filter((track) => track.camelot && track.camelot !== "—");
  } else if (selectedList === "peak") {
    tracks = tracks.filter((track) => (track.rating || 0) >= 4 && (track.energy || 0) >= 8.5);
  } else if (selectedList === "melodic") {
    tracks = tracks.filter((track) => /melodic|vocal|anthem/i.test(track.tag || ""));
  } else if (selectedList.startsWith("crate:")) {
    const name = selectedList.slice(6);
    const ids = state.crates[name] || [];
    tracks = tracks.filter((track) => ids.includes(track.id));
  }

  if (search) {
    tracks = tracks.filter((track) => [track.title, track.artist, track.tag, track.key, track.camelot].some((value) => String(value || "").toLowerCase().includes(search)));
  }

  tracks.sort((a, b) => {
    if (state.sortMode === "title") return a.title.localeCompare(b.title);
    if (state.sortMode === "key") return String(a.camelot || "ZZ").localeCompare(String(b.camelot || "ZZ"), undefined, { numeric: true });
    if (state.sortMode === "rating") return (b.rating || 0) - (a.rating || 0) || (b.energy || 0) - (a.energy || 0);
    return (a.bpm || 999) - (b.bpm || 999) || a.title.localeCompare(b.title);
  });

  const body = $("#trackRows");
  if (!body) return;
  body.innerHTML = tracks.map((track, index) => trackRowHtml(track, index)).join("");
  $("#emptyLibrary").hidden = tracks.length > 0;
  $("#trackCount").textContent = String(state.tracks.length);

  const navAll = $("#crateNav [data-list='all'] b");
  const navRecent = $("#crateNav [data-list='recent'] b");
  const navAnalyzing = $("#crateNav [data-list='analyzing'] b");
  if (navAll) navAll.textContent = String(state.tracks.length);
  if (navRecent) navRecent.textContent = String(state.tracks.filter((track) => Date.now() - track.dateAdded < 4.32e8).length);
  if (navAnalyzing) navAnalyzing.textContent = String(state.tracks.filter((track) => !track.analyzed).length);
  $$(`#crateNav button[data-list]`).forEach((button) => button.classList.toggle("active", button.dataset.list === state.selectedList));
  renderSetCreationReadiness();
}

function trackRowHtml(track, index) {
  const analysis = track.analyzing
    ? `<span class="analysis-progress"><i></i>${escapeHtml(track.analysisPhase || "SCAN")}</span>`
    : `<strong>${track.bpm ? Number(track.bpm).toFixed(1) : "—"}</strong>`;
  const key = track.analyzing
    ? `<span class="analysis-progress"><i></i></span>`
    : `<strong>${escapeHtml(track.camelot || "—")}</strong>`;
  const tagColor = TAG_COLORS[track.tag] || track.color || "#47e6d2";
  const titleInitial = escapeHtml((track.title || "?").trim().charAt(0).toUpperCase());
  const rating = [1, 2, 3, 4, 5].map((value) => `<button class="${value <= (track.rating || 0) ? "on" : ""}" data-rating="${value}" title="Rate ${value} stars">★</button>`).join("");
  return `
    <tr data-track-id="${escapeHtml(track.id)}" draggable="true" class="${track.id === state.selectedTrackId ? "selected" : ""}">
      <td class="track-index">${String(index + 1).padStart(2, "0")}</td>
      <td>
        <div class="track-cell">
          <div class="mini-art" style="--art-color:${escapeHtml(track.color || "#ff6b35")}">${titleInitial}</div>
          <div class="track-names"><strong>${escapeHtml(track.title)}</strong><span>${escapeHtml(track.artist)}</span></div>
        </div>
      </td>
      <td><span class="tag-chip" style="--tag-color:${escapeHtml(tagColor)}" title="Double-click to edit">${escapeHtml(track.tag || "UNTAGGED")}</span></td>
      <td class="bpm-cell">${analysis}</td>
      <td class="key-cell">${key}</td>
      <td>${formatClock(track.duration || 0)}</td>
      <td><div class="rating-stars">${rating}</div></td>
      <td><div class="load-buttons"><button data-load-deck="A">A</button><button data-load-deck="B">B</button></div></td>
    </tr>`;
}

function renderCustomCrates() {
  const root = $("#customCrates");
  if (!root) return;
  root.innerHTML = Object.entries(state.crates).map(([name, ids]) => `
    <button data-list="crate:${escapeHtml(name)}" data-crate-name="${escapeHtml(name)}">
      <i class="nav-icon grid-icon"></i><span>${escapeHtml(name)}</span><b>${ids.length}</b>
    </button>`).join("");

  $$('[data-crate-name]', root).forEach((button) => {
    button.addEventListener("dragover", (event) => {
      if ([...event.dataTransfer.types].includes("application/x-pulsegrid-track")) event.preventDefault();
    });
    button.addEventListener("drop", (event) => {
      const id = event.dataTransfer.getData("application/x-pulsegrid-track");
      if (!id) return;
      event.preventDefault();
      const crate = state.crates[button.dataset.crateName];
      if (!crate.includes(id)) crate.push(id);
      savePersistentState();
      renderCustomCrates();
      renderLibrary();
      toast("Track added to crate", button.dataset.crateName);
    });
  });
}

function isHarmonicMatch(a, b) {
  if (!a || !b || a === "—" || b === "—") return false;
  const numberA = Number.parseInt(a, 10);
  const numberB = Number.parseInt(b, 10);
  const letterA = a.slice(-1);
  const letterB = b.slice(-1);
  const distance = Math.min(mod(numberA - numberB, 12), mod(numberB - numberA, 12));
  return (numberA === numberB && letterA !== letterB) || (letterA === letterB && distance <= 1) || a === b;
}

function handleFiles(fileList) {
  const files = [...fileList].filter((file) => file.type.startsWith("audio/") || /\.(wav|mp3|aiff?|m4a|aac|flac|ogg|opus)$/i.test(file.name));
  if (!files.length) {
    toast("No audio files found", "Choose WAV, MP3, AIFF, M4A, FLAC, OGG or Opus files.", "error");
    return;
  }

  const added = [];
  for (const file of files) {
    const id = `local-${hashString(`${file.name}-${file.size}-${file.lastModified}`)}`;
    if (state.tracks.some((track) => track.id === id)) continue;
    const parsed = parseFilename(file.name);
    const track = {
      id,
      title: parsed.title,
      artist: parsed.artist,
      file,
      url: URL.createObjectURL(file),
      bpm: null,
      keyRoot: null,
      keyMode: null,
      key: "UNKNOWN",
      camelot: "—",
      gridOffset: 0,
      duration: 0,
      tag: "UNANALYZED",
      rating: 0,
      energy: 0,
      color: HOT_CUE_COLORS[state.tracks.length % HOT_CUE_COLORS.length],
      analyzed: false,
      analyzing: false,
      basicReady: false,
      cueReady: false,
      peaks: new Float32Array(1500),
      cuePoints: null,
      segments: [],
      bassAnalysis: null,
      hotCues: Array(8).fill(null),
      hotCueOverrides: Array(8).fill(false),
      memoryCues: [],
      mainCue: 0,
      dateAdded: Date.now(),
    };
    applySavedTrackMeta(track);
    state.tracks.unshift(track);
    added.push(track);
  }

  if (!added.length) {
    toast("Tracks already in library", "Duplicate files were skipped.");
    return;
  }
  state.selectedTrackId = added[0].id;
  state.selectedList = "all";
  renderLibrary();
  added.forEach(queueAnalysis);
  toast(`${added.length} track${added.length > 1 ? "s" : ""} imported`, "bass-set-maker queued BPM, key, structure and cue-map analysis.");
}

function parseFilename(filename) {
  const base = filename.replace(/\.[^.]+$/, "").replace(/_/g, " ").trim();
  const parts = base.split(/\s+-\s+/);
  if (parts.length >= 2) return { artist: parts.shift().trim(), title: parts.join(" - ").trim() };
  return { artist: "LOCAL UPLOAD", title: base };
}

function initializeAnalysisWorker() {
  try {
    state.analysisWorker = new Worker(new URL("./analysis-worker.js", import.meta.url));
    state.analysisWorker.addEventListener("message", handleAnalysisMessage);
    state.analysisWorker.addEventListener("error", (event) => {
      console.error("Analysis worker error", event);
      failActiveAnalysis(event.message || "Worker failed");
    });
  } catch (error) {
    console.warn("Analysis worker unavailable", error);
    state.analysisWorker = null;
  }
}

function queueAnalysis(track) {
  if (!track || track.analyzing || track.analyzed || state.analysisQueue.includes(track.id)) return;
  track.analyzing = true;
  track.analysisPhase = "QUEUED";
  state.analysisQueue.push(track.id);
  renderLibrary();
  runNextAnalysis();
}

async function runNextAnalysis() {
  if (state.activeAnalysis || !state.analysisQueue.length) return;
  const id = state.analysisQueue.shift();
  const track = state.tracks.find((item) => item.id === id);
  if (!track) return runNextAnalysis();
  state.activeAnalysis = id;
  track.analysisPhase = "READ AUDIO";
  setAnalysisStatus(`READ AUDIO · ${track.title}`, true);
  renderLibrary();

  try {
    if (!track.file) throw new Error("The local audio file is no longer available. Upload it again to analyze.");
    const context = await initializeAudioEngine();
    const data = await track.file.arrayBuffer();
    const buffer = await context.decodeAudioData(data.slice(0));
    const samples = new Float32Array(buffer.getChannelData(0));
    track.duration = buffer.duration;
    track.peaks = computeWaveformPeaks(samples, 1500);
    track.analysisPhase = "STRUCTURE / CUE MAP";
    setAnalysisStatus(`BASS-SET-MAKER · ${track.title}`, true);
    renderLibrary();

    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: {
        "content-type": track.file.type || "application/octet-stream",
        "x-file-name": encodeURIComponent(track.file.name),
        "x-track-id": track.id,
      },
      body: track.file,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok || !payload.analysis) {
      throw new Error(payload.error || `bass-set-maker returned ${response.status}`);
    }
    completeAnalysis(track, { analysis: payload.analysis, duration: buffer.duration, peaks: track.peaks });
  } catch (error) {
    console.error(error);
    failActiveAnalysis(error.message || String(error));
  }
}

function handleAnalysisMessage(event) {
  const { id, phase, result, error } = event.data;
  const track = state.tracks.find((item) => item.id === id);
  if (!track) return;
  if (phase === "error") {
    failActiveAnalysis(error || "Analysis failed");
    return;
  }
  if (phase !== "complete") {
    const labels = { waveform: "WAVEFORM", rhythm: "BPM / BEATGRID", key: "KEY / CHROMA" };
    track.analysisPhase = labels[phase] || phase.toUpperCase();
    setAnalysisStatus(`${track.analysisPhase} · ${track.title}`, true);
    renderLibrary();
    return;
  }
  completeAnalysis(track, result);
}

function finiteCue(value, duration = Infinity) {
  if (value == null || value === "") return null;
  const cue = Number(value);
  if (!Number.isFinite(cue) || cue < 0) return null;
  if (Number.isFinite(Number(duration)) && cue > Number(duration) + 0.05) return null;
  return cue;
}

function normalizedHotCueOverrides(track) {
  const mask = Array.isArray(track?.hotCueOverrides) ? track.hotCueOverrides.slice(0, 8).map(Boolean) : [];
  while (mask.length < 8) mask.push(false);
  if (track) track.hotCueOverrides = mask;
  return mask;
}

function markHotCueOverride(track, index) {
  if (!track) return;
  const mask = normalizedHotCueOverrides(track);
  mask[index] = true;
  track.hotCueOverrides = mask;
}

function nearestCueAtOrBefore(values, target, fallback) {
  const candidates = (Array.isArray(values) ? values : [])
    .map(Number)
    .filter((value) => Number.isFinite(value) && value <= target);
  return candidates.length ? Math.max(...candidates) : fallback;
}

function deriveUiDropEvents(analysis) {
  const cue = analysis?.cue_points || {};
  const duration = Number(analysis?.duration) || Infinity;
  const bpm = Number(analysis?.bpm) || 140;
  const beatSec = 60 / Math.max(60, bpm);
  const grid = analysis?.downbeats?.length ? analysis.downbeats : analysis?.beats || [];
  const supplied = Array.isArray(cue.drop_events) ? cue.drop_events : [];
  let impacts = supplied
    .map((event) => ({
      impact: finiteCue(event.impact_sec ?? event.drop_impact_sec, duration),
      pre32: finiteCue(event.pre_32_sec ?? event.pre_drop_32_sec, duration),
      tail: finiteCue(event.tail_sec ?? event.drop_tail_sec, duration),
      score: Number(event.score) || 0,
    }))
    .filter((event) => event.impact != null);

  if (!impacts.length) {
    const candidates = (Array.isArray(cue.drop_candidates) ? cue.drop_candidates : [])
      .map((candidate) => ({ impact: finiteCue(candidate.sec, duration), score: Number(candidate.score) || 0 }))
      .filter((candidate) => candidate.impact != null && candidate.impact >= Math.min(24, duration * 0.12));
    const primary = finiteCue(cue.drop_impact_sec, duration);
    if (primary != null) candidates.push({ impact: primary, score: Math.max(1, ...candidates.map((item) => item.score)) });
    candidates.sort((a, b) => b.score - a.score);
    const separation = Math.max(beatSec * 64, Number.isFinite(duration) ? duration * 0.1 : 24);
    for (const candidate of candidates) {
      if (impacts.some((event) => Math.abs(event.impact - candidate.impact) < separation)) continue;
      impacts.push({ ...candidate, pre32: null, tail: null });
      if (impacts.length >= 2) break;
    }
  }

  return impacts
    .sort((a, b) => a.impact - b.impact)
    .slice(0, 2)
    .map((event) => {
      const preTarget = Math.max(0, event.impact - beatSec * 32);
      return {
        impact: event.impact,
        pre32: event.pre32 ?? nearestCueAtOrBefore(grid, preTarget, preTarget),
        tail: event.tail ?? Math.min(Number.isFinite(duration) ? duration : event.impact + beatSec * 32, event.impact + beatSec * 32),
      };
    });
}

function buildDefaultHotCueLayout(analysis) {
  const duration = Number(analysis?.duration) || Infinity;
  const drops = deriveUiDropEvents(analysis);
  const first = drops[0] || {};
  const second = drops[1] || {};
  return [
    finiteCue(first.pre32, duration),
    finiteCue(first.impact, duration),
    finiteCue(first.tail, duration),
    finiteCue(second.pre32, duration),
    null,
    finiteCue(second.impact, duration),
    finiteCue(second.tail, duration),
    null,
  ];
}

function getSmartMixCues(track) {
  const duration = Number(track?.duration) || Infinity;
  const mixIn = finiteCue(track?.hotCues?.[SMART_MIX_CUES.incoming], duration);
  const mixOut = finiteCue(track?.hotCues?.[SMART_MIX_CUES.outgoing], duration);
  return {
    mixIn,
    mixOut,
    valid: mixIn != null && mixOut != null && mixIn < mixOut,
  };
}

function smartCueRequirements(index, total) {
  return {
    incoming: index > 0,
    outgoing: index < Math.max(0, total - 1),
  };
}

function updateTrackCueReadiness(track) {
  if (!track?.analyzed) return;
  const cue = track.cuePoints || track.bassAnalysis?.cue_points || {};
  const confidence = Number(cue.confidence) || 0;
  const overrides = normalizedHotCueOverrides(track);
  const userConfirmedSmartPair = overrides[SMART_MIX_CUES.incoming]
    && overrides[SMART_MIX_CUES.outgoing]
    && getSmartMixCues(track).valid;
  const hasDrop = finiteCue(cue.drop_impact_sec, track.duration) != null;
  const hasPhraseEntry = [cue.pre_drop_64_sec, cue.pre_drop_32_sec, cue.pre_drop_16_sec, cue.pre_drop_8_sec]
    .some((value) => finiteCue(value, track.duration) != null);
  const hasPhraseExit = [cue.drop_tail_sec, cue.outro_start_sec]
    .some((value) => finiteCue(value, track.duration) != null);
  track.cueReady = (hasDrop && hasPhraseEntry && hasPhraseExit && confidence >= 0.55) || userConfirmedSmartPair;
  track.smartCueReady = getSmartMixCues(track).valid;
  track.analysisPhase = track.cueReady ? "STRUCTURE READY" : "STRUCTURE REVIEW";
}

function syncTrackCuesToLoadedDecks(track, sourceDeckId = null) {
  Object.values(state.decks).forEach((deck) => {
    if (deck.id === sourceDeckId || deck.track?.id !== track?.id) return;
    deck.hotCues = [...(track.hotCues || Array(8).fill(null))].slice(0, 8);
    while (deck.hotCues.length < 8) deck.hotCues.push(null);
    deck.renderHotCues();
  });
}

function completeAnalysis(track, result) {
  const analysis = result.analysis || result;
  const keyMeta = keyMetadataFromAnalysis(analysis);
  const cue = analysis.cue_points || {};
  track.bpm = Number(analysis.bpm) || 0;
  track.gridOffset = Number(analysis.downbeats?.[0] ?? analysis.beats?.[0]) || 0;
  track.key = String(analysis.key || "UNKNOWN").toUpperCase();
  track.camelot = String(analysis.camelot || "—").toUpperCase();
  track.keyRoot = keyMeta.root;
  track.keyMode = keyMeta.mode;
  track.duration = Number(analysis.duration || result.duration) || 0;
  track.energy = Number(analysis.energy_overall) || 5;
  track.peaks = result.peaks instanceof Float32Array ? result.peaks : new Float32Array(result.peaks || track.peaks || []);
  track.bpmConfidence = Number(analysis.bpm_confidence) || 0;
  track.keyConfidence = Number(analysis.key_confidence) || 0;
  track.cuePoints = cue;
  track.segments = Array.isArray(analysis.segments) ? analysis.segments : [];
  track.styleHint = analysis.style_hint || "neutral";
  track.bassAnalysis = { ...analysis, ui_track_id: track.id, title: track.title, artist: track.artist };
  track.basicReady = Boolean(track.bpm && track.camelot !== "—" && track.duration);
  const previousHotCues = Array.isArray(track.hotCues) ? track.hotCues.slice(0, 8) : Array(8).fill(null);
  const overrideMask = normalizedHotCueOverrides(track);
  const defaults = buildDefaultHotCueLayout(analysis);
  track.hotCues = defaults.map((value, index) => overrideMask[index]
    ? finiteCue(previousHotCues[index], track.duration)
    : finiteCue(value, track.duration));
  const analyzedMixIn = finiteCue(track.hotCues[SMART_MIX_CUES.incoming], track.duration);
  const analyzedMixOut = finiteCue(track.hotCues[SMART_MIX_CUES.outgoing], track.duration);
  if (analyzedMixIn == null) {
    delete cue.auto_mix_in_sec;
    delete cue.mix_in_sec;
  } else {
    cue.auto_mix_in_sec = analyzedMixIn;
    cue.mix_in_sec = analyzedMixIn;
  }
  if (analyzedMixOut == null) {
    delete cue.auto_mix_out_sec;
    delete cue.mix_out_sec;
  } else {
    cue.auto_mix_out_sec = analyzedMixOut;
    cue.mix_out_sec = analyzedMixOut;
  }
  cue.hot_cues = track.hotCues.map((value, index) => ({ number: index + 1, role: HOT_CUE_ROLES[index], sec: value }));
  track.memoryCues = track.hotCues.filter((value) => value != null);
  track.mainCue = track.hotCues.find((value) => value != null) ?? track.gridOffset;
  track.analyzed = true;
  track.analyzing = false;
  updateTrackCueReadiness(track);
  if (track.tag === "UNANALYZED") {
    track.tag = track.styleHint === "heavy" ? "HEAVY DROP" : track.styleHint === "melodic" ? "MELODIC RESET" : track.energy >= 8.7 ? "PEAK TIME" : "GROOVE";
  }
  state.analysisJobs.delete(track.id);
  state.activeAnalysis = null;

  Object.values(state.decks).forEach((deck) => {
    if (deck.track?.id !== track.id) return;
    deck.bpm = track.bpm;
    deck.gridOffset = track.gridOffset;
    deck.hotCues = [...track.hotCues];
    deck.memoryCues = [...track.memoryCues];
    deck.renderTrackInfo();
    deck.renderHotCues();
    deck.bind("status", track.cueReady ? "CUE MAP READY / TRACK PAUSED" : "BASIC ANALYSIS READY / REVIEW CUES");
  });

  savePersistentState();
  renderLibrary();
  renderSetlist();
  setAnalysisStatus(`${track.analysisPhase} · ${track.bpm.toFixed(1)} BPM · ${track.camelot}`, false);
  toast("bass-set-maker analysis ready", `${track.title} · ${track.bpm.toFixed(1)} BPM · ${track.camelot} · ${track.analysisPhase}`);
  setTimeout(runNextAnalysis, 20);
}

function failActiveAnalysis(message) {
  const track = state.tracks.find((item) => item.id === state.activeAnalysis);
  if (track) {
    track.analyzing = false;
    track.analysisPhase = "FAILED";
  }
  state.activeAnalysis = null;
  setAnalysisStatus("ANALYSIS FAILED · BASS-SET-MAKER", false);
  renderLibrary();
  renderSetCreationReadiness();
  toast("Analysis failed", message, "error");
  setTimeout(runNextAnalysis, 30);
}

function computeWaveformPeaks(samples, peakCount = 1500) {
  const peaks = new Float32Array(peakCount);
  const bucket = Math.max(1, Math.floor(samples.length / peakCount));
  for (let i = 0; i < peakCount; i += 1) {
    let max = 0;
    const start = i * bucket;
    const end = Math.min(samples.length, start + bucket);
    const step = Math.max(1, Math.floor(bucket / 96));
    for (let j = start; j < end; j += step) max = Math.max(max, Math.abs(samples[j] || 0));
    peaks[i] = Math.max(0.015, max);
  }
  return peaks;
}

function keyMetadataFromAnalysis(analysis) {
  const camelot = String(analysis.camelot || "").toUpperCase();
  const mode = camelot.endsWith("B") ? "major" : "minor";
  const table = mode === "major" ? CAMELOT_MAJOR : CAMELOT_MINOR;
  const root = table.indexOf(camelot);
  return { root: root >= 0 ? root : null, mode };
}

function fallbackAnalyze(samples, sampleRate, duration) {
  const peakCount = 1400;
  const peaks = new Float32Array(peakCount);
  const bucket = Math.max(1, Math.floor(samples.length / peakCount));
  for (let i = 0; i < peakCount; i += 1) {
    let max = 0;
    const start = i * bucket;
    const end = Math.min(samples.length, start + bucket);
    const step = Math.max(1, Math.floor(bucket / 80));
    for (let j = start; j < end; j += step) max = Math.max(max, Math.abs(samples[j] || 0));
    peaks[i] = Math.max(0.025, max);
  }
  return {
    duration,
    peaks,
    bpm: 120,
    gridOffset: 0,
    bpmConfidence: 0.1,
    key: "UNKNOWN",
    camelot: "—",
    keyRoot: null,
    keyMode: null,
    keyConfidence: 0,
    energy: 5,
  };
}

function setAnalysisStatus(text, running) {
  const card = $("#analysisCard");
  card?.classList.toggle("running", running);
  const status = $("#analysisStatus");
  if (status) status.textContent = text;
}

async function checkAnalyzerHealth() {
  const badge = $("#engineHealth");
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    const health = await response.json();
    state.analyzerHealth = health;
    state.analyzerReady = Boolean(response.ok && health.ok && health.engine === "bass-set-maker");
  } catch (error) {
    state.analyzerHealth = { ok: false, error: error.message };
    state.analyzerReady = false;
  }
  if (badge) {
    badge.textContent = state.analyzerReady ? "ENGINE READY" : "ENGINE OFFLINE";
    badge.classList.toggle("ready", state.analyzerReady);
    badge.classList.toggle("offline", !state.analyzerReady);
  }
  if (!state.analyzerReady) {
    setAnalysisStatus("ENGINE OFFLINE / START LOCAL SERVER", false);
  } else if (!state.activeAnalysis) {
    setAnalysisStatus("ENGINE READY / DROP AUDIO TO START", false);
  }
  renderSetCreationReadiness();
}

function bindSetCreationControls() {
  for (const button of [$("#openCreateButton"), $("#emptyCreateButton"), $("#editSetButton")]) {
    button?.addEventListener("click", () => openCreateWorkspace(true));
  }
  $("#setlistTracklist")?.addEventListener("click", (event) => {
    if (event.target.closest("#emptyCreateButton")) {
      openCreateWorkspace(true);
      return;
    }
    const removeButton = event.target.closest("[data-remove-moment]");
    if (removeButton) {
      removeSetMoment(Number(removeButton.dataset.removeMoment));
      return;
    }
    const replaceButton = event.target.closest("[data-replace-moment]");
    if (replaceButton) {
      state.setEdit.replaceIndex = Number(replaceButton.dataset.replaceMoment);
      state.setEdit.query = "";
      renderSetlist();
      setTimeout(() => $("[data-replacement-search]")?.focus(), 0);
      return;
    }
    const replacementButton = event.target.closest("[data-use-replacement]");
    if (replacementButton) {
      replaceSetMoment(Number(replacementButton.dataset.replacementIndex), replacementButton.dataset.useReplacement);
      return;
    }
    if (event.target.closest("[data-cancel-replacement]")) {
      state.setEdit.replaceIndex = -1;
      state.setEdit.query = "";
      renderSetlist();
      return;
    }
    const confirmButton = event.target.closest("[data-confirm-transition]");
    if (confirmButton) {
      confirmTransitionListened(Number(confirmButton.dataset.confirmTransition));
      return;
    }
    const previewButton = event.target.closest("[data-preview-transition]");
    if (previewButton) {
      playTransitionPreview(Number(previewButton.dataset.previewTransition));
      return;
    }
    const retryAuditButton = event.target.closest("[data-retry-transition-audit]");
    if (retryAuditButton) {
      retryTransitionAudit(Number(retryAuditButton.dataset.retryTransitionAudit));
      return;
    }
    const checkButton = event.target.closest("[data-check-transition]");
    if (checkButton) prepareTransitionCheck(Number(checkButton.dataset.checkTransition));
  });
  $("#setlistTracklist")?.addEventListener("input", (event) => {
    if (!event.target.matches("[data-replacement-search]")) return;
    state.setEdit.query = event.target.value;
    const candidates = $("[data-replacement-candidates]");
    if (candidates) candidates.innerHTML = replacementCandidatesHtml(state.setEdit.replaceIndex);
  });
  $$('[data-close-create]').forEach((button) => button.addEventListener("click", () => openCreateWorkspace(false)));
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && $("#createWorkspace")?.classList.contains("open")) openCreateWorkspace(false);
  });

  $("#setRequest")?.addEventListener("input", (event) => {
    state.setRequest = event.target.value;
    renderSetRequestUnderstanding();
  });
  $$("#constraintChips [data-prompt-chip]").forEach((button) => {
    button.addEventListener("click", () => {
      button.classList.toggle("active");
      const active = $$("#constraintChips [data-prompt-chip].active").map((item) => item.dataset.promptChip);
      const textarea = $("#setRequest");
      const base = textarea.value.trim().replace(/\s*·\s*(30 ± 5 分钟|festival cue moments|melodic 为主，穿插 heavy bursts|drop 必须完整|harmonic safe，不要 vocal clash|emotional finale)/g, "");
      textarea.value = [base, ...active].filter(Boolean).join(" · ");
      state.setRequest = textarea.value;
      renderSetRequestUnderstanding();
    });
  });

  $("#createSetButton")?.addEventListener("click", async () => {
    if (!state.tracks.length) {
      $("#fileInput")?.click();
      return;
    }
    const pending = state.tracks.filter((track) => !track.analyzed && !track.analyzing);
    if (pending.length) {
      pending.forEach(queueAnalysis);
      toast("Structure analysis queued", `${pending.length} tracks will be analyzed by bass-set-maker before planning.`);
      return;
    }
    await createSetPlan();
  });

  $("#autoPlayButton")?.addEventListener("click", () => {
    if (state.setAuto.active) takeManualControl();
    else startAutoPlay();
  });
  $("#takeManualButton")?.addEventListener("click", takeManualControl);
  $("#clearSetButton")?.addEventListener("click", () => {
    clearSetTracklist();
  });
}

function openCreateWorkspace(open) {
  const workspace = $("#createWorkspace");
  workspace?.classList.toggle("open", open);
  workspace?.setAttribute("aria-hidden", String(!open));
  if (open) {
    renderSetCreationReadiness();
    renderSetRequestUnderstanding();
    setTimeout(() => $("#setRequest")?.focus(), 80);
  }
}

function replacementCandidates(index, { respectQuery = true } = {}) {
  const usedIds = new Set((state.setPlan?.moments || []).map((moment) => moment.trackId));
  const query = respectQuery ? String(state.setEdit.query || "").trim().toLowerCase() : "";
  return state.tracks
    .filter((track) => track.cueReady && track.bassAnalysis && !usedIds.has(track.id))
    .filter((track) => !query || [track.title, track.artist, track.camelot, track.tag]
      .some((value) => String(value || "").toLowerCase().includes(query)))
    .sort((a, b) => (a.bpm || 999) - (b.bpm || 999) || a.title.localeCompare(b.title))
    .slice(0, 24);
}

function replacementCandidatesHtml(index) {
  const candidates = replacementCandidates(index);
  if (!candidates.length) {
    return `<div class="replacement-empty">${state.setEdit.query ? "NO MATCHING STRUCTURE-READY TRACKS" : "NO UNUSED STRUCTURE-READY TRACKS"}</div>`;
  }
  return candidates.map((track) => `
    <button type="button" class="replacement-option" data-use-replacement="${escapeHtml(track.id)}" data-replacement-index="${index}">
      <span><strong>${escapeHtml(track.title)}</strong><small>${escapeHtml(track.artist)}</small></span>
      <b>${track.bpm ? track.bpm.toFixed(1) : "—"} · ${escapeHtml(track.camelot || "—")}</b>
      <i>USE</i>
    </button>
  `).join("");
}

function planTrackIds(plan = state.setPlan) {
  return (plan?.moments || []).map((moment) => moment.trackId);
}

function rawPlanTrackIds(rawPlan) {
  return (rawPlan?.tracks || []).map((track) => track.track_id);
}

function adjacencyByTrack(ids) {
  const map = new Map();
  ids.forEach((id, index) => map.set(id, {
    prev: index > 0 ? ids[index - 1] : null,
    next: index < ids.length - 1 ? ids[index + 1] : null,
  }));
  return map;
}

function resetSmartCueSlot(track, index) {
  if (!track) return;
  const overrides = normalizedHotCueOverrides(track);
  overrides[index] = false;
  track.hotCueOverrides = overrides;
  if (!Array.isArray(track.hotCues)) track.hotCues = Array(8).fill(null);
  while (track.hotCues.length < 8) track.hotCues.push(null);
  track.hotCues[index] = null;
  const cueMap = track.bassAnalysis?.cue_points || track.cuePoints;
  if (!cueMap) return;
  const keys = index === SMART_MIX_CUES.incoming
    ? ["auto_mix_in_sec", "mix_in_sec"]
    : ["auto_mix_out_sec", "mix_out_sec"];
  keys.forEach((key) => delete cueMap[key]);
  if (Array.isArray(cueMap.hot_cues)) {
    const item = cueMap.hot_cues.find((cue) => Number(cue.number) === index + 1);
    if (item) {
      item.sec = null;
      item.user_override = false;
    }
  }
}

function invalidateSmartCueOverridesForAdjacency(oldIds, newIds) {
  const oldAdjacency = adjacencyByTrack(oldIds);
  const newAdjacency = adjacencyByTrack(newIds);
  newAdjacency.forEach((nextEdge, trackId) => {
    const track = state.tracks.find((item) => item.id === trackId);
    if (!track) return;
    const previousEdge = oldAdjacency.get(trackId);
    if (!previousEdge || previousEdge.prev !== nextEdge.prev || nextEdge.prev == null) {
      resetSmartCueSlot(track, SMART_MIX_CUES.incoming);
    }
    if (!previousEdge || previousEdge.next !== nextEdge.next || nextEdge.next == null) {
      resetSmartCueSlot(track, SMART_MIX_CUES.outgoing);
    }
  });
}

function cancelPlanTransitionAudits(plan = state.setPlan) {
  (plan?.moments || []).forEach((moment) => {
    if (!moment.transitionOut) return;
    if (moment.transitionOut.auditTimer) clearTimeout(moment.transitionOut.auditTimer);
    moment.transitionOut.auditTimer = null;
    moment.transitionOut.auditRequestId = Number(moment.transitionOut.auditRequestId || 0) + 1;
  });
}

function resetSetAutoState(mode = "IDLE") {
  state.setAuto = {
    active: false,
    transitioning: false,
    index: -1,
    currentDeck: "A",
    transitionStartedAt: null,
    transitionDurationSec: null,
    manual: false,
    runId: nextAutoRunId(),
  };
  cancelDeckMomentLoads();
  updateAutoPlayUi(mode);
}

function clearSetTracklist({ silent = false } = {}) {
  if (state.setAuto.active) {
    toast("Set is live", "Take manual control before clearing the tracklist.", "error");
    return false;
  }
  state.setEdit.requestId += 1;
  state.setEdit.busy = false;
  state.setEdit.replaceIndex = -1;
  state.setEdit.query = "";
  cancelPlanTransitionAudits();
  state.setPlan = null;
  state.setAudit = null;
  clearAutoAssignedSmartCues();
  cancelTransitionCheck();
  resetSetAutoState("IDLE");
  savePersistentState();
  renderSetlist();
  renderSetCreationReadiness();
  if (!silent) toast("Tracklist cleared", "Set-generated Cue 5 / Cue 8 points were removed; user cues were kept.");
  return true;
}

function removeSetMoment(index) {
  if (state.setEdit.busy || state.setAuto.active) return;
  const ids = (state.setPlan?.moments || []).map((moment) => moment.trackId);
  if (!Number.isInteger(index) || index < 0 || index >= ids.length) return;
  const [removedId] = ids.splice(index, 1);
  if (!ids.length) {
    clearSetTracklist();
    return;
  }
  const removed = state.tracks.find((track) => track.id === removedId);
  rebuildEditedSet(ids, `Removed ${removed?.title || "track"}`);
}

function replaceSetMoment(index, trackId) {
  if (state.setEdit.busy || state.setAuto.active) return;
  const replacement = state.tracks.find((track) => track.id === trackId && track.cueReady && track.bassAnalysis);
  const ids = (state.setPlan?.moments || []).map((moment) => moment.trackId);
  if (!replacement || !Number.isInteger(index) || index < 0 || index >= ids.length || ids.includes(trackId)) return;
  ids[index] = trackId;
  rebuildEditedSet(ids, `Replaced track ${String(index + 1).padStart(2, "0")} with ${replacement.title}`);
}

async function rebuildEditedSet(trackIds, actionLabel) {
  if (state.setAuto.active || state.setEdit.busy || !trackIds.length) return;
  const tracks = trackIds.map((id) => state.tracks.find((track) => track.id === id)).filter(Boolean);
  if (tracks.length !== trackIds.length || tracks.some((track) => !track.cueReady || !track.bassAnalysis)) {
    toast("Tracklist edit rejected", "Every replacement must finish structure analysis first.", "error");
    return;
  }
  const parsed = state.setPlan?.parsed || parseSetRequest();
  const basePlan = state.setPlan;
  const oldIds = planTrackIds(basePlan);
  const requestId = ++state.setEdit.requestId;
  state.setEdit.busy = true;
  state.setEdit.replaceIndex = -1;
  state.setEdit.query = "";
  cancelTransitionCheck();
  renderSetlist();
  try {
    const response = await fetch("/api/plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "ordered-rebuild",
        preserveOrder: true,
        clientRevision: requestId,
        request: state.setPlan?.request || parsed.request,
        targetMinutes: parsed.targetMinutes,
        toleranceMinutes: parsed.toleranceMinutes,
        profile: parsed.profile,
        tracks: tracks.map((track) => ({
          id: track.id,
          title: track.title,
          artist: track.artist,
          analysis: track.bassAnalysis,
        })),
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) throw new Error(payload.error || `Set planner returned ${response.status}`);
    if (requestId !== state.setEdit.requestId || Number(payload.clientRevision) !== requestId || state.setPlan !== basePlan) return;
    cancelPlanTransitionAudits(basePlan);
    invalidateSmartCueOverridesForAdjacency(oldIds, rawPlanTrackIds(payload.plan));
    state.setAudit = payload.audit;
    state.setPlan = buildCueMomentPlan(payload.plan, payload.audit, parsed);
    resetSetAutoState("IDLE");
    const reviewCount = Number(payload.audit?.summary?.review || 0) + Number(payload.audit?.summary?.fail || 0);
    toast("Tracklist rebuilt", `${actionLabel} · ${state.setPlan.moments.length} tracks · ${reviewCount ? `${reviewCount} transitions need review` : "audit passed"}`);
  } catch (error) {
    if (requestId !== state.setEdit.requestId) return;
    console.error(error);
    toast("Tracklist edit failed", error.message || String(error), "error");
  } finally {
    if (requestId === state.setEdit.requestId) {
      state.setEdit.busy = false;
      renderSetlist();
      renderSetCreationReadiness();
    }
  }
}

function parseSetRequest(text = state.setRequest) {
  const request = String(text || "").trim();
  const durationMatch = request.match(/(\d{1,3})\s*(?:±\s*(\d{1,2})\s*)?(?:分钟|min(?:ute)?s?|m\b)/i);
  const targetMinutes = clamp(Number(durationMatch?.[1]) || 30, 5, 180);
  const toleranceMinutes = clamp(Number(durationMatch?.[2]) || 5, 1, 15);
  const festival = /festival|mainstage|音乐节|快切|cue\s*moment/i.test(request);
  const emotionalFinale = /emotional|情绪|melodic\s*(?:ending|finale)|收尾|结尾/i.test(request);
  const heavy = /heavy|dubstep|爆发|重拍|暴力|drop/i.test(request);
  const harmonicSafe = !/ignore\s*key|不管调性/i.test(request);
  return {
    request,
    targetMinutes,
    toleranceMinutes,
    profile: festival ? "festival-cue-moments" : "melodic-heavy",
    festival,
    emotionalFinale,
    heavy,
    harmonicSafe,
    summary: `${targetMinutes}±${toleranceMinutes}m / ${festival ? "festival cue moments" : "melodic-heavy"} / complete drops / ${harmonicSafe ? "harmonic safe" : "key flexible"}${emotionalFinale ? " / emotional finale" : ""}`,
  };
}

function renderSetRequestUnderstanding() {
  const parsed = parseSetRequest();
  const node = $("#understoodRequest");
  if (node) node.textContent = parsed.request ? parsed.summary : "等待输入 set 需求";
}

function renderSetCreationReadiness() {
  const total = state.tracks.length;
  const basic = state.tracks.filter((track) => track.basicReady).length;
  const cue = state.tracks.filter((track) => track.cueReady).length;
  const analyzing = state.tracks.filter((track) => track.analyzing).length;
  const setText = (selector, value) => { const node = $(selector); if (node) node.textContent = value; };
  setText("#basicReadyCount", `${basic} / ${total}`);
  setText("#cueReadyCount", `${cue} / ${total}`);
  setText("#createBasicReady", `${basic} / ${total}`);
  setText("#createCueReady", `${cue} / ${total}`);
  $("#basicReadyBar")?.style.setProperty("width", `${total ? basic / total * 100 : 0}%`);
  $("#cueReadyBar")?.style.setProperty("width", `${total ? cue / total * 100 : 0}%`);

  const warning = $("#createWarning");
  const warningTitle = warning ? $("span", warning) : null;
  const warningCopy = warning ? $("p", warning) : null;
  const createButton = $("#createSetButton");
  warning?.classList.remove("ready");
  if (!total) {
    if (warningTitle) warningTitle.textContent = "NO SOURCE AUDIO";
    if (warningCopy) warningCopy.textContent = "先上传歌曲；默认 Library 不包含任何虚构歌单或音轨。";
    if (createButton) { createButton.textContent = "ADD MUSIC"; createButton.disabled = false; }
  } else if (!state.analyzerReady) {
    if (warningTitle) warningTitle.textContent = "ANALYSIS ENGINE OFFLINE";
    if (warningCopy) warningCopy.textContent = "请使用项目启动服务；浏览器不会用虚构 cue map 代替 bass-set-maker。";
    if (createButton) { createButton.textContent = "ENGINE OFFLINE"; createButton.disabled = true; }
  } else if (analyzing) {
    if (warningTitle) warningTitle.textContent = "BUILDING CUE MAPS";
    if (warningCopy) warningCopy.textContent = `${analyzing} 首歌曲正在读取 BPM、Key、结构与 drop cue。`;
    if (createButton) { createButton.textContent = `WAIT FOR ${analyzing}`; createButton.disabled = true; }
  } else if (cue < total) {
    const pending = state.tracks.filter((track) => !track.analyzed).length;
    if (warningTitle) warningTitle.textContent = cue ? "LIMITED STRUCTURE-SAFE MATERIAL" : "STRUCTURE MAPS NOT READY";
    if (warningCopy) warningCopy.textContent = cue ? `${cue} 首结构可直接编排；Cue 5/8 会在 Set Creation 时生成。` : `${pending || total} 首歌曲仍需要 bass-set-maker 结构分析。`;
    if (createButton) {
      createButton.textContent = pending ? `ANALYZE ${pending} TRACK${pending === 1 ? "" : "S"}` : cue ? `CREATE WITH ${cue} READY` : "NO CUE-READY TRACKS";
      createButton.disabled = !pending && !cue;
    }
  } else {
    warning?.classList.add("ready");
    if (warningTitle) warningTitle.textContent = "SOURCE READY";
    if (warningCopy) warningCopy.textContent = `${cue} 首歌曲已有 build / drop / tail / outro 结构；Cue 5/8 将由相邻转场生成。`;
    if (createButton) { createButton.textContent = `CREATE WITH ${cue} READY`; createButton.disabled = false; }
  }
}

async function createSetPlan() {
  if (state.setEdit.busy) {
    toast("Tracklist is rebuilding", "Wait for the current ordered transition plan to finish.", "error");
    return;
  }
  if (state.setAuto.active) {
    toast("Set is live", "Take manual control before creating a new set plan.", "error");
    return;
  }
  const readyTracks = state.tracks.filter((track) => track.cueReady && track.bassAnalysis);
  if (!readyTracks.length) {
    toast("No structure-ready tracks", "Analyze songs first, then review low-confidence structure maps.", "error");
    return;
  }
  const parsed = parseSetRequest();
  if (!parsed.request) {
    toast("Describe the set", "Add a duration, style and energy arc before creating the plan.", "error");
    $("#setRequest")?.focus();
    return;
  }

  const button = $("#createSetButton");
  const progress = $("#createProgress");
  const basePlan = state.setPlan;
  const oldIds = planTrackIds(basePlan);
  const requestId = ++state.setEdit.requestId;
  state.setEdit.busy = true;
  state.setEdit.replaceIndex = -1;
  state.setEdit.query = "";
  button.disabled = true;
  button.textContent = "CREATING SET…";
  progress?.classList.add("running");
  if (progress) $("span", progress).textContent = "ORDER → PHRASE SAFETY → CUE IN / OUT → EQ / FX AUTOMATION → AUDIT";
  cancelTransitionCheck();
  renderSetlist();

  try {
    const response = await fetch("/api/plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        request: parsed.request,
        targetMinutes: parsed.targetMinutes,
        toleranceMinutes: parsed.toleranceMinutes,
        profile: parsed.profile,
        clientRevision: requestId,
        tracks: readyTracks.map((track) => ({
          id: track.id,
          title: track.title,
          artist: track.artist,
          analysis: track.bassAnalysis,
        })),
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) throw new Error(payload.error || `Set planner returned ${response.status}`);
    if (requestId !== state.setEdit.requestId || Number(payload.clientRevision) !== requestId || state.setPlan !== basePlan) return;
    if (state.setAuto.active) {
      toast("New plan held", "The current set went live while planning. Take manual control and create again to replace it.", "error");
      return;
    }
    cancelPlanTransitionAudits(basePlan);
    invalidateSmartCueOverridesForAdjacency(oldIds, rawPlanTrackIds(payload.plan));
    state.setAudit = payload.audit;
    state.setPlan = buildCueMomentPlan(payload.plan, payload.audit, parsed);
    resetSetAutoState("IDLE");
    renderSetlist();
    renderSetCreationReadiness();
    openCreateWorkspace(false);
    const reviewCount = Number(payload.audit?.summary?.review || 0) + Number(payload.audit?.summary?.fail || 0);
    toast("Cue-moment set created", `${state.setPlan.moments.length} moments · ${formatClock(state.setPlan.estimatedDurationSec)}${reviewCount ? ` · ${reviewCount} transitions need audition` : " · audit passed"}`);
  } catch (error) {
    if (requestId !== state.setEdit.requestId) return;
    console.error(error);
    toast("Set creation failed", error.message || String(error), "error");
  } finally {
    button.disabled = false;
    progress?.classList.remove("running");
    if (progress) $("span", progress).textContent = "READ AUDIO → BPM / KEY → STRUCTURE → CUE MAP → PLAN";
    if (requestId === state.setEdit.requestId) state.setEdit.busy = false;
    renderSetlist();
    renderSetCreationReadiness();
  }
}

function buildCueMomentPlan(rawPlan, audit, parsed) {
  clearAutoAssignedSmartCues();
  const auditByIndex = new Map((audit?.transitions || []).map((record) => [Number(record.index) - 1, record]));
  const moments = [];
  for (let index = 0; index < (rawPlan.tracks || []).length; index += 1) {
    const planned = rawPlan.tracks[index];
    const source = state.tracks.find((track) => track.id === planned.track_id);
    if (!source) continue;
    const rate = Number(planned.playback_rate) || 1;
    const toSource = (value) => value != null && value !== "" && Number.isFinite(Number(value)) ? Number(value) * rate : null;
    const beat = 60 / Math.max(60, Number(planned.effective_bpm || source.bpm || 140));
    const incomingTransition = index > 0 ? rawPlan.transitions?.[index - 1] : null;
    const transition = rawPlan.transitions?.[index] || null;
    const plannedMixIn = incomingTransition ? toSource(incomingTransition.to_mixin_sec) : null;
    const plannedMixOut = transition ? toSource(transition.from_mixout_sec) : null;
    if (plannedMixIn != null) assignPlannedSmartCue(source, SMART_MIX_CUES.incoming, plannedMixIn);
    if (plannedMixOut != null) assignPlannedSmartCue(source, SMART_MIX_CUES.outgoing, plannedMixOut);
    const liveCues = getSmartMixCues(source);
    const cueRequirements = smartCueRequirements(index, rawPlan.tracks.length);
    const sourceIn = cueRequirements.incoming ? liveCues.mixIn ?? 0 : 0;
    const mixOut = cueRequirements.outgoing ? liveCues.mixOut ?? plannedMixOut ?? source.duration : source.duration;
    const transitionDuration = Number(transition?.duration_sec) || beat * 16;
    const sourceOut = transition
      ? Math.min(source.duration, mixOut + transitionDuration * rate)
      : source.duration;
    const role = index === 0
      ? "MELODIC OPENER"
      : index === rawPlan.tracks.length - 1 && parsed.emotionalFinale
        ? "FINALE RELEASE"
        : planned.style_hint === "heavy"
          ? "HEAVY BURST"
          : planned.style_hint === "melodic"
            ? "ANTHEM RESET"
            : "ENERGY BUILD";
    const auditRecord = auditByIndex.get(index);
    const confidence = Number(source.cuePoints?.confidence || 0);
    const nextPlanned = rawPlan.tracks?.[index + 1];
    const nextSource = nextPlanned ? state.tracks.find((track) => track.id === nextPlanned.track_id) : null;
    const nextConfidence = Number(nextSource?.cuePoints?.confidence || 0);
    const baseReview = Boolean(transition) && (confidence < 0.72 || nextConfidence < 0.72);
    const baseAutomation = transitionAutomationLabel(transition?.type);
    const transitionOut = transition ? {
      ...transition,
      durationSec: transitionDuration,
      audit: auditRecord,
      review: baseReview || ["review", "fail"].includes(auditRecord?.status),
      baseReview,
      automation: baseAutomation,
      baseAutomation,
      manualListenedSignature: null,
      auditRequestId: 0,
      auditTimer: null,
    } : null;
    moments.push({
      index,
      deck: index % 2 === 0 ? "A" : "B",
      trackId: source.id,
      title: source.title,
      artist: source.artist,
      sourceIn: clamp(sourceIn, 0, source.duration),
      mixOut: clamp(mixOut, 0, source.duration),
      sourceOut: clamp(sourceOut, 0, source.duration),
      duration: Math.max(0, sourceOut - sourceIn),
      setTime: 0,
      role,
      bpm: Number(planned.effective_bpm || source.bpm),
      sourceBpm: Number(source.bpm),
      playbackRate: rate,
      camelot: planned.camelot || source.camelot,
      key: planned.key || source.key,
      energy: Number(planned.energy || source.energy),
      cueConfidence: confidence,
      transitionOut,
    });
    updateTrackCueReadiness(source);
    syncTrackCuesToLoadedDecks(source);
  }
  const plan = {
    request: parsed.request,
    parsed,
    raw: rawPlan,
    audit,
    moments,
    estimatedDurationSec: 0,
    createdAt: Date.now(),
  };
  primeTransitionAuditSignatures(plan);
  syncSetPlanTimeline(plan);
  refreshTransitionCueReviews(plan);
  savePersistentState();
  return plan;
}

function clearAutoAssignedSmartCues() {
  state.tracks.forEach((track) => {
    const overrides = normalizedHotCueOverrides(track);
    if (!Array.isArray(track.hotCues)) track.hotCues = Array(8).fill(null);
    while (track.hotCues.length < 8) track.hotCues.push(null);
    const cueMap = track.bassAnalysis?.cue_points || track.cuePoints;
    for (const index of [SMART_MIX_CUES.incoming, SMART_MIX_CUES.outgoing]) {
      if (overrides[index]) continue;
      track.hotCues[index] = null;
      if (cueMap) {
        const keys = index === SMART_MIX_CUES.incoming
          ? ["auto_mix_in_sec", "mix_in_sec"]
          : ["auto_mix_out_sec", "mix_out_sec"];
        keys.forEach((key) => delete cueMap[key]);
      }
    }
    if (cueMap) {
      cueMap.hot_cues = track.hotCues.map((value, index) => ({
        number: index + 1,
        role: HOT_CUE_ROLES[index],
        sec: finiteCue(value, track.duration),
        user_override: Boolean(overrides[index]),
      }));
      track.cuePoints = cueMap;
    }
    updateTrackCueReadiness(track);
    syncTrackCuesToLoadedDecks(track);
  });
}

function assignPlannedSmartCue(track, index, value) {
  if (!track || normalizedHotCueOverrides(track)[index]) return false;
  const cue = finiteCue(value, track.duration);
  if (cue == null) return false;
  if (!Array.isArray(track.hotCues)) track.hotCues = Array(8).fill(null);
  while (track.hotCues.length < 8) track.hotCues.push(null);
  track.hotCues[index] = cue;
  const cueMap = track.bassAnalysis?.cue_points || track.cuePoints;
  if (cueMap) {
    const keys = index === SMART_MIX_CUES.incoming
      ? ["auto_mix_in_sec", "mix_in_sec"]
      : ["auto_mix_out_sec", "mix_out_sec"];
    keys.forEach((key) => { cueMap[key] = cue; });
    cueMap.hot_cues = track.hotCues.map((value, cueIndex) => ({
      number: cueIndex + 1,
      role: HOT_CUE_ROLES[cueIndex],
      sec: finiteCue(value, track.duration),
      user_override: Boolean(track.hotCueOverrides?.[cueIndex]),
    }));
    track.cuePoints = cueMap;
  }
  return true;
}

function trackForMoment(moment) {
  return state.tracks.find((track) => track.id === moment?.trackId) || null;
}

function liveCuesForMoment(moment) {
  return getSmartMixCues(trackForMoment(moment));
}

function syncSetPlanTimeline(plan = state.setPlan) {
  if (!plan?.moments?.length) return;
  let setTime = 0;
  let estimated = 0;
  plan.moments.forEach((moment, index) => {
    const track = trackForMoment(moment);
    const cues = getSmartMixCues(track);
    const rate = Math.max(0.01, Number(moment.playbackRate) || 1);
    const trackDuration = Number(track?.duration) || 0;
    const requirements = smartCueRequirements(index, plan.moments.length);
    const isFirst = !requirements.incoming;
    const hasNext = requirements.outgoing;
    moment.sourceIn = requirements.incoming ? (cues.mixIn ?? 0) : 0;
    moment.mixOut = requirements.outgoing ? (cues.mixOut ?? trackDuration) : trackDuration;
    moment.cueValid = (!requirements.incoming || cues.mixIn != null)
      && (!requirements.outgoing || cues.mixOut != null)
      && (!requirements.incoming || !requirements.outgoing || cues.mixIn < cues.mixOut);
    const transitionDuration = Number(moment.transitionOut?.durationSec) || 0;
    moment.sourceOut = hasNext && moment.transitionOut && cues.mixOut != null
      ? Math.min(trackDuration || moment.sourceOut, cues.mixOut + transitionDuration * rate)
      : trackDuration || moment.sourceOut;
    moment.duration = Math.max(0, moment.sourceOut - moment.sourceIn);
    moment.setTime = setTime;
    if (hasNext) {
      const playStart = isFirst ? 0 : cues.mixIn;
      const spanToMix = cues.mixOut != null && playStart != null ? Math.max(0, cues.mixOut - playStart) : 0;
      setTime += spanToMix / rate;
    } else {
      estimated = setTime + Math.max(0, (trackDuration || moment.sourceOut) - moment.sourceIn) / rate;
    }
  });
  plan.estimatedDurationSec = estimated;
}

function refreshSetPlanFromLiveCues(trackId = null) {
  if (!state.setPlan?.moments?.length) return;
  if (trackId && !state.setPlan.moments.some((moment) => moment.trackId === trackId)) return;
  syncSetPlanTimeline(state.setPlan);
  refreshTransitionCueReviews(state.setPlan);
  cancelTransitionCheck();
}

function transitionCueSignatureFromValues(moment, nextMoment, fromCue, toCue) {
  if (!moment?.transitionOut || !nextMoment || fromCue == null || toCue == null) return null;
  return [
    moment.trackId,
    Number(fromCue).toFixed(3),
    Number(moment.playbackRate || 1).toFixed(6),
    nextMoment.trackId,
    Number(toCue).toFixed(3),
    Number(nextMoment.playbackRate || 1).toFixed(6),
    String(moment.transitionOut.type || "transition"),
    Number(moment.transitionOut.duration_beats || 0),
  ].join("|");
}

function transitionCueSignature(plan, index) {
  const moment = plan?.moments?.[index];
  const nextMoment = plan?.moments?.[index + 1];
  if (!moment?.transitionOut || !nextMoment) return null;
  const fromCue = liveCuesForMoment(moment).mixOut;
  const toCue = liveCuesForMoment(nextMoment).mixIn;
  return transitionCueSignatureFromValues(moment, nextMoment, fromCue, toCue);
}

function plannedTransitionCueSignature(plan, index) {
  const moment = plan?.moments?.[index];
  const nextMoment = plan?.moments?.[index + 1];
  const rawTransition = plan?.raw?.transitions?.[index];
  if (!moment?.transitionOut || !nextMoment || !rawTransition) return null;
  const fromCue = finiteCue(Number(rawTransition.from_mixout_sec) * (Number(moment.playbackRate) || 1));
  const toCue = finiteCue(Number(rawTransition.to_mixin_sec) * (Number(nextMoment.playbackRate) || 1));
  return transitionCueSignatureFromValues(moment, nextMoment, fromCue, toCue);
}

function recalculatePlanAuditSummary(plan = state.setPlan) {
  if (!plan) return;
  if (!plan.audit || typeof plan.audit !== "object") plan.audit = { transitions: [] };
  const records = Array.isArray(plan.audit.transitions) ? plan.audit.transitions : [];
  const summary = { pass: 0, review: 0, fail: 0 };
  const scores = [];
  records.forEach((record) => {
    const status = String(record?.status || "error");
    if (status === "pass") summary.pass += 1;
    else if (status === "fail") summary.fail += 1;
    else summary.review += 1;
    if (Number.isFinite(Number(record?.score))) scores.push(Number(record.score));
  });
  plan.audit.summary = summary;
  plan.audit.overall_status = summary.fail ? "fail" : summary.review ? "review" : "pass";
  plan.audit.mean_score = scores.length ? scores.reduce((sum, value) => sum + value, 0) / scores.length : 0;
  state.setAudit = plan.audit;
}

function setPlanAuditRecord(plan, index, record) {
  if (!plan.audit || typeof plan.audit !== "object") plan.audit = { transitions: [] };
  if (!Array.isArray(plan.audit.transitions)) plan.audit.transitions = [];
  plan.audit.transitions[index] = { ...record, index: index + 1 };
  recalculatePlanAuditSummary(plan);
}

function primeTransitionAuditSignatures(plan) {
  (plan?.moments || []).forEach((moment, index, moments) => {
    if (!moment.transitionOut || !moments[index + 1]) return;
    const signature = plannedTransitionCueSignature(plan, index);
    const audit = moment.transitionOut.audit || {
      index: index + 1,
      from: moment.trackId,
      to: moments[index + 1].trackId,
      type: moment.transitionOut.type,
      status: "error",
      errors: ["bass-set-maker did not return a transition audit record"],
      warnings: [],
    };
    moment.transitionOut.audit = { ...audit, cueSignature: signature, source: "bass-set-maker" };
    moment.transitionOut.plannedCueSignature = signature;
    moment.transitionOut.manualListenedSignature = null;
    moment.transitionOut.manualVocalOkSignature = null;
    setPlanAuditRecord(plan, index, moment.transitionOut.audit);
  });
}

function transitionDurationProfileForPlan(plan, index) {
  const moment = plan?.moments?.[index];
  const transition = moment?.transitionOut;
  const track = trackForMoment(moment);
  const mixOut = getSmartMixCues(track).mixOut;
  const rate = Math.max(0.01, Number(moment?.playbackRate) || 1);
  const plannedSec = Math.max(0.25, Number(transition?.durationSec) || 0.25);
  const remainingOutgoingSec = mixOut == null
    ? plannedSec
    : Math.max(0, ((Number(track?.duration) || mixOut) - mixOut) / rate);
  return transitionDurationProfile({
    plannedSec,
    plannedBeats: Number(transition?.duration_beats) || 0,
    remainingOutgoingSec,
  });
}

function transitionAllowsTakeoverListeningConfirmation(plan, index) {
  const transition = plan?.moments?.[index]?.transitionOut;
  if (!transition) return false;
  const signature = transitionCueSignature(plan, index);
  if (!signature || transition.audit?.cueSignature !== signature) return false;
  return allowsLiveTakeoverListeningConfirmation({
    type: transition.type,
    audit: transition.audit,
    profile: transitionDurationProfileForPlan(plan, index),
  });
}

function transitionNeedsListening(plan, index) {
  const transition = plan?.moments?.[index]?.transitionOut;
  if (!transition) return false;
  const status = String(transition.audit?.status || "error");
  return status === "review"
    || (status === "pass" && Boolean(transition.baseReview))
    || transitionAllowsTakeoverListeningConfirmation(plan, index);
}

function transitionHasCurrentListeningApproval(plan, index) {
  const transition = plan?.moments?.[index]?.transitionOut;
  const signature = transitionCueSignature(plan, index);
  return Boolean(signature && transition?.manualListenedSignature === signature);
}

function transitionAllowsManualVocalConfirmation(plan, index) {
  const transition = plan?.moments?.[index]?.transitionOut;
  if (String(transition?.audit?.status || "") !== "fail") return false;
  const errors = Array.isArray(transition.audit.errors) ? transition.audit.errors.filter(Boolean) : [];
  if (!errors.length) return false;
  const vocalClearanceErrors = [
    /vocal\/melodic track exits from active section/i,
    /vocal\/melodic track exits from the middle of a break/i,
    /vocal\/melodic track exits from an outro before the track ends/i,
  ];
  return errors.every((error) => vocalClearanceErrors.some((pattern) => pattern.test(String(error))));
}

function transitionSpacingIssue(plan, index) {
  if (index <= 0) return null;
  const moment = plan?.moments?.[index];
  const previousMoment = plan?.moments?.[index - 1];
  if (!moment?.transitionOut || !previousMoment?.transitionOut) return null;
  const track = trackForMoment(moment);
  const cues = getSmartMixCues(track);
  if (cues.mixIn == null || cues.mixOut == null || cues.mixOut <= cues.mixIn) return null;
  const rate = Math.max(0.01, Number(moment.playbackRate) || 1);
  const renderDuration = Number(plan.raw?.tracks?.[index]?.render_duration)
    || (Number(track?.duration) || 0) / rate;
  const effectiveBpm = Math.max(60, Number(moment.bpm) || Number(moment.sourceBpm) || 140);
  const minPlaySec = Math.min(32 * 60 / effectiveBpm, Math.max(8, renderDuration * 0.18));
  const incomingTransitionSec = Math.max(0, Number(previousMoment.transitionOut.durationSec) || 0);
  const availableSec = (cues.mixOut - cues.mixIn) / rate;
  const requiredSec = incomingTransitionSec + minPlaySec;
  if (availableSec + 0.05 >= requiredSec) return null;
  return {
    availableSec,
    requiredSec,
    message: `${moment.title}: Cue 8 is only ${availableSec.toFixed(1)}s after Cue 5; this transition needs at least ${requiredSec.toFixed(1)}s so the incoming blend can finish before the next mix-out.`,
  };
}

function transitionTailIssue(plan, index) {
  const moment = plan?.moments?.[index];
  const track = trackForMoment(moment);
  const mixOut = getSmartMixCues(track).mixOut;
  if (!moment?.transitionOut || mixOut == null) return null;
  const remainingWallTime = ((Number(track?.duration) || 0) - mixOut) / Math.max(0.01, Number(moment.playbackRate) || 1);
  if (remainingWallTime >= 0.25) return null;
  return {
    remainingWallTime,
    message: `${moment.title}: Cue 8 is too close to the end of the track. Move it earlier before confirming this transition.`,
  };
}

async function reauditTransition(plan, index, signature, requestId, options = {}) {
  const moment = plan?.moments?.[index];
  const nextMoment = plan?.moments?.[index + 1];
  const transition = moment?.transitionOut;
  if (!transition || !nextMoment || state.setPlan !== plan || transitionCueSignature(plan, index) !== signature) return;
  const fromTrack = plan.raw?.tracks?.find((track) => track.track_id === moment.trackId);
  const toTrack = plan.raw?.tracks?.find((track) => track.track_id === nextMoment.trackId);
  const rawTransition = plan.raw?.transitions?.[index];
  const fromCue = liveCuesForMoment(moment).mixOut;
  const toCue = liveCuesForMoment(nextMoment).mixIn;
  if (!fromTrack || !toTrack || !rawTransition || fromCue == null || toCue == null) return;
  try {
    const response = await fetch("/api/audit-transition", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        signature,
        clientRevision: requestId,
        tracks: [fromTrack, toTrack],
        transition: rawTransition,
        ...(options.manualVocalOk ? { approval: { kind: "manual_vocal_ok", signature } } : {}),
        fromMixoutSec: fromCue / Math.max(0.01, Number(moment.playbackRate) || 1),
        toMixinSec: toCue / Math.max(0.01, Number(nextMoment.playbackRate) || 1),
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok || !payload.audit) throw new Error(payload.error || `Transition audit returned ${response.status}`);
    if (
      state.setPlan !== plan
      || transition.auditRequestId !== requestId
      || Number(payload.clientRevision) !== requestId
      || payload.signature !== signature
      || transitionCueSignature(plan, index) !== signature
    ) return;
    transition.audit = { ...payload.audit, index: index + 1, cueSignature: signature, source: "bass-set-maker-live-cue" };
    if (options.manualVocalOk && transition.audit.status !== "fail") {
      transition.manualVocalOkSignature = signature;
      transition.manualListenedSignature = signature;
      transition.audit.manual_vocal_ok = true;
      transition.audit.manual_listened_ok = true;
    }
    transition.review = Boolean(transition.baseReview) || transition.audit.status !== "pass";
    setPlanAuditRecord(plan, index, transition.audit);
    savePersistentState();
    renderSetlist();
  } catch (error) {
    if (state.setPlan !== plan || transition.auditRequestId !== requestId || transitionCueSignature(plan, index) !== signature) return;
    console.error(error);
    transition.audit = {
      index: index + 1,
      from: moment.trackId,
      to: nextMoment.trackId,
      type: transition.type,
      status: "error",
      score: 0,
      errors: [error.message || String(error)],
      warnings: [],
      cueSignature: signature,
      source: "bass-set-maker-live-cue",
    };
    transition.review = true;
    setPlanAuditRecord(plan, index, transition.audit);
    renderSetlist();
  }
}

function refreshTransitionCueReviews(plan = state.setPlan) {
  (plan?.moments || []).forEach((moment, index, moments) => {
    if (!moment.transitionOut || !moments[index + 1]) return;
    const transition = moment.transitionOut;
    const nextMoment = moments[index + 1];
    const rawTransition = plan.raw?.transitions?.[index] || {};
    const plannedFrom = Number(rawTransition.from_mixout_sec) * (Number(moment.playbackRate) || 1);
    const plannedTo = Number(rawTransition.to_mixin_sec) * (Number(nextMoment.playbackRate) || 1);
    const liveFrom = liveCuesForMoment(moment).mixOut;
    const liveTo = liveCuesForMoment(nextMoment).mixIn;
    const sourceBeatTolerance = 0.25 * 60 / Math.max(60, Number(moment.sourceBpm) || Number(moment.bpm) || 140);
    const incomingBeatTolerance = 0.25 * 60 / Math.max(60, Number(nextMoment.sourceBpm) || Number(nextMoment.bpm) || 140);
    const adjusted = (Number.isFinite(plannedFrom) && liveFrom != null && Math.abs(liveFrom - plannedFrom) > sourceBeatTolerance)
      || (Number.isFinite(plannedTo) && liveTo != null && Math.abs(liveTo - plannedTo) > incomingBeatTolerance);
    const baseAutomation = transition.baseAutomation
      || String(transition.automation || "EQ BLEND · LOW SWAP · FADER CURVE").replace(/^USER CUE · /, "");
    transition.spacingIssue = transitionSpacingIssue(plan, index);
    transition.userCueAdjusted = adjusted;
    transition.automation = adjusted ? `USER CUE · ${baseAutomation}` : baseAutomation;
    const signature = transitionCueSignature(plan, index);
    if (!signature) {
      if (transition.auditTimer) clearTimeout(transition.auditTimer);
      transition.auditTimer = null;
      transition.auditRequestId = Number(transition.auditRequestId || 0) + 1;
      transition.manualListenedSignature = null;
      transition.manualVocalOkSignature = null;
      transition.audit = {
        index: index + 1,
        from: moment.trackId,
        to: nextMoment.trackId,
        type: transition.type,
        status: "blocked",
        score: 0,
        errors: [liveFrom == null ? "Cue 8 (AUTO OUT) is missing" : "Cue 5 (AUTO IN) is missing"],
        warnings: [],
        cueSignature: null,
        source: "live-cue",
      };
      transition.review = true;
      setPlanAuditRecord(plan, index, transition.audit);
      return;
    }
    if (transition.audit?.cueSignature === signature) {
      transition.review = Boolean(transition.baseReview) || transition.audit.status !== "pass";
      return;
    }
    if (transition.auditTimer) clearTimeout(transition.auditTimer);
    transition.manualListenedSignature = null;
    transition.manualVocalOkSignature = null;
    const requestId = Number(transition.auditRequestId || 0) + 1;
    transition.auditRequestId = requestId;
    transition.audit = {
      index: index + 1,
      from: moment.trackId,
      to: nextMoment.trackId,
      type: transition.type,
      status: "pending",
      score: 0,
      errors: [],
      warnings: ["Re-auditing the current Cue 8 → Cue 5 pair"],
      cueSignature: signature,
      source: "live-cue",
    };
    transition.review = true;
    setPlanAuditRecord(plan, index, transition.audit);
    transition.auditTimer = setTimeout(() => {
      transition.auditTimer = null;
      reauditTransition(plan, index, signature, requestId);
    }, 250);
  });
}

function retryTransitionAudit(index) {
  const plan = state.setPlan;
  const moment = plan?.moments?.[index];
  const nextMoment = plan?.moments?.[index + 1];
  const transition = moment?.transitionOut;
  const signature = transitionCueSignature(plan, index);
  if (state.setAuto.active || state.setEdit.busy || !transition || !nextMoment || !signature || transition.audit?.status !== "error") return;
  if (transition.auditTimer) clearTimeout(transition.auditTimer);
  transition.manualListenedSignature = null;
  const requestId = Number(transition.auditRequestId || 0) + 1;
  transition.auditRequestId = requestId;
  transition.audit = {
    index: index + 1,
    from: moment.trackId,
    to: nextMoment.trackId,
    type: transition.type,
    status: "pending",
    score: 0,
    errors: [],
    warnings: ["Retrying bass-set-maker audit for the current Cue 8 → Cue 5 pair"],
    cueSignature: signature,
    source: "live-cue",
  };
  transition.review = true;
  setPlanAuditRecord(plan, index, transition.audit);
  renderSetlist();
  reauditTransition(plan, index, signature, requestId, {
    manualVocalOk: transition.manualVocalOkSignature === signature,
  });
}

const TRANSITION_PREVIEW_PLAYING_PHASES = new Set(["preroll", "starting", "mixing"]);

function transitionPreviewIsPlaying() {
  return TRANSITION_PREVIEW_PLAYING_PHASES.has(state.transitionCheck.phase);
}

function transitionPreviewIsCurrent(runId, index = state.transitionCheck.index, signature = state.transitionCheck.readySignature) {
  return Boolean(
    state.transitionCheck.previewRunId === runId
    && state.transitionCheck.index === index
    && state.transitionCheck.readySignature === signature
    && transitionCueSignature(state.setPlan, index) === signature
    && !state.setAuto.active
  );
}

function resetTransitionPreviewMixer({ completed = false } = {}) {
  const deckA = state.decks.A;
  const deckB = state.decks.B;
  [deckA, deckB].forEach((deck) => {
    if (!deck) return;
    deck.fx.on = false;
    deck.applyFx();
    deck.updateControlStates();
  });
  if (!deckA || !deckB) return;
  setAutomatedMixer("A", "high", completed ? -4 : 0);
  setAutomatedMixer("A", "mid", completed ? -6 : 0);
  setAutomatedMixer("A", "low", completed ? -24 : 0);
  setAutomatedMixer("A", "filter", completed ? -0.25 : 0);
  setAutomatedMixer("B", "high", completed ? 0 : -7);
  setAutomatedMixer("B", "mid", completed ? 0 : -8);
  setAutomatedMixer("B", "low", completed ? 0 : -24);
  setAutomatedMixer("B", "filter", 0);
  setFaderPosition(completed ? 1 : -1);
  setMasterDeck(completed ? "B" : "A", false);
}

function seekTransitionPreviewToCues() {
  const cue8 = Number(state.transitionCheck.cue8);
  const cue5 = Number(state.transitionCheck.cue5);
  const deckA = state.decks.A;
  const deckB = state.decks.B;
  if (deckA?.track && Number.isFinite(cue8)) deckA.audio.currentTime = clamp(cue8, 0, deckA.duration || cue8);
  if (deckB?.track && Number.isFinite(cue5)) deckB.audio.currentTime = clamp(cue5, 0, deckB.duration || cue5);
}

function stopTransitionPreview({ completed = false, notify = false, resetToCues = true } = {}) {
  const check = state.transitionCheck;
  if (check.index < 0) return;
  const signature = transitionCueSignature(state.setPlan, check.index);
  const remainsReady = Boolean(signature && signature === check.readySignature);
  check.previewRunId += 1;
  state.decks.A?.audio.pause();
  state.decks.B?.audio.pause();
  check.previewBlendStartedAt = null;
  if (completed && remainsReady) {
    check.phase = "complete";
    check.completedSignature = signature;
    resetTransitionPreviewMixer({ completed: true });
    state.decks.A?.bind("status", "CHECK COMPLETE / CUE 8 OUT");
    state.decks.B?.bind("status", "CHECK COMPLETE / CUE 5 IN");
  } else {
    check.phase = remainsReady ? "ready" : "idle";
    check.completedSignature = null;
    resetTransitionPreviewMixer();
    if (remainsReady) {
      if (resetToCues) seekTransitionPreviewToCues();
      state.decks.A?.bind("status", "CHECK READY / CUE 8 OUT");
      state.decks.B?.bind("status", "CHECK READY / CUE 5 IN");
    }
  }
  renderSetlist();
  if (notify && remainsReady) toast("Transition preview stopped", "The full Cue 8 → Cue 5 transition was not confirmed.");
}

function cancelTransitionCheck() {
  state.transitionCheck.requestId += 1;
  state.transitionCheck.previewRunId += 1;
  state.decks.A?.audio.pause();
  state.decks.B?.audio.pause();
  if (state.transitionCheck.index >= 0) resetTransitionPreviewMixer();
  state.transitionCheck.index = -1;
  state.transitionCheck.loading = false;
  state.transitionCheck.readySignature = null;
  state.transitionCheck.phase = "idle";
  state.transitionCheck.completedSignature = null;
  state.transitionCheck.cue8 = null;
  state.transitionCheck.cue5 = null;
  state.transitionCheck.previewDurationSec = null;
  state.transitionCheck.previewBlendStartedAt = null;
  cancelDeckMomentLoads();
  renderSetlist();
}

function cancelDeckMomentLoads() {
  Object.values(state.decks).forEach((deck) => {
    deck.momentLoadGeneration += 1;
    deck.pendingMomentLoad = null;
    deck.loadedMomentTrackId = null;
  });
}

function nextAutoRunId() {
  return (Number(state.setAuto?.runId) || 0) + 1;
}

function isAutoRunCurrent(runId, plan = state.setPlan) {
  return Boolean(state.setAuto.active && state.setAuto.runId === runId && state.setPlan === plan);
}

function transitionAutomationLabel(type = "") {
  if (/echo|tempo|backspin/i.test(type)) return "ECHO RESET · FILTER OUT";
  if (/hard_cut|drop_swap|double_drop|loop_roll/i.test(type)) return "IMPACT CUT · LOW OWNER B";
  if (/vocal/i.test(type)) return "VOCAL CLEAR · MID DUCK · LOW SWAP";
  return "EQ BLEND · LOW SWAP · FADER CURVE";
}

function transitionSafetyLabel(plan, index) {
  const transition = plan?.moments?.[index]?.transitionOut;
  if (!transition) return { label: "NO AUDIT", safe: false };
  if (transitionSpacingIssue(plan, index)) return { label: "CUE SPACING BLOCKED", safe: false };
  if (transitionTailIssue(plan, index)) return { label: "CUE 8 TAIL BLOCKED", safe: false };
  const status = String(transition.audit?.status || "error");
  if (status === "pending") return { label: "AUDITING", safe: false };
  if (status === "blocked") return { label: "C8→C5 PAIR BLOCKED", safe: false };
  if (status === "error") return { label: "AUDIT ERROR", safe: false };
  if (status === "fail" && transitionAllowsTakeoverListeningConfirmation(plan, index)) {
    return transitionHasCurrentListeningApproval(plan, index)
      ? { label: "LIVE TAKEOVER OK", safe: true }
      : { label: "TAKEOVER · LISTEN REQUIRED", safe: false };
  }
  if (status === "fail") return { label: "C8→C5 AUDIT FAIL", safe: false };
  if (transitionNeedsListening(plan, index)) {
    return transitionHasCurrentListeningApproval(plan, index)
      ? { label: "LISTENED OK", safe: true }
      : { label: "REVIEW · LISTEN REQUIRED", safe: false };
  }
  return { label: "SAFE", safe: true };
}

function renderSetlist() {
  const plan = state.setPlan;
  const root = $("#setlistTracklist");
  const summary = $("#setlistSummary");
  const auto = $("#autoPlayButton");
  const clear = $("#clearSetButton");
  $("#openCreateButton")?.classList.toggle("has-plan", Boolean(plan?.moments?.length));
  if (!root) return;
  if (!plan?.moments?.length) {
    root.innerHTML = `<div class="setlist-empty" id="setlistEmpty">
      <div class="cue-map-icon"><i></i><i></i><i></i><i></i></div>
      <strong>BUILD FROM CUE MOMENTS</strong>
      <span>上传并分析歌曲，然后描述时长、风格与能量曲线。</span>
      <button id="emptyCreateButton">OPEN SET CREATION</button>
    </div>`;
    if (summary) summary.textContent = "NO SET CREATED";
    if (auto) auto.disabled = true;
    if (clear) clear.disabled = true;
    return;
  }

  const reviewCount = plan.moments.filter((moment, index, moments) => (
    index < moments.length - 1
    && (!moment.transitionOut || !transitionSafetyLabel(plan, index).safe)
  )).length;
  const listenedCount = plan.moments.filter((moment, index, moments) => (
    index < moments.length - 1
    && transitionNeedsListening(plan, index)
    && transitionHasCurrentListeningApproval(plan, index)
  )).length;
  if (summary) summary.textContent = state.setEdit.busy
    ? "REPLANNING ORDER · TRANSITIONS · CUE 5/8…"
    : `${plan.moments.length} MOMENTS · ${formatClock(plan.estimatedDurationSec)} · ${reviewCount ? `${reviewCount} REVIEW` : listenedCount ? `${listenedCount} LISTENED · READY` : "AUDIT PASS"}`;
  if (auto) auto.disabled = state.setEdit.busy;
  if (clear) clear.disabled = state.setEdit.busy;
  root.innerHTML = plan.moments.map((moment, index) => {
    const nextMoment = plan.moments[index + 1];
    const transition = moment.transitionOut || (nextMoment ? {
      type: "fallback_crossfade",
      duration_beats: 16,
      durationSec: 16 * 60 / Math.max(60, Number(moment.bpm) || 140),
      automation: transitionAutomationLabel("fallback_crossfade"),
      review: true,
    } : null);
    const track = trackForMoment(moment);
    const cues = getSmartMixCues(track);
    const nextTrack = trackForMoment(nextMoment);
    const outgoingCue = finiteCue(track?.hotCues?.[SMART_MIX_CUES.outgoing], track?.duration);
    const incomingCue = finiteCue(nextTrack?.hotCues?.[SMART_MIX_CUES.incoming], nextTrack?.duration);
    const transitionContractReady = Boolean(moment.transitionOut);
    const checkReady = transitionContractReady && outgoingCue != null && incomingCue != null;
    const checkActive = state.transitionCheck.index === index;
    const checkLoading = checkActive && state.transitionCheck.loading;
    const cueSignature = transitionCueSignature(plan, index);
    const safety = transitionSafetyLabel(plan, index);
    const auditStatus = String(moment.transitionOut?.audit?.status || "error");
    const checkSignatureReady = checkActive
      && cueSignature != null
      && state.transitionCheck.readySignature === cueSignature;
    const previewPlaying = checkSignatureReady && transitionPreviewIsPlaying();
    const previewComplete = checkSignatureReady
      && state.transitionCheck.phase === "complete"
      && state.transitionCheck.completedSignature === cueSignature;
    const spacingIssue = transitionSpacingIssue(plan, index);
    const tailIssue = transitionTailIssue(plan, index);
    const durationProfile = transitionDurationProfileForPlan(plan, index);
    const takeoverListeningAllowed = transitionAllowsTakeoverListeningConfirmation(plan, index);
    const listeningApproved = transitionHasCurrentListeningApproval(plan, index);
    const needsListeningConfirmation = transitionNeedsListening(plan, index) && !listeningApproved;
    const needsVocalConfirmation = transitionAllowsManualVocalConfirmation(plan, index) && !listeningApproved;
    const canConfirmListening = previewComplete
      && !spacingIssue
      && !tailIssue
      && (needsListeningConfirmation || needsVocalConfirmation);
    let actionText = "CHECK A8→B5";
    let actionAttribute = `data-check-transition="${index}"`;
    let actionClass = "";
    let actionDisabled = !checkReady || state.setAuto.active || state.setEdit.busy;
    let actionLabel = `Load track ${index + 1} at Cue 8 to Deck A and track ${index + 2} at Cue 5 to Deck B`;
    if (checkLoading) {
      actionText = "LOADING…";
      actionAttribute = "";
      actionClass = "is-loading";
      actionDisabled = true;
    } else if (previewPlaying) {
      actionText = "■ STOP PREVIEW";
      actionAttribute = `data-preview-transition="${index}"`;
      actionClass = "is-previewing";
      actionDisabled = false;
      actionLabel = "Stop this transition preview without confirming it";
    } else if (auditStatus === "pending") {
      actionText = "AUDITING…";
      actionAttribute = "";
      actionClass = "is-loading";
      actionDisabled = true;
      actionLabel = "bass-set-maker is auditing the current Cue 8 and Cue 5 pair";
    } else if (auditStatus === "error" && cueSignature) {
      actionText = "RETRY AUDIT";
      actionAttribute = `data-retry-transition-audit="${index}"`;
      actionClass = "is-confirm";
      actionDisabled = state.setAuto.active || state.setEdit.busy;
      actionLabel = "Retry the bass-set-maker transition audit";
    } else if (!transitionContractReady) {
      actionText = "REBUILD TRANSITION";
      actionAttribute = "";
      actionClass = "is-loading";
      actionDisabled = true;
      actionLabel = "Rebuild this set because the transition contract is missing";
    } else if (!checkReady) {
      actionText = outgoingCue == null && incomingCue == null
        ? "CUE 5+8 NEEDED"
        : outgoingCue == null ? "CUE 8 NEEDED" : "CUE 5 NEEDED";
      actionAttribute = "";
      actionClass = "is-loading";
      actionDisabled = true;
      actionLabel = outgoingCue == null && incomingCue == null
        ? "Set Cue 8 on the outgoing track and Cue 5 on the incoming track"
        : outgoingCue == null ? "Set Cue 8 on the outgoing track" : "Set Cue 5 on the incoming track";
    } else if (canConfirmListening) {
      actionText = needsVocalConfirmation ? "CONFIRM VOCAL OK" : "CONFIRM LISTENED";
      actionAttribute = `data-confirm-transition="${index}"`;
      actionClass = "is-confirm";
      actionDisabled = false;
      actionLabel = needsVocalConfirmation
        ? "Confirm that the vocal phrase handoff sounded safe in the completed preview"
        : "Confirm that the completed transition preview sounded safe";
    } else if (previewComplete && ((auditStatus === "fail" && !takeoverListeningAllowed) || spacingIssue || tailIssue)) {
      actionText = "FIX CUE / TRACK";
      actionAttribute = "";
      actionClass = "is-loading";
      actionDisabled = true;
      actionLabel = "This structural audit failure cannot be cleared by listening; move a cue or replace a track";
    } else if (checkSignatureReady) {
      actionText = previewComplete
        ? (listeningApproved ? "✓ OK · REPLAY" : "↻ REPLAY PREVIEW")
        : "▶ PLAY PREVIEW";
      actionAttribute = `data-preview-transition="${index}"`;
      actionClass = listeningApproved ? "is-approved" : "";
      actionDisabled = state.setAuto.active || state.setEdit.busy;
      actionLabel = previewComplete ? "Replay the complete Cue 8 to Cue 5 transition" : "Play the complete Cue 8 to Cue 5 transition";
    }
    const replacementOpen = state.setEdit.replaceIndex === index && !state.setEdit.busy;
    const replacementAvailable = replacementCandidates(index, { respectQuery: false }).length > 0;
    const cueRequirements = smartCueRequirements(index, plan.moments.length);
    const cue5Label = cueRequirements.incoming ? `IN ${formatCueTime(cues.mixIn)}` : "— NOT REQUIRED · SET START";
    const cue8Label = cueRequirements.outgoing ? `OUT ${formatCueTime(cues.mixOut)}` : "— NOT REQUIRED · SET END";
    return `
      <article class="set-moment ${state.setAuto.index === index ? "active" : ""}" data-moment-index="${index}" style="--deck-color:${moment.deck === "A" ? "#ff6b35" : "#48a8ff"}">
        <span class="moment-number">${String(index + 1).padStart(2, "0")}</span>
        <div class="moment-copy">
          <strong>${escapeHtml(moment.title)}</strong>
          <span>${escapeHtml(moment.artist)} · ${escapeHtml(moment.role)}</span>
          <small>C5 ${cue5Label} → C8 ${cue8Label} · ${escapeHtml(moment.camelot)} · E${moment.energy.toFixed(1)}</small>
        </div>
        <div class="moment-side">
          <div class="moment-deck"><b>${moment.deck}</b><span>${formatClock(moment.setTime)}</span></div>
          <div class="moment-actions">
            <button type="button" data-replace-moment="${index}" ${!replacementAvailable || state.setEdit.busy || state.setAuto.active ? "disabled" : ""} title="Replace this track" aria-label="Replace track ${index + 1}">↻</button>
            <button type="button" data-remove-moment="${index}" ${state.setEdit.busy || state.setAuto.active ? "disabled" : ""} title="Remove this track" aria-label="Remove track ${index + 1}">×</button>
          </div>
        </div>
      </article>
      ${replacementOpen ? `<section class="replacement-drawer" data-replacement-drawer="${index}">
        <header><span>REPLACE TRACK ${String(index + 1).padStart(2, "0")}</span><button type="button" data-cancel-replacement aria-label="Close replacement picker">×</button></header>
        <input type="search" data-replacement-search placeholder="Search analyzed Library…" value="${escapeHtml(state.setEdit.query)}" />
        <div class="replacement-candidates" data-replacement-candidates>${replacementCandidatesHtml(index)}</div>
      </section>` : ""}
      ${transition ? `<div class="set-transition ${!safety.safe || !checkReady ? "review" : ""}">
        <span class="transition-route">${String(index + 1).padStart(2, "0")}→${String(index + 2).padStart(2, "0")}</span>
        <div class="transition-meta">
          <b>${escapeHtml(String(transition.type || "blend").replaceAll("_", " ").toUpperCase())} · ${formatBeatAmount(durationProfile.plannedBeats || transition.duration_beats || 16)}B PLAN</b>
          <span>${durationProfile.shortened ? `<em>${formatBeatAmount(durationProfile.effectiveBeats)}B LIVE</em> · ` : ""}${escapeHtml(transition.automation)} · ${escapeHtml(safety.label)}</span>
        </div>
        <div class="transition-actions">
          <button type="button" class="transition-check ${checkActive ? "active" : ""} ${actionClass}" ${actionAttribute} ${actionDisabled ? "disabled" : ""} aria-label="${escapeHtml(actionLabel)}">${actionText}</button>
        </div>
      </div>` : ""}`;
  }).join("");
}

async function startAutoPlay() {
  const plan = state.setPlan;
  if (!plan?.moments?.length || state.setAuto.active || state.setEdit.busy) return;
  const issues = validateAutoPlayCues(plan);
  if (issues.length) {
    toast("Auto Play is not ready", issues[0], "error");
    return;
  }
  const first = plan.moments[0];
  const second = plan.moments[1];
  cancelTransitionCheck();
  const runId = nextAutoRunId();
  Object.values(state.decks).forEach((deck) => deck.audio.pause());
  state.setAuto = { active: true, transitioning: false, index: 0, currentDeck: "A", transitionStartedAt: null, transitionDurationSec: null, manual: false, runId };
  updateAutoPlayUi("STARTING");
  renderSetlist();
  try {
    const ready = await ensureAudio();
    if (!isAutoRunCurrent(runId, plan)) return;
    if (!ready) throw new Error("Audio engine is not ready.");
    const firstCue = await loadMomentToDeck(state.decks.A, first, { incoming: false, cueTime: Number(first.sourceIn) || 0 });
    if (!isAutoRunCurrent(runId, plan)) return;
    if (second) await loadMomentToDeck(state.decks.B, second, { incoming: true });
    if (!isAutoRunCurrent(runId, plan)) return;
    setFaderPosition(-1);
    setMasterDeck("A", false);
    state.decks.A.audio.currentTime = firstCue;
    const started = await state.decks.A.play();
    if (!isAutoRunCurrent(runId, plan)) {
      state.decks.A.audio.pause();
      return;
    }
    if (!started) throw new Error(`${first.title} could not start playback.`);
    updateAutoPlayUi("PLAYING");
    renderSetlist();
    toast("Auto Play started", `Deck A · ${first.title} · Set start ${formatTime(firstCue)}`);
  } catch (error) {
    if (!isAutoRunCurrent(runId, plan)) return;
    if (error?.name === "SupersededLoadError") {
      state.setAuto.active = false;
      state.setAuto.transitioning = false;
      state.setAuto.runId += 1;
      updateAutoPlayUi("CUE UPDATED / RESTART");
      renderSetlist();
      return;
    }
    console.error(error);
    state.setAuto.active = false;
    state.setAuto.transitioning = false;
    state.setAuto.runId += 1;
    cancelDeckMomentLoads();
    updateAutoPlayUi("CUE REVIEW");
    renderSetlist();
    toast("Auto Play could not start", error.message || String(error), "error");
  }
}

function validateAutoTransition(plan, index) {
  const issues = [];
  const moment = plan?.moments?.[index];
  const nextMoment = plan?.moments?.[index + 1];
  if (!moment || !nextMoment) return issues;
  const track = trackForMoment(moment);
  const nextTrack = trackForMoment(nextMoment);
  const cues = getSmartMixCues(track);
  const nextCues = getSmartMixCues(nextTrack);
  const route = `${String(index + 1).padStart(2, "0")}→${String(index + 2).padStart(2, "0")}`;
  if (cues.mixOut == null) issues.push(`${String(index + 1).padStart(2, "0")} ${moment.title}: Cue 8 (AUTO OUT) is missing.`);
  if (nextCues.mixIn == null) issues.push(`${String(index + 2).padStart(2, "0")} ${nextMoment.title}: Cue 5 (AUTO IN) is missing.`);
  if (index > 0 && cues.mixIn != null && cues.mixOut != null && cues.mixOut <= cues.mixIn) {
    issues.push(`${String(index + 1).padStart(2, "0")} ${moment.title}: Cue 8 must be later than Cue 5.`);
  }
  const tailIssue = transitionTailIssue(plan, index);
  if (tailIssue) issues.push(`${String(index + 1).padStart(2, "0")} ${tailIssue.message}`);
  const spacingIssue = transitionSpacingIssue(plan, index);
  if (spacingIssue) issues.push(`${route}: ${spacingIssue.message}`);
  const signature = transitionCueSignature(plan, index);
  const auditStatus = String(moment.transitionOut?.audit?.status || "error");
  const takeoverListeningAllowed = transitionAllowsTakeoverListeningConfirmation(plan, index);
  if (signature && moment.transitionOut?.audit?.cueSignature !== signature) {
    issues.push(`${route}: the audit does not match the current Cue 8 / Cue 5 pair.`);
  } else if (["blocked", "pending", "error"].includes(auditStatus)) {
    const reason = auditStatus === "pending" ? "bass-set-maker is re-auditing the current cues" : auditStatus === "blocked" ? "the cue pair is incomplete" : "the cue audit is unavailable";
    issues.push(`${route}: ${reason}.`);
  } else if (auditStatus === "fail" && !takeoverListeningAllowed) {
    const guidance = String(moment.transitionOut?.audit?.recommended_action || "").trim();
    issues.push(`${route}: ${moment.title} Cue 8 → ${nextMoment.title} Cue 5 failed transition audit. ${guidance || "Adjust this pair or replace a track."}`);
  } else if (transitionNeedsListening(plan, index) && !transitionHasCurrentListeningApproval(plan, index)) {
    issues.push(`${route}: load CHECK A8→B5, audition it, then confirm LISTENED OK.`);
  }
  return issues;
}

function validateAutoPlayCues(plan = state.setPlan) {
  const issues = [];
  (plan?.moments || []).forEach((moment, index, moments) => {
    if (index < moments.length - 1) issues.push(...validateAutoTransition(plan, index));
  });
  return issues;
}

function effectiveTransitionDuration(moment, track, transition) {
  const planned = Math.max(0.25, Number(transition?.durationSec) || 0.25);
  const mixOut = getSmartMixCues(track).mixOut;
  if (mixOut == null) return planned;
  const remainingWallTime = Math.max(0, ((Number(track?.duration) || mixOut) - mixOut) / Math.max(0.01, Number(moment?.playbackRate) || 1));
  return transitionDurationProfile({
    plannedSec: planned,
    plannedBeats: Number(transition?.duration_beats) || 0,
    remainingOutgoingSec: remainingWallTime,
  }).effectiveSec;
}

function loadMomentToDeck(deck, moment, options = {}) {
  const generation = ++deck.momentLoadGeneration;
  const promise = performMomentLoad(deck, moment, options, generation);
  deck.pendingMomentLoad = { trackId: moment.trackId, generation, promise };
  promise.then(() => {
    if (deck.pendingMomentLoad?.generation === generation) deck.pendingMomentLoad = null;
  }, () => {
    if (deck.pendingMomentLoad?.generation === generation) deck.pendingMomentLoad = null;
  });
  return promise;
}

function assertMomentLoadCurrent(deck, generation) {
  if (deck.momentLoadGeneration !== generation) {
    const error = new Error("Deck load was superseded by a newer request.");
    error.name = "SupersededLoadError";
    throw error;
  }
}

async function performMomentLoad(deck, moment, { play = false, incoming = false, cueTime = null } = {}, generation) {
  const track = state.tracks.find((item) => item.id === moment.trackId);
  if (!track) throw new Error(`Track source missing: ${moment.title}`);
  const targetCue = cueTime ?? getSmartMixCues(track).mixIn;
  if (targetCue == null) throw new Error(`${moment.title} has no Cue 5 (AUTO IN).`);
  assertMomentLoadCurrent(deck, generation);
  deck.audio.pause();
  deck.audio.loop = false;
  deck.loop = { active: false, start: 0, end: 0, manualIn: null };
  deck.slipEnabled = false;
  deck.slipOperation = null;
  deck.syncEnabled = false;
  deck.bend = 0;
  if (deck.track?.id !== track.id) {
    deck.internalMomentLoad = true;
    try {
      deck.loadTrack(track);
    } finally {
      deck.internalMomentLoad = false;
    }
  }
  if (deck.audio.readyState < 1) {
    await new Promise((resolvePromise, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        deck.audio.removeEventListener("loadedmetadata", loaded);
        deck.audio.removeEventListener("error", failed);
      };
      const loaded = () => {
        cleanup();
        resolvePromise();
      };
      const failed = () => {
        cleanup();
        reject(new Error(`${moment.title} metadata could not be loaded.`));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`${moment.title} metadata timed out.`));
      }, 5000);
      deck.audio.addEventListener("loadedmetadata", loaded, { once: true });
      deck.audio.addEventListener("error", failed, { once: true });
    });
  }
  assertMomentLoadCurrent(deck, generation);
  const availableDuration = deck.duration || track.duration;
  if (!Number.isFinite(availableDuration) || availableDuration <= 0) throw new Error(`${moment.title} has no readable duration.`);
  const seekTarget = clamp(targetCue, 0, availableDuration);
  deck.audio.currentTime = seekTarget;
  if (deck.audio.seeking) {
    await new Promise((resolvePromise, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        deck.audio.removeEventListener("seeked", settled);
        deck.audio.removeEventListener("error", failed);
      };
      const settled = () => {
        cleanup();
        resolvePromise();
      };
      const failed = () => {
        cleanup();
        reject(new Error(`${moment.title} could not seek to ${formatTime(seekTarget)}.`));
      };
      const timer = setTimeout(() => {
        cleanup();
        try {
          assertMomentLoadCurrent(deck, generation);
          reject(new Error(`${moment.title} seek timed out.`));
        } catch (error) {
          reject(error);
        }
      }, 3000);
      deck.audio.addEventListener("seeked", settled, { once: true });
      deck.audio.addEventListener("error", failed, { once: true });
      if (!deck.audio.seeking) settled();
    });
  }
  assertMomentLoadCurrent(deck, generation);
  if (!Number.isFinite(deck.audio.currentTime) || Math.abs(deck.audio.currentTime - seekTarget) > 0.25) {
    throw new Error(`${moment.title} could not seek to ${formatTime(seekTarget)}.`);
  }
  deck.setTempo(clamp((moment.playbackRate - 1) * 100, -16, 16));
  deck.setKeyShift(0);
  setAutomatedMixer(deck.id, "high", incoming ? -7 : 0);
  setAutomatedMixer(deck.id, "mid", incoming ? -8 : 0);
  setAutomatedMixer(deck.id, "low", incoming ? -24 : 0);
  setAutomatedMixer(deck.id, "filter", 0);
  deck.fx.on = false;
  deck.applyFx();
  deck.updateControlStates();
  deck.loadedMomentTrackId = track.id;
  if (play) {
    await deck.play();
    assertMomentLoadCurrent(deck, generation);
  }
  return seekTarget;
}

function configureTransitionPair(outgoing, incoming, transition = {}) {
  const requestedTempo = (outgoing.effectiveBpm / Math.max(1, incoming.bpm) - 1) * 100;
  const usesPlannedTempo = /tempo_transition|echo_reset/i.test(transition.type || "");
  const tempoMatched = Math.abs(requestedTempo) <= 16;
  if (!usesPlannedTempo) incoming.setTempo(clamp(requestedTempo, -16, 16));
  let keyShifted = false;
  if (isHarmonicMatch(outgoing.effectiveKey.camelot, incoming.effectiveKey.camelot) && outgoing.track?.keyRoot != null && incoming.track?.keyRoot != null) {
    const sourceRoot = mod(incoming.track.keyRoot, 12);
    const targetRoot = mod(outgoing.track.keyRoot + outgoing.keyShift, 12);
    let shift = targetRoot - sourceRoot;
    if (shift > 6) shift -= 12;
    if (shift < -6) shift += 12;
    if (Math.abs(shift) <= 2) {
      incoming.setKeyShift(shift);
      keyShifted = shift !== 0;
    }
  }
  return {
    tempoMatched,
    keyShifted,
    tempoLabel: usesPlannedTempo ? "PLANNED TEMPO RESET" : tempoMatched ? "BPM MATCHED" : "TEMPO LIMIT REVIEW",
  };
}

function confirmTransitionListened(index) {
  const plan = state.setPlan;
  const moment = plan?.moments?.[index];
  const nextMoment = plan?.moments?.[index + 1];
  const transition = plan?.moments?.[index]?.transitionOut;
  const signature = transitionCueSignature(plan, index);
  if (
    !transition
    || !nextMoment
    || !signature
    || state.transitionCheck.index !== index
    || state.transitionCheck.readySignature !== signature
    || state.transitionCheck.phase !== "complete"
    || state.transitionCheck.completedSignature !== signature
  ) {
    toast("Complete the preview first", "Play the full Cue 8 → Cue 5 transition before confirming it.", "error");
    return;
  }
  const spacingIssue = transitionSpacingIssue(plan, index);
  if (spacingIssue) {
    toast("Cue spacing is too short", spacingIssue.message, "error");
    return;
  }
  const tailIssue = transitionTailIssue(plan, index);
  if (tailIssue) {
    toast("Cue 8 is too close to the end", tailIssue.message, "error");
    return;
  }
  const status = String(transition.audit?.status || "error");
  if (status === "fail" && transitionAllowsTakeoverListeningConfirmation(plan, index)) {
    const profile = transitionDurationProfileForPlan(plan, index);
    transition.manualListenedSignature = signature;
    if (transition.audit) {
      transition.audit.manual_listened_ok = true;
      transition.audit.live_takeover_effective_beats = Number(profile.effectiveBeats.toFixed(2));
    }
    setPlanAuditRecord(plan, index, transition.audit);
    renderSetlist();
    toast(
      "Live takeover approved",
      `${String(index + 1).padStart(2, "0")}→${String(index + 2).padStart(2, "0")} · ${formatBeatAmount(profile.plannedBeats)}B planned · ${formatBeatAmount(profile.effectiveBeats)}B heard · approval is locked to the current Cue 8 / Cue 5 pair.`,
    );
    return;
  }
  if (status === "fail") {
    if (!transitionAllowsManualVocalConfirmation(plan, index)) {
      toast("Cannot approve this structural failure", "Move Cue 5 / Cue 8 or replace a track, then let bass-set-maker audit it again.", "error");
      return;
    }
    if (transition.auditTimer) clearTimeout(transition.auditTimer);
    transition.manualVocalOkSignature = signature;
    transition.manualListenedSignature = null;
    const requestId = Number(transition.auditRequestId || 0) + 1;
    transition.auditRequestId = requestId;
    transition.audit = {
      ...transition.audit,
      index: index + 1,
      from: moment.trackId,
      to: nextMoment.trackId,
      type: transition.type,
      status: "pending",
      score: 0,
      errors: [],
      warnings: ["Re-auditing this vocal handoff with your completed listening approval"],
      cueSignature: signature,
      source: "bass-set-maker-live-cue",
    };
    transition.review = true;
    setPlanAuditRecord(plan, index, transition.audit);
    renderSetlist();
    toast("Vocal handoff submitted", "bass-set-maker is re-checking the same Cue 8 → Cue 5 pair with your listening confirmation.");
    reauditTransition(plan, index, signature, requestId, { manualVocalOk: true });
    return;
  }
  if (!transitionNeedsListening(plan, index)) return;
  transition.manualListenedSignature = signature;
  if (transition.audit) transition.audit.manual_listened_ok = true;
  setPlanAuditRecord(plan, index, transition.audit);
  renderSetlist();
  toast("Transition approved", `${String(index + 1).padStart(2, "0")}→${String(index + 2).padStart(2, "0")} · approval is locked to the current Cue 8 / Cue 5 pair.`);
}

async function prepareTransitionCheck(index) {
  if (state.setEdit.busy) return;
  if (state.setAuto.active) {
    toast("Auto Play is live", "Take manual control before loading a transition check.", "error");
    return;
  }
  const fromMoment = state.setPlan?.moments?.[index];
  const toMoment = state.setPlan?.moments?.[index + 1];
  if (!fromMoment || !toMoment) return;
  if (!fromMoment.transitionOut) {
    toast("Transition plan is missing", "Rebuild this set before loading a Cue 8 → Cue 5 check.", "error");
    return;
  }
  const fromTrack = trackForMoment(fromMoment);
  const toTrack = trackForMoment(toMoment);
  const cue8 = finiteCue(fromTrack?.hotCues?.[SMART_MIX_CUES.outgoing], fromTrack?.duration);
  const cue5 = finiteCue(toTrack?.hotCues?.[SMART_MIX_CUES.incoming], toTrack?.duration);
  if (cue8 == null || cue5 == null) {
    toast("Transition check unavailable", `${cue8 == null ? "Previous Cue 8" : "Next Cue 5"} is missing. Set it on the deck first.`, "error");
    return;
  }

  cancelTransitionCheck();
  const requestId = ++state.transitionCheck.requestId;
  state.transitionCheck.index = index;
  state.transitionCheck.loading = true;
  state.transitionCheck.readySignature = null;
  state.transitionCheck.phase = "loading";
  state.transitionCheck.completedSignature = null;
  state.transitionCheck.cue8 = cue8;
  state.transitionCheck.cue5 = cue5;
  state.transitionCheck.previewDurationSec = null;
  state.transitionCheck.previewBlendStartedAt = null;
  renderSetlist();
  try {
    const ready = await ensureAudio();
    if (requestId !== state.transitionCheck.requestId) return;
    if (!ready) throw new Error("Audio engine is not ready.");
    const deckA = state.decks.A;
    const deckB = state.decks.B;
    deckA.audio.pause();
    deckB.audio.pause();
    await Promise.all([
      loadMomentToDeck(deckA, fromMoment, { incoming: false, cueTime: cue8 }),
      loadMomentToDeck(deckB, toMoment, { incoming: true, cueTime: cue5 }),
    ]);
    if (requestId !== state.transitionCheck.requestId) return;
    const transition = fromMoment.transitionOut || { type: "fallback_crossfade" };
    const match = configureTransitionPair(deckA, deckB, transition);
    deckA.audio.pause();
    deckB.audio.pause();
    deckA.audio.currentTime = cue8;
    deckB.audio.currentTime = cue5;
    if (Math.abs(deckA.audio.currentTime - cue8) > 0.25 || Math.abs(deckB.audio.currentTime - cue5) > 0.25) {
      throw new Error("The decks could not lock to Cue 8 / Cue 5.");
    }
    resetTransitionPreviewMixer();
    setMasterDeck("A", false);
    state.activeDeck = "A";
    deckA.bind("status", "CHECK READY / CUE 8 OUT");
    deckB.bind("status", "CHECK READY / CUE 5 IN");
    state.transitionCheck.loading = false;
    state.transitionCheck.readySignature = transitionCueSignature(state.setPlan, index);
    state.transitionCheck.phase = "ready";
    state.transitionCheck.completedSignature = null;
    state.transitionCheck.previewDurationSec = effectiveTransitionDuration(fromMoment, fromTrack, transition);
    const durationProfile = transitionDurationProfileForPlan(state.setPlan, index);
    renderSetlist();
    toast(
      "A/B transition check ready",
      `Click PLAY PREVIEW to hear A Cue 8 ${formatTime(cue8)} → B Cue 5 ${formatTime(cue5)} · ${durationProfile.shortened ? `${formatBeatAmount(durationProfile.plannedBeats)}B planned / ${formatBeatAmount(durationProfile.effectiveBeats)}B live · ` : ""}${match.tempoLabel}`,
    );
  } catch (error) {
    if (requestId !== state.transitionCheck.requestId) return;
    if (error?.name === "SupersededLoadError") {
      cancelTransitionCheck();
      renderSetlist();
      return;
    }
    console.error(error);
    if (requestId === state.transitionCheck.requestId) {
      cancelTransitionCheck();
      renderSetlist();
    }
    toast("Transition check failed", error.message || String(error), "error");
  }
}

async function playTransitionPreview(index) {
  if (state.setEdit.busy) return;
  if (state.setAuto.active) {
    toast("Auto Play is live", "Take manual control before auditioning one transition.", "error");
    return;
  }
  if (state.transitionCheck.index === index && transitionPreviewIsPlaying()) {
    stopTransitionPreview({ completed: false, notify: true });
    return;
  }
  const plan = state.setPlan;
  const fromMoment = plan?.moments?.[index];
  const toMoment = plan?.moments?.[index + 1];
  const signature = transitionCueSignature(plan, index);
  const check = state.transitionCheck;
  if (
    !fromMoment
    || !toMoment
    || !signature
    || check.index !== index
    || check.readySignature !== signature
    || check.loading
  ) {
    toast("Load the transition first", "Click CHECK A8→B5, wait for both decks, then play the preview.", "error");
    return;
  }
  const deckA = state.decks.A;
  const deckB = state.decks.B;
  if (
    deckA?.track?.id !== fromMoment.trackId
    || deckB?.track?.id !== toMoment.trackId
    || deckA.loadedMomentTrackId !== fromMoment.trackId
    || deckB.loadedMomentTrackId !== toMoment.trackId
  ) {
    cancelTransitionCheck();
    renderSetlist();
    toast("Transition check expired", "The deck tracks changed. Click CHECK A8→B5 again.", "error");
    return;
  }
  const cue8 = Number(check.cue8);
  const cue5 = Number(check.cue5);
  if (!Number.isFinite(cue8) || !Number.isFinite(cue5)) {
    cancelTransitionCheck();
    renderSetlist();
    toast("Transition check expired", "Cue 8 or Cue 5 changed. Load the pair again.", "error");
    return;
  }

  const fromTrack = trackForMoment(fromMoment);
  const transition = fromMoment.transitionOut || { type: "fallback_crossfade", durationSec: 4 };
  const sourceBpm = Math.max(60, Number(fromMoment.sourceBpm) || Number(fromTrack?.bpm) || Number(fromMoment.bpm) || 140);
  const preRollSourceSec = 16 * 60 / sourceBpm;
  const previewStart = Math.max(0, cue8 - preRollSourceSec);
  const runId = ++check.previewRunId;
  check.phase = "preroll";
  check.completedSignature = null;
  check.previewBlendStartedAt = null;
  check.previewDurationSec = effectiveTransitionDuration(fromMoment, fromTrack, transition);
  resetTransitionPreviewMixer();
  deckA.audio.currentTime = previewStart;
  deckB.audio.currentTime = cue5;
  configureTransitionPair(deckA, deckB, transition);
  renderSetlist();
  try {
    const ready = await ensureAudio();
    if (!transitionPreviewIsCurrent(runId, index, signature)) return;
    if (!ready) throw new Error("Audio engine is not ready.");
    const started = await deckA.play();
    if (!transitionPreviewIsCurrent(runId, index, signature)) {
      deckA.audio.pause();
      return;
    }
    if (!started) throw new Error(`${fromMoment.title} could not start playback.`);
    deckA.bind("status", "PREVIEW / 16-BEAT RUN-IN TO CUE 8");
    deckB.bind("status", "PREVIEW ARMED / CUE 5 IN");
    toast("Transition preview playing", `A runs into Cue 8, then B enters at Cue 5 with the planned EQ and fader move.`);
    if (deckA.audio.currentTime >= cue8 - 0.02) startTransitionPreviewBlend(runId, index, signature);
  } catch (error) {
    if (!transitionPreviewIsCurrent(runId, index, signature)) return;
    console.error(error);
    stopTransitionPreview({ completed: false });
    toast("Transition preview failed", error.message || String(error), "error");
  }
}

async function startTransitionPreviewBlend(runId, index, signature) {
  const check = state.transitionCheck;
  if (!transitionPreviewIsCurrent(runId, index, signature) || check.phase !== "preroll") return;
  const fromMoment = state.setPlan?.moments?.[index];
  const toMoment = state.setPlan?.moments?.[index + 1];
  const deckA = state.decks.A;
  const deckB = state.decks.B;
  if (!fromMoment || !toMoment || !deckA || !deckB) return;
  check.phase = "starting";
  renderSetlist();
  try {
    deckB.audio.currentTime = Number(check.cue5);
    configureTransitionPair(deckA, deckB, fromMoment.transitionOut || {});
    const started = await deckB.play();
    if (!transitionPreviewIsCurrent(runId, index, signature) || check.phase !== "starting") {
      deckB.audio.pause();
      return;
    }
    if (!started) throw new Error(`${toMoment.title} could not start playback.`);
    const remainingOutgoing = Math.max(0.25, (deckA.duration - deckA.audio.currentTime) / Math.max(0.5, deckA.audio.playbackRate || 1));
    check.previewDurationSec = Math.max(0.25, Math.min(Number(check.previewDurationSec) || remainingOutgoing, remainingOutgoing));
    check.phase = "mixing";
    check.previewBlendStartedAt = performance.now() / 1000;
    deckA.bind("status", "PREVIEW MIX / CUE 8 OUT");
    deckB.bind("status", "PREVIEW MIX / CUE 5 IN");
    renderSetlist();
  } catch (error) {
    if (!transitionPreviewIsCurrent(runId, index, signature)) return;
    console.error(error);
    stopTransitionPreview({ completed: false });
    toast("Incoming track could not start", error.message || String(error), "error");
  }
}

function updateTransitionPreview() {
  const check = state.transitionCheck;
  if (!transitionPreviewIsPlaying()) return;
  const index = check.index;
  const signature = check.readySignature;
  const runId = check.previewRunId;
  if (!transitionPreviewIsCurrent(runId, index, signature)) {
    stopTransitionPreview({ completed: false });
    return;
  }
  const deckA = state.decks.A;
  const deckB = state.decks.B;
  if (check.phase === "preroll") {
    if (deckA.audio.ended) {
      stopTransitionPreview({ completed: false });
      toast("Preview ended before Cue 8", "Move Cue 8 earlier, then run CHECK again.", "error");
    } else if (deckA.audio.currentTime >= Number(check.cue8) - 0.02) {
      startTransitionPreviewBlend(runId, index, signature);
    }
    return;
  }
  if (check.phase !== "mixing") return;
  const fromMoment = state.setPlan?.moments?.[index];
  const transition = fromMoment?.transitionOut || { type: "fallback_crossfade" };
  const durationSec = Math.max(0.25, Number(check.previewDurationSec) || 0.25);
  if ((deckA.audio.paused && !deckA.audio.ended) || (deckB.audio.paused && !deckB.audio.ended)) {
    stopTransitionPreview({ completed: false });
    toast("Preview playback stopped", "Both decks must keep playing through the full automatic transition.", "error");
    return;
  }
  const outgoingElapsedSec = Math.max(0, (deckA.audio.currentTime - Number(check.cue8)) / Math.max(0.01, deckA.audio.playbackRate || 1));
  const incomingElapsedSec = Math.max(0, (deckB.audio.currentTime - Number(check.cue5)) / Math.max(0.01, deckB.audio.playbackRate || 1));
  const outgoingProgress = deckA.audio.ended ? 1 : clamp(outgoingElapsedSec / durationSec, 0, 1);
  const incomingProgress = clamp(incomingElapsedSec / durationSec, 0, 1);
  const progress = Math.min(outgoingProgress, incomingProgress);
  if (deckB.audio.ended && incomingProgress < 0.999) {
    stopTransitionPreview({ completed: false });
    toast("Preview ended too early", "The incoming track does not have enough audio after Cue 5 for this transition.", "error");
    return;
  }
  const wallElapsedSec = Math.max(0, performance.now() / 1000 - Number(check.previewBlendStartedAt || 0));
  if (wallElapsedSec > durationSec * 2 + 5 && progress < 0.999) {
    stopTransitionPreview({ completed: false });
    toast("Preview playback stalled", "The decks did not complete the transition. Run PLAY PREVIEW again.", "error");
    return;
  }
  applyTransitionAutomation(deckA, deckB, transition, progress, "A");
  if (progress >= 0.999) {
    const profile = transitionDurationProfileForPlan(state.setPlan, index);
    const takeoverCanBeConfirmed = transitionAllowsTakeoverListeningConfirmation(state.setPlan, index);
    stopTransitionPreview({ completed: true });
    toast(
      profile.shortened ? "Live takeover heard" : "Full transition heard",
      profile.shortened
        ? takeoverCanBeConfirmed
          ? `${formatBeatAmount(profile.effectiveBeats)}B live takeover completed from the ${formatBeatAmount(profile.plannedBeats)}B plan. Confirm this exact Cue 8 → Cue 5 pair if the energy handoff sounded right.`
          : `${formatBeatAmount(profile.effectiveBeats)}B live takeover completed from the ${formatBeatAmount(profile.plannedBeats)}B plan, but the remaining structural audit errors still require a Cue or track change.`
        : "You can now confirm this exact Cue 8 → Cue 5 pair if the tracklist requests a listening review.",
    );
  }
}

function updateSetAuto(now = performance.now()) {
  const auto = state.setAuto;
  const plan = state.setPlan;
  if (!auto.active || auto.manual || !plan?.moments?.length) return;
  const moment = plan.moments[auto.index];
  const current = state.decks[auto.currentDeck];
  const nextMoment = plan.moments[auto.index + 1];
  if (!moment || !current?.track) return;
  if (current.track.id !== moment.trackId) {
    takeManualControl();
    toast("Auto Play stopped", `Deck ${current.id} no longer contains ${moment.title}.`, "error");
    return;
  }

  if (!nextMoment) {
    if (current.audio.ended || current.audio.currentTime >= Math.max(0, current.duration - 0.03)) finishAutoPlay();
    else updateAutoPlayUi("PLAYING");
    return;
  }

  const baseTransition = moment.transitionOut || { durationSec: Math.min(8, moment.duration / 3), type: "fallback_crossfade" };
  const transition = { ...baseTransition, durationSec: effectiveTransitionDuration(moment, current.track, baseTransition) };
  const mixOut = getSmartMixCues(current.track).mixOut;
  if (mixOut == null) {
    takeManualControl();
    toast("Auto Play needs Cue 8", `${moment.title} has no AUTO OUT point.`, "error");
    return;
  }
  if (!auto.transitioning && current.audio.currentTime >= mixOut) {
    const transitionIssues = validateAutoTransition(plan, auto.index);
    if (transitionIssues.length) {
      takeManualControl();
      toast("Auto Play stopped for cue review", transitionIssues[0], "error");
      return;
    }
    beginAutoTransition(moment, nextMoment, transition);
  }
  if (!auto.transitioning || auto.transitionStartedAt == null) {
    updateAutoPlayUi("PLAYING / C8 ARMED");
    return;
  }

  const transitionDuration = Math.max(0.25, Number(auto.transitionDurationSec) || transition.durationSec);
  const progress = clamp((now / 1000 - auto.transitionStartedAt) / transitionDuration, 0, 1);
  applyTransitionAutomation(current, state.decks[auto.currentDeck === "A" ? "B" : "A"], transition, progress);
  updateAutoPlayUi("TRANSITIONING", progress, transition);
  if (progress >= 0.999) finishAutoTransition();
}

async function beginAutoTransition(moment, nextMoment, transition) {
  if (state.setAuto.transitioning) return;
  const plan = state.setPlan;
  const preflightIssues = validateAutoTransition(plan, state.setAuto.index);
  if (preflightIssues.length) {
    takeManualControl();
    toast("Auto Play stopped for cue review", preflightIssues[0], "error");
    return;
  }
  const runId = state.setAuto.runId;
  const startIndex = state.setAuto.index;
  const startDeckId = state.setAuto.currentDeck;
  state.setAuto.transitioning = true;
  const current = state.decks[startDeckId];
  const nextId = startDeckId === "A" ? "B" : "A";
  const next = state.decks[nextId];
  const stillCurrent = () => isAutoRunCurrent(runId, plan)
    && state.setAuto.index === startIndex
    && state.setAuto.currentDeck === startDeckId
    && state.setAuto.transitioning;
  try {
    const pending = next.pendingMomentLoad;
    if (pending?.trackId === nextMoment.trackId) await pending.promise;
    if (!stillCurrent()) return;
    if (next.loadedMomentTrackId !== nextMoment.trackId) await loadMomentToDeck(next, nextMoment, { incoming: true });
    if (!stillCurrent()) return;
    const nextTrack = trackForMoment(nextMoment);
    const cue5 = finiteCue(nextTrack?.hotCues?.[SMART_MIX_CUES.incoming], nextTrack?.duration);
    if (cue5 == null) throw new Error(`${nextMoment.title} has no Cue 5 (AUTO IN).`);
    next.audio.currentTime = cue5;
    setAutomatedMixer(nextId, "high", -7);
    setAutomatedMixer(nextId, "mid", -8);
    setAutomatedMixer(nextId, "low", -24);
    setAutomatedMixer(nextId, "filter", 0);
    configureTransitionPair(current, next, transition);
    const started = await next.play();
    if (!stillCurrent()) {
      next.audio.pause();
      return;
    }
    if (!started) throw new Error(`${nextMoment.title} could not start playback.`);
    const remainingOutgoing = Math.max(0.25, (current.duration - current.audio.currentTime) / Math.max(0.5, current.audio.playbackRate || 1));
    state.setAuto.transitionDurationSec = Math.max(0.25, Math.min(Number(transition.durationSec) || remainingOutgoing, remainingOutgoing));
    state.setAuto.transitionStartedAt = performance.now() / 1000;
  } catch (error) {
    if (!stillCurrent()) return;
    if (error?.name === "SupersededLoadError") {
      state.setAuto.transitioning = false;
      state.setAuto.transitionStartedAt = null;
      state.setAuto.transitionDurationSec = null;
      return;
    }
    console.error(error);
    takeManualControl();
    toast("Auto Play recovery", `Next source could not start. ${error.message || error}`, "error");
  }
}

function applyTransitionAutomation(outgoing, incoming, transition, progress, outgoingDeckId = state.setAuto.currentDeck) {
  const smooth = progress * progress * (3 - 2 * progress);
  const impactMove = /hard_cut|drop_swap|double_drop|loop_roll/i.test(transition.type || "");
  const faderProgress = impactMove ? clamp((progress - 0.42) / 0.2, 0, 1) : smooth;
  setFaderPosition(outgoingDeckId === "A" ? -1 + faderProgress * 2 : 1 - faderProgress * 2);

  const bassSwapOut = -24 * clamp((progress - 0.34) / 0.34, 0, 1);
  const bassSwapIn = -24 + 24 * clamp((progress - 0.44) / 0.34, 0, 1);
  setAutomatedMixer(outgoing.id, "low", bassSwapOut);
  setAutomatedMixer(incoming.id, "low", bassSwapIn);
  setAutomatedMixer(outgoing.id, "mid", -6 * smooth);
  setAutomatedMixer(outgoing.id, "high", -4 * smooth);
  setAutomatedMixer(incoming.id, "mid", -8 + 8 * smooth);
  setAutomatedMixer(incoming.id, "high", -7 + 7 * smooth);

  if (/echo_reset|tempo_transition|backspin/i.test(transition.type || "")) {
    outgoing.fx.type = "echo";
    outgoing.fx.beat = 0.5;
    outgoing.fx.wet = 0.2 + smooth * 0.55;
    outgoing.fx.on = true;
    outgoing.applyFx();
    outgoing.updateControlStates();
    setAutomatedMixer(outgoing.id, "filter", -0.72 * smooth);
  } else {
    setAutomatedMixer(outgoing.id, "filter", -0.25 * smooth);
  }
}

function finishAutoTransition() {
  const auto = state.setAuto;
  const outgoingId = auto.currentDeck;
  const incomingId = outgoingId === "A" ? "B" : "A";
  const outgoing = state.decks[outgoingId];
  const incoming = state.decks[incomingId];
  outgoing.audio.pause();
  outgoing.fx.on = false;
  outgoing.applyFx();
  setAutomatedMixer(outgoingId, "high", 0);
  setAutomatedMixer(outgoingId, "mid", 0);
  setAutomatedMixer(outgoingId, "low", 0);
  setAutomatedMixer(outgoingId, "filter", 0);
  setAutomatedMixer(incomingId, "high", 0);
  setAutomatedMixer(incomingId, "mid", 0);
  setAutomatedMixer(incomingId, "low", 0);
  setAutomatedMixer(incomingId, "filter", 0);
  auto.index += 1;
  auto.currentDeck = incomingId;
  auto.transitioning = false;
  auto.transitionStartedAt = null;
  auto.transitionDurationSec = null;
  setMasterDeck(incomingId, false);
  const upcoming = state.setPlan?.moments?.[auto.index + 1];
  if (upcoming) loadMomentToDeck(outgoing, upcoming, { incoming: true }).catch((error) => {
    if (error?.name !== "SupersededLoadError" && state.setAuto.active) console.error(error);
  });
  renderSetlist();
  updateAutoPlayUi("PLAYING");
}

function finishAutoPlay() {
  const current = state.decks[state.setAuto.currentDeck];
  current?.audio.pause();
  state.setAuto.active = false;
  state.setAuto.transitioning = false;
  state.setAuto.transitionStartedAt = null;
  state.setAuto.transitionDurationSec = null;
  state.setAuto.runId = nextAutoRunId();
  cancelDeckMomentLoads();
  updateAutoPlayUi("COMPLETE");
  renderSetlist();
  toast("Set complete", `${formatClock(state.setPlan?.estimatedDurationSec || 0)} · ${state.setPlan?.moments?.length || 0} cue moments`);
}

function takeManualControl() {
  if (!state.setAuto.active) return;
  state.setAuto.active = false;
  state.setAuto.manual = true;
  state.setAuto.transitioning = false;
  state.setAuto.transitionStartedAt = null;
  state.setAuto.transitionDurationSec = null;
  state.setAuto.runId = nextAutoRunId();
  cancelDeckMomentLoads();
  updateAutoPlayUi("MANUAL HOLD");
  renderSetlist();
  toast("Manual control", "Audio keeps playing; automatic EQ, FX and fader moves are stopped.");
}

function updateAutoPlayUi(mode, progress = 0, transition = null) {
  const autoButton = $("#autoPlayButton");
  const strip = $("#setLiveStrip");
  const moment = state.setPlan?.moments?.[state.setAuto.index];
  const next = state.setPlan?.moments?.[state.setAuto.index + 1];
  const live = state.setAuto.active;
  if (autoButton) {
    autoButton.classList.toggle("live", live);
    autoButton.innerHTML = live ? "<i></i>TAKE MANUAL" : "<i></i>AUTO PLAY";
    autoButton.disabled = !state.setPlan?.moments?.length;
  }
  if (strip) strip.hidden = !moment && mode !== "COMPLETE";
  if ($("#setLiveState")) $("#setLiveState").textContent = mode === "TRANSITIONING"
    ? `AUTO // ${String(transition?.type || "transition").replaceAll("_", " ").toUpperCase()} · ${Math.round(progress * 100)}%`
    : `AUTO // ${mode}`;
  if ($("#setLiveNow")) $("#setLiveNow").textContent = moment ? `NOW ${moment.deck} · ${moment.title}` : "SET COMPLETE";
  if ($("#setLiveNext")) $("#setLiveNext").textContent = next ? `NEXT ${next.deck} · ${next.title}` : "NEXT — FINALE";
}

function setFaderPosition(value) {
  state.crossfader = clamp(value, -1, 1);
  const input = $("#crossfader");
  if (input) input.value = String(state.crossfader);
  updateCrossfader();
}

function setAutomatedMixer(deckId, param, value) {
  const deck = state.decks[deckId];
  if (!deck) return;
  deck.setMixerParam(param, value);
  const control = $(`[data-channel='${deckId}'] [data-param='${param}']`);
  if (control) updateKnobVisual(control, Number(value));
}

function bindSamplerControls() {
  $$('[data-sample]').forEach((button) => {
    button.addEventListener("click", () => triggerSample(button.dataset.sample, button));
  });

  window.addEventListener("keydown", (event) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = event.target.tagName?.toLowerCase();
    if (["input", "textarea", "select"].includes(tag)) return;
    const button = $(`[data-sample][data-key='${event.key}']`);
    if (button) triggerSample(button.dataset.sample, button);
  });

  $("#samplerVolumeButton")?.addEventListener("click", (event) => {
    const levels = [0.8, 1, 0.6];
    state.samplerVolume = levels[(levels.indexOf(state.samplerVolume) + 1) % levels.length];
    if (state.samplerGain && state.audioContext) state.samplerGain.gain.setTargetAtTime(state.samplerVolume, state.audioContext.currentTime, 0.01);
    event.currentTarget.textContent = `VOL ${Math.round(state.samplerVolume * 100)}`;
  });

  $("#samplerQuantizeButton")?.addEventListener("click", (event) => {
    const values = [0.25, 0.5, 1];
    state.samplerQuantize = values[(values.indexOf(state.samplerQuantize) + 1) % values.length];
    const label = formatBeatCount(state.samplerQuantize);
    event.currentTarget.textContent = `QNTZ ${label}`;
    $("#samplerQuantize").textContent = label;
  });

  $$('[data-sampler-bank]').forEach((button) => {
    button.addEventListener("click", () => {
      $$('[data-sampler-bank]').forEach((item) => item.classList.toggle("active", item === button));
      toast(`Sampler Bank ${button.dataset.samplerBank}`, "Synthesized one-shots remain armed in this prototype bank.");
    });
  });
}

async function triggerSample(type, button) {
  const ready = await ensureAudio();
  if (!ready) return;
  const context = state.audioContext;
  const start = quantizedSamplerStart();
  button?.classList.add("triggered");
  setTimeout(() => button?.classList.remove("triggered"), Math.max(90, (start - context.currentTime) * 1000 + 120));

  switch (type) {
    case "kick": synthKick(start); break;
    case "clap": synthClap(start); break;
    case "hat": synthHat(start); break;
    case "snare": synthSnare(start); break;
    case "impact": synthImpact(start); break;
    case "riser": synthRiser(start); break;
    case "airhorn": synthAirhorn(start); break;
    case "vocal": synthVocal(start); break;
    default: break;
  }
}

function quantizedSamplerStart() {
  const context = state.audioContext;
  const master = state.decks[state.masterDeck];
  if (!master?.track || master.audio.paused || !master.effectiveBpm) return context.currentTime + 0.005;
  const division = (60 / master.effectiveBpm) * state.samplerQuantize;
  const phaseSeconds = mod((master.audio.currentTime - master.gridOffset) / master.audio.playbackRate, division);
  return context.currentTime + Math.max(0.005, division - phaseSeconds);
}

function noiseSource(duration = 1) {
  const context = state.audioContext;
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * duration), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  const source = context.createBufferSource();
  source.buffer = buffer;
  return source;
}

function synthKick(time) {
  const context = state.audioContext;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(165, time);
  oscillator.frequency.exponentialRampToValueAtTime(44, time + 0.19);
  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.exponentialRampToValueAtTime(0.96, time + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.46);
  oscillator.connect(gain).connect(state.samplerGain);
  oscillator.start(time);
  oscillator.stop(time + 0.5);
}

function synthClap(time) {
  const context = state.audioContext;
  for (const offset of [0, 0.023, 0.047]) {
    const source = noiseSource(0.18);
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    filter.type = "bandpass";
    filter.frequency.value = 1350 + offset * 6000;
    filter.Q.value = 0.7;
    gain.gain.setValueAtTime(0.42, time + offset);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + offset + 0.15);
    source.connect(filter).connect(gain).connect(state.samplerGain);
    source.start(time + offset);
  }
}

function synthHat(time) {
  const context = state.audioContext;
  const source = noiseSource(0.14);
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  filter.type = "highpass";
  filter.frequency.value = 6500;
  gain.gain.setValueAtTime(0.26, time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);
  source.connect(filter).connect(gain).connect(state.samplerGain);
  source.start(time);
}

function synthSnare(time) {
  const context = state.audioContext;
  const noise = noiseSource(0.3);
  const highPass = context.createBiquadFilter();
  const noiseGain = context.createGain();
  highPass.type = "highpass";
  highPass.frequency.value = 900;
  noiseGain.gain.setValueAtTime(0.52, time);
  noiseGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.22);
  noise.connect(highPass).connect(noiseGain).connect(state.samplerGain);
  noise.start(time);

  const tone = context.createOscillator();
  const toneGain = context.createGain();
  tone.type = "triangle";
  tone.frequency.setValueAtTime(185, time);
  toneGain.gain.setValueAtTime(0.3, time);
  toneGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.14);
  tone.connect(toneGain).connect(state.samplerGain);
  tone.start(time);
  tone.stop(time + 0.16);
}

function synthImpact(time) {
  const context = state.audioContext;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(82, time);
  oscillator.frequency.exponentialRampToValueAtTime(31, time + 1.15);
  gain.gain.setValueAtTime(0.85, time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 1.25);
  oscillator.connect(gain).connect(state.samplerGain);
  oscillator.start(time);
  oscillator.stop(time + 1.3);

  const noise = noiseSource(1.3);
  const lowPass = context.createBiquadFilter();
  const noiseGain = context.createGain();
  lowPass.type = "lowpass";
  lowPass.frequency.setValueAtTime(4200, time);
  lowPass.frequency.exponentialRampToValueAtTime(120, time + 1.15);
  noiseGain.gain.setValueAtTime(0.42, time);
  noiseGain.gain.exponentialRampToValueAtTime(0.0001, time + 1.2);
  noise.connect(lowPass).connect(noiseGain).connect(state.samplerGain);
  noise.start(time);
}

function synthRiser(time) {
  const context = state.audioContext;
  const master = state.decks[state.masterDeck];
  const duration = master?.effectiveBpm ? (60 / master.effectiveBpm) * 4 : 2;
  const oscillator = context.createOscillator();
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  oscillator.type = "sawtooth";
  oscillator.frequency.setValueAtTime(95, time);
  oscillator.frequency.exponentialRampToValueAtTime(1400, time + duration);
  filter.type = "bandpass";
  filter.frequency.setValueAtTime(280, time);
  filter.frequency.exponentialRampToValueAtTime(6900, time + duration);
  filter.Q.value = 1.3;
  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.exponentialRampToValueAtTime(0.36, time + duration * 0.82);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  oscillator.connect(filter).connect(gain).connect(state.samplerGain);
  oscillator.start(time);
  oscillator.stop(time + duration + 0.02);
}

function synthAirhorn(time) {
  const context = state.audioContext;
  const bus = context.createGain();
  const filter = context.createBiquadFilter();
  bus.gain.setValueAtTime(0.0001, time);
  bus.gain.exponentialRampToValueAtTime(0.22, time + 0.018);
  bus.gain.setValueAtTime(0.22, time + 0.52);
  bus.gain.exponentialRampToValueAtTime(0.0001, time + 0.78);
  filter.type = "lowpass";
  filter.frequency.value = 2800;
  filter.Q.value = 2.2;
  bus.connect(filter).connect(state.samplerGain);
  [220, 277.18, 329.63].forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    oscillator.type = index === 0 ? "square" : "sawtooth";
    oscillator.frequency.setValueAtTime(frequency, time);
    oscillator.detune.setValueAtTime((index - 1) * 7, time);
    oscillator.connect(bus);
    oscillator.start(time);
    oscillator.stop(time + 0.8);
  });
}

function synthVocal(time) {
  const context = state.audioContext;
  const carrier = context.createOscillator();
  const modulator = context.createOscillator();
  const modDepth = context.createGain();
  const formant = context.createBiquadFilter();
  const gain = context.createGain();
  carrier.type = "sawtooth";
  carrier.frequency.setValueAtTime(165, time);
  carrier.frequency.exponentialRampToValueAtTime(118, time + 0.38);
  modulator.frequency.value = 6.5;
  modDepth.gain.value = 14;
  modulator.connect(modDepth).connect(carrier.frequency);
  formant.type = "bandpass";
  formant.frequency.setValueAtTime(760, time);
  formant.frequency.exponentialRampToValueAtTime(1250, time + 0.3);
  formant.Q.value = 3.6;
  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.exponentialRampToValueAtTime(0.38, time + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.42);
  carrier.connect(formant).connect(gain).connect(state.samplerGain);
  carrier.start(time);
  modulator.start(time);
  carrier.stop(time + 0.44);
  modulator.stop(time + 0.44);
}

function savePersistentState() {
  try {
    const tracks = Object.fromEntries(state.tracks.map((track) => [track.id, {
      bpm: track.bpm,
      gridOffset: track.gridOffset,
      key: track.key,
      camelot: track.camelot,
      keyRoot: track.keyRoot,
      keyMode: track.keyMode,
      rating: track.rating,
      tag: track.tag,
      hotCues: track.hotCues,
      hotCueOverrides: track.hotCueOverrides,
      memoryCues: track.memoryCues,
      mainCue: track.mainCue,
    }]));
    localStorage.setItem("pulsegrid-meta-v2", JSON.stringify({ tracks, crates: state.crates }));
  } catch (error) {
    console.warn("Could not persist PULSEGRID metadata", error);
  }
}

function loadPersistentState() {
  try {
    const saved = JSON.parse(localStorage.getItem("pulsegrid-meta-v2") || "null");
    if (!saved) return;
    state.persistedTrackMeta = saved.tracks && typeof saved.tracks === "object" ? saved.tracks : {};
    if (saved.crates && typeof saved.crates === "object") state.crates = saved.crates;
  } catch (error) {
    console.warn("Could not restore PULSEGRID metadata", error);
  }
}

function applySavedTrackMeta(track) {
  const saved = state.persistedTrackMeta?.[track.id];
  if (!saved) return;
  Object.assign(track, saved);
  track.hotCues = Array.isArray(saved.hotCues) ? saved.hotCues.slice(0, 8) : Array(8).fill(null);
  while (track.hotCues.length < 8) track.hotCues.push(null);
  track.hotCueOverrides = Array.isArray(saved.hotCueOverrides)
    ? saved.hotCueOverrides.slice(0, 8).map(Boolean)
    : Array(8).fill(false);
  while (track.hotCueOverrides.length < 8) track.hotCueOverrides.push(false);
  const discardedSetCueValues = [];
  for (const index of [SMART_MIX_CUES.incoming, SMART_MIX_CUES.outgoing]) {
    if (!track.hotCueOverrides[index]) {
      const discarded = finiteCue(track.hotCues[index]);
      if (discarded != null) discardedSetCueValues.push(discarded);
      track.hotCues[index] = null;
    }
  }
  track.memoryCues = Array.isArray(saved.memoryCues)
    ? saved.memoryCues.filter((value) => !discardedSetCueValues.some((cue) => Math.abs(Number(value) - cue) < 0.02))
    : [];
}

function drawOverview(deck) {
  const prepared = prepareCanvas(deck.canvasOverview);
  if (!prepared) return;
  const { context, width, height, dpr } = prepared;
  const track = deck.track;
  const peaks = track.peaks || [];
  const center = height / 2;
  context.clearRect(0, 0, width, height);

  context.save();
  context.scale(dpr, dpr);
  const cssWidth = width / dpr;
  const cssHeight = height / dpr;
  const cssCenter = cssHeight / 2;

  context.strokeStyle = "rgba(185,205,215,0.09)";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(0, cssCenter + 0.5);
  context.lineTo(cssWidth, cssCenter + 0.5);
  context.stroke();

  if (deck.loop.active && deck.duration) {
    const x1 = (deck.loop.start / deck.duration) * cssWidth;
    const x2 = (deck.loop.end / deck.duration) * cssWidth;
    context.fillStyle = hexToRgba(deck.color, 0.12);
    context.fillRect(x1, 0, Math.max(1, x2 - x1), cssHeight);
  }

  drawPeakSeries(context, peaks, cssWidth, cssHeight, deck.color, 0.32, 0, peaks.length);
  const progress = deck.duration ? clamp(deck.audio.currentTime / deck.duration, 0, 1) : 0;
  context.save();
  context.beginPath();
  context.rect(0, 0, cssWidth * progress, cssHeight);
  context.clip();
  drawPeakSeries(context, peaks, cssWidth, cssHeight, deck.color, 0.92, 0, peaks.length);
  context.restore();

  deck.hotCues.forEach((cue, index) => {
    if (cue == null || !deck.duration) return;
    const x = (cue / deck.duration) * cssWidth;
    context.strokeStyle = HOT_CUE_COLORS[index];
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, cssHeight);
    context.stroke();
    context.fillStyle = HOT_CUE_COLORS[index];
    context.fillRect(x, 0, 6, 2);
  });

  deck.memoryCues.forEach((cue) => {
    if (!deck.duration) return;
    const x = (cue / deck.duration) * cssWidth;
    context.fillStyle = "#b8f23a";
    context.beginPath();
    context.moveTo(x, cssHeight - 6);
    context.lineTo(x + 3, cssHeight - 3);
    context.lineTo(x, cssHeight);
    context.lineTo(x - 3, cssHeight - 3);
    context.closePath();
    context.fill();
  });

  const playheadX = progress * cssWidth;
  context.fillStyle = "rgba(255,255,255,0.9)";
  context.fillRect(playheadX, 0, 1, cssHeight);
  context.restore();
}

function drawZoom(deck) {
  const prepared = prepareCanvas(deck.canvasZoom);
  if (!prepared) return;
  const { context, width, height, dpr } = prepared;
  const track = deck.track;
  const peaks = track.peaks || [];
  context.clearRect(0, 0, width, height);
  context.save();
  context.scale(dpr, dpr);
  const cssWidth = width / dpr;
  const cssHeight = height / dpr;
  const current = deck.audio.currentTime || 0;
  const windowSeconds = deck.beatDuration * 32;
  const startTime = current - windowSeconds / 2;
  const endTime = current + windowSeconds / 2;

  if (deck.bpm) {
    const firstBeat = Math.floor((startTime - deck.gridOffset) / deck.beatDuration) - 1;
    const lastBeat = Math.ceil((endTime - deck.gridOffset) / deck.beatDuration) + 1;
    for (let beatIndex = firstBeat; beatIndex <= lastBeat; beatIndex += 1) {
      const beatTime = deck.gridOffset + beatIndex * deck.beatDuration;
      const x = ((beatTime - startTime) / windowSeconds) * cssWidth;
      const inBar = mod(beatIndex, 4);
      const inPhrase = mod(beatIndex, 16);
      context.strokeStyle = inPhrase === 0
        ? "rgba(184,242,58,0.36)"
        : inBar === 0
          ? "rgba(220,232,238,0.22)"
          : "rgba(220,232,238,0.085)";
      context.lineWidth = inPhrase === 0 ? 1.2 : 1;
      context.beginPath();
      context.moveTo(Math.round(x) + 0.5, 0);
      context.lineTo(Math.round(x) + 0.5, cssHeight);
      context.stroke();

      if (inBar === 0 && x > 4 && x < cssWidth - 20) {
        context.fillStyle = inPhrase === 0 ? "rgba(184,242,58,0.68)" : "rgba(205,218,224,0.34)";
        context.font = "5px SFMono-Regular, monospace";
        context.fillText(String(Math.floor(beatIndex / 4) + 1), x + 3, 8);
      }
    }
  }

  if (deck.loop.active) {
    const x1 = ((deck.loop.start - startTime) / windowSeconds) * cssWidth;
    const x2 = ((deck.loop.end - startTime) / windowSeconds) * cssWidth;
    context.fillStyle = hexToRgba(deck.color, 0.11);
    context.fillRect(x1, 0, x2 - x1, cssHeight);
    context.strokeStyle = hexToRgba(deck.color, 0.7);
    context.strokeRect(x1, 0.5, x2 - x1, cssHeight - 1);
  }

  const visiblePeaks = new Float32Array(Math.max(2, Math.round(cssWidth)));
  for (let x = 0; x < visiblePeaks.length; x += 1) {
    const time = startTime + (x / Math.max(1, visiblePeaks.length - 1)) * windowSeconds;
    if (time < 0 || time > deck.duration || !peaks.length || !deck.duration) {
      visiblePeaks[x] = 0;
    } else {
      const peakIndex = clamp(Math.floor((time / deck.duration) * peaks.length), 0, peaks.length - 1);
      const local = peaks[peakIndex] || 0;
      const harmonic = 0.76 + 0.24 * Math.sin((time / deck.beatDuration) * Math.PI * 2);
      visiblePeaks[x] = local * harmonic;
    }
  }
  drawPeakSeries(context, visiblePeaks, cssWidth, cssHeight, deck.color, 0.86, 0, visiblePeaks.length, true);

  deck.hotCues.forEach((cue, index) => {
    if (cue == null || cue < startTime || cue > endTime) return;
    const x = ((cue - startTime) / windowSeconds) * cssWidth;
    drawCueFlag(context, x, cssHeight, index + 1, HOT_CUE_COLORS[index]);
  });

  deck.memoryCues.forEach((cue) => {
    if (cue < startTime || cue > endTime) return;
    const x = ((cue - startTime) / windowSeconds) * cssWidth;
    context.strokeStyle = "rgba(184,242,58,0.62)";
    context.setLineDash([2, 3]);
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, cssHeight);
    context.stroke();
    context.setLineDash([]);
  });

  context.restore();
}

function drawCueFlag(context, x, height, label, color) {
  context.strokeStyle = color;
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(x, 0);
  context.lineTo(x, height);
  context.stroke();
  context.fillStyle = color;
  context.beginPath();
  context.moveTo(x, 0);
  context.lineTo(x + 14, 0);
  context.lineTo(x + 11, 10);
  context.lineTo(x, 10);
  context.closePath();
  context.fill();
  context.fillStyle = "#050708";
  context.font = "bold 6px SFMono-Regular, monospace";
  context.fillText(String(label), x + 3, 7);
}

function drawPeakSeries(context, peaks, width, height, color, alpha = 1, start = 0, end = peaks.length, detailed = false) {
  if (!peaks?.length || !width || !height) return;
  const center = height / 2;
  const count = Math.max(1, end - start);
  const gradient = context.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, hexToRgba(color, alpha * 0.78));
  gradient.addColorStop(0.48, hexToRgba(color, alpha));
  gradient.addColorStop(0.52, hexToRgba(color, alpha));
  gradient.addColorStop(1, hexToRgba(color, alpha * 0.72));
  context.fillStyle = gradient;
  context.beginPath();
  context.moveTo(0, center);

  const points = Math.min(Math.max(2, Math.round(width)), count);
  for (let x = 0; x < points; x += 1) {
    const index = start + Math.floor((x / Math.max(1, points - 1)) * (count - 1));
    const peak = clamp(peaks[index] || 0, 0, 1);
    const shaped = detailed ? Math.min(1, peak * 1.28) : peak;
    context.lineTo((x / Math.max(1, points - 1)) * width, center - shaped * center * 0.91);
  }
  for (let x = points - 1; x >= 0; x -= 1) {
    const index = start + Math.floor((x / Math.max(1, points - 1)) * (count - 1));
    const peak = clamp(peaks[index] || 0, 0, 1);
    const shaped = detailed ? Math.min(1, peak * 1.18) : peak;
    context.lineTo((x / Math.max(1, points - 1)) * width, center + shaped * center * 0.82);
  }
  context.closePath();
  context.fill();

  if (detailed) {
    context.strokeStyle = hexToRgba("#ffffff", 0.11);
    context.lineWidth = 0.5;
    context.stroke();
  }
}

function drawEmptyWave(canvas, color, alpha) {
  const prepared = prepareCanvas(canvas);
  if (!prepared) return;
  const { context, width, height, dpr } = prepared;
  context.clearRect(0, 0, width, height);
  context.save();
  context.scale(dpr, dpr);
  const cssWidth = width / dpr;
  const cssHeight = height / dpr;
  const center = cssHeight / 2;
  context.strokeStyle = hexToRgba(color, alpha);
  context.lineWidth = 1;
  context.beginPath();
  for (let x = 0; x <= cssWidth; x += 4) {
    const heightValue = (Math.sin(x * 0.073) * 0.5 + Math.sin(x * 0.021) * 0.5) * 3;
    context.moveTo(x, center - Math.abs(heightValue));
    context.lineTo(x, center + Math.abs(heightValue));
  }
  context.stroke();
  context.restore();
}

function prepareCanvas(canvas) {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(rect.width * dpr);
  const height = Math.round(rect.height * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return { context: canvas.getContext("2d"), width, height, dpr };
}

function animationLoop(now) {
  const frameStart = performance.now();
  Object.values(state.decks).forEach((deck) => deck.tick(now));
  updateTransitionPreview();
  updateSetAuto(now);
  updateMasterMeter();
  updateTopbar(now, frameStart);
  state.raf = requestAnimationFrame(animationLoop);
}

function updateMasterMeter() {
  const meter = $("#masterMeter");
  if (!meter) return;
  let level = 0.02;
  if (state.masterAnalyser) {
    state.masterAnalyser.getByteFrequencyData(state.masterMeterData);
    let sum = 0;
    for (const value of state.masterMeterData) sum += value * value;
    level = Math.sqrt(sum / Math.max(1, state.masterMeterData.length)) / 255;
  }
  const bars = $$('i b', meter);
  bars[0]?.style.setProperty("--meter-width", `${clamp(level * 135, 2, 100)}%`);
  bars[1]?.style.setProperty("--meter-width", `${clamp(level * 129 + Math.sin(performance.now() / 83) * 2, 2, 100)}%`);
}

function updateTopbar(now, frameStart) {
  const elapsed = Math.floor((now - state.startedAt) / 1000);
  const hours = String(Math.floor(elapsed / 3600)).padStart(2, "0");
  const minutes = String(Math.floor((elapsed % 3600) / 60)).padStart(2, "0");
  const seconds = String(elapsed % 60).padStart(2, "0");
  const clock = $("#masterClock");
  if (clock) clock.textContent = `${hours}:${minutes}:${seconds}`;

  if (!state.lastCpuUpdate || now - state.lastCpuUpdate > 420) {
    const renderCost = performance.now() - frameStart;
    state.cpuEstimate = state.cpuEstimate == null ? 8 : state.cpuEstimate * 0.82 + clamp(renderCost / 16.7 * 100, 4, 94) * 0.18;
    state.lastCpuUpdate = now;
    const value = Math.round(state.cpuEstimate);
    $("#cpuBar")?.style.setProperty("width", `${value}%`);
    if ($("#cpuValue")) $("#cpuValue").textContent = `${String(value).padStart(2, "0")}%`;
  }
}

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < String(value).length; i += 1) {
    hash ^= String(value).charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function resolveTrackUrl(url) {
  if (!url) return "";
  if (/^(blob:|data:|https?:|file:)/.test(url)) return url;
  try {
    return new URL(url, import.meta.url).href;
  } catch {
    return url;
  }
}

function formatTime(seconds) {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  const wholeSeconds = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}.${tenths}`;
}

function formatCueTime(seconds) {
  return Number.isFinite(seconds) ? formatTime(seconds) : "—";
}

function formatClock(seconds) {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  const wholeSeconds = Math.floor(safe % 60);
  return `${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}`;
}

function formatBeatCount(value) {
  const map = { 0.25: "1/4", 0.5: "1/2", 1: "1", 2: "2", 4: "4", 8: "8", 16: "16" };
  return map[value] || String(value);
}

function signed(value, digits = 1) {
  const number = Number(value) || 0;
  const fixed = number.toFixed(digits);
  return number > 0 ? `+${fixed}` : fixed;
}

function mod(value, divisor) {
  return ((value % divisor) + divisor) % divisor;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number(value)));
}

function hexToRgba(hex, alpha = 1) {
  const normalized = hex.replace("#", "");
  const full = normalized.length === 3 ? normalized.split("").map((char) => char + char).join("") : normalized;
  const numeric = Number.parseInt(full, 16);
  const red = (numeric >> 16) & 255;
  const green = (numeric >> 8) & 255;
  const blue = numeric & 255;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function toast(title, message = "", tone = "") {
  const root = $("#toastStack");
  if (!root) return;
  const node = document.createElement("div");
  node.className = `toast ${tone}`.trim();
  const strong = document.createElement("strong");
  strong.textContent = title;
  const body = document.createElement("span");
  body.textContent = message;
  node.append(strong, body);
  root.append(node);
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transform = "translateX(10px)";
    setTimeout(() => node.remove(), 220);
  }, 3300);
}

window.addEventListener("beforeunload", () => {
  for (const track of state.tracks) {
    if (track.file && track.url?.startsWith("blob:")) URL.revokeObjectURL(track.url);
  }
  if (state.raf) cancelAnimationFrame(state.raf);
});

window.PULSEGRID = state;
initializeApp();
