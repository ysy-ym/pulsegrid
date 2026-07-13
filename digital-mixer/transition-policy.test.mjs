import test from "node:test";
import assert from "node:assert/strict";

import {
  MIN_LIVE_TAKEOVER_BEATS,
  allowsLiveTakeoverListeningConfirmation,
  formatBeatAmount,
  normalizeLiveTakeoverAudit,
  transitionDurationProfile,
} from "./transition-policy.mjs";

const tailAudit = {
  status: "fail",
  errors: [
    "04 CRASH OUT -> Lockdown: transition has only 9.30s of real A audio for a 12.63s transition. Rendering would pad silence; move the mix-out earlier or use a true hard cut.",
  ],
};

test("profiles the current 32-beat transition as a 23.6-beat live takeover", () => {
  const profile = transitionDurationProfile({
    plannedSec: 12.632,
    plannedBeats: 32,
    remainingOutgoingSec: 9.298,
  });
  assert.equal(profile.shortened, true);
  assert.equal(formatBeatAmount(profile.effectiveBeats), "23.6");
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: tailAudit, profile }), true);
});

test("requires at least a 16-beat live takeover", () => {
  const profile = transitionDurationProfile({
    plannedSec: 12.632,
    plannedBeats: 32,
    remainingOutgoingSec: 6.1,
  });
  assert.ok(profile.effectiveBeats < MIN_LIVE_TAKEOVER_BEATS);
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: tailAudit, profile }), false);
});

test("accepts the exact 16-beat boundary and rejects just below it", () => {
  const exact = transitionDurationProfile({
    plannedSec: 12.8,
    plannedBeats: 32,
    remainingOutgoingSec: 6.4,
  });
  const below = transitionDurationProfile({
    plannedSec: 12.8,
    plannedBeats: 32,
    remainingOutgoingSec: 6.35,
  });
  assert.equal(exact.effectiveBeats, 16);
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: tailAudit, profile: exact }), true);
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: tailAudit, profile: below }), false);
});

test("does not override other structural errors or transition types", () => {
  const profile = transitionDurationProfile({
    plannedSec: 12.632,
    plannedBeats: 32,
    remainingOutgoingSec: 9.298,
  });
  const mixedAudit = { ...tailAudit, errors: [...tailAudit.errors, "distant key melodic/vocal overlap"] };
  const incomingSpanAudit = { ...tailAudit, errors: [...tailAudit.errors, "transition has only 2.00s of real B audio for a 12.63s transition"] };
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: mixedAudit, profile }), false);
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: incomingSpanAudit, profile }), false);
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "echo_reset", audit: tailAudit, profile }), false);
});

test("requires a fail audit with at least one matching error", () => {
  const profile = transitionDurationProfile({ plannedSec: 12.632, plannedBeats: 32, remainingOutgoingSec: 9.298 });
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: { status: "fail", errors: [] }, profile }), false);
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: { ...tailAudit, status: "review" }, profile }), false);
});

test("full-length transitions keep their planned beat label", () => {
  const profile = transitionDurationProfile({
    plannedSec: 12.632,
    plannedBeats: 32,
    remainingOutgoingSec: 20,
  });
  assert.equal(profile.shortened, false);
  assert.equal(formatBeatAmount(profile.effectiveBeats), "32");
  assert.equal(allowsLiveTakeoverListeningConfirmation({ type: "bass_swap", audit: tailAudit, profile }), false);
});

test("normalizes only an eligible browser takeover from fail to review", () => {
  const profile = transitionDurationProfile({ plannedSec: 12.632, plannedBeats: 32, remainingOutgoingSec: 9.298 });
  const normalized = normalizeLiveTakeoverAudit({ type: "bass_swap", audit: tailAudit, profile });
  assert.equal(normalized.status, "review");
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.live_takeover.effective_beats, 23.55);
  const untouched = normalizeLiveTakeoverAudit({ type: "echo_reset", audit: tailAudit, profile });
  assert.equal(untouched, tailAudit);
});
