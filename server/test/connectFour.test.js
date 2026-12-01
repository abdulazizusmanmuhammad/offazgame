import assert from "node:assert/strict";
import test from "node:test";
import {
  CONNECT_FOUR_COLUMNS,
  CONNECT_FOUR_ROWS,
  applyConnectFourMove,
  createConnectFourState,
} from "../src/connectFour.js";

const players = [
  { id: "red-player", name: "Red Player" },
  { id: "yellow-player", name: "Yellow Player" },
];

function emptyGame() {
  return createConnectFourState(players);
}

function setDiscs(game, discs) {
  for (const { row, column, color } of discs) {
    game.board[row * CONNECT_FOUR_COLUMNS + column] = color;
  }
  game.moveCount = discs.length;
  return game;
}

test("Connect 4 drops discs into the lowest open row and validates columns and turns", () => {
  let game = emptyGame();

  const outOfTurn = applyConnectFourMove(game, "yellow-player", 0);
  assert.equal(outOfTurn.ok, false);
  assert.equal(outOfTurn.code, "NOT_YOUR_TURN");

  for (const column of [-1, 7, 1.5, "3"]) {
    const invalid = applyConnectFourMove(game, "red-player", column);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, "INVALID_MOVE");
  }

  let redDrop = applyConnectFourMove(game, "red-player", 3);
  assert.equal(redDrop.ok, true);
  game = redDrop.game;
  assert.equal(game.lastMove.row, 5);
  assert.equal(game.board[5 * CONNECT_FOUR_COLUMNS + 3], "red");

  const yellowDrop = applyConnectFourMove(game, "yellow-player", 3);
  assert.equal(yellowDrop.ok, true);
  assert.equal(yellowDrop.game.lastMove.row, 4);
  assert.equal(yellowDrop.game.board[4 * CONNECT_FOUR_COLUMNS + 3], "yellow");

  game = emptyGame();
  for (let move = 0; move < CONNECT_FOUR_ROWS; move += 1) {
    const playerId = move % 2 === 0 ? "red-player" : "yellow-player";
    const result = applyConnectFourMove(game, playerId, 0);
    assert.equal(result.ok, true);
    game = result.game;
  }
  assert.equal(game.moveCount, CONNECT_FOUR_ROWS);
  assert.equal(game.status, "playing");

  const fullColumn = applyConnectFourMove(game, "red-player", 0);
  assert.equal(fullColumn.ok, false);
  assert.equal(fullColumn.code, "COLUMN_FULL");
});

test("Connect 4 detects horizontal, vertical, and both diagonal wins", () => {
  const fixtures = [
    {
      name: "horizontal",
      discs: [
        { row: 5, column: 0, color: "red" },
        { row: 5, column: 1, color: "red" },
        { row: 5, column: 2, color: "red" },
      ],
      column: 3,
      expected: [35, 36, 37, 38],
    },
    {
      name: "vertical",
      discs: [
        { row: 3, column: 0, color: "red" },
        { row: 4, column: 0, color: "red" },
        { row: 5, column: 0, color: "red" },
      ],
      column: 0,
      expected: [14, 21, 28, 35],
    },
    {
      name: "diagonal rising",
      discs: [
        { row: 5, column: 0, color: "red" },
        { row: 4, column: 1, color: "red" },
        { row: 3, column: 2, color: "red" },
        { row: 3, column: 3, color: "yellow" },
        { row: 4, column: 3, color: "yellow" },
        { row: 5, column: 3, color: "yellow" },
      ],
      column: 3,
      expected: [17, 23, 29, 35],
    },
    {
      name: "diagonal falling",
      discs: [
        { row: 5, column: 6, color: "red" },
        { row: 4, column: 5, color: "red" },
        { row: 3, column: 4, color: "red" },
        { row: 3, column: 3, color: "yellow" },
        { row: 4, column: 3, color: "yellow" },
        { row: 5, column: 3, color: "yellow" },
      ],
      column: 3,
      expected: [17, 25, 33, 41],
    },
  ];

  for (const fixture of fixtures) {
    const game = setDiscs(emptyGame(), fixture.discs);
    const result = applyConnectFourMove(game, "red-player", fixture.column);

    assert.equal(result.ok, true, fixture.name);
    assert.equal(result.game.status, "won", fixture.name);
    assert.equal(result.game.winnerPlayerId, "red-player", fixture.name);
    assert.deepEqual(
      [...result.game.winningCells].sort((left, right) => left - right),
      [...fixture.expected].sort((left, right) => left - right),
      fixture.name,
    );
    assert.equal(result.game.scores["red-player"], 1, fixture.name);
  }
});

test("Connect 4 detects a draw on a full board without a four-disc line", () => {
  const game = emptyGame();
  game.currentPlayerId = "red-player";
  game.moveCount = CONNECT_FOUR_ROWS * CONNECT_FOUR_COLUMNS - 1;

  for (let row = 0; row < CONNECT_FOUR_ROWS; row += 1) {
    for (let column = 0; column < CONNECT_FOUR_COLUMNS; column += 1) {
      const residue = (row + (2 * column)) % 5;
      game.board[row * CONNECT_FOUR_COLUMNS + column] = residue < 2 ? "red" : "yellow";
    }
  }
  game.board[0] = null;

  const result = applyConnectFourMove(game, "red-player", 0);
  assert.equal(result.ok, true);
  assert.equal(result.game.status, "draw");
  assert.equal(result.game.winnerPlayerId, null);
  assert.deepEqual(result.game.winningCells, []);
  assert.equal(result.game.moveCount, CONNECT_FOUR_ROWS * CONNECT_FOUR_COLUMNS);
});
