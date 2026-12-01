import { Chess } from "chess.js";

export const CHESS_TIME_CONTROLS = Object.freeze({
  "bullet-1": { label: "Bullet · 1 minute", baseTimeMs: 60_000 },
  "bullet-2": { label: "Bullet · 2 minutes", baseTimeMs: 120_000 },
  "blitz-3": { label: "Blitz · 3 minutes", baseTimeMs: 180_000 },
  "blitz-5": { label: "Blitz · 5 minutes", baseTimeMs: 300_000 },
  "rapid-10": { label: "Rapid · 10 minutes", baseTimeMs: 600_000 },
  "rapid-15": { label: "Rapid · 15 minutes", baseTimeMs: 900_000 },
  "classical-30": { label: "Classical · 30 minutes", baseTimeMs: 1_800_000 },
});

export function normalizeChessTimeControl(id = "blitz-5", incrementMs = 0) {
  const control = CHESS_TIME_CONTROLS[id];
  if (!control) throw new RangeError("Choose a supported chess time control.");
  if (![0, 1_000, 2_000, 3_000].includes(incrementMs)) {
    throw new RangeError("Choose a supported chess increment.");
  }
  return { id, ...control, incrementMs };
}

function replay(game) {
  const chess = new Chess();
  for (const move of game.moves) chess.move({ from: move.from, to: move.to, promotion: move.promotion });
  return chess;
}

function kingSquare(chess, color) {
  const board = chess.board();
  for (let row = 0; row < board.length; row += 1) {
    for (let column = 0; column < board[row].length; column += 1) {
      if (board[row][column]?.type === "k" && board[row][column]?.color === color) {
        return `${String.fromCharCode(97 + column)}${8 - row}`;
      }
    }
  }
  return null;
}

function getLegalMoves(chess) {
  return chess.moves({ verbose: true }).map((move) => ({
    from: move.from, to: move.to, promotion: move.promotion ?? null, flags: move.flags, san: move.san,
  }));
}

function remainingClock(game, now) {
  const remainingMs = { ...game.clock.remainingMs };
  if (game.status === "playing" && game.clock.turnStartedAt !== null) {
    remainingMs[game.turn] = Math.max(0, remainingMs[game.turn] - Math.max(0, now - game.clock.turnStartedAt));
  }
  return remainingMs;
}

function derive(game, chess, now) {
  const remainingMs = remainingClock(game, now);
  return {
    ...game,
    fen: chess.fen(),
    turn: chess.turn(),
    inCheck: chess.isCheck(),
    checkSquare: chess.isCheck() ? kingSquare(chess, chess.turn()) : null,
    legalMoves: game.status === "playing" ? getLegalMoves(chess) : [],
    clock: { ...game.clock, remainingMs, syncedAt: now },
  };
}

export function createChessState(players, { timeControl = "blitz-5", incrementMs = 0, now = Date.now() } = {}) {
  if (!Array.isArray(players) || players.length !== 2) throw new RangeError("Chess requires exactly two players.");
  const control = normalizeChessTimeControl(timeControl, incrementMs);
  const chess = new Chess();
  const gamePlayers = players.map((player, index) => ({
    playerId: player.id, playerName: player.name, avatarUrl: player.avatarUrl ?? null,
    customization: player.customization ?? {}, color: index === 0 ? "w" : "b",
  }));
  return {
    players: gamePlayers, status: "playing", result: null, winnerPlayerId: null,
    drawReason: null, finishReason: null, fen: chess.fen(), turn: "w", moves: [], moveHistory: [],
    captured: { w: [], b: [] }, inCheck: false, checkSquare: null, legalMoves: getLegalMoves(chess),
    drawOfferBy: null, rematchVotes: [], startedAt: now, finishedAt: null,
    clock: {
      timeControl: control,
      remainingMs: { w: control.baseTimeMs, b: control.baseTimeMs },
      incrementMs: control.incrementMs,
      turnStartedAt: now,
    },
  };
}

function repetitionCount(moves) {
  const chess = new Chess();
  const counts = new Map([[chess.fen().split(" ").slice(0, 4).join(" "), 1]]);
  for (const move of moves) {
    chess.move({ from: move.from, to: move.to, promotion: move.promotion });
    const position = chess.fen().split(" ").slice(0, 4).join(" ");
    counts.set(position, (counts.get(position) ?? 0) + 1);
  }
  return counts.get(chess.fen().split(" ").slice(0, 4).join(" ")) ?? 0;
}

function chessResult(chess, moves) {
  if (chess.isCheckmate()) return { status: "won", result: "checkmate", winnerColor: chess.turn() === "w" ? "b" : "w", finishReason: "checkmate" };
  if (chess.isStalemate()) return { status: "draw", result: "draw", drawReason: "stalemate", finishReason: "stalemate" };
  if (chess.isInsufficientMaterial()) return { status: "draw", result: "draw", drawReason: "insufficient_material", finishReason: "insufficient_material" };
  if (repetitionCount(moves) >= 5) return { status: "draw", result: "draw", drawReason: "fivefold_repetition", finishReason: "fivefold_repetition" };
  if (chess.isDrawByFiftyMoves() && Number(chess.fen().split(" ")[4]) >= 150) return { status: "draw", result: "draw", drawReason: "seventy_five_move_rule", finishReason: "seventy_five_move_rule" };
  return { status: "playing", result: null, winnerColor: null, drawReason: null, finishReason: null };
}

export function applyChessMove(game, playerId, { from, to, promotion } = {}, { now = Date.now } = {}) {
  if (game.status !== "playing") return { ok: false, code: "GAME_NOT_ACTIVE", message: "This chess game has ended." };
  const player = game.players.find((candidate) => candidate.playerId === playerId);
  if (!player) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this chess game." };
  if (player.color !== game.turn) return { ok: false, code: "NOT_YOUR_TURN", message: "Wait for your turn." };
  if (typeof from !== "string" || typeof to !== "string" || !/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) {
    return { ok: false, code: "INVALID_MOVE", message: "Choose valid source and destination squares." };
  }
  if (promotion !== undefined && !["q", "r", "b", "n"].includes(promotion)) {
    return { ok: false, code: "INVALID_PROMOTION", message: "Choose queen, rook, bishop, or knight for promotion." };
  }
  const chess = replay(game);
  const piece = chess.get(from);
  if (piece?.type === "p" && (to.endsWith("8") || to.endsWith("1")) && !promotion) {
    return { ok: false, code: "PROMOTION_REQUIRED", message: "Choose a piece for pawn promotion." };
  }
  const candidate = chess.moves({ square: from, verbose: true })
    .find((move) => move.to === to && (!move.promotion || move.promotion === promotion));
  if (!candidate) return { ok: false, code: "ILLEGAL_MOVE", message: "That move is not legal." };

  const nowValue = now();
  const remainingMs = remainingClock(game, nowValue);
  if (remainingMs[game.turn] <= 0) return { ok: true, game: finishChessByTimeout(game, nowValue) };
  const applied = chess.move({ from, to, promotion });
  const nextMoves = [...game.moves, { from, to, promotion: promotion ?? undefined }];
  const captured = { w: [...game.captured.w], b: [...game.captured.b] };
  if (applied.captured) captured[player.color].push(applied.captured);
  const result = chessResult(chess, nextMoves);
  const nextGame = {
    ...game, ...result,
    winnerPlayerId: result.winnerColor ? game.players.find((entry) => entry.color === result.winnerColor)?.playerId ?? null : null,
    moves: nextMoves,
    moveHistory: [...game.moveHistory, {
      number: game.moveHistory.length + 1, color: player.color, playerId, from, to,
      san: applied.san, promotion: applied.promotion ?? null, captured: applied.captured ?? null,
      flags: applied.flags, fen: chess.fen(), timestamp: nowValue,
    }],
    captured, drawOfferBy: null, rematchVotes: [],
    finishedAt: result.status === "playing" ? null : nowValue,
    clock: {
      ...game.clock,
      remainingMs: { ...remainingMs, [player.color]: remainingMs[player.color] + game.clock.incrementMs },
      turnStartedAt: result.status === "playing" ? nowValue : null,
    },
  };
  return { ok: true, game: derive(nextGame, chess, nowValue) };
}

export function finishChessByTimeout(game, now = Date.now()) {
  if (game.status !== "playing") return game;
  const remainingMs = remainingClock(game, now);
  if (remainingMs[game.turn] > 0) return { ...game, clock: { ...game.clock, remainingMs, turnStartedAt: now } };
  const chess = replay(game);
  const timedOutColor = game.turn;
  const winnerColor = timedOutColor === "w" ? "b" : "w";
  const isDraw = chess.isInsufficientMaterial();
  const nextGame = {
    ...game,
    status: isDraw ? "draw" : "won", result: isDraw ? "draw" : "timeout",
    winnerPlayerId: isDraw ? null : game.players.find((player) => player.color === winnerColor)?.playerId ?? null,
    drawReason: isDraw ? "timeout_insufficient_material" : null,
    finishReason: isDraw ? "timeout_insufficient_material" : "timeout",
    finishedAt: now, drawOfferBy: null, rematchVotes: [],
    clock: { ...game.clock, remainingMs: { ...remainingMs, [timedOutColor]: 0 }, turnStartedAt: null },
  };
  return derive(nextGame, chess, now);
}

export function offerChessDraw(game, playerId) {
  if (game.status !== "playing") return { ok: false, code: "GAME_NOT_ACTIVE", message: "This chess game has ended." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this chess game." };
  if (game.moveHistory.at(-1)?.playerId !== playerId) return { ok: false, code: "DRAW_OFFER_TIMING", message: "Offer a draw immediately after making your move." };
  if (game.drawOfferBy === playerId) return { ok: false, code: "DRAW_ALREADY_OFFERED", message: "You already offered a draw." };
  return { ok: true, game: { ...game, drawOfferBy: playerId } };
}

export function respondChessDraw(game, playerId, accept, now = Date.now()) {
  if (game.status !== "playing" || !game.drawOfferBy || game.drawOfferBy === playerId) return { ok: false, code: "NO_DRAW_OFFER", message: "There is no draw offer to respond to." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this chess game." };
  if (!accept) return { ok: true, game: { ...game, drawOfferBy: null } };
  return {
    ok: true,
    game: {
      ...game, status: "draw", result: "draw", drawReason: "agreement", finishReason: "agreement",
      winnerPlayerId: null, finishedAt: now, drawOfferBy: null, rematchVotes: [],
      clock: { ...game.clock, turnStartedAt: null }, legalMoves: [],
    },
  };
}

export function claimChessDraw(game, playerId, now = Date.now()) {
  if (game.status !== "playing") return { ok: false, code: "GAME_NOT_ACTIVE", message: "This chess game has ended." };
  const player = game.players.find((candidate) => candidate.playerId === playerId);
  if (!player || player.color !== game.turn) return { ok: false, code: "NOT_YOUR_TURN", message: "Only the player to move can claim a draw." };
  const chess = replay(game);
  const halfMoves = Number(chess.fen().split(" ")[4]);
  const reason = repetitionCount(game.moves) >= 3 ? "threefold_repetition" : halfMoves >= 100 ? "fifty_move_rule" : null;
  if (!reason) return { ok: false, code: "DRAW_NOT_CLAIMABLE", message: "A threefold repetition or fifty-move draw is not available." };
  return { ok: true, game: derive({
    ...game, status: "draw", result: "draw", drawReason: reason, finishReason: reason,
    finishedAt: now, drawOfferBy: null, rematchVotes: [], clock: { ...game.clock, turnStartedAt: null },
  }, chess, now) };
}

export function resignChess(game, playerId, now = Date.now()) {
  if (game.status !== "playing") return { ok: false, code: "GAME_NOT_ACTIVE", message: "This chess game has ended." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this chess game." };
  const winnerPlayerId = game.players.find((player) => player.playerId !== playerId)?.playerId ?? null;
  return { ok: true, game: {
    ...game, status: "won", result: "resignation", winnerPlayerId, finishReason: "resignation",
    finishedAt: now, drawOfferBy: null, rematchVotes: [], clock: { ...game.clock, turnStartedAt: null }, legalMoves: [],
  } };
}

export function addChessRematchVote(game, playerId) {
  if (game.status === "playing") return { ok: false, code: "GAME_NOT_FINISHED", message: "A rematch is available after the game ends." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this chess game." };
  if (game.rematchVotes.includes(playerId)) return { ok: false, code: "REMATCH_ALREADY_REQUESTED", message: "You already requested a rematch." };
  return { ok: true, game: { ...game, rematchVotes: [...game.rematchVotes, playerId] } };
}

export function refreshChessState(game, now = Date.now()) {
  return derive(game, replay(game), now);
}
