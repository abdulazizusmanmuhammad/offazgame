export const LUDO_TRACK_PATH = Object.freeze([
  [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [9, 6], [10, 6], [11, 6], [12, 6], [13, 6], [14, 6], [14, 7], [14, 8],
  [13, 8], [12, 8], [11, 8], [10, 8], [9, 8], [8, 9], [8, 10], [8, 11], [8, 12], [8, 13], [8, 14], [7, 14], [6, 14],
  [6, 13], [6, 12], [6, 11], [6, 10], [6, 9], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8], [0, 7], [0, 6],
  [1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 5], [6, 4], [6, 3], [6, 2], [6, 1], [6, 0], [7, 0], [8, 0],
].map(([row, column]) => Object.freeze({ row, column })));

export const LUDO_SAFE_SQUARES = Object.freeze([0, 8, 13, 21, 26, 34, 39, 47]);

export const LUDO_COLORS = Object.freeze({
  red: Object.freeze({ name: "Red", startIndex: 0 }),
  green: Object.freeze({ name: "Green", startIndex: 39 }),
  yellow: Object.freeze({ name: "Yellow", startIndex: 26 }),
  blue: Object.freeze({ name: "Blue", startIndex: 13 }),
});

const PLAYER_COLORS = Object.freeze({
  2: ["red", "yellow"],
  3: ["red", "green", "blue"],
  4: ["red", "green", "yellow", "blue"],
});

const TOKENS_PER_PLAYER = 4;
const LAST_TRACK_PROGRESS = 51;
const LAST_HOME_PROGRESS = 58;

export function getLudoTrackIndex(color, progress) {
  const startIndex = LUDO_COLORS[color]?.startIndex;
  if (!Number.isInteger(startIndex) || !Number.isInteger(progress) || progress < 0 || progress > LAST_TRACK_PROGRESS) {
    return null;
  }
  return (startIndex + progress) % LUDO_TRACK_PATH.length;
}

export function isLudoSafeSquare(trackIndex) {
  return LUDO_SAFE_SQUARES.includes(trackIndex);
}

export function createLudoState(players, { startedAt = Date.now() } = {}) {
  if (!Array.isArray(players) || players.length < 2 || players.length > 4) {
    throw new RangeError("Ludo needs two, three, or four players.");
  }
  const colors = PLAYER_COLORS[players.length];
  const gamePlayers = players.map((player, index) => ({
    playerId: player.id,
    playerName: player.name,
    avatarUrl: player.avatarUrl ?? null,
    customization: player.customization ?? {},
    color: colors[index],
    tokens: Array(TOKENS_PER_PLAYER).fill(-1),
  }));

  return {
    players: gamePlayers,
    currentPlayerId: gamePlayers[0].playerId,
    status: "playing",
    phase: "roll",
    dieValue: null,
    legalTokenIndexes: [],
    lastRoll: null,
    lastMove: null,
    moveHistory: [],
    moveCount: 0,
    turnCount: 0,
    startedAt,
    finishedAt: null,
    winnerPlayerId: null,
    winnerColor: null,
    rematchVotes: [],
    abandonedPlayerId: null,
  };
}

function getCurrentPlayer(game, playerId) {
  const player = game.players.find((candidate) => candidate.playerId === playerId);
  if (!player) return { error: { ok: false, code: "NOT_A_PLAYER", message: "You are not in this Ludo game." } };
  if (game.currentPlayerId !== playerId) {
    return { error: { ok: false, code: "NOT_YOUR_TURN", message: "Wait for your turn." } };
  }
  return { player };
}

export function getLegalLudoTokenIndexes(player, dieValue) {
  if (!player || !Number.isInteger(dieValue) || dieValue < 1 || dieValue > 6) return [];
  return player.tokens.flatMap((progress, tokenIndex) => {
    if (progress === LAST_HOME_PROGRESS) return [];
    if (progress === -1) return dieValue === 6 ? [tokenIndex] : [];
    return progress + dieValue <= LAST_HOME_PROGRESS ? [tokenIndex] : [];
  });
}

export function rollLudoDie(game, playerId, dieValue) {
  if (game.status !== "playing") {
    return { ok: false, code: "GAME_NOT_ACTIVE", message: "This Ludo game has ended." };
  }
  if (!Number.isInteger(dieValue) || dieValue < 1 || dieValue > 6) {
    return { ok: false, code: "INVALID_DIE", message: "The server rolled an invalid die result." };
  }
  const current = getCurrentPlayer(game, playerId);
  if (current.error) return current.error;
  if (game.phase !== "roll") {
    return { ok: false, code: "MOVE_REQUIRED", message: "Choose a highlighted token before rolling again." };
  }

  const legalTokenIndexes = getLegalLudoTokenIndexes(current.player, dieValue);
  const noMoves = legalTokenIndexes.length === 0;
  const turnIndex = game.players.findIndex((player) => player.playerId === playerId);
  const passTurn = noMoves && dieValue !== 6;
  const nextPlayer = passTurn ? game.players[(turnIndex + 1) % game.players.length] : current.player;
  const roll = {
    playerId,
    playerName: current.player.playerName,
    color: current.player.color,
    value: dieValue,
    legalTokenIndexes,
    result: noMoves ? "no_moves" : "choose_token",
  };

  return {
    ok: true,
    game: {
      ...game,
      currentPlayerId: nextPlayer.playerId,
      phase: noMoves ? "roll" : "move",
      dieValue,
      legalTokenIndexes,
      lastRoll: roll,
      turnCount: game.turnCount + 1,
      moveHistory: [...game.moveHistory, { ...roll, tokenIndex: null, from: null, to: null, captured: [] }].slice(-500),
    },
  };
}

export function moveLudoToken(game, playerId, tokenIndex) {
  if (game.status !== "playing") {
    return { ok: false, code: "GAME_NOT_ACTIVE", message: "This Ludo game has ended." };
  }
  const current = getCurrentPlayer(game, playerId);
  if (current.error) return current.error;
  if (game.phase !== "move") {
    return { ok: false, code: "ROLL_REQUIRED", message: "Roll the die before choosing a token." };
  }
  if (!Number.isInteger(tokenIndex) || tokenIndex < 0 || tokenIndex >= TOKENS_PER_PLAYER) {
    return { ok: false, code: "INVALID_TOKEN", message: "Choose a valid token." };
  }
  if (!game.legalTokenIndexes.includes(tokenIndex)) {
    return { ok: false, code: "ILLEGAL_MOVE", message: "That token cannot move by this die result." };
  }

  const players = game.players.map((player) => ({ ...player, tokens: [...player.tokens] }));
  const player = players.find((candidate) => candidate.playerId === playerId);
  const from = player.tokens[tokenIndex];
  const to = from === -1 ? 0 : from + game.dieValue;
  player.tokens[tokenIndex] = to;
  const captured = [];

  if (to <= LAST_TRACK_PROGRESS) {
    const landedOn = getLudoTrackIndex(player.color, to);
    if (!isLudoSafeSquare(landedOn)) {
      for (const opponent of players) {
        if (opponent.playerId === playerId) continue;
        opponent.tokens.forEach((progress, opponentTokenIndex) => {
          if (progress >= 0 && progress <= LAST_TRACK_PROGRESS
            && getLudoTrackIndex(opponent.color, progress) === landedOn) {
            opponent.tokens[opponentTokenIndex] = -1;
            captured.push({ playerId: opponent.playerId, playerName: opponent.playerName, color: opponent.color, tokenIndex: opponentTokenIndex });
          }
        });
      }
    }
  }

  const didWin = player.tokens.every((progress) => progress === LAST_HOME_PROGRESS);
  const isExtraTurn = game.dieValue === 6;
  const playerIndex = players.findIndex((candidate) => candidate.playerId === playerId);
  const nextPlayer = isExtraTurn ? player : players[(playerIndex + 1) % players.length];
  const move = {
    playerId,
    playerName: player.playerName,
    color: player.color,
    die: game.dieValue,
    tokenIndex,
    from,
    to,
    captured,
    result: didWin ? "won" : "moved",
  };
  const moveHistory = [...game.moveHistory];
  const pendingRollIndex = moveHistory.findLastIndex((entry) => entry.result === "choose_token");
  if (pendingRollIndex >= 0) moveHistory[pendingRollIndex] = { ...move, value: move.die, legalTokenIndexes: game.legalTokenIndexes };

  return {
    ok: true,
    game: {
      ...game,
      players,
      status: didWin ? "won" : "playing",
      phase: didWin ? "finished" : "roll",
      currentPlayerId: didWin ? null : nextPlayer.playerId,
      dieValue: null,
      legalTokenIndexes: [],
      lastMove: move,
      moveHistory,
      moveCount: game.moveCount + 1,
      finishedAt: didWin ? Date.now() : null,
      winnerPlayerId: didWin ? playerId : null,
      winnerColor: didWin ? player.color : null,
      rematchVotes: [],
    },
  };
}

export function surrenderLudoGame(game, playerId) {
  if (game.status !== "playing") {
    return { ok: false, code: "GAME_NOT_ACTIVE", message: "This Ludo game has ended." };
  }
  if (!game.players.some((player) => player.playerId === playerId)) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this Ludo game." };
  }
  return {
    ok: true,
    game: {
      ...game,
      status: "abandoned",
      phase: "finished",
      currentPlayerId: null,
      dieValue: null,
      legalTokenIndexes: [],
      abandonedPlayerId: playerId,
      rematchVotes: [],
    },
  };
}

export function addLudoRematchVote(game, playerId) {
  if (!["won", "abandoned"].includes(game.status)) {
    return { ok: false, code: "GAME_NOT_FINISHED", message: "A rematch is available after the game ends." };
  }
  if (!game.players.some((player) => player.playerId === playerId)) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this Ludo game." };
  }
  if (game.rematchVotes.includes(playerId)) {
    return { ok: false, code: "REMATCH_ALREADY_REQUESTED", message: "You already requested a rematch." };
  }
  return { ok: true, game: { ...game, rematchVotes: [...game.rematchVotes, playerId] } };
}
