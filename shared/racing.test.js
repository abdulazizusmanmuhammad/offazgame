import assert from "node:assert/strict";
import test from "node:test";
import {
  RACE_LAP_OPTIONS,
  RACING_CHECKPOINT_COUNT,
  RACING_TRACKS,
  createRacingState,
  forfeitRacingPlayer,
  getRacingTrackGeometry,
  normalizeRacingInput,
  normalizeRacingOptions,
  serializeRacingState,
  tickRacingGame,
  updateRacingInput,
} from "./racing.js";

function players(count = 2) {
  return Array.from({ length: count }, (_, index) => ({ id: `player-${index}`, name: `Player ${index}` }));
}

test("racing options accept catalog values and reject invalid tracks, laps, and toggles", () => {
  assert.deepEqual(normalizeRacingOptions({ trackId: "desert-circuit", laps: 5, collisionsEnabled: false, nitroEnabled: true }), {
    trackId: "desert-circuit", laps: 5, collisionsEnabled: false, nitroEnabled: true,
  });
  assert.deepEqual(RACE_LAP_OPTIONS, [1, 2, 3, 5]);
  assert.equal(RACING_TRACKS.length, 3);
  assert.throws(() => normalizeRacingOptions({ trackId: "unknown" }), /available racing track/);
  assert.throws(() => normalizeRacingOptions({ laps: 4 }), /must be 1, 2, 3, or 5/);
  assert.throws(() => normalizeRacingOptions({ nitroEnabled: 1 }), /boolean values/);
});

test("server accepts boolean controls only and never serializes a racer's input", () => {
  const racers = players();
  racers[0].accountId = "private-account-id";
  const game = createRacingState(racers, {}, 1_000);
  updateRacingInput(game, "player-0", { accelerate: true, left: false }, 1_100);
  assert.throws(() => updateRacingInput(game, "player-0", { accelerate: 1 }), /true or false/);
  assert.throws(() => updateRacingInput(game, "player-0", { accelerate: true, position: 500 }), /unsupported action/);
  assert.throws(() => normalizeRacingInput([]), /object/);
  assert.equal(Object.hasOwn(serializeRacingState(game, 1_200).players[0], "input"), false);
  assert.equal(Object.hasOwn(serializeRacingState(game, 1_200).players[0], "accountId"), false);
});

test("authoritative driving enforces speed and track boundaries", () => {
  const game = createRacingState(players(), { laps: 1 }, 0);
  tickRacingGame(game, 3_000);
  updateRacingInput(game, "player-0", { accelerate: true }, 3_001);
  assert.equal(game.status, "racing");
  const runner = game.players[0];
  runner.speed = 258;
  tickRacingGame(game, 3_050);
  assert.equal(runner.speed, 260);

  runner.x = 500;
  runner.y = 350;
  runner.heading = 0;
  runner.speed = 260;
  updateRacingInput(game, runner.playerId, { accelerate: true }, 3_051);
  tickRacingGame(game, 3_100);
  assert.equal(runner.x, 500);
  assert.equal(runner.y, 350);
  assert.ok(Math.abs(runner.speed) <= 36);
});

test("ordered checkpoints validate a complete lap and finish the race server-side", () => {
  const game = createRacingState(players(), { laps: 1, collisionsEnabled: false }, 0);
  tickRacingGame(game, 3_000);
  forfeitRacingPlayer(game, "player-1", 3_000);
  const runner = game.players[0];
  const track = RACING_TRACKS[0];
  let now = 3_000;

  function crossCheckpoint(index) {
    const angle = (Math.PI * 2 * index) / RACING_CHECKPOINT_COUNT;
    const tangentX = track.radiusX * Math.cos(angle);
    const tangentY = track.radiusY * Math.sin(angle);
    const tangentLength = Math.hypot(tangentX, tangentY);
    const unitX = tangentX / tangentLength;
    const unitY = tangentY / tangentLength;
    const checkpointX = 500 + track.radiusX * Math.sin(angle);
    const checkpointY = 350 - track.radiusY * Math.cos(angle);
    runner.x = checkpointX - unitX * 2;
    runner.y = checkpointY - unitY * 2;
    runner.heading = Math.atan2(unitY, unitX);
    runner.speed = 50;
    runner.input = { accelerate: false, brake: false, left: false, right: false, drift: false, nitro: false };
    now += 50;
    tickRacingGame(game, now);
  }

  crossCheckpoint(0);
  assert.equal(runner.nextCheckpoint, 1);
  assert.equal(runner.lap, 1);
  for (let index = 1; index < RACING_CHECKPOINT_COUNT; index += 1) crossCheckpoint(index);
  assert.equal(runner.nextCheckpoint, 0);
  crossCheckpoint(0);
  assert.equal(runner.finishPosition, 1);
  assert.equal(game.status, "won");
  assert.equal(game.winnerPlayerId, runner.playerId);
  assert.equal(serializeRacingState(game, now).players[0].input, undefined);
});
