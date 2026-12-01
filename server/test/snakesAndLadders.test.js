import assert from "node:assert/strict";
import test from "node:test";
import {
  SNAKES_AND_LADDERS_COLORS,
  SNAKES_AND_LADDERS_LADDERS,
  SNAKES_AND_LADDERS_SNAKES,
  addSnakesAndLaddersRematchVote,
  createSnakesAndLaddersState,
  finishSnakesAndLaddersAnimation,
  rollSnakesAndLaddersDie,
  surrenderSnakesAndLaddersGame,
} from "../src/snakesAndLadders.js";

function players(count = 2) {
  return Array.from({ length: count }, (_, index) => ({ id: `player-${index + 1}`, name: `Player ${index + 1}` }));
}

function withPositions(game, positions) {
  return {
    ...game,
    players: game.players.map((player, index) => ({ ...player, position: positions[index] ?? 0 })),
  };
}

test("creates a 100-square match for two to four players, all starting outside the board", () => {
  for (const count of [2, 3, 4]) {
    const game = createSnakesAndLaddersState(players(count), { startedAt: 500 });
    assert.equal(game.players.length, count);
    assert.deepEqual(game.players.map(({ color }) => color), SNAKES_AND_LADDERS_COLORS.slice(0, count));
    assert.deepEqual(game.players.map(({ position }) => position), Array(count).fill(0));
    assert.equal(game.currentPlayerId, "player-1");
    assert.equal(game.phase, "roll");
    assert.equal(game.startedAt, 500);
  }
  assert.throws(() => createSnakesAndLaddersState(players(1)), /two, three, or four/);
  assert.throws(() => createSnakesAndLaddersState(players(5)), /two, three, or four/);
});

test("validates turns and die values and prevents a second roll before animation completes", () => {
  const game = createSnakesAndLaddersState(players());
  assert.equal(rollSnakesAndLaddersDie(game, "player-1", 0).code, "INVALID_DIE");
  assert.equal(rollSnakesAndLaddersDie(game, "player-1", 7).code, "INVALID_DIE");
  assert.equal(rollSnakesAndLaddersDie(game, "other", 3).code, "NOT_A_PLAYER");
  assert.equal(rollSnakesAndLaddersDie(game, "player-2", 3).code, "NOT_YOUR_TURN");

  const rolled = rollSnakesAndLaddersDie(game, "player-1", 4, { now: () => 1_000 });
  assert.equal(rolled.ok, true);
  assert.equal(rolled.game.lastTurn.dieValue, 4);
  assert.deepEqual(rolled.game.lastTurn.path, [1, 2, 3, 4]);
  assert.equal(rolled.game.players[0].position, 4);
  assert.equal(rolled.game.currentPlayerId, "player-2");
  assert.equal(rolled.game.phase, "animating");
  assert.equal(rollSnakesAndLaddersDie(rolled.game, "player-2", 5).code, "ANIMATION_IN_PROGRESS");
  const ready = finishSnakesAndLaddersAnimation(rolled.game);
  assert.equal(ready.phase, "roll");
  assert.equal(ready.currentPlayerId, "player-2");
  assert.equal(ready.pendingTransition, null);
  assert.equal(finishSnakesAndLaddersAnimation(ready), ready);
});

test("every ladder and snake link resolves to its correct destination", () => {
  for (const [from, to] of Object.entries(SNAKES_AND_LADDERS_LADDERS)) {
    const game = withPositions(createSnakesAndLaddersState(players()), [Number(from) - 1, 0]);
    const result = rollSnakesAndLaddersDie(game, "player-1", 1).game;
    assert.equal(result.players[0].position, Number(to), `ladder ${from} to ${to}`);
    assert.deepEqual(result.lastTurn.special, { type: "ladder", from: Number(from), to: Number(to) });
    assert.equal(result.lastTurn.result, "ladder");
  }

  for (const [from, to] of Object.entries(SNAKES_AND_LADDERS_SNAKES)) {
    const game = withPositions(createSnakesAndLaddersState(players()), [Number(from) - 1, 0]);
    const result = rollSnakesAndLaddersDie(game, "player-1", 1).game;
    assert.equal(result.players[0].position, Number(to), `snake ${from} to ${to}`);
    assert.deepEqual(result.lastTurn.special, { type: "snake", from: Number(from), to: Number(to) });
    assert.equal(result.lastTurn.result, "snake");
  }
});

test("requires an exact roll to finish and passes an overshoot without moving", () => {
  const almostThere = withPositions(createSnakesAndLaddersState(players()), [98, 54]);
  const overshoot = rollSnakesAndLaddersDie(almostThere, "player-1", 3).game;
  assert.equal(overshoot.players[0].position, 98);
  assert.equal(overshoot.lastTurn.attemptedSquare, 101);
  assert.equal(overshoot.lastTurn.overshoot, true);
  assert.equal(overshoot.lastTurn.result, "overshoot");
  assert.equal(overshoot.currentPlayerId, "player-2");
  assert.equal(overshoot.status, "playing");

  const exact = withPositions(createSnakesAndLaddersState(players()), [99, 0]);
  const finish = rollSnakesAndLaddersDie(exact, "player-1", 1, { now: () => 2_000 }).game;
  assert.equal(finish.players[0].position, 100);
  assert.equal(finish.status, "won");
  assert.equal(finish.winnerPlayerId, "player-1");
  assert.equal(finish.phase, "animating");
  assert.equal(finish.pendingTransition.phase, "finished");
  assert.equal(finish.currentPlayerId, null);
  assert.equal(finishSnakesAndLaddersAnimation(finish).phase, "finished");
});

test("records one turn per player, supports surrender, and requires mutual rematch votes", () => {
  const initial = createSnakesAndLaddersState(players(3));
  const surrendered = surrenderSnakesAndLaddersGame(initial, "player-2");
  assert.equal(surrendered.ok, true);
  assert.equal(surrendered.game.status, "abandoned");
  assert.equal(surrendered.game.abandonedPlayerId, "player-2");
  assert.equal(surrendered.game.winnerPlayerId, null);
  assert.equal(addSnakesAndLaddersRematchVote(surrendered.game, "player-1").game.rematchVotes.length, 1);
  const firstVote = addSnakesAndLaddersRematchVote(surrendered.game, "player-1");
  assert.equal(addSnakesAndLaddersRematchVote(firstVote.game, "player-1").code, "REMATCH_ALREADY_REQUESTED");
  const secondVote = addSnakesAndLaddersRematchVote(firstVote.game, "player-3");
  assert.deepEqual(secondVote.game.rematchVotes, ["player-1", "player-3"]);
  assert.equal(addSnakesAndLaddersRematchVote(initial, "player-1").code, "GAME_NOT_FINISHED");
});
