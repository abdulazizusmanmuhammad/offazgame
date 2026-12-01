const WINNING_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export function createTicTacToeState(players) {
  const gamePlayers = players.map((player, index) => ({
    playerId: player.id,
    playerName: player.name,
    mark: index === 0 ? "X" : "O",
  }));

  return {
    board: Array(9).fill(null),
    players: gamePlayers,
    currentPlayerId: gamePlayers[0]?.playerId ?? null,
    status: "playing",
    winnerPlayerId: null,
    winningLine: null,
    moveCount: 0,
    lastMove: null,
    rematchVotes: [],
    abandonedPlayerId: null,
  };
}

export function applyTicTacToeMove(game, playerId, index) {
  if (!Number.isInteger(index) || index < 0 || index > 8) {
    return { ok: false, code: "INVALID_MOVE", message: "Choose a valid board square." };
  }
  if (game.status !== "playing") {
    return { ok: false, code: "GAME_NOT_ACTIVE", message: "This game is no longer in progress." };
  }

  const player = game.players.find((candidate) => candidate.playerId === playerId);
  if (!player) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not a player in this game." };
  }
  if (game.currentPlayerId !== playerId) {
    return { ok: false, code: "NOT_YOUR_TURN", message: "Wait for your turn." };
  }
  if (game.board[index] !== null) {
    return { ok: false, code: "SQUARE_TAKEN", message: "That square is already occupied." };
  }

  const board = [...game.board];
  board[index] = player.mark;
  const winningLine = WINNING_LINES.find((line) => line.every((square) => board[square] === player.mark)) ?? null;
  const moveCount = game.moveCount + 1;
  const status = winningLine ? "won" : moveCount === 9 ? "draw" : "playing";
  const nextPlayer = game.players.find((candidate) => candidate.playerId !== playerId);

  return {
    ok: true,
    game: {
      ...game,
      board,
      status,
      currentPlayerId: status === "playing" ? nextPlayer?.playerId ?? null : null,
      winnerPlayerId: winningLine ? playerId : null,
      winningLine,
      moveCount,
      lastMove: { playerId, index },
      rematchVotes: [],
    },
  };
}

export function addTicTacToeRematchVote(game, playerId) {
  if (!["won", "draw"].includes(game.status)) {
    return { ok: false, code: "GAME_NOT_FINISHED", message: "A rematch is available after the game ends." };
  }
  if (!game.players.some((player) => player.playerId === playerId)) {
    return { ok: false, code: "NOT_A_PLAYER", message: "You are not a player in this game." };
  }
  if (game.rematchVotes.includes(playerId)) {
    return { ok: false, code: "REMATCH_ALREADY_REQUESTED", message: "You already requested a rematch." };
  }

  return {
    ok: true,
    game: { ...game, rematchVotes: [...game.rematchVotes, playerId] },
  };
}
