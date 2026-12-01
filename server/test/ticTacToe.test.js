import assert from "node:assert/strict";
import test from "node:test";
import { applyTicTacToeMove, createTicTacToeState } from "../src/ticTacToe.js";

const players = [
  { id: "player-x", name: "X Player" },
  { id: "player-o", name: "O Player" },
];

test("Tic Tac Toe recognizes all rows, columns, and diagonals as wins", () => {
  const winningLines = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8],
    [0, 3, 6], [1, 4, 7], [2, 5, 8],
    [0, 4, 8], [2, 4, 6],
  ];

  for (const line of winningLines) {
    let game = createTicTacToeState(players);
    const opponentSquares = Array.from({ length: 9 }, (_, index) => index)
      .filter((index) => !line.includes(index));

    for (let move = 0; move < 3; move += 1) {
      const xMove = applyTicTacToeMove(game, "player-x", line[move]);
      assert.equal(xMove.ok, true);
      game = xMove.game;
      if (move < 2) {
        const oMove = applyTicTacToeMove(game, "player-o", opponentSquares[move]);
        assert.equal(oMove.ok, true);
        game = oMove.game;
      }
    }

    assert.equal(game.status, "won");
    assert.equal(game.winnerPlayerId, "player-x");
    assert.deepEqual(game.winningLine, line);
  }
});

test("Tic Tac Toe recognizes a full board without a winner as a draw", () => {
  let game = createTicTacToeState(players);
  const moves = [
    ["player-x", 0], ["player-o", 1],
    ["player-x", 2], ["player-o", 4],
    ["player-x", 3], ["player-o", 5],
    ["player-x", 7], ["player-o", 6],
    ["player-x", 8],
  ];

  for (const [playerId, index] of moves) {
    const result = applyTicTacToeMove(game, playerId, index);
    assert.equal(result.ok, true);
    game = result.game;
  }

  assert.equal(game.status, "draw");
  assert.equal(game.winnerPlayerId, null);
  assert.equal(game.winningLine, null);
  assert.equal(game.moveCount, 9);
});
