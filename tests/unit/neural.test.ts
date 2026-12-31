import test from 'node:test';
import assert from 'node:assert/strict';
import { NeuralNetwork, type NeuralFlow } from '../../src/renderer/neural';
import { createSlotRuntime, type SlotRuntime } from '../../src/runtime/slotRuntime';
import type { SlotBinding } from '../../src/shared/types';

function makeSlot(id: string, index: number): SlotRuntime {
  const binding: SlotBinding = {
    id,
    label: id,
    short: id.toUpperCase(),
    enabled: true,
    sourceType: 'metric',
    metric: 'cpu.load',
    group: 'test',
    keywords: [],
    regex: '',
    flowTarget: 'core',
    colorOverride: 'auto',
  };
  return createSlotRuntime(binding, index);
}

function makeFlows(targets: number[]): NeuralFlow[] {
  return targets.map((targetIndex, i) => ({
    targetIndex,
    phase: i * 0.13,
    speed: 1,
  }));
}

test('NeuralNetwork turns slot pulses into flow-following cascades that hit the core', () => {
  const net = new NeuralNetwork(32);
  const slots = [makeSlot('a', 0), makeSlot('b', 1), makeSlot('c', 2)];
  const flows = makeFlows([1, 2, -1]);
  net.configure(slots.length, flows);

  slots[0].pulse = 0.6;
  slots[0].pulseStartedAt = 1000;
  let maxCoreSurge = 0;
  for (let frame = 0; frame < 140; frame++) {
    net.update(0.05, slots, flows, 'balanced', 'full', 1, false);
    maxCoreSurge = Math.max(maxCoreSurge, net.coreSurge);
  }

  const d = net.diagnostics();
  assert.equal(d.spawnedEvents, 1, 'one slot pulse creates one event action potential');
  assert.equal(d.spawnedAmbient, 0, 'deterministic tests do not enable spontaneous firing');
  assert.equal(d.eventPropagations, 2, 'the impulse follows a -> b -> c before the core');
  assert.equal(d.eventCoreHits, 1, 'the terminal flow delivers one event impulse to the core');
  assert.equal(d.activeImpulses, 0);
  assert.ok(maxCoreSurge > 0.3, 'core feedback rises when the cascade arrives');
  assert.ok(net.arrivalFlash.length === 3);

  // An unchanged pulse timestamp must not replay the same event every frame.
  net.update(0.05, slots, flows, 'balanced', 'full', 1, false);
  assert.equal(net.diagnostics().spawnedEvents, 1);
});

test('NeuralNetwork double-fires strong events, freezes on sleep and resumes on new pulses', () => {
  const net = new NeuralNetwork(16);
  const slots = [makeSlot('a', 0)];
  const flows = makeFlows([-1]);
  net.configure(1, flows);
  slots[0].pulse = 1;
  slots[0].pulseStartedAt = 100;

  net.update(0.016, slots, flows, 'balanced', 'full', 1, false);
  let d = net.diagnostics();
  assert.equal(d.spawnedEvents, 1);
  assert.equal(d.activeImpulses, 2, 'critical strength starts a primary and a delayed echo');
  assert.equal(d.queuedImpulses, 1);

  net.sleep();
  d = net.diagnostics();
  assert.equal(d.activeImpulses, 0, 'static mode drops travelling impulses');
  assert.equal(net.coreSurge, 0);
  net.update(0.016, slots, flows, 'balanced', 'full', 1, false);
  assert.equal(net.diagnostics().spawnedEvents, 1, 'sleep does not replay an already consumed pulse');

  slots[0].pulseStartedAt = 500;
  net.update(0.016, slots, flows, 'balanced', 'full', 1, false);
  assert.equal(net.diagnostics().spawnedEvents, 2, 'a fresh pulse fires again after resuming');
});

test('NeuralNetwork ambient firing skips muted slots and scales its active budget by tier and motion', () => {
  const net = new NeuralNetwork(48);
  const slots = [makeSlot('a', 0), makeSlot('b', 1), makeSlot('c', 2)];
  const flows = makeFlows([-1, -1, -1]);
  net.configure(slots.length, flows);

  net.update(0.5, slots, flows, 'balanced', 'full', 1, false);
  assert.equal(net.diagnostics().spawnedAmbient, 0, 'spontaneity can be disabled without freezing the network');
  net.update(0.5, slots, flows, 'balanced', 'full', 1, true);
  const d = net.diagnostics();
  assert.equal(d.spawnedAmbient, 1, 'an ambient tick emits a weak impulse');
  assert.equal(d.spawnedEvents, 0);
  assert.ok(d.activeImpulses >= 1);

  net.configure(slots.length, flows);
  for (const slot of slots) slot.muted = true;
  for (let frame = 0; frame < 10; frame++) net.update(0.5, slots, flows, 'balanced', 'full', 1, true);
  assert.equal(net.diagnostics().spawnedAmbient, 0, 'muted sectors stay dark during idle firing');

  for (const slot of slots) slot.muted = false;
  net.update(0.01, slots, flows, 'eco', 'full', 1, false);
  assert.equal(net.limit(), 14);
  net.update(0.01, slots, flows, 'balanced', 'calm', 1, false);
  assert.equal(net.limit(), 18);
  net.update(0.01, slots, flows, 'quality', 'full', 1, false);
  assert.equal(net.limit(), 36);
});

test('NeuralNetwork AI injections use the ambient pool and core feedback without event counters', () => {
  const net = new NeuralNetwork(16);
  const slots = [makeSlot('a', 0), makeSlot('b', 1), makeSlot('c', 2)];
  const flows = makeFlows([-1, -1, -1]);
  net.configure(slots.length, flows);
  net.update(0.016, slots, flows, 'balanced', 'full', 1, false);

  assert.equal(net.injectAi(slots, 2, 0.5, 1), 2);
  let d = net.diagnostics();
  assert.equal(d.spawnedAi, 2);
  assert.equal(d.spawnedEvents, 0, 'AI activity is not a telemetry/event');
  assert.equal(d.spawnedAmbient, 0, 'AI activity has its own visual counter');
  assert.equal(d.activeImpulses, 2);

  let maxCoreSurge = 0;
  for (let frame = 0; frame < 160; frame++) {
    net.update(0.05, slots, flows, 'balanced', 'full', 1, false);
    maxCoreSurge = Math.max(maxCoreSurge, net.coreSurge);
  }
  d = net.diagnostics();
  assert.ok(d.coreHits >= 2, 'AI impulses reach the core and feed existing core feedback');
  assert.equal(d.eventCoreHits, 0, 'event counters stay untouched');
  assert.equal(d.eventPropagations, 0);
  assert.ok(maxCoreSurge > 0.3);
  assert.equal(d.activeImpulses, 0);

  for (const slot of slots) slot.muted = true;
  assert.equal(net.injectAi(slots, 2, 0.5, 1), 0, 'muted sectors produce no AI activity');
  assert.equal(net.diagnostics().spawnedAi, 2);
});

test('NeuralNetwork hears music as spatially mapped sensory potentials without event counters', () => {
  const net = new NeuralNetwork(48);
  const slots = Array.from({ length: 24 }, (_, i) => makeSlot(`music-${i}`, i));
  const flows = makeFlows(Array.from({ length: 24 }, () => -1));
  net.configure(slots.length, flows);
  const bands = new Float32Array(64);
  net.updateAudio(0.016, slots, 'balanced', 'full', bands, 0, 0, 0, 0, false, 0);

  let lowResponse = 0;
  let highResponse = 0;
  let maxAudioCore = 0;
  for (let frame = 0; frame < 240; frame++) {
    bands.fill(0);
    const attack = Math.min(1, (frame + 1) / 8);
    for (let b = 0; b < 8; b++) bands[b] = 0.9 * attack;
    for (let b = 8; b < 12; b++) bands[b] = 0.12 * attack;
    net.updateAudio(0.016, slots, 'balanced', 'full', bands, 0.8 * attack, 0.72 * attack, 0.06, 0.03, true, 0);
    net.update(0.016, slots, flows, 'balanced', 'full', 1, false);
    maxAudioCore = Math.max(maxAudioCore, net.audioCore);
    if (frame >= 40) {
      // Low bands occupy the first three 24-slot sectors; the far side stays calm.
      for (let i = 0; i < 4; i++) lowResponse = Math.max(lowResponse, net.audioReaction[i]);
      for (let i = 12; i < 24; i++) highResponse = Math.max(highResponse, net.audioReaction[i]);
    }
  }

  const d = net.diagnostics();
  assert.ok(d.spawnedAudio >= 2, 'onsets and sustained tones create sensory potentials');
  assert.ok(d.audioCoreHits >= 1, 'music-driven waves reach the core');
  assert.ok(maxAudioCore > 0.15, 'core receives a soft music bloom');
  assert.ok(d.audioPeak > 0.2, 'local sensory response is visible on the ring');
  assert.ok(lowResponse > highResponse * 2, `low bands excite the low-frequency side (${lowResponse.toFixed(2)} vs ${highResponse.toFixed(2)})`);
  assert.equal(d.spawnedEvents, 0, 'music is not a telemetry/event');
  assert.equal(d.eventPropagations, 0);
  assert.equal(d.eventCoreHits, 0);
  assert.equal(d.spawnedAmbient, 0, 'the test disables spontaneous background firing');
  assert.equal(d.spawnedAi, 0);
  assert.equal(d.coreSurge, 0, 'music never paints the event shockwave');
  assert.equal(d.audioActive, true);
});

test('NeuralNetwork audio coupling freezes on static, respects mute and releases with silence', () => {
  const slots = [makeSlot('a', 0), makeSlot('b', 1), makeSlot('c', 2)];
  const flows = makeFlows([-1, -1, -1]);
  const bands = new Float32Array(64);
  bands.fill(0.8);
  const net = new NeuralNetwork(48);

  net.configure(slots.length, flows);
  net.updateAudio(0.016, slots, 'balanced', 'static', bands, 0.8, 0.8, 0.05, 0.02, true, 0);
  net.update(0.016, slots, flows, 'balanced', 'static', 1, false);
  let d = net.diagnostics();
  assert.equal(d.audioActive, false);
  assert.equal(d.spawnedAudio, 0, 'static mode is a strict visual freeze');
  assert.ok(net.audioReaction.every((value) => value === 0));

  net.configure(slots.length, flows);
  for (const slot of slots) slot.muted = true;
  for (let frame = 0; frame < 30; frame++) {
    net.updateAudio(0.016, slots, 'balanced', 'full', bands, 0.8, 0.8, 0.05, 0.02, true, 0);
    net.update(0.016, slots, flows, 'balanced', 'full', 1, false);
  }
  d = net.diagnostics();
  assert.equal(d.spawnedAudio, 0, 'muted sectors never become audio receptors');
  assert.ok(net.audioReaction.every((value) => value === 0));

  for (const slot of slots) slot.muted = false;
  net.configure(slots.length, flows);
  for (let frame = 0; frame < 30; frame++) {
    net.updateAudio(0.016, slots, 'balanced', 'full', bands, 0.8, 0.8, 0.05, 0.02, true, 0);
    net.update(0.016, slots, flows, 'balanced', 'full', 1, false);
  }
  const spawned = net.diagnostics().spawnedAudio;
  assert.ok(spawned >= 1);
  for (let frame = 0; frame < 240; frame++) {
    net.updateAudio(0.016, slots, 'balanced', 'full', bands, 0, 0, 0, 0, false, 0);
    net.update(0.016, slots, flows, 'balanced', 'full', 1, false);
  }
  d = net.diagnostics();
  assert.equal(d.spawnedAudio, spawned, 'silence does not spawn new music potentials');
  assert.equal(d.audioActive, false);
  assert.equal(d.audioPeak, 0, 'sensory membrane releases fully to rest');
  assert.ok(d.audioPresence < 0.04, 'the network returns to its spontaneous baseline');
  assert.equal(d.activeAudio, 0);
});
