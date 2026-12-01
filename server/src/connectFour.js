export const CONNECT_FOUR_COLUMNS = 7;
export const CONNECT_FOUR_ROWS = 6;

const WIN_LENGTH = 4;
const DIRECTIONS = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

export function createConnectFourState(players, scores = null) {
  const gamePlayers = players.map((player, index) => ({
    playerId: player.id,
    playerName: player.name,
    color: index === 0 ? "red" : "yellow",
  }));

  return {
    board: Array(CONNECT_FOUR_ROWS * CONNECT_FOUR_COLUMNS).fill(null),
    players: gamePlayers,
    currentPlayerId: gamePlayers[0]?.playerId ?? null,
    status: "playing",
    winnerPlayerId: null,
    winningCells: [],
    moveCount: 0,
    lastMove: null,
    rematchVotes: [],
    abandonedPlayerId: null,
    scores: Object.fromEntries(gamePlayers.map(({ playerId }) => [playerId, scores?.[playerId] ?? 0])),
  };
}

function winningRun(board, row, column, color) {
  for (const [rowStep, columnStep] of DIRECTIONS) {
    const run = [[row, column]];

    for (const multiplier of [-1, 1]) {
      let nextRow = row + rowStep * multiplier;
      let nextColumn = column + columnStep * multiplier;
      while (
        nextRow >= 0
        && nextRow < CONNECT_FOUR_ROWS
        && nextColumn >= 0
        && nextColumn < CONNECT_FOUR_COLUMNS
        && board[nextRow * CONNECT_FOUR_COLUMNS + nextColumn] === color
      ) {
        run.push([nextRow, nextColumn]);
        nextRow += rowStep * multiplier;
        nextColumn += columnStep * multiplier;
      }
    }

    if (run.length >= WIN_LENGTH) {
      return run.map(([winningRow, winningColumn]) => winningRow * CONNECT_FOUR_COLUMNS + winningColumn);
    }
  }
  return [];
}

export function applyConnectFourMove(game, playerId, column) {
  if (!Number.isInteger(column) || column < 0 || column >= CONNECT_FOUR_COLUMNS) {
    return { ok: false, code: "INVALID_MOVE", message: "Choose a column from 1 to 7." };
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

  let row = CONNECT_FOUR_ROWS - 1;
  while (row >= 0 && game.board[row * CONNECT_FOUR_COLUMNS + column] !== null) row -= 1;
  if (row < 0) {
    return { ok: false, code: "COLUMN_FULL", message: "That column is full. Choose another column." };
  }

  const board = [...game.board];
  const index = row * CONNECT_FOUR_COLUMNS + column;
  board[index] = player.color;
  const winningCells = winningRun(board, row, column, player.color);
  const moveCount = game.moveCount + 1;
  const status = winningCells.length ? "won" : moveCount === board.length ? "draw" : "playing";
  const scores = status === "won"
    ? { ...game.scores, [playerId]: (game.scores[playerId] ?? 0) + 1 }
    : game.scores;
  const nextPlayer = game.players.find((candidate) => candidate.playerId !== playerId);

  return {
    ok: true,
    game: {
      ...game,
      board,
      status,
      currentPlayerId: status === "playing" ? nextPlayer?.playerId ?? null : null,
      winnerPlayerId: status === "won" ? playerId : null,
      winningCells,
      moveCount,
      lastMove: { playerId, row, column, index },
      rematchVotes: [],
      scores,
    },
  };
}

export function addConnectFourRematchVote(game, playerId) {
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
