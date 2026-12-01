import { randomUUID } from "node:crypto";

export const POOL_TABLE = Object.freeze({
  width: 1000,
  height: 500,
  minX: 62,
  maxX: 938,
  minY: 62,
  maxY: 438,
  ballRadius: 10,
  pocketRadius: 27,
});

export const POOL_POCKETS = Object.freeze([
  Object.freeze({ x: 48, y: 48 }),
  Object.freeze({ x: 500, y: 38 }),
  Object.freeze({ x: 952, y: 48 }),
  Object.freeze({ x: 48, y: 452 }),
  Object.freeze({ x: 500, y: 462 }),
  Object.freeze({ x: 952, y: 452 }),
]);

const FIXED_STEP = 1 / 120;
const MAX_SHOT_SECONDS = 12;
const SNAPSHOT_EVERY_STEPS = 8;
const FRICTION = 390;
const BALL_RESTITUTION = 0.94;
const CUSHION_RESTITUTION = 0.82;
const STOP_SPEED = 2.5;
const BALL_DIAMETER = POOL_TABLE.ballRadius * 2;

const RACK_ROWS = [
  [1],
  [9, 2],
  [3, 8, 10],
  [11, 4, 12, 5],
  [6, 13, 7, 14, 15],
];

export function poolBallGroup(number) {
  if (!Number.isInteger(number) || number < 1 || number > 15 || number === 8) return null;
  return number <= 7 ? "solids" : "stripes";
}

function makeRack() {
  const balls = [{ id: "cue", number: 0, kind: "cue", x: 260, y: 250, vx: 0, vy: 0, pocketed: false }];
  RACK_ROWS.forEach((row, rowIndex) => {
    row.forEach((number, columnIndex) => {
      balls.push({
        id: number,
        number,
        kind: number === 8 ? "eight" : poolBallGroup(number),
        x: 690 + rowIndex * 20.6,
        y: 250 + (columnIndex * 2 - rowIndex) * 10.45,
        vx: 0,
        vy: 0,
        pocketed: false,
      });
    });
  });
  return balls;
}

export function createEightBallPoolState(players, { startedAt = Date.now() } = {}) {
  if (!Array.isArray(players) || players.length !== 2) {
    throw new RangeError("8 Ball Pool needs exactly two players.");
  }
  const gamePlayers = players.map((player) => ({
    playerId: player.id,
    playerName: player.name,
    avatarUrl: player.avatarUrl ?? null,
    customization: player.customization ?? {},
    group: null,
  }));

  return {
    players: gamePlayers,
    balls: makeRack(),
    currentPlayerId: gamePlayers[0].playerId,
    status: "playing",
    phase: "aiming",
    ballInHand: false,
    winnerPlayerId: null,
    finishReason: null,
    abandonedPlayerId: null,
    startedAt,
    finishedAt: null,
    shotCount: 0,
    lastShot: null,
    shotHistory: [],
    rematchVotes: [],
  };
}

function snapshot(balls, timeMs) {
  return {
    timeMs: Math.round(timeMs),
    balls: balls.map((ball) => [
      Math.round(ball.x * 100) / 100,
      Math.round(ball.y * 100) / 100,
      ball.pocketed ? 1 : 0,
    ]),
  };
}

function pocketBall(ball, pocket) {
  ball.pocketed = true;
  ball.x = pocket.x;
  ball.y = pocket.y;
  ball.vx = 0;
  ball.vy = 0;
}

function applyCushionsAndPockets(ball, pocketedNumbers, cueBallPocketed, firstBallHit, railAfterContact, objectBallsToRailAfterContact) {
  let closestPocket = null;
  let closestDistanceSquared = POOL_TABLE.pocketRadius ** 2;
  for (const pocket of POOL_POCKETS) {
    const dx = ball.x - pocket.x;
    const dy = ball.y - pocket.y;
    const distanceSquared = dx * dx + dy * dy;
    if (distanceSquared <= closestDistanceSquared) {
      closestDistanceSquared = distanceSquared;
      closestPocket = pocket;
    }
  }
  if (closestPocket) {
    pocketBall(ball, closestPocket);
    if (ball.kind === "cue") cueBallPocketed.value = true;
    else pocketedNumbers.push(ball.number);
    return;
  }

  if (ball.x < POOL_TABLE.minX) {
    ball.x = POOL_TABLE.minX;
    ball.vx = Math.abs(ball.vx) * CUSHION_RESTITUTION;
    if (firstBallHit.value !== null) {
      railAfterContact.value = true;
      if (ball.kind !== "cue") objectBallsToRailAfterContact.add(ball.number);
    }
  } else if (ball.x > POOL_TABLE.maxX) {
    ball.x = POOL_TABLE.maxX;
    ball.vx = -Math.abs(ball.vx) * CUSHION_RESTITUTION;
    if (firstBallHit.value !== null) {
      railAfterContact.value = true;
      if (ball.kind !== "cue") objectBallsToRailAfterContact.add(ball.number);
    }
  }
  if (ball.y < POOL_TABLE.minY) {
    ball.y = POOL_TABLE.minY;
    ball.vy = Math.abs(ball.vy) * CUSHION_RESTITUTION;
    if (firstBallHit.value !== null) {
      railAfterContact.value = true;
      if (ball.kind !== "cue") objectBallsToRailAfterContact.add(ball.number);
    }
  } else if (ball.y > POOL_TABLE.maxY) {
    ball.y = POOL_TABLE.maxY;
    ball.vy = -Math.abs(ball.vy) * CUSHION_RESTITUTION;
    if (firstBallHit.value !== null) {
      railAfterContact.value = true;
      if (ball.kind !== "cue") objectBallsToRailAfterContact.add(ball.number);
    }
  }
}

function resolveBallCollision(first, second, firstBallHit) {
  let dx = second.x - first.x;
  let dy = second.y - first.y;
  let distance = Math.hypot(dx, dy);
  if (distance >= BALL_DIAMETER) return;
  if (distance < 0.0001) {
    dx = first.id < second.id ? 1 : -1;
    dy = 0;
    distance = 1;
  }

  const normalX = dx / distance;
  const normalY = dy / distance;
  const relativeNormalSpeed = (second.vx - first.vx) * normalX + (second.vy - first.vy) * normalY;
  if (relativeNormalSpeed < 0) {
    if (first.kind === "cue" && second.kind !== "cue" && firstBallHit.value === null) {
      firstBallHit.value = second.number;
    } else if (second.kind === "cue" && first.kind !== "cue" && firstBallHit.value === null) {
      firstBallHit.value = first.number;
    }
    const impulse = -(1 + BALL_RESTITUTION) * relativeNormalSpeed / 2;
    first.vx -= impulse * normalX;
    first.vy -= impulse * normalY;
    second.vx += impulse * normalX;
    second.vy += impulse * normalY;
  }

  const overlap = BALL_DIAMETER - distance;
  first.x -= normalX * overlap / 2;
  first.y -= normalY * overlap / 2;
  second.x += normalX * overlap / 2;
  second.y += normalY * overlap / 2;
}

export function simulatePoolPhysics(initialBalls, { angle, power, maxSeconds = MAX_SHOT_SECONDS } = {}) {
  if (!Array.isArray(initialBalls)) throw new TypeError("Pool balls must be an array.");
  if (!Number.isFinite(angle) || !Number.isFinite(power) || power < 0.08 || power > 1) {
    throw new RangeError("A pool shot needs a valid direction and power from 0.08 to 1.");
  }
  const balls = initialBalls.map((ball) => ({ ...ball, vx: 0, vy: 0 }));
  const cueBall = balls.find((ball) => ball.kind === "cue");
  if (!cueBall || cueBall.pocketed) throw new RangeError("Place the cue ball before shooting.");
  const shotSpeed = 180 + power * 560;
  cueBall.vx = Math.cos(angle) * shotSpeed;
  cueBall.vy = Math.sin(angle) * shotSpeed;
  const firstBallHit = { value: null };
  const cueBallPocketed = { value: false };
  const railAfterContact = { value: false };
  const objectBallsToRailAfterContact = new Set();
  const pocketedNumbers = [];
  const frames = [snapshot(balls, 0)];
  const maxSteps = Math.max(1, Math.floor(maxSeconds / FIXED_STEP));
  let elapsedMs = 0;

  for (let step = 1; step <= maxSteps; step += 1) {
    for (const ball of balls) {
      if (ball.pocketed) continue;
      ball.x += ball.vx * FIXED_STEP;
      ball.y += ball.vy * FIXED_STEP;
      applyCushionsAndPockets(ball, pocketedNumbers, cueBallPocketed, firstBallHit, railAfterContact, objectBallsToRailAfterContact);
    }

    for (let firstIndex = 0; firstIndex < balls.length; firstIndex += 1) {
      const first = balls[firstIndex];
      if (first.pocketed) continue;
      for (let secondIndex = firstIndex + 1; secondIndex < balls.length; secondIndex += 1) {
        const second = balls[secondIndex];
        if (!second.pocketed) resolveBallCollision(first, second, firstBallHit);
      }
    }

    let anyMoving = false;
    for (const ball of balls) {
      if (ball.pocketed) continue;
      const speed = Math.hypot(ball.vx, ball.vy);
      if (speed <= STOP_SPEED) {
        ball.vx = 0;
        ball.vy = 0;
        continue;
      }
      const nextSpeed = Math.max(0, speed - FRICTION * FIXED_STEP);
      const scale = nextSpeed / speed;
      ball.vx *= scale;
      ball.vy *= scale;
      anyMoving ||= nextSpeed > 0;
    }

    elapsedMs = step * FIXED_STEP * 1000;
    if (step % SNAPSHOT_EVERY_STEPS === 0) frames.push(snapshot(balls, elapsedMs));
    if (!anyMoving) break;
  }

  for (const ball of balls) {
    ball.vx = 0;
    ball.vy = 0;
  }
  if (frames.at(-1)?.timeMs !== Math.round(elapsedMs)) frames.push(snapshot(balls, elapsedMs));
  return {
    balls,
    frames,
    durationMs: Math.max(180, Math.round(elapsedMs)),
    firstBallHit: firstBallHit.value,
    railAfterContact: railAfterContact.value,
    objectBallsToRailAfterContact: [...objectBallsToRailAfterContact],
    pocketedNumbers,
    cueBallPocketed: cueBallPocketed.value,
  };
}

function countGroupBalls(balls, group) {
  if (!group) return 0;
  return balls.filter((ball) => !ball.pocketed && poolBallGroup(ball.number) === group).length;
}

export function resolvePoolShotOutcome(game, shooterId, physics, { angle, power, startedAt = Date.now() } = {}) {
  const shooterIndex = game.players.findIndex((player) => player.playerId === shooterId);
  if (shooterIndex < 0) throw new RangeError("Shooter is not part of this match.");
  const shooter = game.players[shooterIndex];
  const opponent = game.players[1 - shooterIndex];
  const ownBallsBeforeShot = countGroupBalls(game.balls, shooter.group);
  let foulReason = null;

  if (physics.cueBallPocketed) foulReason = "cue_ball_pocketed";
  else if (physics.firstBallHit === null) foulReason = "no_object_ball_contact";
  else if (shooter.group === null && physics.firstBallHit === 8) foulReason = "eight_ball_hit_on_open_table";
  else if (shooter.group && ownBallsBeforeShot > 0 && poolBallGroup(physics.firstBallHit) !== shooter.group) foulReason = "wrong_group_hit_first";
  else if (shooter.group && ownBallsBeforeShot === 0 && physics.firstBallHit !== 8) foulReason = "eight_ball_must_be_hit";
  else if (game.shotCount === 0 && physics.pocketedNumbers.length === 0
    && (physics.objectBallsToRailAfterContact?.length ?? 0) < 4) foulReason = "illegal_break";
  else if (physics.pocketedNumbers.length === 0 && !physics.railAfterContact) foulReason = "no_rail_after_contact";

  const eightBallPocketed = physics.pocketedNumbers.includes(8);
  let winnerPlayerId = null;
  let status = "playing";
  let finishReason = null;
  if (eightBallPocketed) {
    const legalEightBall = shooter.group !== null
      && ownBallsBeforeShot === 0
      && physics.firstBallHit === 8
      && !foulReason
      && !physics.cueBallPocketed;
    winnerPlayerId = legalEightBall ? shooterId : opponent.playerId;
    status = "won";
    finishReason = legalEightBall ? "legal_eight_ball" : "eight_ball_foul_or_early";
  }

  let players = game.players.map((player) => ({ ...player }));
  if (!foulReason && shooter.group === null && !eightBallPocketed) {
    const firstPocketedGroupBall = physics.pocketedNumbers
      .map((number) => poolBallGroup(number))
      .find(Boolean);
    if (firstPocketedGroupBall) {
      players = players.map((player) => ({
        ...player,
        group: player.playerId === shooterId
          ? firstPocketedGroupBall
          : firstPocketedGroupBall === "solids" ? "stripes" : "solids",
      }));
    }
  }

  const updatedShooter = players[shooterIndex];
  const pocketedOwnBall = !foulReason
    && physics.pocketedNumbers.some((number) => poolBallGroup(number) === updatedShooter.group);
  const nextPlayerId = status === "won"
    ? null
    : foulReason ? opponent.playerId : pocketedOwnBall ? shooterId : opponent.playerId;
  const pendingPhase = status === "won" ? "finished" : foulReason ? "ball-in-hand" : "aiming";
  const shotId = randomUUID();
  const summary = {
    id: shotId,
    shooterId,
    shooterName: shooter.playerName,
    angle,
    power,
    firstBallHit: physics.firstBallHit,
    pocketedNumbers: [...physics.pocketedNumbers],
    foulReason,
    cueBallPocketed: physics.cueBallPocketed,
    eightBallPocketed,
    result: status === "won" ? "match_won" : foulReason ? "foul" : "shot",
    timestamp: startedAt,
  };

  return {
    ...game,
    players,
    balls: physics.balls,
    status,
    phase: "animating",
    currentPlayerId: nextPlayerId,
    ballInHand: Boolean(foulReason),
    winnerPlayerId,
    finishReason,
    finishedAt: status === "won" ? startedAt : null,
    shotCount: game.shotCount + 1,
    lastShot: {
      ...summary,
      startedAt,
      durationMs: physics.durationMs,
      frames: physics.frames,
    },
    shotHistory: [...game.shotHistory, summary].slice(-100),
    rematchVotes: [],
    pendingTransition: {
      phase: pendingPhase,
      currentPlayerId: nextPlayerId,
      ballInHand: Boolean(foulReason),
    },
    animationEndsAt: startedAt + physics.durationMs,
  };
}

export function applyPoolShot(game, playerId, { angle, power } = {}, { now = Date.now } = {}) {
  if (game.status !== "playing") return { ok: false, code: "GAME_NOT_ACTIVE", message: "This match has ended." };
  if (game.phase === "animating") return { ok: false, code: "BALLS_MOVING", message: "Wait for the balls to stop before shooting again." };
  if (game.phase === "ball-in-hand") return { ok: false, code: "BALL_IN_HAND", message: "Place the cue ball before taking a shot." };
  const shooter = game.players.find((player) => player.playerId === playerId);
  if (!shooter) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this pool match." };
  if (game.currentPlayerId !== playerId) return { ok: false, code: "NOT_YOUR_TURN", message: "Wait for your turn." };
  if (!Number.isFinite(angle) || angle < -Math.PI || angle > Math.PI) {
    return { ok: false, code: "INVALID_ANGLE", message: "Aim the cue within a valid direction." };
  }
  if (!Number.isFinite(power) || power < 0.08 || power > 1) {
    return { ok: false, code: "INVALID_POWER", message: "Choose shot power from 8% to 100%." };
  }

  const physics = simulatePoolPhysics(game.balls, { angle, power });
  return {
    ok: true,
    game: resolvePoolShotOutcome(game, playerId, physics, { angle, power, startedAt: now() }),
  };
}

export function placeCueBall(game, playerId, { x, y } = {}) {
  if (game.status !== "playing" || game.phase !== "ball-in-hand" || !game.ballInHand) {
    return { ok: false, code: "BALL_IN_HAND_NOT_ACTIVE", message: "Ball-in-hand placement is not available." };
  }
  if (game.currentPlayerId !== playerId) return { ok: false, code: "NOT_YOUR_TURN", message: "Wait for your turn." };
  if (!Number.isFinite(x) || !Number.isFinite(y)
    || x < POOL_TABLE.minX + 14 || x > POOL_TABLE.maxX - 14
    || y < POOL_TABLE.minY + 14 || y > POOL_TABLE.maxY - 14) {
    return { ok: false, code: "INVALID_CUE_POSITION", message: "Place the cue ball on the felt, away from the rails." };
  }
  if (POOL_POCKETS.some((pocket) => Math.hypot(x - pocket.x, y - pocket.y) < POOL_TABLE.pocketRadius + 5)) {
    return { ok: false, code: "INVALID_CUE_POSITION", message: "The cue ball cannot be placed in a pocket." };
  }
  if (game.balls.some((ball) => !ball.pocketed && ball.kind !== "cue"
    && Math.hypot(x - ball.x, y - ball.y) < BALL_DIAMETER + 1)) {
    return { ok: false, code: "INVALID_CUE_POSITION", message: "Leave enough room between the cue ball and other balls." };
  }

  return {
    ok: true,
    game: {
      ...game,
      balls: game.balls.map((ball) => ball.kind === "cue"
        ? { ...ball, x, y, vx: 0, vy: 0, pocketed: false }
        : ball),
      phase: "aiming",
      ballInHand: false,
    },
  };
}

export function finishPoolShotAnimation(game) {
  if (game.phase !== "animating" || !game.pendingTransition) return game;
  return {
    ...game,
    phase: game.pendingTransition.phase,
    currentPlayerId: game.pendingTransition.currentPlayerId,
    ballInHand: game.pendingTransition.ballInHand,
    pendingTransition: null,
    animationEndsAt: null,
  };
}

export function surrenderPoolGame(game, playerId) {
  if (game.status !== "playing" || game.phase === "animating") {
    return { ok: false, code: "GAME_NOT_ACTIVE", message: "Wait until the balls stop before surrendering." };
  }
  if (!game.players.some((player) => player.playerId === playerId)) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this pool match." };
  }
  return {
    ok: true,
    game: {
      ...game,
      status: "abandoned",
      phase: "finished",
      currentPlayerId: null,
      ballInHand: false,
      abandonedPlayerId: playerId,
      pendingTransition: null,
      animationEndsAt: null,
      rematchVotes: [],
    },
  };
}

export function addPoolRematchVote(game, playerId) {
  if (!((game.status === "won" || game.status === "abandoned") && game.phase === "finished")) {
    return { ok: false, code: "GAME_NOT_FINISHED", message: "Both players can request a rematch after the match ends." };
  }
  if (!game.players.some((player) => player.playerId === playerId)) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this pool match." };
  }
  if (game.rematchVotes.includes(playerId)) {
    return { ok: false, code: "REMATCH_ALREADY_REQUESTED", message: "You already requested a rematch." };
  }
  return { ok: true, game: { ...game, rematchVotes: [...game.rematchVotes, playerId] } };
}
