---
name: bass-set-maker
description: Create bass music DJ sets from local audio files or authorized SoundCloud URLs. Use when the user wants Codex to ingest tracks, analyze BPM/key/energy/beat structure, plan a melodic-heavy bass music set inspired by artists such as Illenium, Dabin, Excision, Wooli, and Slander, render beat-aligned transitions, produce WAV/MP3 audio, generate tracklists, or build an automatic DJ set-making pipeline.
---

# Bass Set Maker

## Overview

Use this skill to create automatic bass music DJ sets with a practical Mac-compatible pipeline: ingest audio, analyze tracks, plan a set arc, render transitions, normalize loudness, and export audio plus a tracklist.

Default taste profile: melodic bass continuity with heavy bass drops, referencing Illenium, Dabin, Excision, Wooli, and Slander. The drop is the core payoff of a bass track: do not interrupt an unresolved drop just to make the next cue arrive faster. Quick cuts and double drops are allowed only when they are phrase-aligned, explicitly intentional, and not abrupt.

Festival edit profile: for Illenium-style mainstage sets, prefer a faster cue-moment structure over full-song chaining. Use long emotional/vocal anchors to define identity, short heavy bursts for impact, remix pivots for same-song escalation, anthem resets after dense heavy runs, and an emotional finale release. Treat these as planning roles first; only render stem-dependent ideas when clean layer assets exist.

## Operating Rules

- Use only audio the user has the right to process. Do not use this workflow to bypass paid, private, DRM, or platform restrictions.
- Spotify can be used for inspiration or metadata discussion, not as a downloadable source for rendering.
- SoundCloud ingestion is allowed only for authorized or otherwise user-approved content.
- Prefer the stable Apple Silicon path first. Treat `allin1`, `demucs`, and `essentia` as optional enhancement layers because research audio packages can be fragile on macOS ARM.
- If analysis confidence is weak, choose safer transitions instead of forcing a dramatic drop swap.
- Treat requested set length as a soft target. A "30 minute" set is acceptable at 25-35 minutes by default; do not damage phrase flow or transition quality just to land exactly on 30:00.

## Quick Start

From the project root:

```bash
./scripts/bass-set-maker doctor
./scripts/bass-set-maker run --project . --output-name my_bass_set /path/to/audio-folder
```

For SoundCloud URLs, put one URL per line in a text file and run:

```bash
./scripts/bass-set-maker run --project . --sources-file soundcloud_urls.txt --output-name my_bass_set
```

The pipeline writes:

```text
audio/raw/        # normalized WAV inputs
analysis/         # per-track analysis JSON
setplan/          # set_plan.json plus transition_audit.json/.md
render/           # final WAV/MP3 and tracklist
render/<name>_transition_snippets/  # per-transition listening checks
```

## Workflow

1. Run `doctor` to confirm `ffmpeg`, `yt-dlp`, and Python audio packages.
2. Run `ingest` for local audio or authorized SoundCloud URLs. Ingest converts to 44.1 kHz stereo WAV and preserves source metadata when available.
3. Run `analyze` to estimate BPM, canonical bass-music BPM, key/Camelot, beat grid, downbeats, coarse segments, detailed cue points, energy, style hints, and optional planning roles.
4. Run `plan` to select an order, target a melodic-heavy or festival-edit energy arc, choose playback rates, and assign transition types.
5. Run `audit-transitions` or let `render` run it automatically. Read `setplan/transition_audit.md` before judging the final mix. A `fail` item must be fixed before delivery; a `review` item needs snippet listening and either cue/type/order changes or a manual marker such as `manual_listened_ok`.
6. Run `render` to create the final WAV/MP3, tracklist, transition audit, and per-transition listening snippets.
7. Run `qc` to check rendered duration, peak, loudness, clipping risk, and silence ratio.
8. Listen to transitions and adjust with user feedback. For abrupt transitions, inspect the selected cue points first: avoid cutting an active drop. `drop_swap` and `double_drop` are not blanket exceptions; they are valid only after the A drop has completed a musically satisfying phrase, or when the user explicitly asks for an aggressive active-drop cut.

Use the combined `run` command when the user wants the complete end-to-end pipeline.

Analyzer options:

- Default: `--analyzer heuristic`. Stable on Apple Silicon and fast enough for iteration.
- Advanced: `--analyzer allin1`. Uses the research structure model on CPU; expect slower first runs and possible model downloads.
- Hybrid: `--analyzer auto`. Try allin1 and fall back to heuristic analysis if it fails.

Duration options:

- `--target-minutes 30` means a soft 30-minute target, not an exact runtime.
- `--duration-tolerance-minutes 5` is the default; 30 minutes accepts 25-35 minutes. Tighten it only when the user explicitly needs a fixed slot.

Profile guidance:

- `melodic-heavy` keeps more complete track bodies and usually works best for smooth 8-12 track sets.
- `festival-edit` should favor 18-24 cue moments in a 30-minute set when enough material exists: melodic/vocal anchors can run 90-180 seconds, heavy bursts can run 30-75 seconds, and heavy clusters should be followed by an anthem or emotional reset.
- Do not make every track short. The Illenium-style effect comes from contrast: identity-defining vocals get room, while heavy drops are used as concentrated impact moments.

## Learning Loop

The skill must learn like a DJ student, not like a transition-name generator. Real DJ practice is a decision chain:

1. Track selection and set arc: energy, style, key, mood, and crowd payoff come before effect choice.
2. Beat and phase: tempo matching is not enough; kick/snare phase drift creates a doubled or weakened kick and must be corrected.
3. Phrase and structure: transitions should land on phrase boundaries, usually 16-64 beats, with 32 beats as the most common dance-music phrase unit.
4. Switch-point quality: the next section must introduce clear novelty or be strong enough to stand on its own. A random intro start or weak breakdown is not a good switch point.
5. EQ and low-end ownership: during a blend, only one track should own the sub/kick unless a deliberate double drop has been listened to and approved.
6. Gain staging: avoid clipping and leave headroom before any final loudness normalization.
7. Listening feedback: transition snippets are mandatory QA. If a snippet sounds wrong, diagnose the cause instead of swapping to a flashier technique.

When a transition sounds bad, classify it before changing anything:

- `phrase_mismatch`: impact lands off the one, off the phrase, or too early before the musical payoff.
- `cue_error`: detected drop/build/outro is the wrong musical event.
- `unresolved_drop_cut`: A's drop or hook is cut before resolving.
- `vocal_clash`: lyric or lead vocal overlaps another vocal/hook.
- `harmonic_clash`: distant keys overlap with melodic material.
- `low_end_clash`: two kicks/subs stack or the bass disappears.
- `energy_cliff`: the set loses pressure at the wrong moment.
- `dead_air`: transition starts from a tail too short to cover the planned duration.

The correct fix is usually cue repair, ordering repair, or a simpler reset, not adding more effects. Keep a high-risk transition only after the audit passes and the snippet has been heard.

## Transition Logic

Use `references/bass-music-rules.md` when the user asks to change taste, energy, or transition behavior.

Core rule: never default to starting the next track at 0 seconds for a dramatic transition. Pick a DJ intent first, then pick phrase-aligned cue points.

Drop integrity rule: in bass music, the drop is the payoff. A full-mix plan must not start a transition from an unresolved A drop (`late_drop`, analyzer `drop_tail`, `second_drop_tail`, or an impact point) unless the user explicitly approves an aggressive active-drop cut. Prefer `post_drop_break`, `breakdown`, `outro`, or a manually verified `completed_drop_tail`. The analyzer's `drop_tail_sec` is only a candidate inside the drop region; it is not automatically a safe exit.

Vocal phrase integrity rule: for melodic/vocal tracks, a coarse `break` or `outro_start` segment is not automatically a safe exit because lyrics can continue through both. Full-mix render plans must either let the vocal build resolve at a phrase/drop boundary, exit at a verified lyric tail, or carry an explicit manual marker such as `vocal_phrase_end`, `vocal_tail_clear`, `lyrics_clear`, `hook_end`, or `manual_vocal_ok`. Use `allow_vocal_cut` only when the user explicitly approves cutting a vocal phrase for an aggressive live edit.

Harmonic mixing rule: key is a strong decision factor, not a hard rule. Same Camelot key, adjacent same-letter keys, and same-number A/B relative keys are preferred for long blends, vocal blends, build layering, and melody overlap. A distance of 2 can work with care. Distant keys (`distance >= 3`) should use short echo/filter resets, hard/percussive cuts, or sections with no melodic overlap; do not long-blend distant-key vocals or lead melodies unless the transition is explicitly marked `no_melodic_overlap`, `harmonic_reset_ok`, or `allow_distant_key` after listening.

Stable automation rule: high-risk methods require reliable cue points before they are selected automatically. `double_drop`, `loop_roll_drop`, `hard_cut_on_one`, and `backspin_brake` need high-confidence drop cues; `build_to_build_drop` needs reliable pre-drop cues on both tracks; `intro_over_drop_tail` needs a usable A drop tail and B intro space. If those checks fail, choose `outro_intro_blend`, `vocal_outro_instrumental_intro`, `echo_reset`, or `fallback_crossfade`. Do not use `breakdown_reset` as an automatic fallback; it is too dependent on manual phrase judgment in full-mix rendering.

Festival edit role tags are first-class planning context:

- `signature_vocal_anchor`: recognizable melodic/vocal identity moment, usually a longer Illenium/Dabin/Slander/Seven Lions style hook.
- `heavy_burst`: short heavy drop moment, usually high low-end energy and low vocal density.
- `same_song_remix_pivot`: original/vocal/edit version hands into a remix, VIP, or heavier edit of the same song.
- `anthem_reset`: recognizable melodic or singalong reset after a heavy cluster.
- `acapella_bridge`: clean vocal layer used to bridge into or over another instrumental/drop.
- `finale_release`: end-section emotional release, usually lower heavy-drop density and stronger vocal/melody focus.

These roles may overlap. For example, a finale track can also be a `signature_vocal_anchor`, and an acapella over a heavy drop can be both `acapella_bridge` and part of a `heavy_burst`.

The analyzer writes a cue map for each track:

- `drop_impact_sec`: selected main drop/impact point from RMS, low-frequency, and onset jumps.
- `first_credible_impact_sec`: earliest plausible impact candidate; useful when the first drop is preferred over the main drop.
- `pre_drop_64_sec`, `pre_drop_32_sec`, `pre_drop_16_sec`, `pre_drop_8_sec`: phrase-aligned buildup/pre-drop cue points before `drop_impact_sec`.
- `drop_tail_sec`: post-drop tail cue for drop swaps.
- `outro_start_sec`: safer mix-out point for long blends or resets.
- `drop_candidates`: ranked impact candidates for manual QA.
- Manual vocal-safe cues: when a track has lyrics, add transition-level or cue-level markers such as `vocal_phrase_end`, `vocal_tail_clear`, `lyrics_clear`, `hook_end`, or `manual_vocal_ok` after listening. Without one of these markers, the renderer blocks exits from the middle of a vocal/melodic break or an outro that begins before the final tail. Do not infer a safe vocal exit from `outro_start` alone.

Use the cue map before coarse `segments`. Coarse `build` means "area before a detected drop" and is not reliable enough by itself for final set planning.

- `build_to_drop`: A's final buildup/pre-drop phrase resolves into B's drop. Prefer `A pre_drop_N -> B pre_drop_N`, so B's `drop_impact_sec` lands at the end of the transition. This method is invalid if A's section is `outro`, `break`, `drop_tail`, `late_drop`, or any active drop; use `outro_intro_blend`, `drop_swap`, or `echo_reset` instead.
- `outro_intro_blend`: A's outro or breakdown gradually hands into B's intro. Use 32-64 beats with EQ/bass swap when keys and vocals allow it.
- `drop_swap`: A's completed drop tail hands into B's drop start. Use only when the A drop has already delivered its core phrase and the cut is intentional and phrase-aligned. Do not use analyzer `drop_tail_sec` blindly; if the drop still feels active, move the exit to post-drop break/outro.
- `double_drop`: A and B drops start together for a short phrase. Use only for heavy-to-heavy, close BPM, compatible key/percussive material, high-confidence drop cues, and non-abrupt phrasing.
- `bass_swap`: compatible BPM/key, mid-length transition, low-band swap around the midpoint, usually over outro/intro or break/intro.
- `echo_reset`: key conflict, tempo-family jump, or sharp style change. Prefer A's break/outro into B's intro/build/drop cue; do not cut a main drop by default.
- `fallback_crossfade`: low confidence or weak compatibility; keep it conservative and avoid active drops.
- `intro_over_drop_tail`: A's drop tail keeps playing while B's intro enters underneath. Use when A is coming down from a heavy section and B needs a cleaner entrance.
- `build_to_build_drop`: A and B builds layer together, then resolve into B's drop at the phrase boundary.
- `loop_roll_drop`: loop-roll the end of A's phrase and release into B's drop. Use only when BPM is close, A has a usable drop tail, and B's drop cue is high-confidence.
- `hard_cut_on_one`: short impact cut into B's drop on the one. Use for trap/heavy impact only when B's drop cue is high-confidence; do not use for melodic vocal blends.
- `vocal_outro_instrumental_intro`: A vocal/outro stays dominant while B's intro enters low, reducing vocal clash.
- `breakdown_reset`: A's breakdown/outro resets key, tempo-family, or energy before B enters. Avoid this in automatic plans unless the user explicitly requests it and the exact reset phrase has been manually verified.
- `backspin_brake`: short live-style brake/backspin before B impact. Use sparingly for sharp energy changes and only with a high-confidence B drop cue.
- `tempo_transition`: reset-oriented bridge for tempo-family changes when exact beatmatching would sound forced.

Festival edit intents:

- `same_song_remix_pivot`: higher-level planning intent for original-to-remix escalation. In renderable full-mix plans, resolve it to `build_to_build_drop`, `build_to_drop`, `drop_swap`, or `vocal_outro_instrumental_intro` depending on available cues.
- `anthem_mashup_reset`: higher-level planning intent for a known melody or singalong reset after a heavy run. In renderable full-mix plans, resolve it to `echo_reset`, `outro_intro_blend`, or `vocal_outro_instrumental_intro`.
- `heavy_micro_run`: sequence intent for 3-5 short heavy moments. It should not be a transition type by itself; it constrains ordering and requires a melodic or anthem reset afterward.
- `acapella_hook_bridge`: stem/layer intent. Use only when a clean acapella or vocal stem exists, and represent the full-mix-safe fallback as `vocal_outro_instrumental_intro`, `echo_reset`, or no layer at all.

Advanced methods that need extra assets: `acapella_stem_bridge`, `acapella_hook_bridge`, and `mashup_layering` require clean stems or clean instrumental/acapella sections. Do not auto-generate them from dense full mixes unless stems exist and the user approves the creative risk. The default full-mix renderer rejects stem-dependent transition types instead of silently degrading them.

`render` writes `setplan/transition_audit.json` and `setplan/transition_audit.md`, then performs transition-semantic checks before writing audio. A `build_to_drop` where A is not build/pre-drop or B is not build/pre-drop is a planning error, because it usually creates a sudden stop before the drop. `drop_swap` and `outro_intro_blend` receive softer warnings when their source/target sections do not match the DJ intent.

## Scripts

- `scripts/bass_set_maker.py`: main CLI with `doctor`, `ingest`, `analyze`, `plan`, `audit-transitions`, `render`, `qc`, `run`, and `selftest`.

`render` exports transition snippets by default under `render/<output-name>_transition_snippets/` plus a `manifest.txt`. Use these snippets as the first QA pass before judging the full set. Pass `--no-transition-snippets` only when rendering scratch drafts where snippet export is not needed.

Project-level wrapper:

```bash
./scripts/bass-set-maker <command>
```

The wrapper expects a local `.venv` created from the project `pyproject.toml`.
It also prepends the project-local `tools/rubberband/bin` directory to PATH so `pyrubberband` can use the bundled Rubber Band CLI.

## References

- `references/bass-music-rules.md`: style, tempo, harmonic, energy, and transition rules.
- `references/pipeline-schema.md`: project layout and JSON schema.
- `assets/default_config.yaml`: default planning and rendering values.
