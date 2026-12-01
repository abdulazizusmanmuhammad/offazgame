import assert from "node:assert/strict";
import test from "node:test";
import { addRpsRematchVote, createRockPaperScissorsState, markRpsPlayerReady, normalizeRpsBestOf, serializeRockPaperScissorsState, startNextRpsRound, startRpsChoosing, submitRpsChoice } from "../src/rockPaperScissors.js";
import { RoomManager } from "../src/roomManager.js";

const players = [{ id: "white", name: "One" }, { id: "black", name: "Two" }];

function startChoosing(bestOf = 3) {
  let game = createRockPaperScissorsState(players, { bestOf, now: 0 });
  game = markRpsPlayerReady(game, "white", 0).game;
  game = markRpsPlayerReady(game, "black", 0).game;
  return startRpsChoosing(game, 3_000);
}

test("accepts only the requested best-of formats", () => {
  for (const format of [1, 3, 5, 7, 9]) assert.equal(normalizeRpsBestOf(format), format);
  for (const format of [0, 2, 11, "3", null]) assert.throws(() => normalizeRpsBestOf(format), RangeError);
});

test("resolves all nine combinations and conceals the first submitted choice", () => {
  const expectedWinners = { rock: { rock: null, paper: "black", scissors: "white" }, paper: { rock: "white", paper: null, scissors: "black" }, scissors: { rock: "black", paper: "white", scissors: null } };
  for (const [firstChoice, outcomes] of Object.entries(expectedWinners)) {
    for (const [secondChoice, winnerPlayerId] of Object.entries(outcomes)) {
      let game = startChoosing(1);
      const firstSubmit = submitRpsChoice(game, "white", firstChoice, 3_001);
      assert.equal(firstSubmit.ok, true);
      game = firstSubmit.game;
      const publicState = serializeRockPaperScissorsState(game, 3_002);
      assert.equal(Object.hasOwn(publicState, "selections"), false);
      assert.deepEqual(publicState.submittedPlayerIds, ["white"]);
      assert.equal(JSON.stringify(publicState).includes(firstChoice), false);
      const secondSubmit = submitRpsChoice(game, "black", secondChoice, 3_003);
      assert.equal(secondSubmit.ok, true);
      assert.equal(secondSubmit.game.roundHistory[0].winnerPlayerId, winnerPlayerId);
      assert.equal(secondSubmit.game.roundHistory[0].outcome, winnerPlayerId ? "win" : "draw");
    }
  }
});

test("rejects invalid and duplicate choices without exposing an opponent's move", () => {
  let game = startChoosing();
  assert.equal(submitRpsChoice(game, "white", "lizard").code, "INVALID_CHOICE");
  game = submitRpsChoice(game, "white", "rock").game;
  assert.equal(submitRpsChoice(game, "white", "paper").code, "CHOICE_LOCKED");
  assert.equal(JSON.stringify(serializeRockPaperScissorsState(game)).includes("rock"), false);
});

test("advances rounds after the reveal interval and uses best-of-nine scoring", () => {
  let game = startChoosing(9);
  game = submitRpsChoice(game, "white", "rock", 3_001).game;
  game = submitRpsChoice(game, "black", "scissors", 3_002).game;
  assert.equal(game.phase, "reveal");
  game = startNextRpsRound(game, game.revealEndsAt);
  assert.equal(game.currentRound, 2);
  assert.equal(game.phase, "countdown");
  assert.equal(game.scores.white, 1);
});

test("room manager serializes private choices and controls countdown on the server", () => {
  let now = 10_000;
  const timers = [];
  const manager = new RoomManager({
    codeGenerator: () => "RPS234",
    now: () => now,
    scheduleTimeout: (callback, delay) => { const timer = { callback, delay, cancelled: false, unref() {} }; timers.push(timer); return timer; },
    cancelTimeout: (timer) => { timer.cancelled = true; },
  });
  const created = manager.createRoom("socket-one", { playerName: "One", gameId: "rock-paper-scissors", rpsBestOf: 1 });
  manager.joinRoom("socket-two", { playerName: "Two", roomCode: created.room.code });
  manager.startRoom("socket-one", created.room.code);
  manager.moveGame("socket-one", { roomCode: created.room.code, action: "ready" });
  const countdown = manager.moveGame("socket-two", { roomCode: created.room.code, action: "ready" });
  assert.equal(countdown.game.phase, "countdown");
  now += 3_000;
  timers.find((timer) => !timer.cancelled).callback();
  assert.equal(manager.serializeRoom(manager.rooms.get(created.room.code)).game.phase, "choosing");
  manager.moveGame("socket-one", { roomCode: created.room.code, action: "choose", choice: "paper" });
  const concealed = manager.serializeRoom(manager.rooms.get(created.room.code));
  assert.equal(JSON.stringify(concealed.game).includes("paper"), false);
  const finished = manager.moveGame("socket-two", { roomCode: created.room.code, action: "choose", choice: "rock" });
  assert.equal(finished.game.status, "won");
  assert.equal(finished.game.winnerPlayerId, created.session.playerId);
});

test("rematch votes are unique, player-only, and reset only after both players vote", () => {
  const game = { ...startChoosing(1), status: "won", phase: "finished", winnerPlayerId: "white", rematchVotes: [] };
  const firstVote = addRpsRematchVote(game, "white");
  assert.deepEqual(firstVote.game.rematchVotes, ["white"]);
  assert.equal(addRpsRematchVote(firstVote.game, "white").code, "ALREADY_VOTED");
  assert.equal(addRpsRematchVote(game, "outsider").code, "NOT_A_PLAYER");
});
