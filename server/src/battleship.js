import { randomInt } from "node:crypto";

export const BATTLESHIP_SHIPS = Object.freeze([
  { id: "carrier", name: "Carrier", length: 5 },
  { id: "battleship", name: "Battleship", length: 4 },
  { id: "cruiser", name: "Cruiser", length: 3 },
  { id: "submarine", name: "Submarine", length: 3 },
  { id: "destroyer", name: "Destroyer", length: 2 },
]);

const BOARD_SIZE = 10;
const BOARD_SQUARES = BOARD_SIZE * BOARD_SIZE;
const failure = (code, message) => ({ ok: false, code, message });
const getPlayer = (game, playerId) => game.players.find((player) => player.playerId === playerId);

function createFleet() {
  return BATTLESHIP_SHIPS.map((ship) => ({ ...ship, cells: null, hits: [] }));
}

function cellsForPlacement(start, orientation, length) {
  if (!Number.isInteger(start) || start < 0 || start >= BOARD_SQUARES) return null;
  if (orientation !== "horizontal" && orientation !== "vertical") return null;
  const row = Math.floor(start / BOARD_SIZE);
  const column = start % BOARD_SIZE;
  if (orientation === "horizontal" && column + length > BOARD_SIZE) return null;
  if (orientation === "vertical" && row + length > BOARD_SIZE) return null;
  return Array.from({ length }, (_, offset) => orientation === "horizontal" ? start + offset : start + offset * BOARD_SIZE);
}

function placementIsValid(fleet, shipId, cells) {
  const occupied = new Set(fleet.filter((ship) => ship.id !== shipId && ship.cells).flatMap((ship) => ship.cells));
  return cells.every((cell) => !occupied.has(cell));
}

function generateRandomFleet(random = randomInt) {
  const fleet = createFleet();
  const placeNext = (index) => {
    if (index === fleet.length) return true;
    const ship = fleet[index];
    const candidates = [];
    for (let start = 0; start < BOARD_SQUARES; start += 1) {
      for (const orientation of ["horizontal", "vertical"]) {
        const cells = cellsForPlacement(start, orientation, ship.length);
        if (cells && placementIsValid(fleet, ship.id, cells)) candidates.push(cells);
      }
    }
    while (candidates.length) {
      const [cells] = candidates.splice(random(candidates.length), 1);
      ship.cells = cells;
      if (placeNext(index + 1)) return true;
    }
    ship.cells = null;
    return false;
  };
  return placeNext(0) ? fleet : null;
}

export function createBattleshipState(players, { now = Date.now(), placementDurationMs = 120_000 } = {}) {
  if (!Array.isArray(players) || players.length !== 2) throw new TypeError("Battleship requires exactly two players.");
  const gamePlayers = players.map((player) => ({
    playerId: player.id ?? player.playerId,
    playerName: player.name ?? player.playerName ?? "Player",
    avatarUrl: player.avatarUrl ?? null,
    customization: player.customization ?? {},
  }));
  if (gamePlayers.some(({ playerId }) => typeof playerId !== "string" || !playerId)
    || new Set(gamePlayers.map(({ playerId }) => playerId)).size !== 2) {
    throw new TypeError("Battleship players must have distinct IDs.");
  }
  return {
    status: "playing", phase: "placement", players: gamePlayers,
    fleets: Object.fromEntries(gamePlayers.map(({ playerId }) => [playerId, createFleet()])),
    readyByPlayer: Object.fromEntries(gamePlayers.map(({ playerId }) => [playerId, false])),
    placementOrder: Object.fromEntries(gamePlayers.map(({ playerId }) => [playerId, []])),
    attacksByPlayer: Object.fromEntries(gamePlayers.map(({ playerId }) => [playerId, []])),
    statistics: Object.fromEntries(gamePlayers.map(({ playerId }) => [playerId, { hits: 0, misses: 0, shipsSunk: 0 }])),
    currentPlayerId: null, attackHistory: [], winnerPlayerId: null, rematchVotes: [],
    placementStartedAt: now, placementDeadlineAt: now + placementDurationMs, battleStartedAt: null, finishedAt: null,
  };
}

export function placeBattleshipShip(game, playerId, { shipId, start, orientation } = {}) {
  if (!game || game.status !== "playing" || game.phase !== "placement") return failure("PLACEMENT_CLOSED", "Ship placement is no longer available.");
  if (!getPlayer(game, playerId)) return failure("NOT_A_PLAYER", "You are not a player in this game.");
  if (game.readyByPlayer[playerId]) return failure("FLEET_LOCKED", "Cancel readiness before changing your fleet.");
  if (!BATTLESHIP_SHIPS.some((ship) => ship.id === shipId)) return failure("INVALID_SHIP", "Choose a valid ship.");
  const fleet = game.fleets[playerId];
  const ship = fleet.find((candidate) => candidate.id === shipId);
  const cells = cellsForPlacement(start, orientation, ship.length);
  if (!cells) return failure("INVALID_PLACEMENT", "That ship would extend outside the board.");
  if (!placementIsValid(fleet, shipId, cells)) return failure("OVERLAPPING_SHIPS", "Ships cannot overlap.");
  const next = structuredClone(game);
  const changedShip = next.fleets[playerId].find((candidate) => candidate.id === shipId);
  changedShip.cells = cells;
  changedShip.hits = [];
  next.placementOrder[playerId] = next.placementOrder[playerId].filter((id) => id !== shipId).concat(shipId);
  return { ok: true, game: next };
}

export function randomizeBattleshipFleet(game, playerId) {
  if (!game || game.status !== "playing" || game.phase !== "placement") return failure("PLACEMENT_CLOSED", "Ship placement is no longer available.");
  if (!getPlayer(game, playerId)) return failure("NOT_A_PLAYER", "You are not a player in this game.");
  if (game.readyByPlayer[playerId]) return failure("FLEET_LOCKED", "Cancel readiness before changing your fleet.");
  const fleet = generateRandomFleet();
  if (!fleet) return failure("PLACEMENT_FAILED", "Could not generate a fleet. Try again.");
  const next = structuredClone(game);
  next.fleets[playerId] = fleet;
  next.placementOrder[playerId] = BATTLESHIP_SHIPS.map(({ id }) => id);
  return { ok: true, game: next };
}

export function resetBattleshipFleet(game, playerId) {
  if (!game || game.status !== "playing" || game.phase !== "placement") return failure("PLACEMENT_CLOSED", "Ship placement is no longer available.");
  if (!getPlayer(game, playerId)) return failure("NOT_A_PLAYER", "You are not a player in this game.");
  if (game.readyByPlayer[playerId]) return failure("FLEET_LOCKED", "Cancel readiness before resetting your fleet.");
  const next = structuredClone(game);
  next.fleets[playerId] = createFleet();
  next.placementOrder[playerId] = [];
  return { ok: true, game: next };
}

export function undoBattleshipPlacement(game, playerId) {
  if (!game || game.status !== "playing" || game.phase !== "placement") return failure("PLACEMENT_CLOSED", "Ship placement is no longer available.");
  if (!getPlayer(game, playerId)) return failure("NOT_A_PLAYER", "You are not a player in this game.");
  if (game.readyByPlayer[playerId]) return failure("FLEET_LOCKED", "Cancel readiness before changing your fleet.");
  const shipId = game.placementOrder[playerId].at(-1);
  if (!shipId) return failure("NOTHING_TO_UNDO", "There is no ship placement to undo.");
  const next = structuredClone(game);
  const ship = next.fleets[playerId].find((candidate) => candidate.id === shipId);
  ship.cells = null;
  ship.hits = [];
  next.placementOrder[playerId].pop();
  return { ok: true, game: next };
}

export function setBattleshipReady(game, playerId, ready, now = Date.now()) {
  if (!game || game.status !== "playing" || game.phase !== "placement") return failure("PLACEMENT_CLOSED", "Readiness can only change during ship placement.");
  if (!getPlayer(game, playerId)) return failure("NOT_A_PLAYER", "You are not a player in this game.");
  const next = structuredClone(game);
  const opponentId = next.players.find((player) => player.playerId !== playerId).playerId;
  if (!ready && next.readyByPlayer[opponentId]) return failure("OPPONENT_READY", "You cannot change your fleet after your opponent is ready.");
  if (ready && next.fleets[playerId].some((ship) => !ship.cells)) return failure("FLEET_INCOMPLETE", "Place all five ships before readying up.");
  next.readyByPlayer[playerId] = Boolean(ready);
  if (next.players.every(({ playerId: id }) => next.readyByPlayer[id])) {
    next.phase = "battle";
    next.currentPlayerId = next.players[0].playerId;
    next.battleStartedAt = now;
  }
  return { ok: true, game: next };
}

export function expireBattleshipPlacement(game, now = Date.now()) {
  if (!game || game.status !== "playing" || game.phase !== "placement" || game.placementDeadlineAt > now) return game;
  return { ...game, status: "abandoned", phase: "finished", finishedAt: now, currentPlayerId: null, rematchVotes: [] };
}

export function attackBattleship(game, playerId, coordinate, now = Date.now()) {
  if (!game || game.status !== "playing" || game.phase !== "battle") return failure("BATTLE_NOT_ACTIVE", "Attacks are only available during battle.");
  if (!getPlayer(game, playerId)) return failure("NOT_A_PLAYER", "You are not a player in this game.");
  if (game.currentPlayerId !== playerId) return failure("NOT_YOUR_TURN", "Wait for your turn to attack.");
  if (!Number.isInteger(coordinate) || coordinate < 0 || coordinate >= BOARD_SQUARES) return failure("INVALID_COORDINATE", "Choose a coordinate on the 10 by 10 grid.");
  if (game.attacksByPlayer[playerId].some((attack) => attack.coordinate === coordinate)) return failure("ALREADY_ATTACKED", "You have already attacked that coordinate.");
  const opponentId = game.players.find((player) => player.playerId !== playerId).playerId;
  const targetShip = game.fleets[opponentId].find((ship) => ship.cells?.includes(coordinate));
  const sunk = targetShip && targetShip.hits.length + 1 === targetShip.length;
  const next = structuredClone(game);
  const outcome = targetShip ? "hit" : "miss";
  if (targetShip) {
    next.fleets[opponentId].find((candidate) => candidate.id === targetShip.id).hits.push(coordinate);
    next.statistics[playerId].hits += 1;
    if (sunk) next.statistics[playerId].shipsSunk += 1;
  } else next.statistics[playerId].misses += 1;
  const attack = { attackerId: playerId, coordinate, outcome, sunkShipName: sunk ? targetShip.name : null, at: now };
  next.attacksByPlayer[playerId].push(attack);
  next.attackHistory.push(attack);
  if (next.fleets[opponentId].every((ship) => ship.hits.length === ship.length)) {
    next.status = "won";
    next.phase = "finished";
    next.winnerPlayerId = playerId;
    next.finishedAt = now;
    next.currentPlayerId = null;
  } else next.currentPlayerId = opponentId;
  return { ok: true, game: next, attack };
}

export function resignBattleshipGame(game, playerId, now = Date.now()) {
  if (!game || game.status !== "playing" || game.phase !== "battle") return failure("BATTLE_NOT_ACTIVE", "You can only resign during a battle.");
  if (!getPlayer(game, playerId)) return failure("NOT_A_PLAYER", "You are not a player in this game.");
  const next = structuredClone(game);
  next.status = "won";
  next.phase = "finished";
  next.winnerPlayerId = next.players.find((player) => player.playerId !== playerId).playerId;
  next.finishedAt = now;
  next.currentPlayerId = null;
  return { ok: true, game: next };
}

export function addBattleshipRematchVote(game, playerId) {
  if (!game || game.status !== "won") return failure("GAME_NOT_FINISHED", "A rematch is available after the battle ends.");
  if (!getPlayer(game, playerId)) return failure("NOT_A_PLAYER", "You are not a player in this game.");
  if (game.rematchVotes.includes(playerId)) return failure("ALREADY_VOTED", "You already requested a rematch.");
  return { ok: true, game: { ...game, rematchVotes: [...game.rematchVotes, playerId] } };
}

export function serializeBattleshipState(game, viewerPlayerId = null, now = Date.now()) {
  const ownFleet = viewerPlayerId && game.fleets[viewerPlayerId]
    ? game.fleets[viewerPlayerId].map((ship) => ({ id: ship.id, name: ship.name, length: ship.length,
      cells: ship.cells ? [...ship.cells] : null, hits: [...ship.hits], sunk: ship.hits.length === ship.length }))
    : [];
  const opponentId = viewerPlayerId ? game.players.find((player) => player.playerId !== viewerPlayerId)?.playerId : null;
  return {
    status: game.status, phase: game.phase,
    players: game.players.map((player) => {
      const fleet = game.fleets[player.playerId];
      return { ...player, ready: game.readyByPlayer[player.playerId], placedShips: fleet.filter((ship) => ship.cells).length,
        remainingShips: fleet.filter((ship) => ship.hits.length < ship.length).length,
        shipsSunk: game.statistics[player.playerId].shipsSunk, hits: game.statistics[player.playerId].hits,
        misses: game.statistics[player.playerId].misses };
    }),
    currentPlayerId: game.currentPlayerId, attackHistory: game.attackHistory.map((attack) => ({ ...attack })),
    winnerPlayerId: game.winnerPlayerId, rematchVotes: [...game.rematchVotes],
    placementStartedAt: game.placementStartedAt, placementDeadlineAt: game.placementDeadlineAt,
    battleStartedAt: game.battleStartedAt, elapsedMs: game.battleStartedAt === null ? 0 : Math.max(0, now - game.battleStartedAt),
    finishedAt: game.finishedAt, ownFleet,
    ownAttacks: viewerPlayerId ? game.attacksByPlayer[viewerPlayerId].map((attack) => ({ ...attack })) : [],
    incomingAttacks: opponentId ? game.attacksByPlayer[opponentId].map((attack) => ({ ...attack })) : [],
  };
}