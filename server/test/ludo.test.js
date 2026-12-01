import assert from "node:assert/strict";
import test from "node:test";
import {
  addLudoRematchVote,
  createLudoState,
  getLudoTrackIndex,
  getLegalLudoTokenIndexes,
  isLudoSafeSquare,
  moveLudoToken,
  rollLudoDie,
  surrenderLudoGame,
} from "../src/ludo.js";

function players(count = 2) {
  const seats = count === 2 ? ["red", "yellow"]
    : count === 3 ? ["red", "green", "blue"]
      : count === 1 ? ["red"]
        : ["red", "green", "yellow", "blue"];
  return seats.map((color) => ({ id: color, name: `${color} player` }));
}

function setTokens(game, updates) {
  return {
    ...game,
    players: game.players.map((player) => ({
      ...player,
      tokens: updates[player.color] ? [...updates[player.color]] : [...player.tokens],
    })),
  };
}

test("Ludo assigns colors and four home tokens for two, three, and four players", () => {
  assert.deepEqual(createLudoState(players(2)).players.map(({ color }) => color), ["red", "yellow"]);
  assert.deepEqual(createLudoState(players(3)).players.map(({ color }) => color), ["red", "green", "blue"]);
  assert.deepEqual(createLudoState(players(4)).players.map(({ color }) => color), ["red", "green", "yellow", "blue"]);
  assert.deepEqual(createLudoState(players(4)).players.map(({ tokens }) => tokens), Array.from({ length: 4 }, () => [-1, -1, -1, -1]));
  assert.throws(() => createLudoState(players(1)), /two, three, or four/);
});

test("dice are validated, a six opens every token and gives an extra roll", () => {
  const initial = createLudoState(players());
  assert.deepEqual(getLegalLudoTokenIndexes(initial.players[0], 5), []);
  assert.deepEqual(getLegalLudoTokenIndexes(initial.players[0], 6), [0, 1, 2, 3]);
  assert.equal(rollLudoDie(initial, "red", 0).code, "INVALID_DIE");
  assert.equal(rollLudoDie(initial, "yellow", 6).code, "NOT_YOUR_TURN");

  const rolled = rollLudoDie(initial, "red", 6);
  assert.equal(rolled.game.phase, "move");
  assert.equal(rolled.game.currentPlayerId, "red");
  assert.deepEqual(rolled.game.legalTokenIndexes, [0, 1, 2, 3]);
  assert.equal(moveLudoToken(rolled.game, "red", 0).game.players[0].tokens[0], 0);
  assert.equal(moveLudoToken(rolled.game, "red", 0).game.currentPlayerId, "red");
});

test("illegal tokens and overshooting the exact finish are rejected or passed", () => {
  const initial = createLudoState(players());
  const rolled = rollLudoDie(initial, "red", 5);
  assert.equal(rolled.game.currentPlayerId, "yellow");

  let active = setTokens(initial, { red: [0, -1, -1, -1] });
  active = rollLudoDie(active, "red", 2).game;
  assert.equal(moveLudoToken(active, "red", 1).code, "ILLEGAL_MOVE");

  active = setTokens(initial, { red: [54, -1, -1, -1] });
  const blocked = rollLudoDie(active, "red", 5);
  assert.equal(blocked.game.lastRoll.result, "no_moves");
  assert.equal(blocked.game.currentPlayerId, "yellow");
  assert.deepEqual(blocked.game.legalTokenIndexes, []);
});

test("capture sends exposed opponents home while safe squares protect them", () => {
  let active = setTokens(createLudoState(players()), { red: [0, -1, -1, -1], yellow: [31, -1, -1, -1] });
  active = rollLudoDie(active, "red", 5).game;
  const captured = moveLudoToken(active, "red", 0);
  assert.deepEqual(captured.game.lastMove.captured.map(({ playerId, tokenIndex }) => [playerId, tokenIndex]), [["yellow", 0]]);
  assert.equal(captured.game.players.find(({ color }) => color === "yellow").tokens[0], -1);

  active = setTokens(createLudoState(players()), { red: [3, -1, -1, -1], yellow: [34, -1, -1, -1] });
  active = rollLudoDie(active, "red", 5).game;
  const safe = moveLudoToken(active, "red", 0);
  assert.equal(isLudoSafeSquare(getLudoTrackIndex("red", 8)), true);
  assert.deepEqual(safe.game.lastMove.captured, []);
  assert.equal(safe.game.players.find(({ color }) => color === "yellow").tokens[0], 34);
});

test("tokens enter the home lane and require an exact move to finish and win", () => {
  let active = setTokens(createLudoState(players()), { red: [51, 58, 58, 58] });
  active = rollLudoDie(active, "red", 1).game;
  let result = moveLudoToken(active, "red", 0);
  assert.equal(result.game.players[0].tokens[0], 52);
  assert.equal(result.game.status, "playing");

  active = { ...result.game, currentPlayerId: "red", phase: "roll", dieValue: null };
  active = rollLudoDie(active, "red", 6).game;
  result = moveLudoToken(active, "red", 0);
  assert.equal(result.game.players[0].tokens[0], 58);
  assert.equal(result.game.status, "won");
  assert.equal(result.game.winnerPlayerId, "red");
  assert.equal(result.game.phase, "finished");
});

test("no-move turns pass, six keeps the turn, and rematch requires every vote", () => {
  let active = createLudoState(players());
  active = rollLudoDie(active, "red", 2).game;
  assert.equal(active.currentPlayerId, "yellow");
  active = { ...active, currentPlayerId: "red", phase: "roll", dieValue: null };
  active = rollLudoDie(active, "red", 6).game;
  assert.equal(active.currentPlayerId, "red");
  assert.equal(active.phase, "move");

  const abandoned = surrenderLudoGame(active, "red").game;
  assert.equal(abandoned.status, "abandoned");
  assert.equal(abandoned.currentPlayerId, null);
  const firstVote = addLudoRematchVote(abandoned, "red");
  assert.deepEqual(firstVote.game.rematchVotes, ["red"]);
  assert.equal(addLudoRematchVote(firstVote.game, "red").code, "REMATCH_ALREADY_REQUESTED");
  const secondVote = addLudoRematchVote(firstVote.game, "yellow");
  assert.deepEqual(secondVote.game.rematchVotes, ["red", "yellow"]);
});
