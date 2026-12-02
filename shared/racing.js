export const RACING_TRACKS = Object.freeze([
  { id: "city-circuit", name: "City Circuit", environment: "city", roadWidth: 112, radiusX: 310, radiusY: 210, background: "#1d332f", road: "#343943", accent: "#48d6c6" },
  { id: "desert-circuit", name: "Desert Circuit", environment: "desert", roadWidth: 118, radiusX: 320, radiusY: 205, background: "#806044", road: "#51473e", accent: "#ffc46b" },
  { id: "forest-circuit", name: "Forest Circuit", environment: "forest", roadWidth: 108, radiusX: 300, radiusY: 215, background: "#244536", road: "#343b3c", accent: "#84e596" },
]);

export const RACE_LAP_OPTIONS = Object.freeze([1, 2, 3, 5]);
export const RACING_CHECKPOINT_COUNT = 12;
const WORLD = { centerX: 500, centerY: 350 };
const CAR_COLORS = ["#ff5b67", "#52a9ff", "#ffcb59", "#62e2a2"];
const CONTROL_KEYS = ["accelerate", "brake", "left", "right", "drift", "nitro"];

function trackById(trackId) {
  const track = RACING_TRACKS.find((candidate) => candidate.id === trackId);
  if (!track) throw new TypeError("Choose an available racing track.");
  return track;
}

export function normalizeRacingOptions({ trackId = "city-circuit", laps = 3, collisionsEnabled = true, nitroEnabled = true } = {}) {
  trackById(trackId);
  if (!RACE_LAP_OPTIONS.includes(laps)) throw new TypeError("Race laps must be 1, 2, 3, or 5.");
  if (typeof collisionsEnabled !== "boolean" || typeof nitroEnabled !== "boolean") {
    throw new TypeError("Race options must be boolean values.");
  }
  return { trackId, laps, collisionsEnabled, nitroEnabled };
}

function pathPoint(track, index) {
  const angle = (Math.PI * 2 * index) / RACING_CHECKPOINT_COUNT;
  return { x: WORLD.centerX + track.radiusX * Math.sin(angle), y: WORLD.centerY - track.radiusY * Math.cos(angle) };
}

function pathTangent(track, index) {
  const angle = (Math.PI * 2 * index) / RACING_CHECKPOINT_COUNT;
  const x = track.radiusX * Math.cos(angle);
  const y = track.radiusY * Math.sin(angle);
  const length = Math.hypot(x, y) || 1;
  return { x: x / length, y: y / length };
}

function gateDistance(position, checkpoint) {
  return (position.x - checkpoint.x) * checkpoint.tangent.x + (position.y - checkpoint.y) * checkpoint.tangent.y;
}

function createCheckpoints(track) {
  return Array.from({ length: RACING_CHECKPOINT_COUNT }, (_, index) => ({ ...pathPoint(track, index), tangent: pathTangent(track, index) }));
}

function makeRunner(player, index, playerCount, checkpoints, now) {
  const playerId = player.id ?? player.playerId;
  if (typeof playerId !== "string" || !playerId) throw new TypeError("Every racer must have a valid player identity.");
  const checkpoint = checkpoints[0];
  const normal = { x: -checkpoint.tangent.y, y: checkpoint.tangent.x };
  const laneOffset = (index - (playerCount - 1) / 2) * 28;
  return {
    playerId, accountId: player.accountId ?? null, name: player.name, avatarUrl: player.avatarUrl ?? null,
    customization: player.customization ?? {}, color: CAR_COLORS[index], position: index + 1,
    x: checkpoint.x + checkpoint.tangent.x * 22 + normal.x * laneOffset,
    y: checkpoint.y + checkpoint.tangent.y * 22 + normal.y * laneOffset,
    heading: Math.atan2(checkpoint.tangent.y, checkpoint.tangent.x), speed: 0, nitro: 100,
    lap: 1, nextCheckpoint: 1, distanceToNextCheckpoint: 0,
    finishPosition: null, finishedAt: null, dnf: false, connected: true, disconnectedAt: null,
    input: Object.fromEntries(CONTROL_KEYS.map((key) => [key, false])), lastInputAt: now, drifting: false,
  };
}

export function createRacingState(players, options = {}, now = Date.now()) {
  if (!Array.isArray(players) || players.length < 2 || players.length > 4) throw new TypeError("A race needs two to four players.");
  const raceOptions = normalizeRacingOptions(options);
  const checkpoints = createCheckpoints(trackById(raceOptions.trackId));
  return {
    status: "countdown", phase: "countdown", ...raceOptions,
    players: players.map((player, index) => makeRunner(player, index, players.length, checkpoints, now)),
    winnerPlayerId: null, countdownEndsAt: now + 3_000, startedAt: null, finishedAt: null,
    lastTickAt: now, raceTimeLimitMs: raceOptions.laps * 120_000, rematchVotes: [],
  };
}

export function normalizeRacingInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Race controls must be an object.");
  if (Object.keys(input).some((key) => !CONTROL_KEYS.includes(key))) throw new TypeError("Race controls contain an unsupported action.");
  if (Object.values(input).some((value) => typeof value !== "boolean")) throw new TypeError("Race controls must be true or false.");
  return Object.fromEntries(CONTROL_KEYS.map((key) => [key, input[key] === true]));
}

export function updateRacingInput(game, playerId, input, now = Date.now()) {
  if (!game || !["countdown", "racing"].includes(game.status)) throw new TypeError("Race controls are not available right now.");
  const runner = game.players.find((player) => player.playerId === playerId);
  if (!runner || runner.dnf || runner.finishPosition) throw new TypeError("This player is not an active racer.");
  runner.input = normalizeRacingInput(input);
  runner.lastInputAt = now;
  return game;
}

export function setRacingConnection(game, playerId, connected, now = Date.now()) {
  const runner = game?.players.find((player) => player.playerId === playerId);
  if (!runner || runner.dnf || runner.connected === connected) return game;
  runner.connected = connected;
  if (connected) runner.disconnectedAt = null;
  else {
    runner.disconnectedAt = now;
    runner.input = Object.fromEntries(CONTROL_KEYS.map((key) => [key, false]));
  }
  return game;
}

function distanceToSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy || 1;
  const amount = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (start.x + dx * amount), point.y - (start.y + dy * amount));
}

function isOnTrack(position, track) {
  let closestDistance = Infinity;
  let previous = pathPoint(track, 0);
  for (let index = 1; index <= 96; index += 1) {
    const angle = (Math.PI * 2 * index) / 96;
    const point = { x: WORLD.centerX + track.radiusX * Math.sin(angle), y: WORLD.centerY - track.radiusY * Math.cos(angle) };
    closestDistance = Math.min(closestDistance, distanceToSegment(position, previous, point));
    previous = point;
  }
  return closestDistance <= track.roadWidth / 2 - 7;
}

function advanceRunner(runner, track, dt, nitroEnabled) {
  const input = runner.connected ? runner.input : {};
  const previous = { x: runner.x, y: runner.y };
  const direction = Number(input.right === true) - Number(input.left === true);
  const wasDriving = Math.abs(runner.speed) > 2;
  const boosting = nitroEnabled && input.nitro === true && runner.nitro > 0 && runner.speed >= 0;
  runner.drifting = Boolean(input.drift && Math.abs(runner.speed) > 35);
  const maxForward = boosting ? 340 : 260;
  if (input.accelerate) runner.speed += (boosting ? 285 : 190) * dt;
  if (input.brake) {
    if (runner.speed > 0) runner.speed = Math.max(0, runner.speed - 300 * dt);
    else runner.speed = Math.max(-82, runner.speed - 120 * dt);
  } else if (!input.accelerate) runner.speed *= Math.exp(-(input.drift ? 0.85 : 1.15) * dt);
  runner.speed = Math.max(-82, Math.min(maxForward, runner.speed));
  runner.nitro = boosting ? Math.max(0, runner.nitro - 32 * dt) : Math.min(100, runner.nitro + 13 * dt);
  if (wasDriving && direction !== 0) {
    const speedFactor = Math.min(1, Math.abs(runner.speed) / 105);
    runner.heading += direction * (input.drift ? 2.35 : 1.7) * (0.18 + speedFactor * 0.82) * dt * (runner.speed < 0 ? -1 : 1);
  }
  const candidate = {
    x: runner.x + Math.cos(runner.heading) * runner.speed * dt,
    y: runner.y + Math.sin(runner.heading) * runner.speed * dt,
  };
  if (isOnTrack(candidate, track)) {
    runner.x = candidate.x;
    runner.y = candidate.y;
  } else runner.speed = Math.max(-36, Math.min(36, -runner.speed * 0.12));
  return previous;
}

function didCrossCheckpoint(previous, current, checkpoint, halfWidth) {
  const before = gateDistance(previous, checkpoint);
  const after = gateDistance(current, checkpoint);
  if (!(before <= 0 && after > 0)) return false;
  const normal = { x: -checkpoint.tangent.y, y: checkpoint.tangent.x };
  return Math.abs((current.x - checkpoint.x) * normal.x + (current.y - checkpoint.y) * normal.y) <= halfWidth;
}

function progressScore(runner) {
  if (runner.finishPosition) return Number.MAX_SAFE_INTEGER - runner.finishPosition;
  if (runner.dnf) return -1;
  const completedGates = runner.nextCheckpoint === 0 ? RACING_CHECKPOINT_COUNT : runner.nextCheckpoint;
  return (runner.lap - 1) * RACING_CHECKPOINT_COUNT + completedGates - Math.min(0.99, runner.distanceToNextCheckpoint / 300);
}

function updatePositions(game) {
  [...game.players].sort((a, b) => progressScore(b) - progressScore(a)).forEach((runner, index) => { runner.position = index + 1; });
}

function markDnf(runner) {
  if (runner.dnf || runner.finishPosition) return;
  runner.dnf = true;
  runner.speed = 0;
  runner.input = Object.fromEntries(CONTROL_KEYS.map((key) => [key, false]));
}

function finishIfComplete(game, now) {
  if (!game.players.every((runner) => runner.finishPosition !== null || runner.dnf)) return;
  const finishers = game.players.filter((runner) => runner.finishPosition !== null && !runner.dnf).sort((a, b) => a.finishPosition - b.finishPosition);
  game.winnerPlayerId = finishers[0]?.playerId ?? null;
  game.status = game.winnerPlayerId ? "won" : "abandoned";
  game.phase = "finished";
  game.finishedAt = now;
  updatePositions(game);
}

export function forfeitRacingPlayer(game, playerId, now = Date.now()) {
  const runner = game?.players.find((player) => player.playerId === playerId);
  if (runner) {
    setRacingConnection(game, playerId, false, now);
    markDnf(runner);
    updatePositions(game);
    finishIfComplete(game, now);
  }
  return game;
}

export function tickRacingGame(game, now = Date.now()) {
  if (!game || !["countdown", "racing"].includes(game.status)) return game;
  const track = trackById(game.trackId);
  const checkpoints = createCheckpoints(track);
  const previousPositions = new Map();
  const elapsedMs = Math.max(0, Math.min(100, now - game.lastTickAt));
  game.lastTickAt = now;
  if (game.status === "countdown" && now >= game.countdownEndsAt) {
    game.status = "racing";
    game.phase = "racing";
    game.startedAt = game.countdownEndsAt;
  }
  if (game.status === "countdown") return game;
  const dt = elapsedMs / 1000;
  for (const runner of game.players) {
    if (runner.dnf || runner.finishPosition) continue;
    if (!runner.connected && runner.disconnectedAt !== null && now - runner.disconnectedAt >= 60_000) {
      markDnf(runner);
      continue;
    }
    previousPositions.set(runner.playerId, advanceRunner(runner, track, dt, game.nitroEnabled));
  }
  if (game.collisionsEnabled) {
    const active = game.players.filter((runner) => !runner.dnf && !runner.finishPosition);
    for (let i = 0; i < active.length; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        const first = active[i];
        const second = active[j];
        if (Math.hypot(first.x - second.x, first.y - second.y) < 25) {
          const previous = previousPositions.get(second.playerId);
          if (previous) { second.x = previous.x; second.y = previous.y; }
          second.speed *= -0.2;
          first.speed *= 0.82;
        }
      }
    }
  }
  for (const runner of game.players) {
    if (runner.dnf || runner.finishPosition) continue;
    const previous = previousPositions.get(runner.playerId);
    if (!previous) continue;
    if (didCrossCheckpoint(previous, runner, checkpoints[runner.nextCheckpoint], track.roadWidth / 2 - 10)) {
      if (runner.nextCheckpoint === 0) {
        runner.lap += 1;
        if (runner.lap > game.laps) {
          runner.finishedAt = now;
          runner.finishPosition = game.players.filter((player) => player.finishPosition !== null).length + 1;
        }
      }
      runner.nextCheckpoint = (runner.nextCheckpoint + 1) % RACING_CHECKPOINT_COUNT;
    }
    const checkpoint = checkpoints[runner.nextCheckpoint];
    runner.distanceToNextCheckpoint = Math.hypot(runner.x - checkpoint.x, runner.y - checkpoint.y);
  }
  if (now - game.startedAt >= game.raceTimeLimitMs) game.players.forEach((runner) => markDnf(runner));
  updatePositions(game);
  finishIfComplete(game, now);
  return game;
}

export function serializeRacingState(game, now = Date.now()) {
  if (!game) return null;
  return {
    ...game,
    serverTime: now,
    countdownRemainingMs: game.status === "countdown" ? Math.max(0, game.countdownEndsAt - now) : 0,
    raceElapsedMs: game.startedAt === null ? 0 : Math.max(0, (game.finishedAt ?? now) - game.startedAt),
    players: game.players.map((runner) => {
      const publicRunner = { ...runner };
      delete publicRunner.input;
      delete publicRunner.accountId;
      return publicRunner;
    }),
  };
}

export function getRacingTrack(trackId) { return trackById(trackId); }

export function getRacingTrackGeometry(trackId, sampleCount = 96) {
  const track = trackById(trackId);
  return Array.from({ length: sampleCount }, (_, index) => {
    const angle = (Math.PI * 2 * index) / sampleCount;
    return { x: WORLD.centerX + track.radiusX * Math.sin(angle), y: WORLD.centerY - track.radiusY * Math.cos(angle) };
  });
}
