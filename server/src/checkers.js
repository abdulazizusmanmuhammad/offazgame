export const CHECKERS_BOARD_SIZE = 8;
export const CHECKERS_STARTING_PIECES = 12;
export const CHECKERS_TIME_MS = 10 * 60_000;
const DRAW_REPETITION_COUNT = 3;
const DRAW_NO_PROGRESS_HALF_MOVES = 80;

function isInside(row, column) {
  return row >= 0 && row < CHECKERS_BOARD_SIZE && column >= 0 && column < CHECKERS_BOARD_SIZE;
}

function playable(row, column) {
  return isInside(row, column) && (row + column) % 2 === 1;
}

function positionKey(board, turn) {
  return `${board.map((piece) => piece ? `${piece.color[0]}${piece.king ? "K" : "m"}` : "-").join("")}:${turn}`;
}

function directionsFor(piece) {
  if (piece.king) return [-1, 1];
  return [piece.color === "black" ? 1 : -1];
}

function capturesFrom(board, from) {
  const piece = board[from];
  if (!piece) return [];
  const row = Math.floor(from / 8);
  const column = from % 8;
  const moves = [];
  for (const rowStep of directionsFor(piece)) {
    for (const columnStep of [-1, 1]) {
      const middleRow = row + rowStep;
      const middleColumn = column + columnStep;
      const targetRow = row + rowStep * 2;
      const targetColumn = column + columnStep * 2;
      if (!playable(targetRow, targetColumn)) continue;
      const middle = board[middleRow * 8 + middleColumn];
      const to = targetRow * 8 + targetColumn;
      if (middle && middle.color !== piece.color && !board[to]) {
        moves.push({ from, to, capturedIndex: middleRow * 8 + middleColumn, capture: true });
      }
    }
  }
  return moves;
}

function legalMovesFor(board, color, continuationSquare = null) {
  const candidates = [];
  const start = continuationSquare === null ? 0 : continuationSquare;
  const end = continuationSquare === null ? board.length : continuationSquare + 1;
  for (let from = start; from < end; from += 1) {
    const piece = board[from];
    if (!piece || piece.color !== color) continue;
    const row = Math.floor(from / 8);
    const column = from % 8;
    for (const rowStep of directionsFor(piece)) {
      for (const columnStep of [-1, 1]) {
        const toRow = row + rowStep;
        const toColumn = column + columnStep;
        if (playable(toRow, toColumn) && !board[toRow * 8 + toColumn]) {
          candidates.push({ from, to: toRow * 8 + toColumn, capture: false });
        }
      }
    }
  }
  const captures = [];
  for (let from = start; from < end; from += 1) {
    if (board[from]?.color === color) captures.push(...capturesFrom(board, from));
  }
  return captures.length ? captures : continuationSquare === null ? candidates : [];
}

function remainingClock(game, now) {
  const remainingMs = { ...game.clock.remainingMs };
  if (game.status === "playing" && game.clock.turnStartedAt !== null) {
    remainingMs[game.turn] = Math.max(0, remainingMs[game.turn] - Math.max(0, now - game.clock.turnStartedAt));
  }
  return remainingMs;
}

function finish(game, status, result, winnerPlayerId, now, clock = game.clock) {
  return {
    ...game,
    status,
    result,
    winnerPlayerId,
    drawOfferBy: null,
    rematchVotes: [],
    finishedAt: now,
    legalMoves: [],
    continuationSquare: null,
    clock: { ...clock, turnStartedAt: null, syncedAt: now },
  };
}

function derive(game, now) {
  return {
    ...game,
    legalMoves: game.status === "playing" ? legalMovesFor(game.board, game.turn, game.continuationSquare) : [],
    clock: { ...game.clock, remainingMs: remainingClock(game, now), syncedAt: now },
  };
}

function hasPieces(board, color) {
  return board.some((piece) => piece?.color === color);
}

export function createCheckersState(players, { now = Date.now(), timeMs = CHECKERS_TIME_MS } = {}) {
  if (!Array.isArray(players) || players.length !== 2) throw new RangeError("Checkers requires exactly two players.");
  if (!Number.isSafeInteger(timeMs) || timeMs <= 0) throw new RangeError("Checkers clock must be a positive number of milliseconds.");
  const gamePlayers = players.map((player, index) => ({
    playerId: player.id,
    playerName: player.name,
    avatarUrl: player.avatarUrl ?? null,
    customization: player.customization ?? {},
    color: index === 0 ? "red" : "black",
  }));
  const board = Array(64).fill(null);
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      if (playable(row, column)) board[row * 8 + column] = { color: "black", king: false };
    }
  }
  for (let row = 5; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      if (playable(row, column)) board[row * 8 + column] = { color: "red", king: false };
    }
  }
  const turn = "black";
  return {
    board,
    players: gamePlayers,
    turn,
    status: "playing",
    result: null,
    winnerPlayerId: null,
    drawOfferBy: null,
    rematchVotes: [],
    continuationSquare: null,
    captured: { red: [], black: [] },
    moveHistory: [],
    moveCount: 0,
    noProgressHalfMoves: 0,
    positionCounts: { [positionKey(board, turn)]: 1 },
    legalMoves: legalMovesFor(board, turn),
    startedAt: now,
    finishedAt: null,
    clock: {
      baseTimeMs: timeMs,
      remainingMs: { red: timeMs, black: timeMs },
      turnStartedAt: now,
      syncedAt: now,
    },
  };
}

export function applyCheckersMove(game, playerId, { from, to } = {}, { now = Date.now } = {}) {
  if (game.status !== "playing") return { ok: false, code: "GAME_NOT_ACTIVE", message: "This checkers game has ended." };
  const player = game.players.find((candidate) => candidate.playerId === playerId);
  if (!player) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this checkers game." };
  if (player.color !== game.turn) return { ok: false, code: "NOT_YOUR_TURN", message: "Wait for your turn." };
  if (!Number.isInteger(from) || from < 0 || from >= 64 || !Number.isInteger(to) || to < 0 || to >= 64) {
    return { ok: false, code: "INVALID_MOVE", message: "Choose valid board squares." };
  }
  const legalMove = game.legalMoves.find((move) => move.from === from && move.to === to);
  if (!legalMove) return { ok: false, code: "ILLEGAL_MOVE", message: "That move is not legal. Captures are compulsory." };

  const nowValue = now();
  const remainingMs = remainingClock(game, nowValue);
  if (remainingMs[game.turn] <= 0) return { ok: true, game: finishCheckersByTimeout(game, nowValue) };
  const board = [...game.board];
  const piece = { ...board[from] };
  board[from] = null;
  board[to] = piece;
  const captured = { red: [...game.captured.red], black: [...game.captured.black] };
  if (legalMove.capture) {
    captured[piece.color].push(board[legalMove.capturedIndex]);
    board[legalMove.capturedIndex] = null;
  }
  const promoted = !piece.king && (piece.color === "red" ? Math.floor(to / 8) === 0 : Math.floor(to / 8) === 7);
  if (promoted) board[to] = { ...piece, king: true };
  const canContinueCapture = legalMove.capture && !promoted && capturesFrom(board, to).length > 0;
  const turnComplete = !canContinueCapture;
  const turn = turnComplete ? piece.color === "red" ? "black" : "red" : game.turn;
  const noProgressHalfMoves = legalMove.capture || promoted ? 0 : turnComplete ? game.noProgressHalfMoves + 1 : game.noProgressHalfMoves;
  const positionCounts = turnComplete ? { ...game.positionCounts } : game.positionCounts;
  const repetitionKey = positionKey(board, turn);
  if (turnComplete) positionCounts[repetitionKey] = (positionCounts[repetitionKey] ?? 0) + 1;
  const nextClock = {
    ...game.clock,
    remainingMs: { ...remainingMs, [piece.color]: remainingMs[piece.color] },
    turnStartedAt: turnComplete ? nowValue : nowValue,
    syncedAt: nowValue,
  };
  let nextGame = {
    ...game,
    board,
    turn,
    continuationSquare: canContinueCapture ? to : null,
    captured,
    moveCount: game.moveCount + 1,
    noProgressHalfMoves,
    positionCounts,
    drawOfferBy: null,
    rematchVotes: [],
    clock: nextClock,
    moveHistory: [...game.moveHistory, {
      number: game.moveHistory.length + 1,
      playerId,
      color: piece.color,
      from,
      to,
      capturedIndex: legalMove.capturedIndex ?? null,
      capture: legalMove.capture,
      promoted,
      king: board[to].king,
      turnComplete,
      timestamp: nowValue,
    }],
  };

  if (turnComplete) {
    const opponentColor = turn;
    const opponent = game.players.find((candidate) => candidate.color === opponentColor);
    if (!hasPieces(board, opponentColor) || legalMovesFor(board, opponentColor).length === 0) {
      nextGame = finish(nextGame, "won", "blocked", playerId, nowValue, nextClock);
    } else if (positionCounts[repetitionKey] >= DRAW_REPETITION_COUNT) {
      nextGame = finish(nextGame, "draw", "threefold_repetition", null, nowValue, nextClock);
    } else if (noProgressHalfMoves >= DRAW_NO_PROGRESS_HALF_MOVES) {
      nextGame = finish(nextGame, "draw", "forty_move_rule", null, nowValue, nextClock);
    }
  }
  return { ok: true, game: derive(nextGame, nowValue) };
}

export function finishCheckersByTimeout(game, now = Date.now()) {
  if (game.status !== "playing") return game;
  const remainingMs = remainingClock(game, now);
  if (remainingMs[game.turn] > 0) return derive({ ...game, clock: { ...game.clock, remainingMs, turnStartedAt: now } }, now);
  const winnerColor = game.turn === "red" ? "black" : "red";
  const winnerPlayerId = game.players.find((player) => player.color === winnerColor)?.playerId ?? null;
  return finish(game, "won", "timeout", winnerPlayerId, now, { ...game.clock, remainingMs: { ...remainingMs, [game.turn]: 0 } });
}

export function offerCheckersDraw(game, playerId) {
  if (game.status !== "playing") return { ok: false, code: "GAME_NOT_ACTIVE", message: "This checkers game has ended." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this checkers game." };
  if (game.drawOfferBy === playerId) return { ok: false, code: "DRAW_ALREADY_OFFERED", message: "You already offered a draw." };
  return { ok: true, game: { ...game, drawOfferBy: playerId } };
}

export function respondCheckersDraw(game, playerId, accept, now = Date.now()) {
  if (game.status !== "playing" || !game.drawOfferBy || game.drawOfferBy === playerId) return { ok: false, code: "NO_DRAW_OFFER", message: "There is no draw offer to respond to." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this checkers game." };
  if (!accept) return { ok: true, game: { ...game, drawOfferBy: null } };
  return { ok: true, game: finish(game, "draw", "agreement", null, now, game.clock) };
}

export function resignCheckers(game, playerId, now = Date.now()) {
  if (game.status !== "playing") return { ok: false, code: "GAME_NOT_ACTIVE", message: "This checkers game has ended." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this checkers game." };
  const winnerPlayerId = game.players.find((player) => player.playerId !== playerId)?.playerId ?? null;
  return { ok: true, game: finish(game, "won", "resignation", winnerPlayerId, now) };
}

export function addCheckersRematchVote(game, playerId) {
  if (!["won", "draw"].includes(game.status)) return { ok: false, code: "GAME_NOT_FINISHED", message: "A rematch is available after the game ends." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this checkers game." };
  if (game.rematchVotes.includes(playerId)) return { ok: false, code: "REMATCH_ALREADY_REQUESTED", message: "You already requested a rematch." };
  return { ok: true, game: { ...game, rematchVotes: [...game.rematchVotes, playerId] } };
}

export function refreshCheckersState(game, now = Date.now()) {
  return derive(game, now);
}