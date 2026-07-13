# Bass Music Rules

Use this reference when selecting tracks, planning energy, or choosing transition types for melodic/heavy bass sets.

## Reference Direction

Default taste profile:
- Melodic/emotional side: Illenium, Dabin, Slander, Said the Sky, Seven Lions.
- Heavy/drop side: Excision, Wooli, Subtronics, SVDDEN DEATH, Marauda.
- The set should contain both melodic continuity and heavy bass drops.
- The drop is the core payoff of a bass track. Do not interrupt an unresolved drop just to force the next cue.
- Quick cuts and double drops are allowed only when the transition is phrase-aligned, intentionally approved, and not abrupt.
- Festival edit direction: Illenium-style mainstage sets often use long identity-defining vocal anchors, short heavy drop bursts, same-song remix pivots, anthem resets, and an emotional finale instead of only complete-track chaining.

## DJ Practice Research Basis

Use this as the decision model behind every automatic transition. Do not treat transition names as proof that a mix will sound good.

Research and manuals checked:
- Mixxx manual, `DJing With Mixxx`: beatmatching requires both tempo matching and beat-phase alignment; a drifting beat can sound like a doubled or weakened kick. Auto DJ is explicitly not a replacement for a human DJ because it does not account for track volume, frequency content, or rhythm.
- Mixxx manual, `Gain Staging`: levels should stay below clipping with headroom; a final set cannot be judged only by loudness normalization.
- Zehren et al., `Automatic Detection of Cue Points for DJ Mixing`: professional-DJ-derived rules emphasize structural novelty, downbeat/period alignment, and salience of the section after the switch point.
- Kim et al., `A Computational Analysis of Real-World DJ Mixes`: real-world DJ transition lengths show peaks at 32-beat phrase intervals, and cue choices cluster around shared phrase-based rules.
- Chen et al., `Automatic DJ Transitions with Differentiable Audio Effects and GANs`: automatic transition quality is modeled through EQ and fader behavior, reinforcing that low-end/fader automation is core mixing logic, not decoration.

Practical translation for this skill:
- First choose a musical reason for the transition: energy lift, reset, hook preservation, heavy burst, or finale release.
- Then choose cue points: A out, B in, and the switch moment. These are separate decisions, not one timestamp.
- Align phrase first. 32 beats is the default long-transition unit; 16 beats is a short phrase; 8 or 4 beats are impact cuts that require clear intent.
- The switch-in should either introduce novelty or land where B can stand on its own. Avoid weak intros, random track starts, and empty tails unless the transition is a deliberate reset.
- Use EQ/fader behavior deliberately: during blends, manage sub/kick ownership; during key/style conflicts, reset rather than long-blend.
- Listen to snippets and diagnose failure categories before changing techniques: `phrase_mismatch`, `cue_error`, `unresolved_drop_cut`, `vocal_clash`, `harmonic_clash`, `low_end_clash`, `energy_cliff`, or `dead_air`.

## Tempo

- Dubstep and melodic dubstep should usually canonicalize around 140 BPM even when a detector returns 70 BPM half-time.
- Future bass and trap often sit around 150 BPM.
- DnB usually sits around 174 BPM; 87 BPM may be the half-time read.
- Prefer direct beatmatching when BPM difference is within 6%.
- Avoid full-track time-stretch beyond 8%; use half/double-time logic or pick another track.

## Harmony

Use Camelot compatibility:
- Same key: ideal for long blends.
- Same letter and adjacent number: strong.
- Same number across A/B: relative major/minor, usable.
- Distance of 2: usable with care, especially when one side has sparse melody or the transition is short.
- Larger jumps: key is not a hard rule, but distant-key melody or vocal overlap usually sounds bad. Keep the transition short, cut/filter melodic content, or use echo/filter/reset sections with no melodic overlap.

## Energy Arc

For mixed melodic/heavy bass:
- Start emotional or mid-energy.
- Build into the first heavy drop after 2-4 tracks.
- Insert a melodic breath after a peak.
- Return to a heavier second peak.
- End with either a melodic release or one final heavy statement depending on user request.

For festival-edit melodic/heavy bass:
- Use cue moments instead of only complete tracks. In a 30-minute set, 18-24 cue moments can work when enough material exists.
- Let `signature_vocal_anchor` moments breathe for 90-180 seconds when they define the artist identity or crowd hook.
- Keep `heavy_burst` moments short, often 30-75 seconds, unless the drop itself is the emotional payoff.
- Group heavy material into controlled clusters of 3-5 short moments, then follow with an `anthem_reset` or melodic reset so the audience can recover.
- Use the final 10-15% as `finale_release` unless the user explicitly wants a final heavy statement. The finale should reduce heavy-drop density and emphasize melody, vocal memory, or a live finale edit.

## Planning Roles

Treat roles as first-class planning metadata, separate from genre and transition type. A cue moment can have multiple roles.

- `signature_vocal_anchor`: recognizable melodic/vocal identity moment. Strong signals are a lead artist or close reference artist, clear hook, 90-180 second runtime in the set, and placement at the opener, post-peak reset, or finale.
- `heavy_burst`: concentrated heavy impact. Strong signals are 30-75 second runtime, high low-end/sub energy, strong RMS/onset jump, low vocal density, and heavy/riddim/dubstep/trap source material.
- `same_song_remix_pivot`: same title or hook moves from original/live/acapella/edit material into a remix, VIP, or heavier edit. Strong signals are shared title tokens after removing remix/edit suffixes, shared featured vocal, and a cue point around the hook, build, pre-drop, or drop tail.
- `anthem_reset`: recognizable melody or singalong reset after a heavy cluster. Strong signals are classic festival/progressive anthem material, lower low-end pressure than the preceding heavy run, clearer melody/vocal, and 60-150 seconds of room for crowd recognition.
- `acapella_bridge`: clean vocal layer used across another instrumental, build, or drop. Strong signals are explicit `Acappella` metadata, low drum/low-end energy in the layer, strong vocal-mid energy, and overlap with another track.
- `finale_release`: end-section emotional release. Strong signals are placement in the final 10-15%, strong vocal/melody, lower heavy-drop density, and a representative song or finale/live edit.

## Duration

- Treat requested duration as a soft target unless the user says the slot is fixed.
- Default tolerance is plus/minus 5 minutes. A requested 30-minute set can naturally land between 25 and 35 minutes.
- Preserve phrase structure, complete drops, and musical transitions before exact runtime.
- Do not lengthen, shorten, or relabel transitions just to hit a round timestamp.
- For melodic/vocal tracks, preserve complete lyric phrases. A coarse `break` label or `outro_start` cue does not prove the vocal is finished; require a manually verified `vocal_phrase_end`, `vocal_tail_clear`, `lyrics_clear`, `hook_end`, or `manual_vocal_ok`, or let the vocal build resolve at a phrase/drop boundary before cutting to the next drop.

## Transition Choice

Choose by DJ intent first, not by effect name:

- Build to drop: A's final build/pre-drop phrase resolves into B's drop. Cue A at `pre_drop_N`; cue B at `pre_drop_N`; the listener should hear B's `drop_impact` hit at the phrase boundary, not at random. Do not use this if A is already in outro, break, drop tail, late drop, or a high-energy drop section.
- Outro to intro blend: A's outro or breakdown gradually hands into B's intro. Use 32-64 beats, compatible key, and EQ/bass swap.
- Intro over drop tail: let A's drop or chorus finish most of its phrase, then bring B's intro over the tail.
- Drop swap: A's completed drop tail hands into B's drop start. This is a deliberate bass-music move, not the default. If the A drop still feels like the main phrase is ongoing, the exit is too early.
- Double drop: align both drops on the same one. Use only for heavy-to-heavy, close BPM, compatible/percussive material, and similar phrase shape.
- Build to build to drop: align both builds so the combined tension resolves into one clear drop.
- Vocal outro to instrumental intro: use when dense vocals would clash with B's vocal/hook.
- Breakdown reset: use low-energy A breakdown to change key, style, or tempo-family before B's build/drop.
- Echo/filter/reverb reset: key conflict or large energy/style change; keep the reset musical and phrase-aligned.
- Loop roll into drop: loop the last beat/bar of A and release into B's drop only on a phrase boundary.
- Hard cut on the one: acceptable for trap/heavy impact only when both phrase grids are clear.
- Backspin/brake: short live-style stop before B impact. Use sparingly; it should feel intentional, not like a broken phrase.
- Tempo transition: use breakdown/outro space to move between tempo families; avoid forcing a long beatmatch across incompatible BPM.
- Acapella/stem bridge or mashup layering: advanced optional layer, only when stems or clean sections are available.
- Same-song remix pivot: use a vocal/original/live edit to establish the hook, then resolve into the remix/VIP/drop edit of the same song. Render it as `build_to_build_drop`, `build_to_drop`, `drop_swap`, or `vocal_outro_instrumental_intro` depending on cue quality.
- Anthem mashup reset: after a heavy run, introduce a known vocal or melodic anthem to reset emotion. Render it as `echo_reset`, `outro_intro_blend`, or `vocal_outro_instrumental_intro`; avoid `breakdown_reset` unless a human has verified the exact reset phrase.
- Heavy micro-run: sequence 3-5 short heavy bursts with phrase-clean cuts or drop swaps, then force a melodic/anthem reset. This is an ordering rule, not a standalone transition renderer.
- Acapella hook bridge: use only with a clean acapella/vocal stem. Do not fake it from a dense full mix; if clean assets are unavailable, pick a normal vocal-safe reset instead.

Stable automatic gates:
- High-risk drop techniques require high-confidence drop cues: `double_drop`, `loop_roll_drop`, `hard_cut_on_one`, and `backspin_brake`.
- Build layering requires reliable pre-drop cues on both tracks.
- Intro-over-drop-tail requires a usable A drop tail and a real B intro.
- Tempo transitions require A breakdown/outro reset space. If that space is missing, use a shorter `echo_reset`.
- Stem bridges, acapella hook bridges, and mashups are not full-mix fallbacks. Use them only when clean stems or explicit layer assets exist.
- Vocal/melodic exits require manual phrase clearance. If A is a vocal-risk track and the planned exit is in the middle of `build`, `drop`, `break`, or an outro that begins before the final tail, render should fail unless the transition is explicitly marked with a lyric-safe cue or an approved `allow_vocal_cut`.
- Distant-key transitions are allowed only when the method avoids melody/vocal overlap: short `echo_reset`, filter reset, hard/percussive cut, or a transition explicitly marked `no_melodic_overlap`, `harmonic_reset_ok`, or `allow_distant_key` after listening. Distant-key long blends, vocal blends, and build layering should fail.
- Echo/reset, blend, drop-swap, and tempo-transition spans need enough real A-side audio to cover the transition duration. Do not start a 6-16 second transition from a 0.5 second final tail; the renderer will pad silence and the crowd will hear dead air. Move the mix-out earlier, use the full outro/break span, or choose a true one-beat hard cut.

Default automatic priority for melodic-heavy bass sets:
1. Melodic to melodic: `outro_intro_blend` or long harmonic blend.
2. Melodic build to heavier track: `build_to_build_drop` or `build_to_drop`.
3. Heavy to melodic/neutral: `intro_over_drop_tail` when A's drop tail can finish cleanly.
4. Heavy to heavy: `drop_swap`, `double_drop`, `loop_roll_drop`, or `hard_cut_on_one` if safe.
5. Vocal-heavy melodic blends: `vocal_outro_instrumental_intro`.
6. Trap, key conflict, or tempo-family change: `tempo_transition`, `backspin_brake`, `echo_reset`, or a conservative `outro_intro_blend`; do not choose `breakdown_reset` automatically.
7. Low-confidence analysis: conservative `fallback_crossfade` outside active drops.

Festival edit sequencing priority:
1. Open with a `signature_vocal_anchor` or branded intro, then introduce the first heavy burst quickly.
2. Prefer same-song remix pivots when original/remix pairs exist; they preserve emotional continuity while increasing impact.
3. Use heavy micro-runs for crowd energy, but cap repeated peak-to-peak moves and schedule a reset afterward.
4. Use anthem resets after dense heavy clusters, especially when key/BPM conflict makes continued beatmatching feel forced.
5. Reserve finale release material for the final section; do not spend the most recognizable emotional closer too early unless the user asks for a front-loaded set.

## Cue Map

Do not rely on a single coarse `build` segment for final mixing. The cue map is the primary contract:

- `drop_impact_sec`: selected main impact/drop point.
- `first_credible_impact_sec`: earliest plausible drop-like impact; useful for first-drop transitions, but it may be a false intro impact.
- `pre_drop_64_sec`, `pre_drop_32_sec`, `pre_drop_16_sec`, `pre_drop_8_sec`: phrase-aligned buildup cue points before the selected impact.
- `drop_tail_sec`: candidate for drop-swap or intro-over-drop-tail transitions, but not automatically safe. For full-mix rendering, verify that the drop's core phrase has resolved; otherwise move later to post-drop break or outro.
- `outro_start_sec`: use for long blends, resets, and vocal-safe exits.
- `drop_candidates`: inspect these when a snippet sounds wrong; choose a stronger or later candidate manually.
- `vocal_phrase_end`, `vocal_tail_clear`, `lyrics_clear`, `hook_end`, `manual_vocal_ok`: manual markers for lyric-safe exits. Add one only after listening; do not infer it from `break` or `outro_start` alone.

## Avoid

- Starting every next track at 0 seconds; for dramatic bass transitions, cue into B's build/drop region instead.
- Forcing the rendered set to land exactly on the requested minute mark when the music already works inside the accepted duration window.
- Labeling an outro, break, drop tail, late drop, or high-energy drop as `build_to_drop`. If A is outro/break, use `outro_intro_blend` or `echo_reset`; if A is late drop/high-energy, use `drop_swap` or a hard phrase cut into B's drop.
- Using `loop_roll_drop`, `hard_cut_on_one`, or `backspin_brake` when B's drop cue is uncertain. These techniques expose cue mistakes immediately.
- Auto-layering acapellas, stems, or mashups from dense full mixes. Require clean stems/sections and user approval first.
- Cutting an active drop unless the set plan explicitly chooses `drop_swap`, `double_drop`, or a hard phrase cut.
- Treating `drop_swap` as permission to cut an unresolved drop. If A is still in the main drop phrase, wait for post-drop break/outro or use a manually verified `completed_drop_tail`.
- Layering a dense A drop over B's verse/intro vocal. If A is still high-energy, cue B into pre-drop/drop or use an echo/reset after A's drop finishes.
- Letting a planned `build_to_drop` land before B's real drop. If the detected drop sounds wrong, choose the next stronger low-frequency energy jump as the drop cue.
- Treating `first_credible_impact_sec` as the main drop for every melodic song. For melodic bass, the first impact may be an intro/verse lift; check `drop_candidates` and prefer the main `drop_impact_sec` for set peaks.
- Long blends between incompatible vocal hooks.
- Long blends, vocal blends, or build layering across distant Camelot keys. Key is not a hard rule, but if the keys are far apart, the transition must hide or remove melody overlap.
- Cutting a lyric phrase just because the analyzer labeled the region `break` or `outro`; many melodic bass breaks and outros still contain lead vocals or hook tails.
- Double drops when both tracks have dense lead melodies in clashing keys.
- Repeated peak-to-peak transitions without a breath; heavy drops lose impact if every track is max energy.
- Blindly trusting BPM at 70/87 for bass music; check canonical half-time.
- Treating every festival-edit cue as a full song. Heavy bursts should often be shorter than vocal anchors.
- Running more than 3-5 heavy bursts in a row without an anthem, melodic, or vocal reset.
- Representing `same_song_remix_pivot`, `anthem_mashup_reset`, or `heavy_micro_run` as unsupported raw renderer types when a renderable transition type is required.
