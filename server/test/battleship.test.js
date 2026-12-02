import test from "node:test";
import assert from "node:assert/strict";
import {
  BATTLESHIP_SHIPS,
  addBattleshipRematchVote,
  attackBattleship,
  createBattleshipState,
  expireBattleshipPlacement,
  placeBattleshipShip,
  randomizeBattleshipFleet,
  resetBattleshipFleet,
  resignBattleshipGame,
  serializeBattleshipState,
  setBattleshipReady,
} from "../src/battleship.js";

const players = [{ id: "alpha", name: "Alpha" }, { id: "bravo", name: "Bravo" }];
const layouts = {
  alpha: [
    ["carrier", 50, "horizontal"], ["battleship", 60, "horizontal"],
    ["cruiser", 70, "horizontal"], ["submarine", 80, "horizontal"], ["destroyer", 90, "horizontal"],
  ],
  bravo: [
    ["carrier", 0, "horizontal"], ["battleship", 10, "horizontal"],
    ["cruiser", 20, "horizontal"], ["submarine", 30, "horizontal"], ["destroyer", 40, "horizontal"],
  ],
};

function placeFleet(game, playerId, placements = layouts[playerId]) {
  let current = game;
  for (const [shipId, start, orientation] of placements) {
    const result = placeBattleshipShip(current, playerId, { shipId, start, orientation });
    assert.equal(result.ok, true, result.message);
    current = result.game;
  }
  return current;
}

function makeBattle() {
  let game = createBattleshipState(players, { now: 100 });
  game = placeFleet(game, "alpha");
  game = placeFleet(game, "bravo");
  game = setBattleshipReady(game, "alpha", true, 200).game;
  game = setBattleshipReady(game, "bravo", true, 200).game;
  return game;
}

test("creates two private 10x10 fleets with the standard 17 ship squares", () => {
  const game = createBattleshipState(players, { now: 5 });
  assert.equal(game.phase, "placement");
  assert.deepEqual(game.fleets.alpha.map(({ id, length, name }) => ({ id, length, name })), BATTLESHIP_SHIPS);
  assert.equal(game.fleets.alpha.reduce((total, ship) => total + ship.length, 0), 17);
  assert.equal(game.placementDeadlineAt, 120005);
  assert.throws(() => createBattleshipState([players[0]]), /exactly two players/);
});

test("validates horizontal and vertical placements, edges, and overlap", () => {
  const initial = createBattleshipState(players);
  const horizontal = placeBattleshipShip(initial, "alpha", { shipId: "carrier", start: 5, orientation: "horizontal" });
  assert.equal(horizontal.ok, true);
  assert.deepEqual(horizontal.game.fleets.alpha[0].cells, [5, 6, 7, 8, 9]);
  assert.equal(placeBattleshipShip(horizontal.game, "alpha", { shipId: "battleship", start: 9, orientation: "horizontal" }).code, "INVALID_PLACEMENT");
  assert.equal(placeBattleshipShip(horizontal.game, "alpha", { shipId: "battleship", start: 6, orientation: "horizontal" }).code, "OVERLAPPING_SHIPS");
  const vertical = placeBattleshipShip(initial, "alpha", { shipId: "carrier", start: 9, orientation: "vertical" });
  assert.equal(vertical.ok, true);
  assert.deepEqual(vertical.game.fleets.alpha[0].cells, [9, 19, 29, 39, 49]);
  assert.equal(placeBattleshipShip(initial, "alpha", { shipId: "carrier", start: 60, orientation: "vertical" }).code, "INVALID_PLACEMENT");
  assert.equal(placeBattleshipShip(initial, "alpha", { shipId: "carrier", start: 0, orientation: "diagonal" }).code, "INVALID_PLACEMENT");
});

test("random placement creates five non-overlapping ships and reset clears them", () => {
  let game = createBattleshipState(players);
  const randomized = randomizeBattleshipFleet(game, "alpha");
  assert.equal(randomized.ok, true);
  game = randomized.game;
  const fleet = game.fleets.alpha;
  assert.equal(fleet.every((ship) => ship.cells?.length === ship.length), true);
  assert.equal(new Set(fleet.flatMap((ship) => ship.cells)).size, 17);
  assert.equal(resetBattleshipFleet(game, "alpha").game.fleets.alpha.every((ship) => ship.cells === null), true);
});

test("both players must be ready, and a ready fleet can only be unlocked before the opponent is ready", () => {
  let game = placeFleet(createBattleshipState(players), "alpha");
  assert.equal(setBattleshipReady(game, "alpha", true).game.phase, "placement");
  game = setBattleshipReady(game, "alpha", true).game;
  assert.equal(placeBattleshipShip(game, "alpha", { shipId: "carrier", start: 1, orientation: "horizontal" }).code, "FLEET_LOCKED");
  game = setBattleshipReady(game, "alpha", false).game;
  game = placeFleet(game, "bravo");
  game = setBattleshipReady(game, "bravo", true).game;
  assert.equal(setBattleshipReady(game, "alpha", true).game.phase, "battle");
  const bothReady = setBattleshipReady(game, "alpha", true).game;
  assert.equal(bothReady.phase, "battle");
  assert.equal(setBattleshipReady(bothReady, "bravo", false).code, "PLACEMENT_CLOSED");
});

test("serializes only the viewer's ship coordinates and keeps attacks scoped to the correct board", () => {
  const game = makeBattle();
  const alphaView = serializeBattleshipState(game, "alpha", 300);
  const bravoView = serializeBattleshipState(game, "bravo", 300);
  const publicView = serializeBattleshipState(game, null, 300);
  assert.deepEqual(alphaView.ownFleet.map((ship) => ship.cells), game.fleets.alpha.map((ship) => ship.cells));
  assert.deepEqual(bravoView.ownFleet.map((ship) => ship.cells), game.fleets.bravo.map((ship) => ship.cells));
  assert.equal("fleets" in alphaView, false);
  assert.equal("cells" in alphaView.players.find((player) => player.playerId === "bravo"), false);
  assert.deepEqual(publicView.ownFleet, []);
  assert.equal("fleets" in publicView, false);
});

test("validates attacks, records hits and misses, rejects repeats, and switches turns", () => {
  let game = makeBattle();
  assert.equal(attackBattleship(game, "bravo", 0).code, "NOT_YOUR_TURN");
  assert.equal(attackBattleship(game, "alpha", -1).code, "INVALID_COORDINATE");
  const hit = attackBattleship(game, "alpha", 0, 301);
  assert.equal(hit.attack.outcome, "hit");
  game = hit.game;
  assert.equal(game.currentPlayerId, "bravo");
  assert.equal(serializeBattleshipState(game, "bravo").incomingAttacks[0].outcome, "hit");
  assert.equal(serializeBattleshipState(game, "alpha").ownAttacks[0].coordinate, 0);
  game = attackBattleship(game, "bravo", 99).game;
  assert.equal(attackBattleship(game, "alpha", 0).code, "ALREADY_ATTACKED");
  const miss = attackBattleship(game, "alpha", 55, 302);
  assert.equal(miss.attack.outcome, "miss");
  assert.equal(miss.game.statistics.alpha.misses, 1);
});

test("announces sunk ships only when sunk and ends once all 17 squares are hit", () => {
  let game = makeBattle();
  const targets = game.fleets.bravo.flatMap((ship) => ship.cells);
  let opponentCoordinate = 99;
  for (const [index, target] of targets.entries()) {
    const result = attackBattleship(game, "alpha", target, 400 + index * 2);
    assert.equal(result.attack.outcome, "hit");
    if (index < 4) assert.equal(result.attack.sunkShipName, null);
    game = result.game;
    if (game.status === "won") break;
    game = attackBattleship(game, "bravo", opponentCoordinate, 401 + index * 2).game;
    opponentCoordinate -= 1;
  }
  assert.equal(game.status, "won");
  assert.equal(game.winnerPlayerId, "alpha");
  assert.equal(game.statistics.alpha.hits, 17);
  assert.equal(game.statistics.alpha.shipsSunk, 5);
  assert.equal(game.attackHistory.at(-1).sunkShipName, "Destroyer");
  assert.equal(attackBattleship(game, "alpha", 56).code, "BATTLE_NOT_ACTIVE");
});

test("placement deadline abandons incomplete placement; resign and rematch are server-controlled", () => {
  const initial = createBattleshipState(players, { now: 10, placementDurationMs: 50 });
  assert.equal(expireBattleshipPlacement(initial, 59), initial);
  assert.equal(expireBattleshipPlacement(initial, 60).status, "abandoned");
  const battle = makeBattle();
  const resigned = resignBattleshipGame(battle, "alpha", 500);
  assert.equal(resigned.game.winnerPlayerId, "bravo");
  const firstVote = addBattleshipRematchVote(resigned.game, "alpha");
  assert.deepEqual(firstVote.game.rematchVotes, ["alpha"]);
  assert.equal(addBattleshipRematchVote(firstVote.game, "alpha").code, "ALREADY_VOTED");
});