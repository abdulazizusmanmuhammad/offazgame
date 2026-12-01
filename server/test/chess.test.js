import assert from "node:assert/strict";
import test from "node:test";
import {
  applyChessMove,
  claimChessDraw,
  createChessState,
  finishChessByTimeout,
  offerChessDraw,
  resignChess,
  respondChessDraw,
} from "../src/chess.js";
import { RoomError, RoomManager } from "../src/roomManager.js";

const players = [{ id: "white", name: "White" }, { id: "black", name: "Black" }];

function move(game, from, to, { now = 1000, promotion } = {}) {
  const playerId = game.players.find((player) => player.color === game.turn).playerId;
  const result = applyChessMove(game, playerId, { from, to, promotion }, { now: () => now });
  assert.equal(result.ok, true, result.message);
  return result.game;
}

test("chess validates turns and standard moves and records en passant and castling", () => {
  let game = createChessState(players, { now: 1000 });
  assert.ok(game.legalMoves.some((candidate) => candidate.from === "e2" && candidate.to === "e4"));
  assert.equal(applyChessMove(game, "black", { from: "e7", to: "e5" }).code, "NOT_YOUR_TURN");
  assert.equal(applyChessMove(game, "white", { from: "e2", to: "e5" }).code, "ILLEGAL_MOVE");

  for (const [from, to] of [["e2", "e4"], ["a7", "a6"], ["e4", "e5"], ["d7", "d5"], ["e5", "d6"]]) game = move(game, from, to);
  assert.equal(game.moveHistory.at(-1).flags.includes("e"), true);
  assert.deepEqual(game.captured.w, ["p"]);

  game = createChessState(players, { now: 1000 });
  for (const [from, to] of [["e2", "e4"], ["e7", "e5"], ["g1", "f3"], ["b8", "c6"], ["f1", "c4"], ["g8", "f6"], ["e1", "g1"]]) game = move(game, from, to);
  assert.equal(game.moveHistory.at(-1).flags.includes("k"), true);
  assert.equal(game.fen.split(" ")[2].includes("K"), false);
});

test("chess promotion supports underpromotion and requires a valid choice", () => {
  let game = createChessState(players, { now: 1000 });
  for (const [from, to] of [["a2", "a4"], ["h7", "h5"], ["a4", "a5"], ["h5", "h4"], ["a5", "a6"], ["h4", "h3"], ["a6", "b7"], ["h3", "g2"]]) game = move(game, from, to);
  assert.equal(applyChessMove(game, "white", { from: "b7", to: "c8" }).code, "PROMOTION_REQUIRED");
  game = move(game, "b7", "c8", { promotion: "n" });
  assert.equal(game.moveHistory.at(-1).promotion, "n");
  assert.equal(game.fen.includes("N"), true);
});

test("chess detects checkmate and implements claimable versus automatic repetition draws", () => {
  let game = createChessState(players, { now: 1000 });
  for (const [from, to] of [["f2", "f3"], ["e7", "e5"], ["g2", "g4"], ["d8", "h4"]]) game = move(game, from, to);
  assert.equal(game.status, "won");
  assert.equal(game.result, "checkmate");
  assert.equal(game.winnerPlayerId, "black");

  game = createChessState(players, { now: 1000 });
  const knightCycle = [["g1", "f3"], ["g8", "f6"], ["f3", "g1"], ["f6", "g8"]];
  for (const pair of knightCycle) game = move(game, ...pair);
  for (const pair of knightCycle) game = move(game, ...pair);
  assert.equal(game.status, "playing", "threefold repetition is claimable, not automatic");
  assert.equal(claimChessDraw(game, "white", 2000).game.drawReason, "threefold_repetition");
  for (const pair of knightCycle) game = move(game, ...pair);
  for (const pair of knightCycle) game = move(game, ...pair);
  assert.equal(game.status, "draw", "fivefold repetition is automatic");
  assert.equal(game.finishReason, "fivefold_repetition");
});

test("chess draw agreement, resignation, and timeout preserve correct outcomes", () => {
  let game = createChessState(players, { timeControl: "bullet-1", now: 1000 });
  assert.equal(offerChessDraw(game, "white").code, "DRAW_OFFER_TIMING");
  game = move(game, "e2", "e4", { now: 1100 });
  game = offerChessDraw(game, "white").game;
  game = respondChessDraw(game, "black", true, 1200).game;
  assert.equal(game.finishReason, "agreement");
  assert.equal(game.finishedAt, 1200);

  game = createChessState(players, { timeControl: "bullet-1", now: 1000 });
  assert.equal(resignChess(game, "white", 1500).game.winnerPlayerId, "black");
  const timeout = finishChessByTimeout(game, 61_000);
  assert.equal(timeout.finishReason, "timeout");
  assert.equal(timeout.winnerPlayerId, "black");
});

test("chess room server validates moves, clocks, result recording, and side-swapping rematches", () => {
  let now = 10_000;
  const timers = [];
  const completed = [];
  const manager = new RoomManager({
    now: () => now,
    scheduleTimeout: (callback, delay) => {
      const timer = { callback, delay, cancelled: false, unref() {} };
      timers.push(timer);
      return timer;
    },
    cancelTimeout: (timer) => { timer.cancelled = true; },
    onMatchCompleted: (match) => completed.push(match),
    codeGenerator: () => "CHSS23",
  });
  const first = manager.createRoom("white-socket", { playerName: "White", gameId: "chess", accountId: "account-white", chessTimeControl: "blitz-3", chessIncrementMs: 2000 });
  const second = manager.joinRoom("black-socket", { roomCode: first.room.code, playerName: "Black", accountId: "account-black" });
  manager.startRoom("white-socket", first.room.code);
  assert.equal(manager.getRoom(first.room.code).game.clock.timeControl.id, "blitz-3");
  assert.throws(() => manager.moveGame("black-socket", { roomCode: first.room.code, action: "move", from: "e7", to: "e5" }), (error) => error instanceof RoomError && error.code === "NOT_YOUR_TURN");

  for (const [socketId, from, to, elapsed] of [
    ["white-socket", "f2", "f3", 500], ["black-socket", "e7", "e5", 500],
    ["white-socket", "g2", "g4", 500], ["black-socket", "d8", "h4", 500],
  ]) {
    now += elapsed;
    manager.moveGame(socketId, { roomCode: first.room.code, action: "move", from, to });
  }
  let room = manager.getRoom(first.room.code);
  assert.equal(room.game.result, "checkmate");
  assert.equal(completed.length, 1);
  assert.equal(completed[0].participants.length, 2);
  manager.requestGameRematch("white-socket", { roomCode: first.room.code });
  manager.requestGameRematch("black-socket", { roomCode: first.room.code });
  room = manager.getRoom(first.room.code);
  assert.equal(room.game.status, "playing");
  assert.equal(room.game.players.find((player) => player.playerId === first.session.playerId).color, "b");
  assert.ok(timers.some((timer) => timer.cancelled));
  manager.leaveRoom("white-socket");
  manager.leaveRoom("black-socket");
});

test("chess room clock timeout finishes the game without client input", () => {
  let now = 50_000;
  let scheduled;
  const manager = new RoomManager({
    now: () => now,
    scheduleTimeout: (callback, delay) => { scheduled = { callback, delay, unref() {} }; return scheduled; },
    cancelTimeout: () => {},
    codeGenerator: () => "TIME23",
  });
  const first = manager.createRoom("white-clock", { playerName: "White", gameId: "chess", chessTimeControl: "bullet-1" });
  manager.joinRoom("black-clock", { roomCode: first.room.code, playerName: "Black" });
  manager.startRoom("white-clock", first.room.code);
  assert.equal(scheduled.delay, 60_000);
  now += 60_000;
  scheduled.callback();
  const game = manager.getRoom(first.room.code).game;
  assert.equal(game.finishReason, "timeout");
  assert.equal(game.winnerPlayerId, game.players[1].playerId);
  manager.leaveRoom("white-clock");
  manager.leaveRoom("black-clock");
});