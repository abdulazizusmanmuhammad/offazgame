import assert from "node:assert/strict";
import test from "node:test";
import {
  CHECKERS_BOARD_SIZE, CHECKERS_STARTING_PIECES, CHECKERS_TIME_MS,
  addCheckersRematchVote, applyCheckersMove, createCheckersState, finishCheckersByTimeout,
  offerCheckersDraw, refreshCheckersState, resignCheckers, respondCheckersDraw,
} from "../src/checkers.js";

const players = [{ id: "red-id", name: "Red" }, { id: "black-id", name: "Black" }];
const index = (row, column) => row * CHECKERS_BOARD_SIZE + column;

function fixture(pieces, { turn = "black", continuationSquare = null, noProgressHalfMoves = 0, positionCounts = {} } = {}) {
  const game = createCheckersState(players, { now: 0 });
  const board = Array(64).fill(null);
  for (const [row, column, color, king = false] of pieces) board[index(row, column)] = { color, king };
  return refreshCheckersState({
    ...game, board, turn, continuationSquare, noProgressHalfMoves,
    positionCounts: { ...positionCounts },
    clock: { ...game.clock, turnStartedAt: 0 },
  }, 0);
}

test("initializes the standard 8x8 board with 32 dark squares and twelve pieces per side", () => {
  const game = createCheckersState(players, { now: 100 });
  assert.equal(game.board.length, 64);
  assert.equal(game.board.filter((piece) => piece).length, CHECKERS_STARTING_PIECES * 2);
  assert.equal(game.board.filter((piece, square) => piece && piece.color === "black" && Math.floor(square / 8) < 3).length, CHECKERS_STARTING_PIECES);
  assert.equal(game.board.filter((piece, square) => piece && piece.color === "red" && Math.floor(square / 8) > 4).length, CHECKERS_STARTING_PIECES);
  assert.equal(game.turn, "black");
  assert.ok(game.legalMoves.every(({ from, to }) => (Math.floor(from / 8) + from % 8) % 2 === 1 && (Math.floor(to / 8) + to % 8) % 2 === 1));
  assert.equal(game.clock.remainingMs.red, CHECKERS_TIME_MS);
});

test("moves men forward only, rejects out-of-turn and occupied destinations", () => {
  let game = createCheckersState(players, { now: 0 });
  assert.equal(applyCheckersMove(game, "red-id", { from: index(5, 0), to: index(4, 1) }).code, "NOT_YOUR_TURN");
  let result = applyCheckersMove(game, "black-id", { from: index(2, 1), to: index(3, 0) }, { now: () => 1 });
  assert.equal(result.ok, true);
  game = result.game;
  assert.equal(game.board[index(3, 0)].color, "black");
  assert.equal(game.turn, "red");
  const backward = applyCheckersMove(game, "red-id", { from: index(5, 0), to: index(6, 1) });
  assert.equal(backward.code, "ILLEGAL_MOVE");
  const moved = applyCheckersMove(game, "red-id", { from: index(5, 2), to: index(4, 1) }, { now: () => 2 });
  assert.equal(moved.ok, true);
  const occupied = applyCheckersMove(moved.game, "black-id", { from: index(3, 0), to: index(4, 1) });
  assert.equal(occupied.code, "ILLEGAL_MOVE");
});

test("captures are compulsory and captured pieces cannot be captured twice", () => {
  const game = fixture([[2, 1, "black"], [3, 2, "red"], [2, 5, "black"], [5, 6, "red"]]);
  assert.deepEqual(game.legalMoves.map(({ from, to, capture }) => ({ from, to, capture })), [{ from: index(2, 1), to: index(4, 3), capture: true }]);
  assert.equal(applyCheckersMove(game, "black-id", { from: index(2, 5), to: index(3, 4) }).code, "ILLEGAL_MOVE");
  const jumped = applyCheckersMove(game, "black-id", { from: index(2, 1), to: index(4, 3) }, { now: () => 10 });
  assert.equal(jumped.ok, true);
  assert.equal(jumped.game.board[index(3, 2)], null);
  assert.equal(jumped.game.captured.black.length, 1);
  assert.equal(jumped.game.turn, "red");
});

test("forces multi-jumps to continue with the same piece until no capture remains", () => {
  const initial = fixture([[2, 1, "black"], [3, 2, "red"], [5, 4, "red"], [5, 0, "red"]]);
  const first = applyCheckersMove(initial, "black-id", { from: index(2, 1), to: index(4, 3) }, { now: () => 1 });
  assert.equal(first.game.continuationSquare, index(4, 3));
  assert.equal(first.game.turn, "black");
  assert.deepEqual(first.game.legalMoves.map((move) => [move.from, move.to]), [[index(4, 3), index(6, 5)]]);
  assert.equal(applyCheckersMove(first.game, "black-id", { from: index(4, 3), to: index(5, 2) }).code, "ILLEGAL_MOVE");
  const second = applyCheckersMove(first.game, "black-id", { from: index(4, 3), to: index(6, 5) }, { now: () => 2 });
  assert.equal(second.game.continuationSquare, null);
  assert.equal(second.game.turn, "red");
  assert.equal(second.game.captured.black.length, 2);
  assert.equal(second.game.moveHistory.length, 2);
});

test("kings move and capture in both diagonal directions", () => {
  const backward = fixture([[4, 3, "black", true], [5, 6, "red"]]);
  assert.ok(backward.legalMoves.some((move) => move.from === index(4, 3) && move.to === index(3, 2) && !move.capture));
  const game = fixture([[4, 3, "black", true], [3, 2, "red"], [5, 6, "red"]]);
  assert.ok(game.legalMoves.some((move) => move.from === index(4, 3) && move.to === index(2, 1) && move.capture));
  const captured = applyCheckersMove(game, "black-id", { from: index(4, 3), to: index(2, 1) }, { now: () => 1 });
  assert.equal(captured.game.board[index(3, 2)], null);
  assert.equal(captured.game.board[index(2, 1)].king, true);
});

test("promotes a man on the far row and ends the move", () => {
  const game = fixture([[6, 1, "black"], [5, 2, "red"], [5, 6, "red"]]);
  const result = applyCheckersMove(game, "black-id", { from: index(6, 1), to: index(7, 0) }, { now: () => 1 });
  assert.equal(result.ok, true);
  assert.equal(result.game.board[index(7, 0)].king, true);
  assert.equal(result.game.moveHistory[0].promoted, true);
  assert.equal(result.game.turn, "red");
  assert.equal(result.game.continuationSquare, null);
});

test("wins when the opponent has no pieces or no legal moves", () => {
  const captureLast = fixture([[2, 1, "black"], [3, 2, "red"]]);
  const captured = applyCheckersMove(captureLast, "black-id", { from: index(2, 1), to: index(4, 3) }, { now: () => 1 });
  assert.equal(captured.game.status, "won");
  assert.equal(captured.game.winnerPlayerId, "black-id");

  const blocked = fixture([[5, 2, "red"], [7, 0, "black"]], { turn: "red" });
  const redMove = blocked.legalMoves.find((move) => move.from === index(5, 2));
  const result = applyCheckersMove(blocked, "red-id", redMove, { now: () => 1 });
  assert.equal(result.game.status, "won");
  assert.equal(result.game.winnerPlayerId, "red-id");
  assert.equal(result.game.result, "blocked");
});

test("declares threefold repetition and the 40-move no-progress draw", () => {
  const pieces = [[2, 1, "black"], [5, 6, "red"]];
  const boardAfter = Array(64).fill(null);
  boardAfter[index(3, 0)] = { color: "black", king: false };
  boardAfter[index(5, 6)] = { color: "red", king: false };
  const repeatedKey = `${boardAfter.map((piece) => piece ? `${piece.color[0]}${piece.king ? "K" : "m"}` : "-").join("")}:red`;
  const repeated = fixture(pieces, { positionCounts: { [repeatedKey]: 2 } });
  const repeatResult = applyCheckersMove(repeated, "black-id", { from: index(2, 1), to: index(3, 0) }, { now: () => 1 });
  assert.equal(repeatResult.game.status, "draw");
  assert.equal(repeatResult.game.result, "threefold_repetition");

  const quiet = fixture([[2, 1, "black"], [5, 6, "red"]], { noProgressHalfMoves: 79 });
  const quietResult = applyCheckersMove(quiet, "black-id", { from: index(2, 1), to: index(3, 0) }, { now: () => 1 });
  assert.equal(quietResult.game.status, "draw");
  assert.equal(quietResult.game.result, "forty_move_rule");
});

test("supports draw offers, agreements, resignation, timeout, and rematch voting", () => {
  let game = createCheckersState(players, { now: 0, timeMs: 100 });
  const offer = offerCheckersDraw(game, "red-id");
  assert.equal(offer.ok, true);
  assert.equal(offerCheckersDraw(offer.game, "black-id").code, "DRAW_ALREADY_OFFERED");
  assert.equal(respondCheckersDraw(offer.game, "red-id", true).code, "NO_DRAW_OFFER");
  const agreement = respondCheckersDraw(offer.game, "black-id", true, 10);
  assert.equal(agreement.game.status, "draw");
  assert.equal(agreement.game.result, "agreement");
  const firstVote = addCheckersRematchVote(agreement.game, "red-id");
  assert.equal(firstVote.game.rematchVotes.length, 1);
  assert.equal(addCheckersRematchVote(firstVote.game, "red-id").code, "REMATCH_ALREADY_REQUESTED");
  const resignation = resignCheckers(game, "black-id", 20);
  assert.equal(resignation.game.winnerPlayerId, "red-id");
  assert.equal(finishCheckersByTimeout(game, 101).winnerPlayerId, "red-id");
  const notExpired = finishCheckersByTimeout(game, 50);
  assert.equal(notExpired.status, "playing");
  assert.equal(notExpired.clock.remainingMs.black, 50);
});

