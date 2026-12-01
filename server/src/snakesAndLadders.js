import { randomUUID } from "node:crypto";

export const SNAKES_AND_LADDERS_LADDERS = Object.freeze({
  2: 38,
  7: 14,
  8: 31,
  15: 26,
  21: 42,
  28: 84,
  36: 44,
  51: 67,
  71: 91,
  78: 98,
});

export const SNAKES_AND_LADDERS_SNAKES = Object.freeze({
  16: 6,
  46: 25,
  49: 11,
  62: 19,
  64: 60,
  74: 53,
  89: 68,
  92: 88,
  95: 75,
  99: 80,
});

export const SNAKES_AND_LADDERS_COLORS = Object.freeze(["red", "blue", "yellow", "green"]);
const MAX_PLAYERS = 4;
const MIN_PLAYERS = 2;
const FINISH_SQUARE = 100;
const DICE_ANIMATION_MS = 650;
const STEP_ANIMATION_MS = 165;
const SPECIAL_ANIMATION_MS = 520;

export function createSnakesAndLaddersState(players, { startedAt = Date.now() } = {}) {
  if (!Array.isArray(players) || players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    throw new RangeError("Snakes and Ladders needs two, three, or four players.");
  }

  const gamePlayers = players.map((player, index) => ({
    playerId: player.id,
    playerName: player.name,
    avatarUrl: player.avatarUrl ?? null,
    customization: player.customization ?? {},
    color: SNAKES_AND_LADDERS_COLORS[index],
    position: 0,
    turns: 0,
  }));

  return {
    players: gamePlayers,
    currentPlayerId: gamePlayers[0].playerId,
    status: "playing",
    phase: "roll",
    turnCount: 0,
    lastTurn: null,
    turnHistory: [],
    startedAt,
    finishedAt: null,
    winnerPlayerId: null,
    abandonedPlayerId: null,
    rematchVotes: [],
    pendingTransition: null,
    animationEndsAt: null,
  };
}

function nextPlayerId(game, currentPlayerId) {
  const currentIndex = game.players.findIndex((player) => player.playerId === currentPlayerId);
  return game.players[(currentIndex + 1) % game.players.length].playerId;
}

export function rollSnakesAndLaddersDie(game, playerId, dieValue, { now = Date.now } = {}) {
  if (game.status !== "playing") {
    return { ok: false, code: "GAME_NOT_ACTIVE", message: "This Snakes and Ladders game has ended." };
  }
  const playerIndex = game.players.findIndex((player) => player.playerId === playerId);
  if (playerIndex < 0) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this Snakes and Ladders game." };
  }
  if (game.currentPlayerId !== playerId) {
    return { ok: false, code: "NOT_YOUR_TURN", message: "Wait for your turn." };
  }
  if (game.phase !== "roll") {
    return { ok: false, code: game.phase === "animating" ? "ANIMATION_IN_PROGRESS" : "GAME_NOT_READY", message: "Wait for the current turn to finish." };
  }
  if (!Number.isInteger(dieValue) || dieValue < 1 || dieValue > 6) {
    return { ok: false, code: "INVALID_DIE", message: "The server rolled an invalid die result." };
  }

  const player = game.players[playerIndex];
  const from = player.position;
  const attemptedSquare = from + dieValue;
  const overshoot = attemptedSquare > FINISH_SQUARE;
  const landedOn = overshoot ? from : attemptedSquare;
  let to = landedOn;
  let special = null;
  if (!overshoot && Object.hasOwn(SNAKES_AND_LADDERS_LADDERS, landedOn)) {
    to = SNAKES_AND_LADDERS_LADDERS[landedOn];
    special = { type: "ladder", from: landedOn, to };
  } else if (!overshoot && Object.hasOwn(SNAKES_AND_LADDERS_SNAKES, landedOn)) {
    to = SNAKES_AND_LADDERS_SNAKES[landedOn];
    special = { type: "snake", from: landedOn, to };
  }

  const won = to === FINISH_SQUARE;
  const nextId = won ? null : nextPlayerId(game, playerId);
  const path = !overshoot && from < attemptedSquare
    ? Array.from({ length: dieValue }, (_, index) => from + index + 1)
    : [];
  const durationMs = DICE_ANIMATION_MS + path.length * STEP_ANIMATION_MS + (special ? SPECIAL_ANIMATION_MS : 0);
  const startedAt = now();
  const turn = {
    id: randomUUID(),
    turn: game.turnCount + 1,
    playerId,
    playerName: player.playerName,
    color: player.color,
    dieValue,
    from,
    attemptedSquare,
    landedOn,
    to,
    path,
    overshoot,
    special,
    result: won ? "won" : special?.type ?? (overshoot ? "overshoot" : "moved"),
    startedAt,
    durationMs,
  };
  const players = game.players.map((candidate, index) => ({
    ...candidate,
    position: index === playerIndex ? to : candidate.position,
    turns: candidate.turns + (index === playerIndex ? 1 : 0),
  }));

  return {
    ok: true,
    game: {
      ...game,
      players,
      currentPlayerId: nextId,
      status: won ? "won" : "playing",
      phase: "animating",
      turnCount: game.turnCount + 1,
      lastTurn: turn,
      turnHistory: [...game.turnHistory, turn].slice(-200),
      finishedAt: won ? startedAt : null,
      winnerPlayerId: won ? playerId : null,
      rematchVotes: [],
      pendingTransition: {
        phase: won ? "finished" : "roll",
        currentPlayerId: nextId,
      },
      animationEndsAt: startedAt + durationMs,
    },
  };
}

export function finishSnakesAndLaddersAnimation(game) {
  if (game.phase !== "animating" || !game.pendingTransition) return game;
  return {
    ...game,
    phase: game.pendingTransition.phase,
    currentPlayerId: game.pendingTransition.currentPlayerId,
    pendingTransition: null,
    animationEndsAt: null,
  };
}

export function surrenderSnakesAndLaddersGame(game, playerId) {
  if (game.status !== "playing") {
    return { ok: false, code: "GAME_NOT_ACTIVE", message: "This game is no longer in progress." };
  }
  if (!game.players.some((player) => player.playerId === playerId)) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this Snakes and Ladders game." };
  }
  return {
    ok: true,
    game: {
      ...game,
      status: "abandoned",
      phase: "finished",
      currentPlayerId: null,
      abandonedPlayerId: playerId,
      rematchVotes: [],
      pendingTransition: null,
      animationEndsAt: null,
    },
  };
}

export function addSnakesAndLaddersRematchVote(game, playerId) {
  if (!(["won", "abandoned"].includes(game.status) && game.phase === "finished")) {
    return { ok: false, code: "GAME_NOT_FINISHED", message: "A rematch is available after the game ends." };
  }
  if (!game.players.some((player) => player.playerId === playerId)) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this Snakes and Ladders game." };
  }
  if (game.rematchVotes.includes(playerId)) {
    return { ok: false, code: "REMATCH_ALREADY_REQUESTED", message: "You already requested a rematch." };
  }
  return { ok: true, game: { ...game, rematchVotes: [...game.rematchVotes, playerId] } };
}
