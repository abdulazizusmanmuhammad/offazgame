import assert from "node:assert/strict";
import test from "node:test";
import {
  POOL_TABLE,
  addPoolRematchVote,
  applyPoolShot,
  createEightBallPoolState,
  finishPoolShotAnimation,
  placeCueBall,
  poolBallGroup,
  resolvePoolShotOutcome,
  simulatePoolPhysics,
  surrenderPoolGame,
} from "../src/eightBallPool.js";

const players = [
  { id: "player-a", name: "Player A" },
  { id: "player-b", name: "Player B" },
];

function physicsResult(overrides = {}) {
  return {
    balls: createEightBallPoolState(players).balls,
    frames: [{ timeMs: 0, balls: [] }],
    durationMs: 180,
    firstBallHit: 1,
    pocketedNumbers: [],
    cueBallPocketed: false,
    railAfterContact: true,
    objectBallsToRailAfterContact: [],
    ...overrides,
  };
}

test("creates the complete 16-ball rack with the eight ball in the center", () => {
  const game = createEightBallPoolState(players, { startedAt: 123 });
  assert.equal(game.balls.length, 16);
  assert.equal(game.balls.filter((ball) => ball.kind === "cue").length, 1);
  assert.equal(game.balls.filter((ball) => ball.kind === "solids").length, 7);
  assert.equal(game.balls.filter((ball) => ball.kind === "stripes").length, 7);
  assert.equal(game.balls.filter((ball) => ball.kind === "eight").length, 1);
  assert.deepEqual(game.balls.find((ball) => ball.number === 8).x, 690 + 2 * 20.6);
  assert.equal(game.balls.find((ball) => ball.number === 8).y, 250);
  assert.equal(game.phase, "aiming");
  assert.equal(game.startedAt, 123);
  assert.equal(poolBallGroup(1), "solids");
  assert.equal(poolBallGroup(15), "stripes");
  assert.equal(poolBallGroup(8), null);
});

test("simulates ball-to-ball collision and records the first object ball hit", () => {
  const balls = [
    { id: "cue", number: 0, kind: "cue", x: 300, y: 250, pocketed: false },
    { id: 1, number: 1, kind: "solids", x: 340, y: 250, pocketed: false },
  ];
  const shot = simulatePoolPhysics(balls, { angle: 0, power: 0.45 });
  assert.equal(shot.firstBallHit, 1);
  assert.ok(shot.balls[1].x > 340);
  assert.ok(shot.durationMs >= 180);
  assert.equal(shot.balls.every(({ vx, vy }) => vx === 0 && vy === 0), true);
});

test("reflects balls from a cushion", () => {
  const shot = simulatePoolPhysics([
    { id: "cue", number: 0, kind: "cue", x: 930, y: 250, pocketed: false },
  ], { angle: 0, power: 0.3, maxSeconds: 0.12 });
  const lastX = shot.balls[0].x;
  assert.ok(lastX < 930, `expected rebound to move back from the right rail, received ${lastX}`);
  assert.ok(lastX >= POOL_TABLE.minX && lastX <= POOL_TABLE.maxX);
});

test("detects a cue-ball scratch into a pocket", () => {
  const shot = simulatePoolPhysics([
    { id: "cue", number: 0, kind: "cue", x: 500, y: 150, pocketed: false },
  ], { angle: -Math.PI / 2, power: 0.35 });
  assert.equal(shot.cueBallPocketed, true);
  assert.equal(shot.balls[0].pocketed, true);
});

test("friction slows a ball to rest and leaves it stationary", () => {
  const shot = simulatePoolPhysics([
    { id: "cue", number: 0, kind: "cue", x: 300, y: 250, pocketed: false },
  ], { angle: 0, power: 0.08 });
  assert.ok(shot.balls[0].x > 300);
  assert.ok(shot.balls[0].x < 400);
  assert.equal(shot.balls[0].vx, 0);
  assert.equal(shot.balls[0].vy, 0);
});

test("assigns groups on the first legal pocket and retains the turn", () => {
  const game = createEightBallPoolState(players);
  const result = resolvePoolShotOutcome(game, "player-a", physicsResult({ pocketedNumbers: [1] }));
  assert.equal(result.players[0].group, "solids");
  assert.equal(result.players[1].group, "stripes");
  assert.equal(result.currentPlayerId, "player-a");
  assert.equal(result.pendingTransition.phase, "aiming");
  assert.equal(finishPoolShotAnimation(result).phase, "aiming");
});

test("calls wrong-first-ball and no-rail fouls and awards ball-in-hand", () => {
  const game = createEightBallPoolState(players);
  game.players = game.players.map((player, index) => ({ ...player, group: index ? "stripes" : "solids" }));
  const wrongGroup = resolvePoolShotOutcome(game, "player-a", physicsResult({ firstBallHit: 9 }));
  assert.equal(wrongGroup.lastShot.foulReason, "wrong_group_hit_first");
  assert.equal(wrongGroup.pendingTransition.currentPlayerId, "player-b");
  assert.equal(wrongGroup.pendingTransition.phase, "ball-in-hand");

  const noRail = resolvePoolShotOutcome({ ...game, shotCount: 1 }, "player-a", physicsResult({ railAfterContact: false }));
  assert.equal(noRail.lastShot.foulReason, "no_rail_after_contact");
  assert.equal(noRail.currentPlayerId, "player-b");
  assert.equal(noRail.ballInHand, true);
});

test("requires a legal break when no ball is pocketed", () => {
  const game = createEightBallPoolState(players);
  const illegal = resolvePoolShotOutcome(game, "player-a", physicsResult({
    railAfterContact: true,
    objectBallsToRailAfterContact: [1],
  }));
  assert.equal(illegal.lastShot.foulReason, "illegal_break");
  assert.equal(illegal.pendingTransition.phase, "ball-in-hand");

  const legal = resolvePoolShotOutcome(game, "player-a", physicsResult({
    railAfterContact: true,
    objectBallsToRailAfterContact: [1, 2, 3, 4],
  }));
  assert.equal(legal.lastShot.foulReason, null);
  assert.equal(legal.pendingTransition.currentPlayerId, "player-b");
});

test("scratches are fouls and ball-in-hand placement is validated", () => {
  const game = createEightBallPoolState(players);
  const scratch = resolvePoolShotOutcome(game, "player-a", physicsResult({ cueBallPocketed: true }));
  assert.equal(scratch.lastShot.foulReason, "cue_ball_pocketed");
  assert.equal(scratch.ballInHand, true);
  assert.equal(scratch.currentPlayerId, "player-b");

  const ready = finishPoolShotAnimation(scratch);
  const outOfTurn = placeCueBall({ ...ready, currentPlayerId: "player-a" }, "player-b", { x: 400, y: 250 });
  assert.equal(outOfTurn.code, "NOT_YOUR_TURN");
  assert.equal(placeCueBall(ready, "player-b", { x: 10, y: 10 }).code, "INVALID_CUE_POSITION");
  assert.equal(placeCueBall(ready, "player-b", { x: 700, y: 250 }).code, "INVALID_CUE_POSITION");
  const placed = placeCueBall(ready, "player-b", { x: 400, y: 250 });
  assert.equal(placed.ok, true);
  assert.equal(placed.game.phase, "aiming");
  assert.equal(placed.game.balls.find((ball) => ball.kind === "cue").x, 400);
  assert.equal(placed.game.ballInHand, false);
});

test("awards only a cleared-group eight-ball and rejects an early eight", () => {
  const cleared = createEightBallPoolState(players);
  cleared.players = cleared.players.map((player, index) => ({ ...player, group: index ? "stripes" : "solids" }));
  cleared.balls = cleared.balls.map((ball) => poolBallGroup(ball.number) === "solids" ? { ...ball, pocketed: true } : ball);
  const legal = resolvePoolShotOutcome(cleared, "player-a", physicsResult({ firstBallHit: 8, pocketedNumbers: [8] }));
  assert.equal(legal.status, "won");
  assert.equal(legal.winnerPlayerId, "player-a");
  assert.equal(legal.finishReason, "legal_eight_ball");

  const early = createEightBallPoolState(players);
  early.players = early.players.map((player, index) => ({ ...player, group: index ? "stripes" : "solids" }));
  const loss = resolvePoolShotOutcome(early, "player-a", physicsResult({ firstBallHit: 8, pocketedNumbers: [8] }));
  assert.equal(loss.status, "won");
  assert.equal(loss.winnerPlayerId, "player-b");
  assert.equal(loss.finishReason, "eight_ball_foul_or_early");
});

test("requires turn, valid power, and stopped balls before a new shot", () => {
  const game = createEightBallPoolState(players);
  assert.equal(applyPoolShot(game, "player-b", { angle: 0, power: 0.5 }).code, "NOT_YOUR_TURN");
  assert.equal(applyPoolShot(game, "player-a", { angle: 0, power: 1.1 }).code, "INVALID_POWER");
  assert.equal(applyPoolShot(game, "player-a", { angle: 5, power: 0.5 }).code, "INVALID_ANGLE");
  const shot = applyPoolShot(game, "player-a", { angle: 0, power: 0.4 }, { now: () => 10 });
  assert.equal(shot.ok, true);
  assert.equal(shot.game.phase, "animating");
  assert.equal(applyPoolShot(shot.game, "player-a", { angle: 0, power: 0.4 }).code, "BALLS_MOVING");
  assert.equal(finishPoolShotAnimation(shot.game).pendingTransition, null);
});

test("supports surrender and mutual rematch votes without changing the result", () => {
  const started = createEightBallPoolState(players);
  const surrendered = surrenderPoolGame(started, "player-a");
  assert.equal(surrendered.ok, true);
  assert.equal(surrendered.game.status, "abandoned");
  assert.equal(surrendered.game.winnerPlayerId, null);
  const firstVote = addPoolRematchVote(surrendered.game, "player-a");
  assert.deepEqual(firstVote.game.rematchVotes, ["player-a"]);
  assert.equal(addPoolRematchVote(firstVote.game, "player-a").code, "REMATCH_ALREADY_REQUESTED");
  assert.deepEqual(addPoolRematchVote(firstVote.game, "player-b").game.rematchVotes, ["player-a", "player-b"]);
});
