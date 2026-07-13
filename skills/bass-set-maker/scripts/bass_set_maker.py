#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any


DEFAULT_SR = 44100
DEFAULT_DURATION_TOLERANCE_MINUTES = 5.0
MIN_RELIABLE_CUE_CONFIDENCE = 0.62
MIN_HIGH_RISK_CUE_CONFIDENCE = 0.72
AUDIO_EXTS = {".wav", ".aif", ".aiff", ".flac", ".mp3", ".m4a", ".aac", ".ogg", ".opus"}
HIGH_RISK_TRANSITION_TYPES = {
    "double_drop",
    "drop_swap",
    "loop_roll_drop",
    "hard_cut_on_one",
    "backspin_brake",
}
LOW_END_MANAGED_TRANSITION_TYPES = {
    "bass_swap",
    "outro_intro_blend",
    "build_to_drop",
    "build_to_build_drop",
    "vocal_outro_instrumental_intro",
    "intro_over_drop_tail",
}
RESET_TRANSITION_TYPES = {
    "echo_reset",
    "tempo_transition",
    "backspin_brake",
    "hard_cut_on_one",
    "fallback_crossfade",
}

PITCHES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

CAMEL0T_MINOR = {
    "Ab": "1A", "G#": "1A", "Eb": "2A", "D#": "2A", "Bb": "3A", "A#": "3A",
    "F": "4A", "C": "5A", "G": "6A", "D": "7A", "A": "8A", "E": "9A",
    "B": "10A", "F#": "11A", "Gb": "11A", "C#": "12A", "Db": "12A",
}
CAMEL0T_MAJOR = {
    "B": "1B", "F#": "2B", "Gb": "2B", "Db": "3B", "C#": "3B", "Ab": "4B",
    "G#": "4B", "Eb": "5B", "D#": "5B", "Bb": "6B", "A#": "6B", "F": "7B",
    "C": "8B", "G": "9B", "D": "10B", "A": "11B", "E": "12B",
}

MELODIC_REFS = {"illenium", "dabin", "slander", "said the sky", "seven lions", "mitis", "nurko"}
HEAVY_REFS = {"excision", "wooli", "subtronics", "svdden death", "marauda", "space laces", "kai wachi"}


def eprint(msg: str) -> None:
    print(msg, file=sys.stderr)


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def relpath(path: Path, root: Path) -> str:
    try:
        return str(path.resolve().relative_to(root.resolve()))
    except ValueError:
        return str(path)


def slugify(value: str, max_len: int = 120) -> str:
    value = re.sub(r"\s+", " ", value).strip()
    value = re.sub(r"[^\w\s.\-()[\]]+", "", value, flags=re.UNICODE)
    value = value.replace("/", "-").replace(":", "-")
    value = re.sub(r"\s+", " ", value).strip(" .-_")
    return (value or "track")[:max_len]


def is_url(value: str) -> bool:
    return value.startswith(("http://", "https://", "scsearch:", "soundcloud:"))


def ensure_project(root: Path) -> None:
    for child in ["audio/raw", "analysis", "setplan", "render", "cache"]:
        (root / child).mkdir(parents=True, exist_ok=True)


def run(args: list[str], *, cwd: Path | None = None) -> None:
    eprint("+ " + " ".join(str(a) for a in args))
    subprocess.run(args, cwd=str(cwd) if cwd else None, check=True)


def require_bin(name: str) -> str | None:
    return shutil.which(name)


def import_or_die(module: str, package: str | None = None) -> Any:
    try:
        return __import__(module)
    except ImportError as exc:
        pkg = package or module
        raise SystemExit(f"Missing Python dependency '{pkg}'. Run: uv sync") from exc


def read_sources(args: argparse.Namespace) -> list[str]:
    sources = list(args.sources or [])
    if args.sources_file:
        for line in Path(args.sources_file).read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#"):
                sources.append(line)
    return sources


def convert_local_audio(src: Path, dest: Path) -> None:
    ffmpeg = require_bin("ffmpeg")
    if not ffmpeg:
        raise SystemExit("ffmpeg is required for local audio conversion.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    run([ffmpeg, "-y", "-i", str(src), "-ac", "2", "-ar", str(DEFAULT_SR), str(dest)])


def ingest(args: argparse.Namespace) -> None:
    root = Path(args.project).resolve()
    ensure_project(root)
    raw = root / "audio" / "raw"
    sources = read_sources(args)
    if not sources:
        raise SystemExit("Provide local audio paths, SoundCloud URLs, or --sources-file.")

    for source in sources:
        if is_url(source):
            if not require_bin("yt-dlp"):
                raise SystemExit("yt-dlp is required for URL ingestion.")
            archive = root / "audio" / "archive.txt"
            outtmpl = str(raw / "%(uploader)s - %(title).180B [%(id)s].%(ext)s")
            cmd = [
                "yt-dlp",
                "-x",
                "--audio-format",
                "wav",
                "--audio-quality",
                "0",
                "--download-archive",
                str(archive),
                "--write-info-json",
                "--embed-metadata",
                "-o",
                outtmpl,
                source,
            ]
            if args.cookies_from_browser:
                cmd.extend(["--cookies-from-browser", args.cookies_from_browser])
            run(cmd, cwd=root)
            continue

        src = Path(source).expanduser()
        if not src.exists():
            eprint(f"Skipping missing source: {source}")
            continue
        if src.is_dir():
            files = [p for p in sorted(src.rglob("*")) if p.suffix.lower() in AUDIO_EXTS]
        else:
            files = [src]
        for file_path in files:
            dest = raw / f"{slugify(file_path.stem)}.wav"
            convert_local_audio(file_path, dest)
            meta = {
                "source_type": "local",
                "source": str(file_path),
                "title": file_path.stem,
                "converted_path": relpath(dest, root),
            }
            write_json(dest.with_suffix(".info.json"), meta)


def canonical_bpm(raw_bpm: float, genre: str) -> tuple[float, bool]:
    targets = {
        "dubstep": 140,
        "melodic-dubstep": 140,
        "melodic-heavy-bass": 140,
        "future-bass": 150,
        "trap": 150,
        "dnb": 174,
    }
    target = targets.get(genre, 140)
    candidates = [raw_bpm, raw_bpm * 2.0, raw_bpm / 2.0]
    candidates = [c for c in candidates if 55 <= c <= 220]
    if not candidates:
        return float(raw_bpm or target), False
    chosen = min(candidates, key=lambda c: abs(c - target))
    half_time = raw_bpm < 100 <= chosen
    return float(round(chosen, 3)), half_time


def estimate_key(y: Any, sr: int) -> tuple[str, str, float]:
    import numpy as np
    import librosa

    chroma = librosa.feature.chroma_cqt(y=y, sr=sr)
    profile = np.maximum(chroma.mean(axis=1), 1e-9)
    profile = profile / np.linalg.norm(profile)
    major = np.array(MAJOR_PROFILE, dtype=float)
    minor = np.array(MINOR_PROFILE, dtype=float)
    major = major / np.linalg.norm(major)
    minor = minor / np.linalg.norm(minor)

    scores: list[tuple[float, str, str]] = []
    for idx, pitch in enumerate(PITCHES):
        scores.append((float(np.dot(profile, np.roll(major, idx))), pitch, "major"))
        scores.append((float(np.dot(profile, np.roll(minor, idx))), pitch, "minor"))
    scores.sort(reverse=True, key=lambda item: item[0])
    best = scores[0]
    second = scores[1][0] if len(scores) > 1 else best[0]
    confidence = max(0.0, min(1.0, (best[0] - second) * 8.0 + 0.35))
    pitch, mode = best[1], best[2]
    camelot = (CAMEL0T_MAJOR if mode == "major" else CAMEL0T_MINOR).get(pitch, "")
    return f"{pitch} {mode}", camelot, round(float(confidence), 3)


def nearest_values(values: list[float], start: float, end: float) -> list[float]:
    return [v for v in values if start <= v <= end]


def style_hint_from_title(title: str) -> str:
    low = title.lower()
    if any(name in low for name in HEAVY_REFS):
        return "heavy"
    if any(name in low for name in MELODIC_REFS):
        return "melodic"
    heavy_words = ["vip", "riddim", "tearout", "dubstep", "wooli", "excision"]
    melodic_words = ["melodic", "slander", "dabin", "illenium", "sad", "love"]
    if any(word in low for word in heavy_words):
        return "heavy"
    if any(word in low for word in melodic_words):
        return "melodic"
    return "neutral"


def nearest_at_or_before(values: list[float], target: float, fallback: float = 0.0) -> float:
    candidates = [float(v) for v in values if float(v) <= target]
    return max(candidates) if candidates else fallback


def nearest_to(values: list[float], target: float, fallback: float) -> float:
    if not values:
        return fallback
    return min((float(v) for v in values), key=lambda value: abs(value - target))


def window_mean(times: Any, values: Any, start: float, end: float) -> float:
    import numpy as np

    mask = (times >= start) & (times < end)
    if not np.any(mask):
        return 0.0
    return float(np.mean(values[mask]))


def derive_cue_points(
    *,
    duration: float,
    bpm: float,
    beats: list[float],
    downbeats: list[float],
    rms_times: Any,
    rms_norm: Any,
    low_norm: Any,
    onset_times: Any,
    onset_norm: Any,
) -> dict[str, Any]:
    import numpy as np

    beat_sec = 60.0 / max(60.0, float(bpm))
    candidate_grid = sorted({
        round(float(v), 3)
        for v in list(beats) + list(downbeats)
        if 8.0 <= float(v) <= duration - max(8.0, beat_sec * 8.0)
    })
    scored: list[dict[str, float]] = []
    for cue in candidate_grid:
        before_start = max(0.0, cue - max(4.0, beat_sec * 16.0))
        after_end = min(duration, cue + max(4.0, beat_sec * 16.0))
        before_rms = window_mean(rms_times, rms_norm, before_start, cue)
        after_rms = window_mean(rms_times, rms_norm, cue, after_end)
        before_low = window_mean(rms_times, low_norm, before_start, cue)
        after_low = window_mean(rms_times, low_norm, cue, after_end)
        local_onset = window_mean(onset_times, onset_norm, max(0.0, cue - beat_sec), cue + beat_sec)
        score = (
            0.90 * max(0.0, after_rms - before_rms)
            + 1.25 * max(0.0, after_low - before_low)
            + 0.35 * after_rms
            + 0.60 * after_low
            + 0.25 * local_onset
        )
        if cue < min(20.0, duration * 0.10):
            score *= 0.68
        scored.append({
            "sec": round(float(cue), 3),
            "score": round(float(score), 4),
            "rms_after": round(float(after_rms), 4),
            "low_after": round(float(after_low), 4),
            "rms_jump": round(float(after_rms - before_rms), 4),
            "low_jump": round(float(after_low - before_low), 4),
        })
    scored.sort(key=lambda item: item["score"], reverse=True)
    if scored:
        top_score = float(scored[0]["score"])
        credible = [
            item for item in scored
            if float(item["score"]) >= top_score * 0.96
            and float(item["sec"]) >= min(24.0, duration * 0.12)
            and float(item["sec"]) <= duration - 8.0
        ]
        selected = min(credible, key=lambda item: item["sec"]) if credible else scored[0]
        early_credible = [
            item for item in scored
            if float(item["score"]) >= top_score * 0.72
            and float(item["sec"]) >= min(24.0, duration * 0.12)
            and float(item["sec"]) <= duration - 8.0
        ]
        first_impact = min(early_credible, key=lambda item: item["sec"]) if early_credible else selected
        drop_impact = float(selected["sec"])
        confidence = max(0.2, min(0.95, float(selected["score"]) / (top_score + 1e-9)))
    else:
        drop_impact = min(duration * 0.35, 32 * beat_sec * 4)
        first_impact = {"sec": drop_impact}
        confidence = 0.25
    drop_impact = nearest_to(beats or downbeats, drop_impact, drop_impact)
    drop_impact = max(0.0, min(drop_impact, duration - 4.0))

    def cue_before_impact(impact: float, num_beats: int) -> float:
        target = max(0.0, impact - num_beats * beat_sec)
        return round(nearest_at_or_before(downbeats or beats, target, target), 3)

    def cue_before_beats(num_beats: int) -> float:
        return cue_before_impact(drop_impact, num_beats)

    top_score = float(scored[0]["score"]) if scored else 0.0
    event_pool: list[dict[str, float]] = []
    if scored:
        event_pool.append(selected)
        event_pool.extend(scored)
    min_event_separation = max(beat_sec * 64.0, duration * 0.10)
    distinct_events: list[dict[str, float]] = []
    for item in event_pool:
        sec = float(item["sec"])
        score = float(item.get("score", 0.0))
        if sec < min(24.0, duration * 0.12) or sec > duration - 8.0:
            continue
        if top_score and score < top_score * 0.50:
            continue
        if any(abs(sec - float(existing["sec"])) < min_event_separation for existing in distinct_events):
            continue
        distinct_events.append(item)
        if len(distinct_events) >= 2:
            break
    if not distinct_events:
        distinct_events = [{"sec": drop_impact, "score": top_score}]

    drop_events = []
    for item in sorted(distinct_events, key=lambda event: float(event["sec"])):
        impact = nearest_to(beats or downbeats, float(item["sec"]), float(item["sec"]))
        impact = max(0.0, min(impact, duration - 4.0))
        drop_events.append({
            "impact_sec": round(float(impact), 3),
            "pre_32_sec": cue_before_impact(impact, 32),
            "pre_16_sec": cue_before_impact(impact, 16),
            "tail_sec": round(float(min(duration, impact + 32 * beat_sec)), 3),
            "score": round(float(item.get("score", 0.0)), 4),
        })

    drop_tail_target = min(duration, drop_impact + 32 * beat_sec)
    outro_start = max(drop_tail_target, duration - 32 * beat_sec)
    return {
        "drop_impact_sec": round(float(drop_impact), 3),
        "first_credible_impact_sec": round(float(first_impact["sec"]), 3),
        "pre_drop_64_sec": cue_before_beats(64),
        "pre_drop_32_sec": cue_before_beats(32),
        "pre_drop_16_sec": cue_before_beats(16),
        "pre_drop_8_sec": cue_before_beats(8),
        "drop_tail_sec": round(float(min(duration, drop_impact + 32 * beat_sec)), 3),
        "outro_start_sec": round(float(outro_start), 3),
        "confidence": round(float(confidence), 3),
        "drop_events": drop_events,
        "drop_candidates": scored[:8],
        "method": "rms_low_onset_jump_v3_two_drop",
    }


def analyze_track(path: Path, root: Path, genre: str) -> dict[str, Any]:
    import numpy as np
    import librosa

    y, sr = librosa.load(path, sr=DEFAULT_SR, mono=True)
    duration = float(librosa.get_duration(y=y, sr=sr))
    if duration <= 0:
        raise ValueError(f"Empty audio: {path}")

    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr, onset_envelope=onset_env, trim=False)
    raw_bpm = float(np.asarray(tempo).mean()) if np.asarray(tempo).size else 0.0
    bpm, half_time = canonical_bpm(raw_bpm or 140.0, genre)
    beats = librosa.frames_to_time(beat_frames, sr=sr).astype(float).tolist()
    if len(beats) < 8:
        spb = 60.0 / bpm
        beats = [i * spb for i in range(int(duration / spb))]
    downbeats = beats[::4] if len(beats) >= 4 else beats

    rms = librosa.feature.rms(y=y)[0]
    rms_times = librosa.frames_to_time(range(len(rms)), sr=sr)
    rms_norm = rms / (float(np.percentile(rms, 95)) + 1e-9)
    rms_norm = np.clip(rms_norm, 0, 1.5)

    stft = np.abs(librosa.stft(y, n_fft=2048, hop_length=512))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    low_frames = np.sum(stft[freqs < 180] ** 2, axis=0)
    low_norm = low_frames / (float(np.percentile(low_frames, 95)) + 1e-9)
    low_norm = np.clip(low_norm, 0, 1.5)
    feature_n = min(len(rms_times), len(rms_norm), len(low_norm))
    rms_times = rms_times[:feature_n]
    rms_norm = rms_norm[:feature_n]
    low_norm = low_norm[:feature_n]
    onset_times = librosa.frames_to_time(range(len(onset_env)), sr=sr)
    onset_norm = onset_env / (float(np.percentile(onset_env, 95)) + 1e-9)
    onset_norm = np.clip(onset_norm, 0, 1.5)
    low_energy = float(np.sum(stft[freqs < 200] ** 2))
    total_energy = float(np.sum(stft ** 2) + 1e-9)
    low_ratio = low_energy / total_energy
    centroid = librosa.feature.spectral_centroid(y=y, sr=sr)[0]
    centroid_score = min(1.0, float(np.percentile(centroid, 70)) / 5000.0)
    onset_score = min(1.0, float(np.percentile(onset_env, 75)) / (float(np.percentile(onset_env, 95)) + 1e-9))
    rms_score = min(1.0, float(np.percentile(rms_norm, 75)))
    energy = 1.0 + 9.0 * min(1.0, 0.45 * rms_score + 0.25 * onset_score + 0.20 * min(1.0, low_ratio * 8.0) + 0.10 * centroid_score)

    key, camelot, key_conf = estimate_key(y, sr)

    phrase_beats = 32
    phrase_sec = phrase_beats * 60.0 / bpm
    cue_points = derive_cue_points(
        duration=duration,
        bpm=bpm,
        beats=beats,
        downbeats=downbeats,
        rms_times=rms_times,
        rms_norm=rms_norm,
        low_norm=low_norm,
        onset_times=onset_times,
        onset_norm=onset_norm,
    )
    drop = max(0.0, min(float(cue_points["drop_impact_sec"]), duration - 8.0))

    intro_end = max(0.0, min(drop, phrase_sec * 2))
    drop_end = min(duration, drop + phrase_sec * 2)
    outro_start = max(drop_end, float(cue_points.get("outro_start_sec", duration - phrase_sec * 2)))
    segments = []
    if intro_end > 2:
        segments.append({"start": 0.0, "end": round(intro_end, 3), "label": "intro", "energy": round(max(1.0, energy - 3.0), 2)})
    if drop > intro_end + 2:
        segments.append({"start": round(intro_end, 3), "end": round(drop, 3), "label": "build", "energy": round(max(1.0, energy - 1.5), 2)})
    segments.append({"start": round(drop, 3), "end": round(drop_end, 3), "label": "drop", "energy": round(min(10.0, energy + 1.2), 2), "is_drop": True})
    if outro_start > drop_end + 2:
        segments.append({"start": round(drop_end, 3), "end": round(outro_start, 3), "label": "break", "energy": round(max(1.0, energy - 2.0), 2)})
    if outro_start < duration - 2:
        segments.append({"start": round(outro_start, 3), "end": round(duration, 3), "label": "outro", "energy": round(max(1.0, energy - 2.5), 2)})

    title = path.with_suffix("").name
    info_path = path.with_suffix(".info.json")
    if info_path.exists():
        try:
            info = load_json(info_path)
            title = info.get("title") or info.get("fulltitle") or title
            if info.get("uploader") and info.get("title"):
                title = f"{info['uploader']} - {info['title']}"
        except Exception:
            pass

    return {
        "track_id": slugify(path.stem, 96),
        "path": relpath(path, root),
        "title": title,
        "duration": round(duration, 3),
        "bpm": bpm,
        "raw_bpm": round(raw_bpm, 3),
        "bpm_confidence": 0.72 if raw_bpm else 0.45,
        "half_time_feel": half_time,
        "beats": [round(float(v), 4) for v in beats[:2500]],
        "downbeats": [round(float(v), 4) for v in downbeats[:700]],
        "key": key,
        "camelot": camelot,
        "key_confidence": key_conf,
        "segments": segments,
        "cue_points": cue_points,
        "energy_overall": round(float(energy), 2),
        "style_hint": style_hint_from_title(title),
        "analyzer": "librosa-heuristic",
    }


def analyze_track_allin1(path: Path, root: Path, genre: str) -> dict[str, Any]:
    data = analyze_track(path, root, genre)
    import allin1

    result = allin1.analyze(str(path), device="cpu")
    if isinstance(result, list):
        result = result[0]
    bpm, half_time = canonical_bpm(float(getattr(result, "bpm", data["bpm"])), genre)
    data["bpm"] = bpm
    data["raw_bpm"] = round(float(getattr(result, "bpm", data["raw_bpm"])), 3)
    data["half_time_feel"] = half_time
    data["bpm_confidence"] = 0.9
    data["beats"] = [round(float(v), 4) for v in list(getattr(result, "beats", []))[:2500]]
    data["downbeats"] = [round(float(v), 4) for v in list(getattr(result, "downbeats", []))[:700]]
    if hasattr(result, "beat_positions"):
        data["beat_positions"] = [int(v) for v in list(getattr(result, "beat_positions", []))[:2500]]
    segments = []
    for seg in list(getattr(result, "segments", [])):
        start = float(getattr(seg, "start", 0.0))
        end = float(getattr(seg, "end", start))
        label = str(getattr(seg, "label", "segment"))
        segments.append({"start": round(start, 3), "end": round(end, 3), "label": label})
    if segments:
        data["segments"] = segments
    data["analyzer"] = "allin1+librosa-key-energy"
    return data


def analyze(args: argparse.Namespace) -> None:
    root = Path(args.project).resolve()
    ensure_project(root)
    raw_files = sorted((root / "audio" / "raw").glob("*.wav"))
    if not raw_files:
        raise SystemExit("No WAV files found under audio/raw. Run ingest first.")
    for path in raw_files:
        eprint(f"Analyzing {path.name}")
        if args.analyzer in {"allin1", "auto"}:
            try:
                data = analyze_track_allin1(path, root, args.genre)
            except Exception as exc:
                if args.analyzer == "allin1":
                    raise
                eprint(f"allin1 failed for {path.name}; falling back to heuristic analyzer: {exc}")
                data = analyze_track(path, root, args.genre)
        else:
            data = analyze_track(path, root, args.genre)
        write_json(root / "analysis" / f"{data['track_id']}.json", data)


def camelot_distance(a: str, b: str) -> int:
    if not a or not b:
        return 99
    try:
        na, la = int(a[:-1]), a[-1]
        nb, lb = int(b[:-1]), b[-1]
    except ValueError:
        return 99
    ring = min((na - nb) % 12, (nb - na) % 12)
    if la != lb and na == nb:
        return 1
    return ring + (0 if la == lb else 2)


def key_score(a: str, b: str) -> float:
    if not a or not b:
        return 0.45
    try:
        na, la = int(a[:-1]), a[-1]
        nb, lb = int(b[:-1]), b[-1]
    except ValueError:
        return 0.35
    ring = min((na - nb) % 12, (nb - na) % 12)
    if na == nb and la == lb:
        return 1.0
    if ring == 1 and la == lb:
        return 0.9
    if na == nb and la != lb:
        return 0.85
    if ring in {2, 5, 7}:
        return 0.55
    return 0.22


def harmonic_label(distance: int) -> str:
    if distance == 0:
        return "same_key"
    if distance == 1:
        return "compatible"
    if distance == 2:
        return "near"
    if distance >= 99:
        return "unknown"
    return "distant"


def bpm_score(a: float, b: float) -> float:
    if a <= 0 or b <= 0:
        return 0.3
    r = b / a
    if abs(r - 1.0) <= 0.06:
        return 1.0
    if abs(r - 2.0) <= 0.12 or abs(r - 0.5) <= 0.03:
        return 0.86
    return max(0.0, 1.0 - abs(r - 1.0) / 0.18)


def target_energy_curve(n: int) -> list[float]:
    base = [3.5, 4.5, 5.5, 6.8, 8.2, 5.8, 7.4, 9.0, 9.3, 6.5]
    if n <= len(base):
        return base[:n]
    result = []
    for i in range(n):
        pos = i / max(1, n - 1)
        val = 4.0 + 4.8 * math.sin(math.pi * min(1.0, pos * 1.1))
        if 0.48 < pos < 0.62:
            val -= 2.0
        if pos > 0.75:
            val += 1.2
        if pos > 0.92:
            val -= 2.0
        result.append(round(max(3.0, min(9.5, val)), 2))
    return result


def scaled_segments(track: dict[str, Any], rate: float) -> list[dict[str, Any]]:
    rate = max(0.001, float(rate))
    result: list[dict[str, Any]] = []
    for seg in track.get("segments", []):
        start = float(seg.get("start", 0.0)) / rate
        end = float(seg.get("end", start)) / rate
        if end <= start:
            continue
        item: dict[str, Any] = {
            "start": round(start, 3),
            "end": round(end, 3),
            "label": str(seg.get("label", "segment")).lower(),
        }
        if "energy" in seg:
            item["energy"] = seg["energy"]
        if seg.get("is_drop"):
            item["is_drop"] = True
        result.append(item)
    return result


def scaled_cue_points(track: dict[str, Any], rate: float) -> dict[str, Any]:
    rate = max(0.001, float(rate))
    cue_points = dict(track.get("cue_points", {}))
    result: dict[str, Any] = {}
    for key, value in cue_points.items():
        if key.endswith("_sec") and isinstance(value, (int, float)):
            result[key] = round(float(value) / rate, 3)
        elif key == "drop_candidates" and isinstance(value, list):
            candidates = []
            for item in value:
                if not isinstance(item, dict):
                    continue
                copied = dict(item)
                if isinstance(copied.get("sec"), (int, float)):
                    copied["sec"] = round(float(copied["sec"]) / rate, 3)
                candidates.append(copied)
            result[key] = candidates
        else:
            result[key] = value
    return result


def segment_for(track: dict[str, Any], labels: set[str], prefer: str = "first") -> dict[str, Any] | None:
    candidates = [
        seg for seg in track.get("segments", [])
        if str(seg.get("label", "")).lower() in labels or ("drop" in labels and seg.get("is_drop"))
    ]
    if not candidates:
        return None
    if prefer == "last":
        return max(candidates, key=lambda seg: float(seg.get("end", 0.0)))
    if prefer == "highest_energy":
        return max(candidates, key=lambda seg: float(seg.get("energy", 0.0)))
    return min(candidates, key=lambda seg: float(seg.get("start", 0.0)))


def drop_segment(track: dict[str, Any]) -> dict[str, Any] | None:
    return segment_for(track, {"drop"}, "first")


def cue_time(track: dict[str, Any], name: str) -> float | None:
    cue_points = track.get("cue_points", {})
    value = cue_points.get(name)
    if isinstance(value, (int, float)):
        return float(value)
    return None


def clamp_mix_start(value: float, track: dict[str, Any], duration_sec: float) -> float:
    max_start = max(0.0, float(track.get("render_duration", 0.0)) - duration_sec)
    return round(max(0.0, min(float(value), max_start)), 3)


def cue_before(target_sec: float, track: dict[str, Any], duration_sec: float) -> float:
    return clamp_mix_start(float(target_sec) - duration_sec, track, duration_sec)


def cue_pre_drop(track: dict[str, Any], beats: int, duration_sec: float) -> tuple[float, str]:
    for candidate_beats in [beats, 32, 16, 8, 64]:
        value = cue_time(track, f"pre_drop_{candidate_beats}_sec")
        impact = cue_time(track, "drop_impact_sec")
        if value is not None and impact is not None and impact - value >= duration_sec * 0.45:
            return clamp_mix_start(value, track, duration_sec), f"pre_drop_{candidate_beats}"
    impact = cue_time(track, "drop_impact_sec")
    if impact is not None:
        return cue_before(impact, track, duration_sec), "pre_drop"
    seg = drop_segment(track)
    if seg:
        return cue_before(float(seg.get("start", 0.0)), track, duration_sec), "build"
    return 0.0, "track_start"


def cue_drop_impact(track: dict[str, Any], duration_sec: float) -> tuple[float, str]:
    impact = cue_time(track, "drop_impact_sec")
    if impact is not None:
        return clamp_mix_start(impact, track, duration_sec), "drop_impact"
    return cue_drop_start(track, duration_sec)


def cue_outro_or_break(track: dict[str, Any], duration_sec: float) -> tuple[float, str]:
    outro = cue_time(track, "outro_start_sec")
    if outro is not None and float(track.get("render_duration", 0.0)) - outro >= duration_sec * 0.5:
        return clamp_mix_start(outro, track, duration_sec), "outro"
    for labels, label in [({"outro"}, "outro"), ({"break", "breakdown"}, "break"), ({"drop"}, "drop_tail")]:
        seg = segment_for(track, labels, "last")
        if not seg:
            continue
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", start))
        if label == "drop_tail":
            start = max(start, end - duration_sec)
        if end - start >= duration_sec * 0.5:
            return clamp_mix_start(start, track, duration_sec), label
    return clamp_mix_start(float(track.get("render_duration", 0.0)) - duration_sec, track, duration_sec), "track_end"


def cue_drop_tail(track: dict[str, Any], duration_sec: float) -> tuple[float, str]:
    tail = cue_time(track, "drop_tail_sec")
    if tail is not None:
        return clamp_mix_start(max(0.0, tail - duration_sec), track, duration_sec), "drop_tail"
    seg = drop_segment(track)
    if seg:
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", start))
        return clamp_mix_start(max(start, end - duration_sec), track, duration_sec), "drop_tail"
    return cue_outro_or_break(track, duration_sec)


def cue_drop_start(track: dict[str, Any], duration_sec: float) -> tuple[float, str]:
    seg = drop_segment(track)
    if seg:
        return clamp_mix_start(float(seg.get("start", 0.0)), track, duration_sec), "drop"
    return cue_outro_or_break(track, duration_sec)


def cue_intro(track: dict[str, Any], duration_sec: float) -> tuple[float, str]:
    seg = segment_for(track, {"intro"}, "first")
    if seg:
        return clamp_mix_start(float(seg.get("start", 0.0)), track, duration_sec), "intro"
    return 0.0, "track_start"


def cue_breakdown_or_outro(track: dict[str, Any], duration_sec: float) -> tuple[float, str]:
    for labels, label in [({"break", "breakdown"}, "breakdown"), ({"outro"}, "outro")]:
        seg = segment_for(track, labels, "last")
        if not seg:
            continue
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", start))
        if end - start >= duration_sec * 0.5:
            return clamp_mix_start(start, track, duration_sec), label
    return cue_outro_or_break(track, duration_sec)


def title_has_vocal_hint(track: dict[str, Any]) -> bool:
    title = str(track.get("title") or track.get("track_id") or "").lower()
    return any(token in title for token in ["feat", " ft.", " vocal", "with ", "singer", "acoustic"])


def is_instrumental_track(track: dict[str, Any]) -> bool:
    title = str(track.get("title") or track.get("track_id") or "").lower()
    tags = " ".join(str(tag).lower() for tag in track.get("role_tags", []) if tag is not None)
    return any(token in title or token in tags for token in ["instrumental", "dub", "no vocal"])


def has_vocal_exit_risk(track: dict[str, Any]) -> bool:
    if is_instrumental_track(track):
        return False
    title = str(track.get("title") or track.get("track_id") or "").lower()
    style = str(track.get("style_hint") or "").lower()
    role_tags = {str(tag).lower() for tag in track.get("role_tags", []) if tag is not None}
    vocal_roles = {
        "signature_vocal_anchor",
        "melodic_vocal_anchor",
        "melodic_heavy_opener",
        "melodic_metal_anchor",
        "same_key_illenium_bridge",
        "same_key_illenium_peak",
        "classic_bass_anthem",
        "mainstage_anthem",
        "anthem_reset",
        "finale_release",
    }
    title_tokens = [
        "love",
        "alive",
        "island",
        "shivering",
        "another me",
        "gold",
        "worry child",
        "cinema",
        "rush over me",
    ]
    return (
        title_has_vocal_hint(track)
        or style == "melodic"
        or bool(role_tags & vocal_roles)
        or any(token in title for token in title_tokens)
    )


def transition_has_manual_vocal_clearance(trans: dict[str, Any]) -> bool:
    text = " ".join(
        str(trans.get(key, ""))
        for key in ["target_alignment", "notes"]
    ).lower()
    safe_tokens = [
        "vocal_phrase_end",
        "vocal_tail_clear",
        "lyrics_clear",
        "hook_end",
        "post_vocal",
        "manual_vocal_ok",
    ]
    allow_tokens = ["allow_vocal_cut", "allow_lyric_cut"]
    if any(bool(trans.get(key)) for key in ["vocal_phrase_end", "vocal_safe_exit", "manual_vocal_ok"]):
        return True
    return any(token in text for token in safe_tokens + allow_tokens)


def segment_at_time(track: dict[str, Any], sec: float) -> dict[str, Any] | None:
    segments = list(track.get("segments", []))
    for idx, seg in enumerate(segments):
        try:
            start = float(seg.get("start", 0.0))
            end = float(seg.get("end", start))
        except (TypeError, ValueError):
            continue
        is_last = idx == len(segments) - 1
        if start <= sec < end or (is_last and start <= sec <= end):
            return seg
    return None


def vocal_exit_findings(track: dict[str, Any], trans: dict[str, Any], prefix: str) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    if not has_vocal_exit_risk(track) or transition_has_manual_vocal_clearance(trans):
        return errors, warnings
    try:
        mixout = float(trans.get("from_mixout_sec", 0.0) or 0.0)
    except (TypeError, ValueError):
        return errors, warnings
    seg = segment_at_time(track, mixout)
    if not seg:
        warnings.append(
            f"{prefix}: cannot locate A vocal/melodic mix-out segment; "
            "add vocal_phrase_end/manual_vocal_ok after listening."
        )
        return errors, warnings

    label = section_label(seg.get("label", ""))
    start = float(seg.get("start", mixout))
    end = float(seg.get("end", mixout))
    before_end = max(0.0, end - mixout)
    detail = f"A {label or '?'} @ {mixout:.3f}s ({before_end:.1f}s before segment end)"
    if label in {"build", "buildup", "drop"} or "drop" in label:
        errors.append(
            f"{prefix}: vocal/melodic track exits from active section: {detail}. "
            "Move the exit to a verified vocal phrase end/outro, or add allow_vocal_cut only after explicit approval."
        )
    elif label in {"break", "breakdown"} and before_end > 8.0:
        errors.append(
            f"{prefix}: vocal/melodic track exits from the middle of a break: {detail}. "
            "Break sections can still contain lyrics; add vocal_phrase_end/manual_vocal_ok or move near the true phrase/outro end."
        )
    elif label in {"break", "breakdown"}:
        warnings.append(
            f"{prefix}: vocal/melodic exit is near the end of a break ({detail}); "
            "confirm the vocal tail is clear or add vocal_phrase_end/manual_vocal_ok."
        )
    elif label == "outro" and before_end > 1.0:
        errors.append(
            f"{prefix}: vocal/melodic track exits from an outro before the track ends: {detail}. "
            "Outro_start is not proof that lyrics are finished; add vocal_phrase_end/lyrics_clear/hook_end after listening, "
            "or move the transition so the vocal build resolves at a phrase/drop boundary."
        )
    elif label == "outro":
        warnings.append(
            f"{prefix}: vocal/melodic exit is at the final outro tail ({detail}); "
            "confirm no final lyric tail is clipped."
        )
    return errors, warnings


def has_intro_space(track: dict[str, Any], duration_sec: float) -> bool:
    seg = segment_for(track, {"intro"}, "first")
    if not seg:
        return False
    return float(seg.get("end", 0.0)) - float(seg.get("start", 0.0)) >= duration_sec * 0.5


def cue_confidence(track: dict[str, Any]) -> float:
    value = track.get("cue_points", {}).get("confidence", 0.0)
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def reliable_drop(track: dict[str, Any], min_confidence: float = MIN_RELIABLE_CUE_CONFIDENCE) -> bool:
    impact = cue_time(track, "drop_impact_sec")
    if impact is None:
        return False
    if cue_confidence(track) < min_confidence:
        return False
    render_duration = float(track.get("render_duration", 0.0))
    return 8.0 <= impact <= max(8.0, render_duration - 4.0)


def reliable_predrop(track: dict[str, Any], beats: int, duration_sec: float, min_confidence: float = MIN_RELIABLE_CUE_CONFIDENCE) -> bool:
    if not reliable_drop(track, min_confidence):
        return False
    impact = cue_time(track, "drop_impact_sec")
    predrop = cue_time(track, f"pre_drop_{beats}_sec") or cue_time(track, "pre_drop_32_sec") or cue_time(track, "pre_drop_16_sec")
    return impact is not None and predrop is not None and impact - predrop >= duration_sec * 0.45


def drop_tail_available(track: dict[str, Any], duration_sec: float) -> bool:
    if cue_time(track, "drop_tail_sec") is not None and reliable_drop(track):
        return True
    seg = drop_segment(track)
    if not seg:
        return False
    return float(seg.get("end", 0.0)) - float(seg.get("start", 0.0)) >= duration_sec * 0.5


def has_reset_space(track: dict[str, Any], duration_sec: float) -> bool:
    for labels in [{"break", "breakdown"}, {"outro"}]:
        seg = segment_for(track, labels, "last")
        if seg and float(seg.get("end", 0.0)) - float(seg.get("start", 0.0)) >= duration_sec * 0.5:
            return True
    return cue_time(track, "outro_start_sec") is not None


def choose_predrop_beats(a: dict[str, Any], b: dict[str, Any], desired_beats: int) -> int:
    a_drop_time = cue_time(a, "drop_impact_sec")
    b_drop_time = cue_time(b, "drop_impact_sec")
    a_drop = drop_segment(a)
    b_drop = drop_segment(b)
    bpm = max(60.0, float(a.get("effective_bpm", 140.0)))
    for beats in [desired_beats, 32, 16, 8]:
        duration_sec = beats * 60.0 / bpm
        a_start = a_drop_time if a_drop_time is not None else (float(a_drop.get("start", 0.0)) if a_drop else duration_sec)
        b_start = b_drop_time if b_drop_time is not None else (float(b_drop.get("start", 0.0)) if b_drop else duration_sec)
        a_ok = a_start >= duration_sec * 0.8
        b_ok = b_start >= duration_sec * 0.8
        if a_ok and b_ok:
            return beats
    return 8


def transition_type(a: dict[str, Any], b: dict[str, Any], allow_double: bool) -> tuple[str, int, str]:
    d_bpm = abs(float(b["effective_bpm"]) - float(a["effective_bpm"])) / max(1.0, float(a["effective_bpm"]))
    d_key = camelot_distance(a.get("camelot", ""), b.get("camelot", ""))
    d_energy = float(b.get("energy", 5)) - float(a.get("energy", 5))
    a_style = a.get("style_hint", "neutral")
    b_style = b.get("style_hint", "neutral")
    a_drop = drop_segment(a)
    b_drop = drop_segment(b)
    bpm = max(60.0, float(a.get("effective_bpm", 140.0)))
    phrase_32_sec = 32 * 60.0 / bpm
    phrase_16_sec = 16 * 60.0 / bpm
    high_risk_a_drop = reliable_drop(a, MIN_HIGH_RISK_CUE_CONFIDENCE)
    high_risk_b_drop = reliable_drop(b, MIN_HIGH_RISK_CUE_CONFIDENCE)
    a_has_drop_tail = drop_tail_available(a, phrase_16_sec)
    b_has_intro = has_intro_space(b, phrase_32_sec)
    has_predrop = bool(
        a_drop and b_drop
        and float(a_drop.get("start", 0.0)) > 6.0
        and float(b_drop.get("start", 0.0)) > 6.0
        and reliable_predrop(a, 32, phrase_32_sec)
        and reliable_predrop(b, 32, phrase_32_sec)
    )
    stable_reset = has_reset_space(a, phrase_16_sec)

    if allow_double and d_bpm <= 0.02 and d_key <= 1 and a_style == "heavy" and b_style == "heavy" and high_risk_a_drop and high_risk_b_drop:
        return "double_drop", 32, "heavy-to-heavy compatible BPM/key; align both drops on the one"
    if d_bpm <= 0.06 and has_predrop and d_key <= 2 and a_style == "melodic" and b_style == "heavy":
        return "build_to_build_drop", 32, "melodic build layers with heavy build; release into B drop"
    if d_bpm <= 0.06 and has_predrop and d_key >= 3 and b_style == "heavy" and d_energy >= 0.8 and high_risk_b_drop:
        return "loop_roll_drop", 16, "key conflict but close BPM; loop-roll A phrase into B drop"
    if d_bpm <= 0.08 and b_style == "heavy" and d_energy >= 1.5 and d_key <= 3 and a_has_drop_tail and high_risk_b_drop:
        return "hard_cut_on_one", 4, "large heavy impact jump; hard cut B drop on the one"
    if d_bpm <= 0.06 and a_style == "heavy" and b_style != "heavy" and d_key <= 2 and d_energy <= 0.2 and a_has_drop_tail and b_has_intro:
        return "intro_over_drop_tail", 32, "A drop tail finishes while B intro enters underneath"
    if d_bpm <= 0.06 and has_predrop and (b_style == "heavy" or d_energy >= 0.8):
        return "build_to_drop", 32, "A build resolves into B drop; cue both tracks before their drops"
    if d_bpm <= 0.06 and d_key <= 1 and b_has_intro and (a_style == "melodic" or b_style == "melodic") and (title_has_vocal_hint(a) or title_has_vocal_hint(b)):
        return "vocal_outro_instrumental_intro", 64, "vocal-safe melodic blend; keep B intro low until A vocal tail clears"
    if d_bpm <= 0.06 and d_key <= 1 and abs(d_energy) <= 2.0 and (a_style == "melodic" or b_style == "melodic"):
        return "outro_intro_blend", 64, "melodic-compatible outro/intro blend with EQ swap"
    if d_bpm <= 0.06 and d_key <= 2:
        return "bass_swap", 32, "compatible BPM/key; midpoint low-band swap"
    if d_bpm <= 0.06 and b_drop and high_risk_b_drop and (a_style == "heavy" or b_style == "heavy") and d_energy >= -1.0:
        return "drop_swap", 16, "A drop tail hands into B drop start; intentional short phrase swap"
    if d_bpm > 0.10 and d_bpm <= 0.35 and stable_reset:
        return "tempo_transition", 32, "tempo-family change; use a reset phrase rather than exact beatmatch"
    if d_key >= 3 and b_style == "heavy" and d_energy >= 0.8 and stable_reset and high_risk_b_drop:
        return "backspin_brake", 8, "sharp key/energy change; brake A before B impact"
    if (d_key >= 3 or d_bpm > 0.10) and stable_reset:
        return "echo_reset", 32, "key/tempo-family conflict; use a conservative echo reset instead of automatic breakdown_reset"
    if d_key >= 3 or d_bpm > 0.10:
        return "echo_reset", 16, "key/tempo-family conflict; short reset because no stable breakdown/tempo bridge was detected"
    return "fallback_crossfade", 16, "analysis compatibility is weak; use conservative crossfade outside active drops"


def make_transition(a: dict[str, Any], b: dict[str, Any], allow_double: bool) -> dict[str, Any]:
    ttype, beats, notes = transition_type(a, b, allow_double)
    if ttype in {"build_to_drop", "build_to_build_drop"}:
        beats = choose_predrop_beats(a, b, beats)
    duration_sec = beats * 60.0 / max(60.0, float(a["effective_bpm"]))

    from_section = "track_end"
    to_section = "track_start"
    target_alignment = "phrase-aligned transition"

    if ttype == "build_to_drop":
        from_mixout, from_section = cue_pre_drop(a, beats, duration_sec)
        to_mixin, to_section = cue_pre_drop(b, beats, duration_sec)
        target_alignment = "B drop_impact lands at transition end"
    elif ttype == "build_to_build_drop":
        from_mixout, from_section = cue_pre_drop(a, beats, duration_sec)
        to_mixin, to_section = cue_pre_drop(b, beats, duration_sec)
        target_alignment = "A and B builds layer; B drop_impact lands at transition end"
    elif ttype == "outro_intro_blend":
        from_mixout, from_section = cue_outro_or_break(a, duration_sec)
        to_mixin, to_section = cue_intro(b, duration_sec)
        target_alignment = "B intro blends under A outro/break"
    elif ttype == "vocal_outro_instrumental_intro":
        from_mixout, from_section = cue_outro_or_break(a, duration_sec)
        to_mixin, to_section = cue_intro(b, duration_sec)
        target_alignment = "B intro stays low while A vocal/outro clears"
    elif ttype == "intro_over_drop_tail":
        from_mixout, from_section = cue_drop_tail(a, duration_sec)
        to_mixin, to_section = cue_intro(b, duration_sec)
        target_alignment = "B intro enters under A drop tail"
    elif ttype == "bass_swap":
        from_mixout, from_section = cue_outro_or_break(a, duration_sec)
        to_mixin, to_section = cue_intro(b, duration_sec)
        target_alignment = "low band swaps on the midpoint phrase"
    elif ttype == "drop_swap":
        from_mixout, from_section = cue_drop_tail(a, duration_sec)
        to_mixin, to_section = cue_drop_impact(b, duration_sec)
        target_alignment = "A drop tail hands to B drop impact"
    elif ttype == "loop_roll_drop":
        from_mixout, from_section = cue_drop_tail(a, duration_sec)
        to_mixin, to_section = cue_pre_drop(b, beats, duration_sec)
        target_alignment = "A loop roll releases into B drop_impact"
    elif ttype == "hard_cut_on_one":
        from_mixout, from_section = cue_drop_tail(a, duration_sec)
        to_mixin, to_section = cue_drop_impact(b, duration_sec)
        target_alignment = "B drop impact cuts in on the one"
    elif ttype == "double_drop":
        from_mixout, from_section = cue_drop_impact(a, duration_sec)
        to_mixin, to_section = cue_drop_impact(b, duration_sec)
        target_alignment = "A and B drop impacts start together"
    elif ttype == "breakdown_reset":
        from_mixout, from_section = cue_breakdown_or_outro(a, duration_sec)
        b_drop = cue_time(b, "drop_impact_sec")
        if b_drop is not None and b_drop >= duration_sec * 0.75:
            to_mixin, to_section = cue_pre_drop(b, beats, duration_sec)
            target_alignment = "A breakdown resets into B drop_impact"
        else:
            to_mixin, to_section = cue_intro(b, duration_sec)
            target_alignment = "A breakdown resets into B intro"
    elif ttype == "backspin_brake":
        from_mixout, from_section = cue_outro_or_break(a, duration_sec)
        to_mixin, to_section = cue_drop_impact(b, duration_sec)
        target_alignment = "A brake/backspin clears space for B impact"
    elif ttype == "tempo_transition":
        from_mixout, from_section = cue_breakdown_or_outro(a, duration_sec)
        if has_intro_space(b, duration_sec):
            to_mixin, to_section = cue_intro(b, duration_sec)
            target_alignment = "tempo reset into B intro"
        else:
            to_mixin, to_section = cue_pre_drop(b, beats, duration_sec)
            target_alignment = "tempo reset into B pre-drop phrase"
    elif ttype == "echo_reset":
        from_mixout, from_section = cue_outro_or_break(a, duration_sec)
        b_drop = cue_time(b, "drop_impact_sec")
        if b_drop is not None and b_drop >= duration_sec * 0.75:
            to_mixin, to_section = cue_pre_drop(b, beats, duration_sec)
            target_alignment = "echo reset releases into B drop_impact"
        else:
            to_mixin, to_section = cue_intro(b, duration_sec)
            target_alignment = "echo reset into B intro"
    else:
        from_mixout, from_section = cue_outro_or_break(a, duration_sec)
        to_mixin, to_section = cue_intro(b, duration_sec)
        target_alignment = "safe crossfade outside active drops"

    bpm_delta_ratio = abs(float(b["effective_bpm"]) - float(a["effective_bpm"])) / max(1.0, float(a["effective_bpm"]))
    return {
        "from": a["track_id"],
        "to": b["track_id"],
        "type": ttype,
        "from_mixout_sec": round(from_mixout, 3),
        "to_mixin_sec": round(to_mixin, 3),
        "duration_beats": beats,
        "duration_sec": round(duration_sec, 3),
        "from_section": from_section,
        "to_section": to_section,
        "target_alignment": target_alignment,
        "notes": notes,
        "stability_checks": {
            "bpm_delta_ratio": round(bpm_delta_ratio, 4),
            "camelot_distance": camelot_distance(a.get("camelot", ""), b.get("camelot", "")),
            "from_cue_confidence": round(cue_confidence(a), 3),
            "to_cue_confidence": round(cue_confidence(b), 3),
            "from_drop_reliable": reliable_drop(a),
            "to_drop_reliable": reliable_drop(b),
        },
    }


def safe_mixout_after(track: dict[str, Any], duration_sec: float, min_from: float) -> tuple[float, str]:
    max_start = max(0.0, float(track.get("render_duration", 0.0)) - duration_sec)
    candidates: list[tuple[float, str]] = []
    for labels, label in [({"break", "breakdown"}, "break"), ({"outro"}, "outro")]:
        seg = segment_for(track, labels, "last")
        if seg:
            start = clamp_mix_start(float(seg.get("start", 0.0)), track, duration_sec)
            if start >= min_from:
                candidates.append((start, label))
    drop = drop_segment(track)
    if drop:
        start = clamp_mix_start(max(float(drop.get("start", 0.0)), float(drop.get("end", 0.0)) - duration_sec), track, duration_sec)
        if start >= min_from:
            candidates.append((start, "drop_tail"))
    if candidates:
        return min(candidates, key=lambda item: item[0])
    return round(min(max(min_from, 0.0), max_start), 3), "late_safe_point"


def enforce_transition_spacing(tracks: list[dict[str, Any]], transitions: list[dict[str, Any]]) -> None:
    for idx in range(1, len(transitions)):
        prev = transitions[idx - 1]
        trans = transitions[idx]
        current = tracks[idx]
        beat_sec = 60.0 / max(60.0, float(current.get("effective_bpm", 140.0)))
        min_play_sec = min(32 * beat_sec, max(8.0, float(current.get("render_duration", 0.0)) * 0.18))
        min_from = float(prev["to_mixin_sec"]) + float(prev["duration_sec"]) + min_play_sec
        if float(trans["from_mixout_sec"]) < min_from:
            adjusted, section = safe_mixout_after(current, float(trans["duration_sec"]), min_from)
            trans["from_mixout_sec"] = adjusted
            trans["from_section"] = section
            trans["notes"] = f"{trans.get('notes', '')}; shifted later so the incoming track is not cut immediately"
            if trans.get("type") in {"build_to_drop", "build_to_build_drop"} and not is_pre_drop_section(section):
                if is_drop_section(section) and is_pre_drop_section(trans.get("to_section", "")):
                    trans["type"] = "loop_roll_drop"
                    trans["target_alignment"] = "A was shifted to drop tail; loop-roll releases into B drop_impact"
                    trans["notes"] = f"{trans.get('notes', '')}; retagged from build-to-drop because A is no longer in build/pre-drop"
                elif is_outro_blend_source(section):
                    trans["type"] = "outro_intro_blend"
                    trans["target_alignment"] = "A was shifted to outro/break; blend into B phrase instead of pretending A is a build"
                    trans["notes"] = f"{trans.get('notes', '')}; retagged from build-to-drop because A is no longer in build/pre-drop"


def estimate_set_duration(tracks: list[dict[str, Any]], transitions: list[dict[str, Any]]) -> float:
    elapsed = 0.0
    for idx, track in enumerate(tracks):
        current_mixin = 0.0 if idx == 0 else float(transitions[idx - 1].get("to_mixin_sec", 0.0))
        if idx < len(transitions):
            elapsed += max(0.0, float(transitions[idx]["from_mixout_sec"]) - current_mixin)
        else:
            elapsed += max(0.0, float(track.get("render_duration", 0.0)) - current_mixin)
    return elapsed


def lengthened_transition_for_target(a: dict[str, Any], b: dict[str, Any], trans: dict[str, Any]) -> dict[str, Any] | None:
    if trans.get("lengthened_for_target"):
        return None
    duration_sec = float(trans["duration_sec"])
    from_mixout, from_section = cue_outro_or_break(a, duration_sec)
    if from_mixout <= float(trans["from_mixout_sec"]) + 0.25 and float(trans.get("to_mixin_sec", 0.0)) <= 0.25:
        return None
    d_bpm = abs(float(b["effective_bpm"]) - float(a["effective_bpm"])) / max(1.0, float(a["effective_bpm"]))
    d_key = camelot_distance(a.get("camelot", ""), b.get("camelot", ""))
    if d_bpm > 0.10 or d_key >= 3:
        ttype = "echo_reset"
        alignment = "target-lengthened reset into B intro"
    elif a.get("style_hint") == "melodic" or b.get("style_hint") == "melodic":
        ttype = "outro_intro_blend"
        alignment = "target-lengthened outro/intro blend"
    else:
        ttype = "bass_swap"
        alignment = "target-lengthened bass swap into B intro"
    updated = dict(trans)
    bpm_delta_ratio = abs(float(b["effective_bpm"]) - float(a["effective_bpm"])) / max(1.0, float(a["effective_bpm"]))
    updated.update({
        "type": ttype,
        "from_mixout_sec": round(from_mixout, 3),
        "to_mixin_sec": 0.0,
        "from_section": from_section,
        "to_section": "intro",
        "target_alignment": alignment,
        "lengthened_for_target": True,
        "notes": f"{trans.get('notes', '')}; lengthened to preserve more of the track body for the requested set duration",
        "stability_checks": {
            "bpm_delta_ratio": round(bpm_delta_ratio, 4),
            "camelot_distance": camelot_distance(a.get("camelot", ""), b.get("camelot", "")),
            "from_cue_confidence": round(cue_confidence(a), 3),
            "to_cue_confidence": round(cue_confidence(b), 3),
            "from_drop_reliable": reliable_drop(a),
            "to_drop_reliable": reliable_drop(b),
        },
    })
    return updated


def duration_window(target_sec: float, tolerance_sec: float) -> tuple[float, float]:
    tolerance_sec = max(0.0, float(tolerance_sec))
    lower = max(0.0, float(target_sec) - tolerance_sec)
    upper = float(target_sec) + tolerance_sec
    return lower, upper


def distance_to_window(value: float, lower: float, upper: float) -> float:
    if value < lower:
        return lower - value
    if value > upper:
        return value - upper
    return 0.0


def tune_transitions_for_target(tracks: list[dict[str, Any]], transitions: list[dict[str, Any]], target_sec: float, tolerance_sec: float) -> None:
    if not transitions or target_sec <= 0:
        return
    current = estimate_set_duration(tracks, transitions)
    lower_bound, upper_bound = duration_window(target_sec, tolerance_sec)
    if current >= lower_bound:
        return
    while current < lower_bound:
        best_trial: list[dict[str, Any]] | None = None
        best_score: float | None = None
        best_estimate = current
        for idx, trans in enumerate(transitions):
            candidate = lengthened_transition_for_target(tracks[idx], tracks[idx + 1], trans)
            if not candidate:
                continue
            trial = [dict(item) for item in transitions]
            trial[idx] = candidate
            enforce_transition_spacing(tracks, trial)
            estimate = estimate_set_duration(tracks, trial)
            if estimate <= current + 1.0:
                continue
            score = distance_to_window(estimate, lower_bound, upper_bound)
            if lower_bound <= estimate <= upper_bound:
                score += (estimate - current) * 0.01
            if best_score is None or score < best_score:
                best_score = score
                best_trial = trial
                best_estimate = estimate
        if best_trial is None:
            break
        transitions[:] = best_trial
        current = best_estimate


def compute_rate(prev_eff_bpm: float, bpm: float, max_stretch: float) -> float:
    if bpm <= 0 or prev_eff_bpm <= 0:
        return 1.0
    candidates = [prev_eff_bpm / bpm, prev_eff_bpm / (bpm * 2.0), prev_eff_bpm / (bpm / 2.0)]
    candidates = [c for c in candidates if 0.5 <= c <= 2.0]
    direct = min(candidates, key=lambda c: abs(c - 1.0)) if candidates else 1.0
    if abs(direct - 1.0) <= max_stretch:
        return round(direct, 5)
    return 1.0


def plan(args: argparse.Namespace) -> None:
    root = Path(args.project).resolve()
    analysis_files = sorted((root / "analysis").glob("*.json"))
    if not analysis_files:
        raise SystemExit("No analysis JSON found. Run analyze first.")
    tracks = [load_json(path) for path in analysis_files]
    if args.max_tracks:
        max_tracks = min(args.max_tracks, len(tracks))
    else:
        max_tracks = len(tracks)
    curve = target_energy_curve(max_tracks)
    target_sec = float(args.target_minutes) * 60.0 if args.target_minutes else None
    tolerance_minutes = float(getattr(args, "duration_tolerance_minutes", DEFAULT_DURATION_TOLERANCE_MINUTES))
    tolerance_sec = max(0.0, tolerance_minutes * 60.0)

    if bool(getattr(args, "preserve_order", False)):
        ordered = tracks[:max_tracks]
    else:
        opener_target = curve[0]
        first = min(tracks, key=lambda t: abs(float(t["energy_overall"]) - opener_target) + abs(float(t["bpm"]) - 140) / 80)
        ordered = [first]
        remaining = [t for t in tracks if t is not first]
        selection_target_sec = (target_sec + tolerance_sec) * 1.25 if target_sec and not args.max_tracks else None
        for pos in range(1, max_tracks):
            prev = ordered[-1]
            target = curve[pos]

            def score(cand: dict[str, Any]) -> float:
                energy_fit = max(0.0, 1.0 - abs(float(cand["energy_overall"]) - target) / 6.0)
                style_bonus = 0.0
                if target >= 7.5 and cand.get("style_hint") == "heavy":
                    style_bonus = 0.10
                if target < 6.2 and cand.get("style_hint") == "melodic":
                    style_bonus = 0.10
                return (
                    0.35 * bpm_score(float(prev["bpm"]), float(cand["bpm"]))
                    + 0.25 * key_score(prev.get("camelot", ""), cand.get("camelot", ""))
                    + 0.30 * energy_fit
                    + style_bonus
                )

            chosen = max(remaining, key=score)
            ordered.append(chosen)
            remaining.remove(chosen)
            if selection_target_sec:
                if sum(float(t["duration"]) for t in ordered) >= selection_target_sec:
                    break

    plan_tracks = []
    prev_eff = float(ordered[0]["bpm"])
    for idx, track in enumerate(ordered):
        rate = 1.0 if idx == 0 else compute_rate(prev_eff, float(track["bpm"]), args.max_time_stretch)
        eff = float(track["bpm"]) * rate
        prev_eff = eff
        plan_tracks.append({
            "track_id": track["track_id"],
            "path": track["path"],
            "title": track["title"],
            "bpm": track["bpm"],
            "playback_rate": rate,
            "effective_bpm": round(eff, 3),
            "render_duration": round(float(track["duration"]) / rate, 3),
            "energy": track["energy_overall"],
            "camelot": track.get("camelot", ""),
            "key": track.get("key", ""),
            "style_hint": track.get("style_hint", "neutral"),
            "segments": scaled_segments(track, rate),
            "cue_points": scaled_cue_points(track, rate),
        })

    transitions = []
    for idx in range(len(plan_tracks) - 1):
        a = plan_tracks[idx]
        b = plan_tracks[idx + 1]
        transitions.append(make_transition(a, b, args.allow_double_drops))
    enforce_transition_spacing(plan_tracks, transitions)
    if target_sec:
        tune_transitions_for_target(plan_tracks, transitions, target_sec, tolerance_sec)

    estimated_duration_sec = round(estimate_set_duration(plan_tracks, transitions), 3)
    set_plan = {
        "profile": args.profile,
        "tracks": plan_tracks,
        "transitions": transitions,
        "target_lufs": args.target_lufs,
        "target_duration_sec": round(target_sec, 3) if target_sec else None,
        "duration_tolerance_sec": round(tolerance_sec, 3) if target_sec else None,
        "acceptable_duration_range_sec": [round(v, 3) for v in duration_window(target_sec, tolerance_sec)] if target_sec else None,
        "estimated_duration_sec": estimated_duration_sec,
        "copyright_note": "Use only audio you have the right to process. Do not use this pipeline to bypass paid, private, DRM, or platform restrictions.",
    }
    write_json(root / "setplan" / "set_plan.json", set_plan)
    eprint(f"Wrote {root / 'setplan' / 'set_plan.json'}")


def load_audio(path: Path, sr_target: int, rate: float) -> tuple[Any, int]:
    import numpy as np
    import soundfile as sf
    import librosa

    y, sr = sf.read(path, always_2d=True, dtype="float32")
    if sr != sr_target:
        channels = [librosa.resample(y[:, ch], orig_sr=sr, target_sr=sr_target) for ch in range(y.shape[1])]
        y = np.stack(channels, axis=1)
        sr = sr_target
    if y.shape[1] == 1:
        y = np.repeat(y, 2, axis=1)
    elif y.shape[1] > 2:
        y = y[:, :2]
    if abs(rate - 1.0) > 0.004:
        y = time_stretch_stereo(y, sr, rate)
    return y.astype("float32"), sr


def time_stretch_stereo(y: Any, sr: int, rate: float) -> Any:
    import numpy as np
    import librosa

    if shutil.which("rubberband"):
        try:
            import pyrubberband as pyrb
            return pyrb.time_stretch(y, sr, rate).astype("float32")
        except Exception as exc:
            eprint(f"rubberband stretch failed; falling back to librosa: {exc}")
    channels = [librosa.effects.time_stretch(y[:, ch], rate=rate) for ch in range(y.shape[1])]
    n = min(len(ch) for ch in channels)
    return np.stack([ch[:n] for ch in channels], axis=1).astype("float32")


def pad_to(y: Any, n: int) -> Any:
    import numpy as np

    if len(y) >= n:
        return y[:n]
    pad = np.zeros((n - len(y), y.shape[1]), dtype=y.dtype)
    return np.concatenate([y, pad], axis=0)


def equal_power(a: Any, b: Any) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    return a * np.cos(t * np.pi / 2.0) + b * np.sin(t * np.pi / 2.0)


def split_low(y: Any, sr: int, low_hz: float = 200.0) -> tuple[Any, Any]:
    from scipy.signal import butter, sosfilt

    sos = butter(4, low_hz, "lowpass", fs=sr, output="sos")
    low = sosfilt(sos, y, axis=0).astype("float32")
    return low, (y - low).astype("float32")


def bass_swap(a: Any, b: Any, sr: int) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    a_low, a_rest = split_low(a, sr)
    b_low, b_rest = split_low(b, sr)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    full_out = np.cos(t * np.pi / 2.0)
    full_in = np.sin(t * np.pi / 2.0)
    half = n // 2
    a_low_gain = np.ones((n, 1), dtype="float32")
    b_low_gain = np.zeros((n, 1), dtype="float32")
    if n - half > 0:
        tail = np.linspace(0.0, 1.0, n - half, dtype="float32")[:, None]
        a_low_gain[half:] = np.cos(tail * np.pi / 2.0)
        b_low_gain[half:] = np.sin(tail * np.pi / 2.0)
    return a_rest * full_out + b_rest * full_in + a_low * a_low_gain + b_low * b_low_gain


def double_drop_mix(a: Any, b: Any) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    a_gain = 0.82 - 0.28 * t
    b_gain = 0.72 + 0.18 * t
    return a * a_gain + b * b_gain


def drop_swap_mix(a: Any, b: Any) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    a_gain = np.cos(t * np.pi / 2.0)
    b_gain = np.minimum(1.0, np.sin(t * np.pi / 2.0) * 1.15)
    return a * a_gain + b * b_gain


def build_to_build_mix(a: Any, b: Any, sr: int) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    a_low, a_rest = split_low(a, sr)
    b_low, b_rest = split_low(b, sr)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    full_out = np.cos(t * np.pi / 2.0)
    full_in = np.sin(t * np.pi / 2.0)
    late = np.clip((t - 0.55) / 0.45, 0.0, 1.0)
    a_low_gain = np.cos(late * np.pi / 2.0)
    b_low_gain = np.sin(late * np.pi / 2.0)
    return a_rest * full_out * 0.92 + b_rest * full_in * 0.92 + a_low * a_low_gain + b_low * b_low_gain


def intro_over_drop_tail_mix(a: Any, b: Any, sr: int) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    a_low, a_rest = split_low(a, sr)
    b_low, b_rest = split_low(b, sr)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    a_out = np.cos(t * np.pi / 2.0)
    b_rest_in = np.sin(t * np.pi / 2.0) * 0.85
    late = np.clip((t - 0.62) / 0.38, 0.0, 1.0)
    a_low_gain = np.cos(late * np.pi / 2.0)
    b_low_gain = np.sin(late * np.pi / 2.0)
    return a_rest * a_out + b_rest * b_rest_in + a_low * a_low_gain + b_low * b_low_gain


def vocal_safe_blend(a: Any, b: Any, sr: int) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    a_low, a_rest = split_low(a, sr)
    b_low, b_rest = split_low(b, sr)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    a_out = np.cos(t * np.pi / 2.0)
    b_rest_in = np.sin(np.clip((t - 0.12) / 0.88, 0.0, 1.0) * np.pi / 2.0) * 0.78
    late = np.clip((t - 0.70) / 0.30, 0.0, 1.0)
    return a_rest * a_out + b_rest * b_rest_in + a_low * np.cos(late * np.pi / 2.0) + b_low * np.sin(late * np.pi / 2.0)


def loop_roll_mix(a: Any, b: Any, sr: int, bpm: float) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    beat_len = max(1, int((60.0 / max(60.0, bpm)) * sr))
    loop_len = min(max(1, beat_len), len(a))
    source = a[-loop_len:] if len(a) >= loop_len else pad_to(a, loop_len)
    repeats = int(np.ceil(n / loop_len))
    roll = np.tile(source, (repeats, 1))[:n]
    natural = pad_to(a, n)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    roll_in = np.clip((t - 0.35) / 0.25, 0.0, 1.0)
    a_layer = natural * (1.0 - roll_in) + roll * roll_in
    a_gain = np.cos(t * np.pi / 2.0) * 0.80
    b_gain = np.minimum(1.0, np.sin(t * np.pi / 2.0) * 1.08)
    gate = 0.72 + 0.28 * (np.sin(np.arange(n, dtype="float32")[:, None] / max(1, loop_len // 2) * np.pi) > 0).astype("float32")
    return a_layer * a_gain * gate + b * b_gain


def hard_cut_mix(a: Any, b: Any, sr: int) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    out = b.copy()
    xfade = min(n, max(1, int(0.10 * sr)))
    t = np.linspace(0.0, 1.0, xfade, dtype="float32")[:, None]
    out[:xfade] = a[:xfade] * (1.0 - t) + b[:xfade] * t
    return out


def reset_wash_mix(a: Any, b: Any, sr: int, bpm: float) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    t = np.linspace(0.0, 1.0, n, dtype="float32")[:, None]
    base = a * np.cos(t * np.pi / 2.0) * 0.75 + b * np.sin(t * np.pi / 2.0)
    delay = max(1, int((60.0 / max(60.0, bpm)) * sr))
    echo = np.zeros_like(base)
    if delay < n:
        echo[delay:] += a[:-delay] * (0.22 * (1.0 - t[delay:]))
    return base + echo


def backspin_brake_mix(a: Any, b: Any, sr: int, bpm: float) -> Any:
    import numpy as np

    n = max(len(a), len(b))
    a = pad_to(a, n)
    b = pad_to(b, n)
    spin_n = min(n, max(1, int((60.0 / max(60.0, bpm)) * 2.0 * sr)))
    spin_source = a[:spin_n][::-1]
    out = b.copy()
    t = np.linspace(0.0, 1.0, spin_n, dtype="float32")[:, None]
    out[:spin_n] = spin_source * np.cos(t * np.pi / 2.0) * 0.85 + b[:spin_n] * np.sin(t * np.pi / 2.0)
    return out


def echo_cut(a: Any, b: Any, sr: int, bpm: float) -> Any:
    import numpy as np

    base = equal_power(a, b)
    delay = max(1, int((60.0 / max(60.0, bpm)) * 0.5 * sr))
    echo = np.zeros_like(base)
    if delay < len(a):
        echo[delay:] += pad_to(a, len(base))[:-delay] * 0.25
    return base + echo


def normalize_audio(y: Any, sr: int, target_lufs: float) -> Any:
    import numpy as np

    peak = float(np.max(np.abs(y))) if y.size else 0.0
    if peak <= 1e-9:
        return y
    y = y / max(1.0, peak)
    try:
        import pyloudnorm as pyln
        meter = pyln.Meter(sr)
        loudness = meter.integrated_loudness(y)
        y = pyln.normalize.loudness(y, loudness, target_lufs)
    except Exception as exc:
        eprint(f"LUFS normalization skipped: {exc}")
    peak = float(np.max(np.abs(y))) if y.size else 0.0
    if peak > 0.98:
        y = y * (0.98 / peak)
    return y.astype("float32")


def transition_start_times(set_plan: dict[str, Any]) -> list[float]:
    elapsed = 0.0
    times: list[float] = []
    transitions = set_plan.get("transitions", [])
    tracks = set_plan.get("tracks", [])
    for idx, track in enumerate(tracks):
        if idx == 0:
            current_mixin = 0.0
        else:
            previous = transitions[idx - 1]
            current_mixin = float(previous.get("to_mixin_sec", 0.0)) - max(
                0.0,
                float(previous.get("incoming_delay_sec", 0.0) or 0.0),
            )
        if idx < len(transitions):
            elapsed += max(0.0, float(transitions[idx]["from_mixout_sec"]) - current_mixin)
            times.append(elapsed)
        else:
            elapsed += max(0.0, float(track.get("render_duration", 0.0)) - current_mixin)
    return times


def section_label(section: Any) -> str:
    return str(section or "").strip().lower().replace("-", "_").replace(" ", "_")


def is_pre_drop_section(section: Any) -> bool:
    label = section_label(section)
    return label.startswith(("pre_drop", "build", "buildup", "late_build", "late_pre_drop"))


def is_outro_blend_source(section: Any) -> bool:
    label = section_label(section)
    return (
        label.startswith(("outro", "break", "breakdown", "track_end", "late_safe"))
        or "outro" in label
        or "break" in label
    )


def is_intro_or_predrop_section(section: Any) -> bool:
    label = section_label(section)
    return label.startswith(("intro", "track_start", "pre_drop", "build", "buildup"))


def is_drop_section(section: Any) -> bool:
    label = section_label(section)
    return "drop" in label or "impact" in label or label.startswith("late_drop")


def is_unresolved_drop_cut_section(section: Any, notes: Any = "") -> bool:
    label = section_label(section)
    note_text = str(notes or "").lower()
    if "allow_unresolved_drop_cut" in note_text:
        return False
    if label.startswith(("completed_drop_tail", "post_drop", "postdrop")):
        return False
    unresolved_labels = {
        "drop",
        "drop_impact",
        "late_drop",
        "drop_tail",
        "second_drop_tail",
        "second_drop_impact",
        "active_drop",
    }
    return label in unresolved_labels or (
        "drop_tail" in label and "completed" not in label and "post" not in label
    )


def has_melodic_or_vocal_content(track: dict[str, Any] | None) -> bool:
    if not track:
        return False
    style = str(track.get("style_hint") or "").lower()
    role_tags = {str(tag).lower() for tag in track.get("role_tags", []) if tag is not None}
    melodic_roles = {
        "signature_vocal_anchor",
        "melodic_vocal_anchor",
        "melodic_heavy_opener",
        "melodic_metal_anchor",
        "same_key_illenium_bridge",
        "same_key_illenium_peak",
        "classic_bass_anthem",
        "mainstage_anthem",
        "anthem_reset",
        "finale_release",
    }
    return style == "melodic" or has_vocal_exit_risk(track) or bool(role_tags & melodic_roles)


def transition_has_manual_harmonic_clearance(trans: dict[str, Any]) -> bool:
    text = " ".join(
        str(trans.get(key, ""))
        for key in ["target_alignment", "notes"]
    ).lower()
    return any(token in text for token in [
        "allow_distant_key",
        "allow_key_clash",
        "harmonic_reset_ok",
        "percussive_cut",
        "no_melodic_overlap",
        "key_clash_accepted",
    ])


def harmonic_findings(
    a_track: dict[str, Any] | None,
    b_track: dict[str, Any] | None,
    trans: dict[str, Any],
    prefix: str,
) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    if not a_track or not b_track:
        return errors, warnings
    a_key = str(a_track.get("camelot") or "")
    b_key = str(b_track.get("camelot") or "")
    distance = camelot_distance(a_key, b_key)
    relation = harmonic_label(distance)
    ttype = str(trans.get("type") or "")
    try:
        duration_beats = int(trans.get("duration_beats", 0) or 0)
    except (TypeError, ValueError):
        duration_beats = 0
    melodic_overlap_types = {
        "outro_intro_blend",
        "vocal_outro_instrumental_intro",
        "bass_swap",
        "build_to_drop",
        "build_to_build_drop",
        "intro_over_drop_tail",
        "double_drop",
        "drop_swap",
        "loop_roll_drop",
    }
    reset_types = {"echo_reset", "tempo_transition", "backspin_brake", "hard_cut_on_one", "fallback_crossfade"}
    has_melody = has_melodic_or_vocal_content(a_track) or has_melodic_or_vocal_content(b_track)
    long_overlap = ttype in melodic_overlap_types or (duration_beats >= 32 and ttype not in reset_types)
    manual_clearance = transition_has_manual_harmonic_clearance(trans)
    detail = f"{a_key or '?'} -> {b_key or '?'} ({relation}, distance {distance})"

    if distance >= 99:
        warnings.append(
            f"{prefix}: unknown key relationship: {detail}. "
            "Treat key as a decision factor when reliable key data is available."
        )
    elif distance >= 3 and long_overlap and has_melody and not manual_clearance:
        errors.append(
            f"{prefix}: distant key melodic/vocal overlap: {detail}. "
            "Key is not a hard rule, but distant-key melody/vocal overlaps usually sound bad; "
            "reorder, use a short echo/filter reset, or mark no_melodic_overlap/allow_distant_key after listening."
        )
    elif distance >= 3:
        warnings.append(
            f"{prefix}: distant key transition: {detail}. "
            "Keep it short or reset/filter so melodic material does not overlap."
        )
    elif distance == 2 and long_overlap and has_melody:
        warnings.append(
            f"{prefix}: near-but-not-ideal key for melodic/vocal overlap: {detail}. "
            "Usable with care; avoid long vocal or lead-melody overlap unless auditioned."
        )
    return errors, warnings


def transition_audio_span_findings(
    a_track: dict[str, Any] | None,
    b_track: dict[str, Any] | None,
    trans: dict[str, Any],
    prefix: str,
) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    try:
        duration_sec = float(trans.get("duration_sec", 0.0) or 0.0)
        from_mixout = float(trans.get("from_mixout_sec", 0.0) or 0.0)
        to_mixin = float(trans.get("to_mixin_sec", 0.0) or 0.0)
    except (TypeError, ValueError):
        return errors, warnings
    if duration_sec <= 0:
        return errors, warnings

    ttype = str(trans.get("type") or "")
    if a_track:
        a_duration = float(a_track.get("render_duration", 0.0) or 0.0)
        a_remaining = max(0.0, a_duration - from_mixout)
        if ttype == "hard_cut_on_one":
            if a_remaining < 0.10:
                warnings.append(
                    f"{prefix}: hard_cut_on_one has only {a_remaining:.2f}s of A audio before the cut. "
                    "Confirm the one-beat impact still feels intentional."
                )
        elif a_remaining + 0.05 < duration_sec:
            errors.append(
                f"{prefix}: transition has only {a_remaining:.2f}s of real A audio for a "
                f"{duration_sec:.2f}s transition. Rendering would pad silence; move the mix-out earlier "
                "or use a true hard cut."
            )

    if b_track:
        b_duration = float(b_track.get("render_duration", 0.0) or 0.0)
        b_remaining = max(0.0, b_duration - to_mixin)
        if b_remaining + 0.05 < duration_sec:
            errors.append(
                f"{prefix}: transition has only {b_remaining:.2f}s of real B audio for a "
                f"{duration_sec:.2f}s transition. Move the mix-in earlier or choose another cue."
            )
    return errors, warnings


def transition_semantic_findings(set_plan: dict[str, Any]) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    tracks_by_id = {track.get("track_id"): track for track in set_plan.get("tracks", []) if isinstance(track, dict)}
    for idx, trans in enumerate(set_plan.get("transitions", []), start=1):
        ttype = str(trans.get("type", ""))
        from_id = trans.get("from", "A")
        to_id = trans.get("to", "B")
        a_track = tracks_by_id.get(from_id)
        b_track = tracks_by_id.get(to_id)
        from_section = trans.get("from_section", "")
        to_section = trans.get("to_section", "")
        duration_sec = float(trans.get("duration_sec", 0.0) or 0.0)
        duration_beats = int(trans.get("duration_beats", 32) or 32)
        prefix = f"{idx:02d} {from_id} -> {to_id}"

        if is_unresolved_drop_cut_section(from_section, trans.get("notes", "")):
            errors.append(
                f"{prefix}: transition starts from unresolved A drop section {from_section or '?'}. "
                "Move the exit to post_drop_break/outro/completed_drop_tail, or add "
                "allow_unresolved_drop_cut only when the user explicitly approves that aggressive cut."
            )
        if a_track:
            vocal_errors, vocal_warnings = vocal_exit_findings(a_track, trans, prefix)
            errors.extend(vocal_errors)
            warnings.extend(vocal_warnings)
        harmonic_errors, harmonic_warnings = harmonic_findings(a_track, b_track, trans, prefix)
        errors.extend(harmonic_errors)
        warnings.extend(harmonic_warnings)
        span_errors, span_warnings = transition_audio_span_findings(a_track, b_track, trans, prefix)
        errors.extend(span_errors)
        warnings.extend(span_warnings)

        if ttype in {"build_to_drop", "build_to_build_drop"}:
            if not is_pre_drop_section(from_section) or not is_pre_drop_section(to_section):
                errors.append(
                    f"{prefix}: {ttype} requires A pre_drop/build and B pre_drop/build, "
                    f"got A {from_section or '?'} -> B {to_section or '?'}."
                )
            if a_track and b_track and (
                not reliable_predrop(a_track, duration_beats, duration_sec)
                or not reliable_predrop(b_track, duration_beats, duration_sec)
            ):
                errors.append(f"{prefix}: {ttype} requires reliable pre-drop cue points on both tracks.")
        elif ttype in {"outro_intro_blend", "vocal_outro_instrumental_intro"}:
            if not is_outro_blend_source(from_section) or not is_intro_or_predrop_section(to_section):
                warnings.append(
                    f"{prefix}: {ttype} usually expects A outro/break into B intro/pre_drop, "
                    f"got A {from_section or '?'} -> B {to_section or '?'}."
                )
            if ttype == "vocal_outro_instrumental_intro" and b_track and not has_intro_space(b_track, duration_sec):
                warnings.append(f"{prefix}: vocal_outro_instrumental_intro is safer when B has a clean intro section.")
        elif ttype in {"drop_swap", "hard_cut_on_one"}:
            if not is_drop_section(from_section) or not is_drop_section(to_section):
                warnings.append(
                    f"{prefix}: {ttype} usually expects A drop/drop_tail into B drop_impact, "
                    f"got A {from_section or '?'} -> B {to_section or '?'}."
                )
            if ttype == "hard_cut_on_one" and b_track and not reliable_drop(b_track, MIN_HIGH_RISK_CUE_CONFIDENCE):
                errors.append(f"{prefix}: hard_cut_on_one requires a high-confidence B drop cue.")
        elif ttype == "intro_over_drop_tail":
            if not is_drop_section(from_section) or not is_intro_or_predrop_section(to_section):
                warnings.append(
                    f"{prefix}: intro_over_drop_tail usually expects A drop/drop_tail into B intro/pre_drop, "
                    f"got A {from_section or '?'} -> B {to_section or '?'}."
                )
            if a_track and not drop_tail_available(a_track, duration_sec):
                errors.append(f"{prefix}: intro_over_drop_tail requires a usable A drop tail.")
            if b_track and not has_intro_space(b_track, duration_sec):
                warnings.append(f"{prefix}: intro_over_drop_tail is safer when B has a clean intro section.")
        elif ttype in {"loop_roll_drop", "backspin_brake"}:
            if not (is_drop_section(from_section) or is_outro_blend_source(from_section)) or not (is_pre_drop_section(to_section) or is_drop_section(to_section)):
                warnings.append(
                    f"{prefix}: {ttype} usually expects A drop/outro/break into B pre_drop/drop_impact, "
                    f"got A {from_section or '?'} -> B {to_section or '?'}."
                )
            if b_track and not reliable_drop(b_track, MIN_HIGH_RISK_CUE_CONFIDENCE):
                errors.append(f"{prefix}: {ttype} requires a high-confidence B drop cue.")
            if ttype == "loop_roll_drop" and a_track and not drop_tail_available(a_track, duration_sec):
                errors.append(f"{prefix}: loop_roll_drop requires a usable A drop tail.")
        elif ttype in {"breakdown_reset", "tempo_transition"}:
            if not is_outro_blend_source(from_section) or not (is_intro_or_predrop_section(to_section) or is_drop_section(to_section)):
                warnings.append(
                    f"{prefix}: {ttype} usually expects A breakdown/outro into B intro/pre_drop/drop, "
                    f"got A {from_section or '?'} -> B {to_section or '?'}."
                )
            if a_track and not has_reset_space(a_track, duration_sec):
                warnings.append(f"{prefix}: {ttype} is safer when A has a clean breakdown or outro reset space.")
        elif ttype == "double_drop":
            if a_track and not reliable_drop(a_track, MIN_HIGH_RISK_CUE_CONFIDENCE):
                errors.append(f"{prefix}: double_drop requires a high-confidence A drop cue.")
            if b_track and not reliable_drop(b_track, MIN_HIGH_RISK_CUE_CONFIDENCE):
                errors.append(f"{prefix}: double_drop requires a high-confidence B drop cue.")
        elif ttype in {"acapella_stem_bridge", "acapella_hook_bridge", "mashup_layering"}:
            errors.append(
                f"{prefix}: {ttype} requires clean stems or explicit layer assets; "
                "the full-mix renderer must not auto-fallback for this transition."
            )
        elif ttype in {"same_song_remix_pivot", "anthem_mashup_reset", "heavy_micro_run"}:
            errors.append(
                f"{prefix}: {ttype} is a higher-level festival-edit planning intent; "
                "resolve it to a renderable transition type before full-mix rendering."
            )
    return errors, warnings


def transition_intent_warnings(
    a_track: dict[str, Any] | None,
    b_track: dict[str, Any] | None,
    trans: dict[str, Any],
) -> list[str]:
    warnings: list[str] = []
    ttype = str(trans.get("type") or "")
    from_section = trans.get("from_section", "")
    to_section = trans.get("to_section", "")
    duration_beats = int(trans.get("duration_beats", 0) or 0)
    notes = str(trans.get("notes") or "").lower()

    if duration_beats <= 0 or duration_beats % 4:
        warnings.append("duration is not aligned to a 4-beat grid")
    elif duration_beats not in {4, 8, 16, 32, 64, 96, 128}:
        warnings.append("duration is phrase-like but unusual; listen before trusting it")

    if ttype in HIGH_RISK_TRANSITION_TYPES and "manual_listened_ok" not in notes:
        warnings.append("high-risk live-style move requires snippet listening before final delivery")

    if ttype in {"outro_intro_blend", "vocal_outro_instrumental_intro"} and duration_beats < 32:
        warnings.append("blend is short for an outro/intro handoff; it may feel like a fade instead of a mix")

    if ttype in {"double_drop", "drop_swap"}:
        if a_track and has_melodic_or_vocal_content(a_track) and not transition_has_manual_harmonic_clearance(trans):
            warnings.append("drop-layered transition contains melodic/vocal material; check for hook or lead clash")
        if b_track and has_melodic_or_vocal_content(b_track) and not transition_has_manual_harmonic_clearance(trans):
            warnings.append("incoming drop may contain melody/vocal; check the overlap before keeping the move")

    if ttype in LOW_END_MANAGED_TRANSITION_TYPES:
        if not (
            is_outro_blend_source(from_section)
            or is_pre_drop_section(from_section)
            or is_drop_section(from_section)
        ):
            warnings.append("A-side section does not clearly support a controlled low-end handoff")
    elif ttype not in RESET_TRANSITION_TYPES:
        warnings.append("transition type has no explicit low-end handoff model; verify kick/sub does not stack")

    if ttype == "fallback_crossfade":
        warnings.append("fallback crossfade means the planner lacked confidence; inspect cue points and ordering")

    if to_section in {"track_start", "intro"} and ttype in HIGH_RISK_TRANSITION_TYPES:
        warnings.append("high-risk transition lands before a clearly salient B section")

    return warnings


def transition_audit_records(set_plan: dict[str, Any]) -> list[dict[str, Any]]:
    tracks_by_id = {track.get("track_id"): track for track in set_plan.get("tracks", []) if isinstance(track, dict)}
    records: list[dict[str, Any]] = []
    for idx, trans in enumerate(set_plan.get("transitions", []), start=1):
        from_id = trans.get("from")
        to_id = trans.get("to")
        a_track = tracks_by_id.get(from_id)
        b_track = tracks_by_id.get(to_id)
        pair_plan = {
            "tracks": [track for track in [a_track, b_track] if track],
            "transitions": [trans],
        }
        errors, warnings = transition_semantic_findings(pair_plan)
        warnings.extend(transition_intent_warnings(a_track, b_track, trans))

        score = 100 - len(errors) * 30 - len(warnings) * 8
        if str(trans.get("type") or "") in HIGH_RISK_TRANSITION_TYPES:
            score -= 6
        if str(trans.get("type") or "") == "fallback_crossfade":
            score -= 8
        score = max(0, min(100, score))

        if errors or score < 60:
            status = "fail"
        elif warnings or score < 82 or str(trans.get("type") or "") in HIGH_RISK_TRANSITION_TYPES:
            status = "review"
        else:
            status = "pass"

        records.append({
            "index": idx,
            "from": from_id,
            "to": to_id,
            "type": trans.get("type"),
            "status": status,
            "score": score,
            "from_section": trans.get("from_section"),
            "to_section": trans.get("to_section"),
            "duration_beats": trans.get("duration_beats"),
            "duration_sec": trans.get("duration_sec"),
            "errors": errors,
            "warnings": warnings,
            "recommended_action": recommended_transition_action(status, errors, warnings, trans),
        })
    return records


def recommended_transition_action(
    status: str,
    errors: list[str],
    warnings: list[str],
    trans: dict[str, Any],
) -> str:
    text = " ".join(errors + warnings).lower()
    if status == "pass":
        return "Keep the transition; still listen to the snippet as the final check."
    if "vocal" in text or "lyric" in text:
        return "Move the A exit to a verified vocal phrase end, or mark manual_vocal_ok only after listening."
    if "distant key" in text or "key" in text:
        return "Use a shorter echo/filter reset, reorder the pair, or mark no_melodic_overlap only after listening."
    if "unresolved" in text or "active section" in text:
        return "Let the A drop or phrase resolve, then exit from post-drop break, outro, or completed_drop_tail."
    if "pre-drop" in text or "cue" in text:
        return "Inspect drop_candidates and rebuild the cue map before using this transition type."
    if "low-end" in text or "sub" in text or "kick" in text:
        return "Use an EQ/bass-swap handoff or reset so only one track owns the sub during the switch."
    if str(trans.get("type") or "") in HIGH_RISK_TRANSITION_TYPES:
        return "Listen to the transition snippet; keep only if the impact lands cleanly on the phrase boundary."
    return "Listen to the snippet, then adjust cue points, transition type, or ordering before final delivery."


def write_transition_audit(root: Path, set_plan: dict[str, Any]) -> dict[str, Any]:
    records = transition_audit_records(set_plan)
    fail_count = sum(1 for record in records if record["status"] == "fail")
    review_count = sum(1 for record in records if record["status"] == "review")
    pass_count = sum(1 for record in records if record["status"] == "pass")
    mean_score = round(sum(float(record["score"]) for record in records) / max(1, len(records)), 2)
    overall_status = "fail" if fail_count else ("review" if review_count else "pass")
    report = {
        "overall_status": overall_status,
        "mean_score": mean_score,
        "summary": {
            "pass": pass_count,
            "review": review_count,
            "fail": fail_count,
        },
        "dj_practice_basis": [
            "beat grid and phrase alignment before effect choice",
            "switch points should land on structural novelty and a section that can stand on its own",
            "EQ/fader/low-end handoff is part of the transition, not post-processing",
            "high-risk moves require listening to transition snippets before final delivery",
        ],
        "transitions": records,
    }
    write_json(root / "setplan" / "transition_audit.json", report)
    write_transition_audit_markdown(root / "setplan" / "transition_audit.md", report)
    return report


def write_transition_audit_markdown(path: Path, report: dict[str, Any]) -> None:
    lines = [
        "# Transition Audit",
        "",
        f"Overall status: {report['overall_status']}",
        f"Mean score: {report['mean_score']}",
        "",
        "Summary:",
        f"- pass: {report['summary']['pass']}",
        f"- review: {report['summary']['review']}",
        f"- fail: {report['summary']['fail']}",
        "",
        "DJ practice basis:",
    ]
    for item in report["dj_practice_basis"]:
        lines.append(f"- {item}")
    lines.append("")
    for record in report["transitions"]:
        lines.extend([
            f"## {record['index']:02d}. {record['from']} -> {record['to']}",
            "",
            f"- status: {record['status']}",
            f"- score: {record['score']}",
            f"- type: {record['type']}",
            f"- sections: A {record['from_section']} -> B {record['to_section']}",
            f"- duration: {record['duration_beats']} beats / {record['duration_sec']} sec",
        ])
        if record["errors"]:
            lines.append("- errors:")
            lines.extend(f"  - {item}" for item in record["errors"])
        if record["warnings"]:
            lines.append("- warnings:")
            lines.extend(f"  - {item}" for item in record["warnings"])
        lines.append(f"- recommended action: {record['recommended_action']}")
        lines.append("")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="utf-8")


def audit_transitions(args: argparse.Namespace) -> None:
    root = Path(args.project).resolve()
    plan_path = root / "setplan" / "set_plan.json"
    if not plan_path.exists():
        raise SystemExit("Missing setplan/set_plan.json. Run plan first.")
    report = write_transition_audit(root, load_json(plan_path))
    print(json.dumps({
        "overall_status": report["overall_status"],
        "mean_score": report["mean_score"],
        "summary": report["summary"],
        "json": str(root / "setplan" / "transition_audit.json"),
        "markdown": str(root / "setplan" / "transition_audit.md"),
    }, indent=2))


def write_transition_snippets(render_dir: Path, out_name: str, set_plan: dict[str, Any], audio_path: Path, *, pre_sec: float = 8.0, duration_sec: float = 32.0) -> None:
    ffmpeg = require_bin("ffmpeg")
    if not ffmpeg:
        eprint("Skipping transition snippets because ffmpeg is unavailable.")
        return
    transitions = set_plan.get("transitions", [])
    if not transitions:
        return
    snippet_dir = render_dir / f"{out_name}_transition_snippets"
    snippet_dir.mkdir(parents=True, exist_ok=True)
    manifest = ["Transition Snippets", ""]
    for idx, (trans, transition_at) in enumerate(zip(transitions, transition_start_times(set_plan)), start=1):
        start = max(0.0, transition_at - pre_sec)
        label = slugify(f"{idx:02d}_{trans.get('type', 'transition')}_{trans.get('from', 'A')}_to_{trans.get('to', 'B')}", 150)
        label = re.sub(r"\s+", "_", label)
        out_path = snippet_dir / f"{label}.mp3"
        run([
            ffmpeg,
            "-y",
            "-loglevel", "error",
            "-ss", f"{start:.3f}",
            "-i", str(audio_path),
            "-t", f"{duration_sec:.3f}",
            "-c:a", "libmp3lame",
            "-b:a", "320k",
            str(out_path),
        ])
        mm = int(transition_at // 60)
        ss = int(transition_at % 60)
        manifest.append(
            f"{idx:02d}. {mm:02d}:{ss:02d} {trans.get('type', 'transition')} "
            f"A {trans.get('from_section', '?')} -> B {trans.get('to_section', '?')} | {out_path.name}"
        )
    (snippet_dir / "manifest.txt").write_text("\n".join(manifest) + "\n", encoding="utf-8")
    eprint(f"Wrote transition snippets under {snippet_dir}")


def render(args: argparse.Namespace) -> None:
    import numpy as np
    import soundfile as sf

    root = Path(args.project).resolve()
    plan_path = root / "setplan" / "set_plan.json"
    if not plan_path.exists():
        raise SystemExit("Missing setplan/set_plan.json. Run plan first.")
    set_plan = load_json(plan_path)
    tracks = set_plan["tracks"]
    transitions = set_plan.get("transitions", [])
    if not tracks:
        raise SystemExit("Set plan has no tracks.")

    audit_report = write_transition_audit(root, set_plan)
    eprint(
        "Transition audit: "
        f"{audit_report['overall_status']} "
        f"(mean score {audit_report['mean_score']}, "
        f"pass/review/fail {audit_report['summary']['pass']}/"
        f"{audit_report['summary']['review']}/"
        f"{audit_report['summary']['fail']})"
    )

    errors, warnings = transition_semantic_findings(set_plan)
    for warning in warnings:
        eprint(f"Planning warning: {warning}")
    if errors:
        for error in errors:
            eprint(f"Planning error: {error}")
        raise SystemExit("Invalid set plan: fix transition semantics before rendering.")
    if warnings:
        set_plan["planning_warnings"] = warnings

    cache: dict[str, Any] = {}

    def get_track(track: dict[str, Any]) -> Any:
        tid = track["track_id"]
        if tid not in cache:
            audio_path = root / track["path"]
            cache[tid] = load_audio(audio_path, DEFAULT_SR, float(track.get("playback_rate", 1.0)))[0]
        return cache[tid]

    parts = []
    if not transitions:
        parts.append(get_track(tracks[0]))
    else:
        first_audio = get_track(tracks[0])
        first_end = int(transitions[0]["from_mixout_sec"] * DEFAULT_SR)
        parts.append(first_audio[:first_end])
        for idx, trans in enumerate(transitions):
            a_track = tracks[idx]
            b_track = tracks[idx + 1]
            a = get_track(a_track)
            b = get_track(b_track)
            n = max(1, int(float(trans["duration_sec"]) * DEFAULT_SR))
            a_start = max(0, int(float(trans["from_mixout_sec"]) * DEFAULT_SR))
            b_start = max(0, int(float(trans["to_mixin_sec"]) * DEFAULT_SR))
            a_seg = pad_to(a[a_start:a_start + n], n)
            b_seg = pad_to(b[b_start:b_start + n], n)
            ttype = trans.get("type", "fallback_crossfade")
            if ttype in {"bass_swap", "long_blend_eq", "outro_intro_blend", "build_to_drop"}:
                mixed = bass_swap(a_seg, b_seg, DEFAULT_SR)
            elif ttype == "build_to_build_drop":
                mixed = build_to_build_mix(a_seg, b_seg, DEFAULT_SR)
            elif ttype == "vocal_outro_instrumental_intro":
                mixed = vocal_safe_blend(a_seg, b_seg, DEFAULT_SR)
            elif ttype == "intro_over_drop_tail":
                mixed = intro_over_drop_tail_mix(a_seg, b_seg, DEFAULT_SR)
            elif ttype == "double_drop":
                mixed = double_drop_mix(a_seg, b_seg)
            elif ttype == "drop_swap":
                mixed = drop_swap_mix(a_seg, b_seg)
            elif ttype == "loop_roll_drop":
                mixed = loop_roll_mix(a_seg, b_seg, DEFAULT_SR, float(a_track.get("effective_bpm", 140.0)))
            elif ttype == "hard_cut_on_one":
                mixed = hard_cut_mix(a_seg, b_seg, DEFAULT_SR)
            elif ttype in {"breakdown_reset", "tempo_transition"}:
                mixed = reset_wash_mix(a_seg, b_seg, DEFAULT_SR, float(a_track.get("effective_bpm", 140.0)))
            elif ttype == "backspin_brake":
                mixed = backspin_brake_mix(a_seg, b_seg, DEFAULT_SR, float(a_track.get("effective_bpm", 140.0)))
            elif ttype == "echo_cut":
                mixed = echo_cut(a_seg, b_seg, DEFAULT_SR, float(a_track.get("effective_bpm", 140.0)))
            elif ttype == "echo_reset":
                mixed = echo_cut(a_seg, b_seg, DEFAULT_SR, float(a_track.get("effective_bpm", 140.0)))
            else:
                mixed = equal_power(a_seg, b_seg)
            parts.append(mixed.astype("float32"))
            b_after = b_start + n
            if idx + 1 < len(transitions):
                b_until = int(float(transitions[idx + 1]["from_mixout_sec"]) * DEFAULT_SR)
            else:
                b_until = len(b)
            if b_until > b_after:
                parts.append(b[b_after:b_until])

    output = np.concatenate([p for p in parts if len(p)], axis=0).astype("float32")
    target_lufs = float(args.target_lufs if args.target_lufs is not None else set_plan.get("target_lufs", -14.0))
    output = normalize_audio(output, DEFAULT_SR, target_lufs)
    render_dir = root / "render"
    render_dir.mkdir(parents=True, exist_ok=True)
    out_name = slugify(args.output_name or "bass_set")
    wav_path = render_dir / f"{out_name}.wav"
    mp3_path = render_dir / f"{out_name}.mp3"
    sf.write(wav_path, output, DEFAULT_SR, subtype="PCM_24")
    if require_bin("ffmpeg"):
        run(["ffmpeg", "-y", "-i", str(wav_path), "-b:a", "320k", str(mp3_path)])
    write_tracklist(render_dir / f"{out_name}_tracklist.txt", set_plan)
    if not getattr(args, "no_transition_snippets", False):
        write_transition_snippets(render_dir, out_name, set_plan, mp3_path if mp3_path.exists() else wav_path)
    eprint(f"Wrote {wav_path}")
    if mp3_path.exists():
        eprint(f"Wrote {mp3_path}")


def write_tracklist(path: Path, set_plan: dict[str, Any]) -> None:
    lines = ["Bass Set Maker Tracklist", ""]
    elapsed = 0.0
    transitions = set_plan.get("transitions", [])
    for idx, track in enumerate(set_plan.get("tracks", []), start=1):
        mm = int(elapsed // 60)
        ss = int(elapsed % 60)
        lines.append(f"{idx:02d}. {mm:02d}:{ss:02d} - {track['title']} | {track.get('effective_bpm')} BPM | {track.get('camelot', '')} | energy {track.get('energy')}")
        if idx - 1 < len(transitions):
            current_mixin = 0.0 if idx == 1 else float(transitions[idx - 2].get("to_mixin_sec", 0.0))
            elapsed += max(0.0, float(transitions[idx - 1]["from_mixout_sec"]) - current_mixin)
        else:
            current_mixin = 0.0 if idx == 1 else float(transitions[idx - 2].get("to_mixin_sec", 0.0))
            elapsed += max(0.0, float(track.get("render_duration", 0)) - current_mixin)
    lines.append("")
    lines.append("Transitions:")
    for trans in transitions:
        lines.append(
            f"- {trans['from']} -> {trans['to']}: {trans['type']}, {trans['duration_beats']} beats, "
            f"A {trans.get('from_section', '?')} @{trans.get('from_mixout_sec')}s -> "
            f"B {trans.get('to_section', '?')} @{trans.get('to_mixin_sec')}s. "
            f"{trans.get('target_alignment', '')}. {trans.get('notes', '')}"
        )
    warnings = set_plan.get("planning_warnings", [])
    if warnings:
        lines.append("")
        lines.append("Planning Warnings:")
        for warning in warnings:
            lines.append(f"- {warning}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def qc(args: argparse.Namespace) -> None:
    import numpy as np
    import soundfile as sf

    root = Path(args.project).resolve()
    render_dir = root / "render"
    wav_path = Path(args.audio) if args.audio else render_dir / f"{args.output_name}.wav"
    if not wav_path.exists():
        raise SystemExit(f"Missing rendered WAV: {wav_path}")
    y, sr = sf.read(wav_path, always_2d=True, dtype="float32")
    peak = float(np.max(np.abs(y))) if y.size else 0.0
    duration = len(y) / float(sr)
    silent_ratio = float(np.mean(np.max(np.abs(y), axis=1) < 10 ** (-60 / 20))) if y.size else 1.0
    lufs = None
    try:
        import pyloudnorm as pyln
        meter = pyln.Meter(sr)
        lufs = float(meter.integrated_loudness(y))
    except Exception:
        pass
    report = {
        "audio": str(wav_path),
        "sample_rate": sr,
        "duration_sec": round(duration, 3),
        "peak_abs": round(peak, 6),
        "clipping_risk": peak >= 0.999,
        "integrated_lufs": round(lufs, 3) if lufs is not None else None,
        "silent_sample_ratio_below_minus_60db": round(silent_ratio, 6),
        "status": "pass" if peak < 0.999 and silent_ratio < 0.05 else "review",
    }
    out = render_dir / f"{wav_path.stem}_qc.json"
    write_json(out, report)
    print(json.dumps(report, indent=2))


def doctor(args: argparse.Namespace) -> None:
    checks = {
        "python": sys.version.split()[0],
        "ffmpeg": require_bin("ffmpeg") or "missing",
        "yt-dlp": require_bin("yt-dlp") or "missing",
        "rubberband": require_bin("rubberband") or "missing optional",
    }
    modules = ["numpy", "scipy", "soundfile", "librosa", "pyloudnorm", "pedalboard"]
    print("Environment:")
    for key, value in checks.items():
        print(f"- {key}: {value}")
    print("Python packages:")
    for module in modules:
        try:
            mod = __import__(module)
            print(f"- {module}: {getattr(mod, '__version__', 'installed')}")
        except ImportError:
            print(f"- {module}: missing")
    print("Optional advanced packages:")
    for module in ["torch", "demucs", "essentia", "allin1", "pyrubberband"]:
        try:
            mod = __import__(module)
            print(f"- {module}: {getattr(mod, '__version__', 'installed')}")
        except Exception as exc:
            print(f"- {module}: unavailable ({exc.__class__.__name__})")


def synth_track(path: Path, bpm: float, freq: float, duration: float, heavy: bool) -> None:
    import numpy as np
    import soundfile as sf

    sr = DEFAULT_SR
    t = np.arange(int(duration * sr), dtype="float32") / sr
    y = 0.04 * np.sin(2 * np.pi * freq * t)
    spb = 60.0 / bpm
    for beat in np.arange(0, duration, spb):
        start = int(beat * sr)
        length = min(int(0.16 * sr), len(y) - start)
        if length > 0:
            env = np.exp(-np.linspace(0, 8, length))
            y[start:start + length] += (0.7 if heavy else 0.45) * np.sin(2 * np.pi * 55 * np.arange(length) / sr) * env
    drop_start = int(duration * 0.35 * sr)
    wobble = np.sin(2 * np.pi * (3.0 if heavy else 1.5) * t)
    y[drop_start:] += (0.24 if heavy else 0.13) * np.sin(2 * np.pi * (freq / 2) * t[drop_start:]) * wobble[drop_start:]
    stereo = np.stack([y, y], axis=1)
    peak = np.max(np.abs(stereo))
    if peak > 0:
        stereo = stereo / peak * 0.8
    sf.write(path, stereo.astype("float32"), sr)


def selftest_vocal_exit_guard() -> None:
    vocal_track = {
        "track_id": "A",
        "title": "Melodic Vocal feat Singer - Test",
        "style_hint": "melodic",
        "render_duration": 70.0,
        "segments": [
            {"label": "intro", "start": 0.0, "end": 8.0},
            {"label": "break", "start": 8.0, "end": 52.0},
            {"label": "outro", "start": 52.0, "end": 70.0},
        ],
    }
    incoming_track = {
        "track_id": "B",
        "title": "Incoming Instrumental",
        "render_duration": 60.0,
        "segments": [{"label": "intro", "start": 0.0, "end": 16.0}],
    }
    base_transition = {
        "from": "A",
        "to": "B",
        "type": "outro_intro_blend",
        "duration_sec": 8.0,
        "duration_beats": 16,
        "from_section": "break",
        "to_section": "intro",
        "from_mixout_sec": 24.0,
        "to_mixin_sec": 0.0,
    }
    unsafe_plan = {"tracks": [vocal_track, incoming_track], "transitions": [base_transition]}
    errors, _warnings = transition_semantic_findings(unsafe_plan)
    if not any("vocal/melodic track exits from the middle of a break" in error for error in errors):
        raise AssertionError("vocal exit guard did not reject a mid-break vocal cut")

    cleared_transition = dict(base_transition)
    cleared_transition["notes"] = "vocal_phrase_end"
    cleared_plan = {"tracks": [vocal_track, incoming_track], "transitions": [cleared_transition]}
    cleared_errors, _cleared_warnings = transition_semantic_findings(cleared_plan)
    if cleared_errors:
        raise AssertionError(f"vocal exit guard rejected a manually cleared vocal exit: {cleared_errors}")


def selftest_harmonic_key_guard() -> None:
    vocal_a = {
        "track_id": "A",
        "title": "Vocal Anchor feat Singer",
        "style_hint": "melodic",
        "camelot": "2A",
        "render_duration": 80.0,
        "segments": [{"label": "outro", "start": 70.0, "end": 80.0}],
    }
    melodic_b = {
        "track_id": "B",
        "title": "Melodic Incoming",
        "style_hint": "melodic",
        "camelot": "7A",
        "render_duration": 80.0,
        "segments": [{"label": "intro", "start": 0.0, "end": 16.0}],
    }
    long_blend = {
        "from": "A",
        "to": "B",
        "type": "outro_intro_blend",
        "duration_sec": 13.0,
        "duration_beats": 32,
        "from_section": "outro",
        "to_section": "intro",
        "from_mixout_sec": 79.5,
        "to_mixin_sec": 0.0,
    }
    unsafe_plan = {"tracks": [vocal_a, melodic_b], "transitions": [long_blend]}
    errors, _warnings = transition_semantic_findings(unsafe_plan)
    if not any("distant key melodic/vocal overlap" in error for error in errors):
        raise AssertionError("harmonic guard did not reject distant-key melodic overlap")

    short_reset = dict(long_blend)
    short_reset.update({
        "type": "echo_reset",
        "duration_sec": 3.25,
        "duration_beats": 8,
        "from_mixout_sec": 76.75,
        "target_alignment": "short reset with no_melodic_overlap",
        "notes": "no_melodic_overlap manual_vocal_ok",
    })
    reset_plan = {"tracks": [vocal_a, melodic_b], "transitions": [short_reset]}
    reset_errors, _reset_warnings = transition_semantic_findings(reset_plan)
    if reset_errors:
        raise AssertionError(f"harmonic guard rejected a manually cleared short distant-key reset: {reset_errors}")


def selftest_transition_audio_span_guard() -> None:
    outgoing_track = {
        "track_id": "A",
        "title": "Outgoing Instrumental",
        "style_hint": "heavy",
        "camelot": "4A",
        "render_duration": 100.0,
        "segments": [{"label": "outro", "start": 88.0, "end": 100.0}],
    }
    incoming_track = {
        "track_id": "B",
        "title": "Incoming Instrumental",
        "style_hint": "heavy",
        "camelot": "4A",
        "render_duration": 100.0,
        "segments": [{"label": "intro", "start": 0.0, "end": 16.0}],
    }
    base_transition = {
        "from": "A",
        "to": "B",
        "type": "echo_reset",
        "duration_sec": 8.0,
        "duration_beats": 16,
        "from_section": "outro_final_tail",
        "to_section": "intro",
        "from_mixout_sec": 99.5,
        "to_mixin_sec": 0.0,
    }
    unsafe_plan = {"tracks": [outgoing_track, incoming_track], "transitions": [base_transition]}
    errors, _warnings = transition_semantic_findings(unsafe_plan)
    if not any("Rendering would pad silence" in error for error in errors):
        raise AssertionError("audio span guard did not reject an underfilled transition tail")

    safe_transition = dict(base_transition)
    safe_transition["from_mixout_sec"] = 92.0
    safe_plan = {"tracks": [outgoing_track, incoming_track], "transitions": [safe_transition]}
    safe_errors, _safe_warnings = transition_semantic_findings(safe_plan)
    if safe_errors:
        raise AssertionError(f"audio span guard rejected a full-length transition span: {safe_errors}")


def clear_synthetic_selftest_transitions(root: Path) -> None:
    plan_path = root / "setplan" / "set_plan.json"
    set_plan = load_json(plan_path)
    for trans in set_plan.get("transitions", []):
        notes = str(trans.get("notes", "")).strip()
        additions = ["manual_vocal_ok synthetic_selftest", "no_melodic_overlap synthetic_selftest"]
        if is_unresolved_drop_cut_section(trans.get("from_section", ""), notes):
            additions.append("allow_unresolved_drop_cut synthetic_selftest")
        trans["notes"] = "; ".join(part for part in [notes, *additions] if part)
    write_json(plan_path, set_plan)


def selftest(args: argparse.Namespace) -> None:
    selftest_vocal_exit_guard()
    selftest_harmonic_key_guard()
    selftest_transition_audio_span_guard()
    root = Path(args.project).resolve()
    ensure_project(root)
    raw = root / "audio" / "raw"
    synth_track(raw / "Illenium style melodic opener.wav", 140, 220, 50, False)
    synth_track(raw / "Dabin Slander emotional build.wav", 142, 246.94, 52, False)
    synth_track(raw / "Excision Wooli heavy drop.wav", 140, 110, 48, True)
    analyze(argparse.Namespace(project=str(root), genre="melodic-heavy-bass", analyzer="heuristic"))
    plan(argparse.Namespace(project=str(root), profile="melodic-heavy", max_tracks=3, target_minutes=None, duration_tolerance_minutes=DEFAULT_DURATION_TOLERANCE_MINUTES, max_time_stretch=0.08, allow_double_drops=True, target_lufs=-14.0))
    clear_synthetic_selftest_transitions(root)
    render(argparse.Namespace(project=str(root), output_name="selftest_bass_set", target_lufs=-14.0))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Automatic bass music DJ set pipeline.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("doctor", help="Check tools and Python packages.")
    p.add_argument("--project", default=".")
    p.set_defaults(func=doctor)

    p = sub.add_parser("ingest", help="Download/convert audio into audio/raw.")
    p.add_argument("sources", nargs="*")
    p.add_argument("--project", default=".")
    p.add_argument("--sources-file")
    p.add_argument("--cookies-from-browser", help="Optional browser name for yt-dlp cookies, e.g. chrome.")
    p.set_defaults(func=ingest)

    p = sub.add_parser("analyze", help="Analyze BPM, key, energy, beats, and coarse structure.")
    p.add_argument("--project", default=".")
    p.add_argument("--genre", default="melodic-heavy-bass")
    p.add_argument("--analyzer", choices=["heuristic", "allin1", "auto"], default="heuristic")
    p.set_defaults(func=analyze)

    p = sub.add_parser("plan", help="Create setplan/set_plan.json.")
    p.add_argument("--project", default=".")
    p.add_argument("--profile", default="melodic-heavy")
    p.add_argument("--max-tracks", type=int)
    p.add_argument("--target-minutes", type=float)
    p.add_argument("--duration-tolerance-minutes", type=float, default=DEFAULT_DURATION_TOLERANCE_MINUTES, help="Soft duration tolerance. Example: target 30 with default 5 accepts 25-35 minutes.")
    p.add_argument("--max-time-stretch", type=float, default=0.08)
    p.add_argument("--preserve-order", action="store_true", help="Keep analysis filename order and only recalculate adjacent transitions.")
    p.add_argument("--allow-double-drops", action="store_true", default=True)
    p.add_argument("--target-lufs", type=float, default=-14.0)
    p.set_defaults(func=plan)

    p = sub.add_parser("render", help="Render final WAV/MP3 from set plan.")
    p.add_argument("--project", default=".")
    p.add_argument("--output-name", default="bass_set")
    p.add_argument("--target-lufs", type=float)
    p.add_argument("--no-transition-snippets", action="store_true", help="Do not export per-transition listening snippets.")
    p.set_defaults(func=render)

    p = sub.add_parser("audit-transitions", help="Write a DJ-practice transition audit for setplan/set_plan.json.")
    p.add_argument("--project", default=".")
    p.set_defaults(func=audit_transitions)

    p = sub.add_parser("qc", help="Check rendered audio peak, loudness, duration, and silence.")
    p.add_argument("--project", default=".")
    p.add_argument("--output-name", default="bass_set")
    p.add_argument("--audio")
    p.set_defaults(func=qc)

    p = sub.add_parser("run", help="Run ingest, analyze, plan, and render.")
    p.add_argument("sources", nargs="*")
    p.add_argument("--project", default=".")
    p.add_argument("--sources-file")
    p.add_argument("--cookies-from-browser")
    p.add_argument("--genre", default="melodic-heavy-bass")
    p.add_argument("--analyzer", choices=["heuristic", "allin1", "auto"], default="heuristic")
    p.add_argument("--profile", default="melodic-heavy")
    p.add_argument("--max-tracks", type=int)
    p.add_argument("--target-minutes", type=float)
    p.add_argument("--duration-tolerance-minutes", type=float, default=DEFAULT_DURATION_TOLERANCE_MINUTES, help="Soft duration tolerance. Example: target 30 with default 5 accepts 25-35 minutes.")
    p.add_argument("--output-name", default="bass_set")
    p.add_argument("--target-lufs", type=float, default=-14.0)
    p.add_argument("--max-time-stretch", type=float, default=0.08)
    p.add_argument("--allow-double-drops", action="store_true", default=True)
    p.add_argument("--no-transition-snippets", action="store_true", help="Do not export per-transition listening snippets.")
    p.set_defaults(func=run_all)

    p = sub.add_parser("selftest", help="Generate synthetic tracks and render a mini set.")
    p.add_argument("--project", default="/private/tmp/bass-set-maker-selftest")
    p.set_defaults(func=selftest)
    return parser


def run_all(args: argparse.Namespace) -> None:
    ingest(args)
    analyze(argparse.Namespace(project=args.project, genre=args.genre, analyzer=args.analyzer))
    plan(argparse.Namespace(
        project=args.project,
        profile=args.profile,
        max_tracks=args.max_tracks,
        target_minutes=args.target_minutes,
        duration_tolerance_minutes=args.duration_tolerance_minutes,
        max_time_stretch=args.max_time_stretch,
        allow_double_drops=args.allow_double_drops,
        target_lufs=args.target_lufs,
    ))
    render(argparse.Namespace(
        project=args.project,
        output_name=args.output_name,
        target_lufs=args.target_lufs,
        no_transition_snippets=args.no_transition_snippets,
    ))


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    try:
        args.func(args)
    except subprocess.CalledProcessError as exc:
        raise SystemExit(exc.returncode) from exc


if __name__ == "__main__":
    main()
