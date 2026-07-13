# Pipeline Schema

## Project Layout

The scripts create this layout under the selected project root:

```text
audio/raw/        # WAV files for analysis and rendering
analysis/         # one JSON analysis file per track
setplan/          # set_plan.json
setplan/transition_audit.json  # DJ-practice transition scorecard
setplan/transition_audit.md    # human-readable transition audit
render/           # final WAV/MP3 and tracklist
render/<name>_transition_snippets/  # MP3 snippets around every transition plus manifest.txt
cache/            # optional temporary files
```

## Analysis JSON

```json
{
  "track_id": "artist-title-id",
  "path": "audio/raw/track.wav",
  "title": "Artist - Title",
  "duration": 231.4,
  "bpm": 140.0,
  "raw_bpm": 70.0,
  "bpm_confidence": 0.72,
  "half_time_feel": true,
  "beats": [0.12, 0.55],
  "downbeats": [0.12, 1.83],
  "key": "A minor",
  "camelot": "8A",
  "key_confidence": 0.58,
  "segments": [
    {"start": 0.0, "end": 32.0, "label": "intro", "energy": 3.1},
    {"start": 32.0, "end": 78.0, "label": "drop", "energy": 8.4, "is_drop": true}
  ],
  "cue_points": {
    "drop_impact_sec": 108.4,
    "first_credible_impact_sec": 75.8,
    "pre_drop_64_sec": 82.9,
    "pre_drop_32_sec": 95.4,
    "pre_drop_16_sec": 101.8,
    "pre_drop_8_sec": 105.0,
    "drop_tail_sec": 121.1,
    "outro_start_sec": 265.8,
    "confidence": 0.88,
    "drop_candidates": [
      {"sec": 108.4, "score": 2.09, "rms_jump": 0.34, "low_jump": 0.67}
    ],
    "method": "rms_low_onset_jump_v2"
  },
  "energy_overall": 6.7,
  "style_hint": "melodic",
  "role_tags": ["signature_vocal_anchor"],
  "role_confidence": {
    "signature_vocal_anchor": 0.82,
    "heavy_burst": 0.12
  }
}
```

## Set Plan JSON

```json
{
  "tracks": [
    {
      "track_id": "id1",
      "path": "audio/raw/id1.wav",
      "title": "Artist - Track",
      "bpm": 140.0,
      "playback_rate": 1.0,
      "effective_bpm": 140.0,
      "render_duration": 220.0,
      "energy": 5.8,
      "camelot": "8A",
      "style_hint": "melodic",
      "role_tags": ["signature_vocal_anchor"]
    }
  ],
  "transitions": [
    {
      "from": "id1",
      "to": "id2",
      "type": "bass_swap",
      "from_mixout_sec": 188.0,
      "to_mixin_sec": 64.0,
      "duration_beats": 32,
      "duration_sec": 13.71,
      "from_section": "outro",
      "to_section": "intro",
      "target_alignment": "B intro blends under A outro",
      "notes": "compatible BPM/key; midpoint low-band swap",
      "stability_checks": {
        "bpm_delta_ratio": 0.012,
        "camelot_distance": 1,
        "from_cue_confidence": 0.91,
        "to_cue_confidence": 0.87,
        "from_drop_reliable": true,
        "to_drop_reliable": true
      }
    }
  ],
  "target_lufs": -14.0,
  "target_duration_sec": 1800.0,
  "duration_tolerance_sec": 300.0,
  "acceptable_duration_range_sec": [1500.0, 2100.0],
  "estimated_duration_sec": 1732.4,
  "planning_warnings": [
    "Optional render-time warnings for transition intent mismatches."
  ]
}
```

Times in `set_plan.json` are render-space seconds after applying each track's `playback_rate`.

Duration fields are soft planning metadata. With the default `--duration-tolerance-minutes 5`, a `--target-minutes 30` request accepts 25-35 minutes. The planner should not force exact runtime if the current set is already inside `acceptable_duration_range_sec`.

Supported transition `type` values:

- Stable automatic: `outro_intro_blend`, `build_to_drop`, `drop_swap`, `double_drop`, `bass_swap`, `echo_reset`, `fallback_crossfade`, `intro_over_drop_tail`, `build_to_build_drop`, `loop_roll_drop`, `hard_cut_on_one`, `vocal_outro_instrumental_intro`, `breakdown_reset`, `backspin_brake`, `tempo_transition`.
- Stem-dependent manual only: `acapella_stem_bridge`, `acapella_hook_bridge`, `mashup_layering`.
- Higher-level planning intents, not raw renderer types: `same_song_remix_pivot`, `anthem_mashup_reset`, `heavy_micro_run`.

Festival edit planning should store cue roles on tracks or cue moments:

- `signature_vocal_anchor`: recognizable vocal identity moment.
- `heavy_burst`: short heavy drop impact.
- `same_song_remix_pivot`: original/vocal/edit material escalates into a remix/VIP/drop edit of the same song.
- `anthem_reset`: known melody or singalong reset after a heavy cluster.
- `acapella_bridge`: clean vocal layer bridge.
- `finale_release`: end-section emotional release.

When a renderer needs a concrete transition, resolve higher-level intents before writing `set_plan.json`: `same_song_remix_pivot` usually maps to `build_to_build_drop`, `build_to_drop`, `drop_swap`, or `vocal_outro_instrumental_intro`; `anthem_mashup_reset` usually maps to `breakdown_reset`, `echo_reset`, `outro_intro_blend`, or `vocal_outro_instrumental_intro`; `heavy_micro_run` affects ordering and reset placement rather than audio mixing.

`build_to_drop` is strict: `from_section` and `to_section` must be build/pre-drop style labels such as `pre_drop_32`, `pre_drop_16`, or `build`. If the source section is `outro`, `break`, `drop_tail`, `late_drop`, or another active drop label, the renderer treats the set plan as invalid so the transition can be corrected before audio export.

High-risk automatic types are gated by `stability_checks` and cue maps. `double_drop`, `loop_roll_drop`, `hard_cut_on_one`, and `backspin_brake` require high-confidence B drop cues; `build_to_build_drop` requires reliable pre-drop cue points on both tracks; `intro_over_drop_tail` requires A drop-tail material and B intro space. The renderer rejects stem-dependent types in full-mix mode.

## Transition Audit JSON

`audit-transitions` and `render` write a transition audit under `setplan/`. This is a DJ-practice scorecard, not an audio render.

```json
{
  "overall_status": "review",
  "mean_score": 84.0,
  "summary": {
    "pass": 7,
    "review": 2,
    "fail": 0
  },
  "dj_practice_basis": [
    "beat grid and phrase alignment before effect choice",
    "switch points should land on structural novelty and a section that can stand on its own",
    "EQ/fader/low-end handoff is part of the transition, not post-processing",
    "high-risk moves require listening to transition snippets before final delivery"
  ],
  "transitions": [
    {
      "index": 1,
      "from": "id1",
      "to": "id2",
      "type": "drop_swap",
      "status": "review",
      "score": 86,
      "from_section": "completed_drop_tail",
      "to_section": "drop_impact",
      "duration_beats": 16,
      "duration_sec": 6.86,
      "errors": [],
      "warnings": [
        "high-risk live-style move requires snippet listening before final delivery"
      ],
      "recommended_action": "Listen to the snippet, then adjust cue points, transition type, or ordering before final delivery."
    }
  ]
}
```

`overall_status` meanings:

- `pass`: no audit blockers; still listen to the snippets before judging the full set.
- `review`: renderable but musically risky. Listen to the snippet and either adjust the plan or add a manual marker such as `manual_listened_ok`.
- `fail`: do not deliver. Fix cue points, ordering, section labels, or transition type before rendering a final mix.
