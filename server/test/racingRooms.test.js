import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { PlayerStore } from "../src/playerStore.js";
import { createMultiplayerServer } from "../src/server.js";
import { RoomManager } from "../src/roomManager.js";

async function startHarness() {
  const directory = mkdtempSync(join(tmpdir(), "offazgame-racing-"));
  const path = join(directory, "racing.sqlite");
  const playerStore = new PlayerStore(path);
  const service = createMultiplayerServer({
    playerStore,
    config: {
      host: "127.0.0.1", port: 0, clientOrigins: ["http://localhost:5173"],
      roomCodeLength: 6, playerReconnectGraceMs: 2_000, databasePath: path,
    },
  });
  await new Promise((resolve, reject) => {
    service.httpServer.once("error", reject);
    service.httpServer.listen(0, "127.0.0.1", resolve);
  });
  const clients = new Set();
  return {
    service,
    clients,
    async connect() {
      const socket = createClient(`http://127.0.0.1:${service.httpServer.address().port}`, {
        forceNew: true, reconnection: false, transports: ["websocket"],
      });
      clients.add(socket);
      await new Promise((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", reject);
      });
      return socket;
    },
    async close() {
      for (const socket of clients) socket.disconnect();
      await new Promise((resolve) => service.io.close(resolve));
      playerStore.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function request(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.timeout(3_000).emit(event, payload, (timeoutError, response) => {
      if (timeoutError) reject(timeoutError);
      else resolve(response);
    });
  });
}

function waitForRoom(socket, predicate, timeoutMs = 5_000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("room:updated", onUpdate);
      reject(new Error("Timed out waiting for a racing room update."));
    }, timeoutMs);
    const onUpdate = (room) => {
      if (!predicate(room)) return;
      clearTimeout(timeout);
      socket.off("room:updated", onUpdate);
      resolve(room);
    };
    socket.on("room:updated", onUpdate);
  });
}

test("racing rooms support four ready players and validate host settings and driving controls", async () => {
  const harness = await startHarness();
  try {
    const sockets = await Promise.all(Array.from({ length: 5 }, () => harness.connect()));
    const host = sockets[0];
    const created = await request(host, "room:create", { playerName: "RaceHost", gameId: "car-racing" });
    assert.equal(created.ok, true);
    assert.equal(created.room.maxPlayers, 4);

    const players = [created.session];
    for (let index = 1; index < 4; index += 1) {
      const joined = await request(sockets[index], "room:join", { playerName: `Racer${index}`, roomCode: created.room.code });
      assert.equal(joined.ok, true);
      players.push(joined.session);
    }
    const full = await request(sockets[4], "room:join", { playerName: "LateRacer", roomCode: created.room.code });
    assert.equal(full.error.code, "ROOM_FULL");

    const hostOnly = await request(sockets[1], "racing:configure", { roomCode: created.room.code, laps: 5 });
    assert.equal(hostOnly.error.code, "NOT_HOST");
    const changedTrack = await request(host, "racing:configure", { roomCode: created.room.code, trackId: "desert-circuit" });
    assert.equal(changedTrack.ok, true);
    assert.deepEqual(changedTrack.room.raceOptions, {
      trackId: "desert-circuit", laps: 3, collisionsEnabled: true, nitroEnabled: true,
    });
    const changedLaps = await request(host, "racing:configure", { roomCode: created.room.code, laps: 5, nitroEnabled: false });
    assert.deepEqual(changedLaps.room.raceOptions, {
      trackId: "desert-circuit", laps: 5, collisionsEnabled: true, nitroEnabled: false,
    });

    assert.equal((await request(host, "racing:ready", { roomCode: created.room.code, ready: true })).ok, true);
    const notReady = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(notReady.error.code, "RACERS_NOT_READY");
    for (let index = 1; index < 4; index += 1) {
      assert.equal((await request(sockets[index], "racing:ready", { roomCode: created.room.code, ready: true })).ok, true);
    }
    const started = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(started.ok, true);
    assert.equal(started.room.game.status, "countdown");
    assert.equal(started.room.game.players.length, 4);
    assert.equal(Object.hasOwn(started.room.game.players[0], "input"), false);

    const invalidControl = await request(host, "game:move", {
      roomCode: created.room.code, action: "control", input: { accelerate: true, position: 99 },
    });
    assert.equal(invalidControl.error.code, "INVALID_RACE_INPUT");
    const initialPosition = started.room.game.players[0].x;
    const validControl = await request(host, "game:move", {
      roomCode: created.room.code, action: "control", input: { accelerate: true },
    });
    assert.equal(validControl.ok, true);
    assert.equal(Object.hasOwn(validControl.room.game.players[0], "input"), false);

    const moving = waitForRoom(host, (room) => room.game?.status === "racing" && room.game.players[0].speed > 0);
    const updated = await moving;
    assert.equal(updated.game.trackId, "desert-circuit");
    assert.notEqual(updated.game.players[0].x, initialPosition);
    assert.equal(Object.hasOwn(updated.game.players[0], "input"), false);
  } finally {
    await harness.close();
  }
});

test("racing matchmaking pairs players and queue cancellation is supported", async () => {
  const harness = await startHarness();
  try {
    const [first, second] = await Promise.all([harness.connect(), harness.connect()]);
    const queued = await request(first, "racing:matchmaking:join", { playerName: "QueueFirst" });
    assert.deepEqual(queued, { ok: true, queued: true });
    assert.deepEqual(await request(first, "racing:matchmaking:cancel"), { ok: true, cancelled: true });

    assert.equal((await request(first, "racing:matchmaking:join", { playerName: "QueueFirst" })).queued, true);
    const found = new Promise((resolve) => first.once("racing:matchmaking:found", resolve));
    const paired = await request(second, "racing:matchmaking:join", { playerName: "QueueSecond" });
    assert.equal(paired.ok, true);
    assert.equal(paired.queued, false);
    assert.equal(paired.room.gameId, "car-racing");
    assert.equal(paired.room.status, "started");
    const firstResult = await found;
    assert.equal(firstResult.room.code, paired.room.code);
    assert.equal(firstResult.room.game.players.length, 2);
    assert.equal(firstResult.room.game.status, "countdown");
  } finally {
    await harness.close();
  }
});

test("registered racing results award the winner once and retain finish details", async () => {
  const playerStore = new PlayerStore(":memory:");
  try {
    const winnerAccount = playerStore.createAccount({ username: "RaceWinner", password: "correct horse battery" }).player;
    const otherAccount = playerStore.createAccount({ username: "RaceOther", password: "correct horse battery" }).player;
    const now = Date.now();
    const manager = new RoomManager({
      now: () => now,
      scheduleTimeout: () => null,
      cancelTimeout: () => {},
      onMatchCompleted: (match) => playerStore.recordCompletedMatch(match),
    });
    const created = manager.createRoom("winner-socket", {
      playerName: winnerAccount.username, accountId: winnerAccount.id, gameId: "car-racing",
    });
    manager.joinRoom("other-socket", {
      playerName: otherAccount.username, accountId: otherAccount.id, roomCode: created.room.code,
    });
    manager.setRacingReady("winner-socket", { roomCode: created.room.code, ready: true });
    manager.setRacingReady("other-socket", { roomCode: created.room.code, ready: true });
    manager.startRoom("winner-socket", created.room.code);
    const room = manager.rooms.get(created.room.code);
    const [winner, other] = room.game.players;
    room.game.status = "won";
    room.game.phase = "finished";
    room.game.winnerPlayerId = winner.playerId;
    room.game.startedAt = now;
    room.game.finishedAt = now + 15_000;
    winner.finishPosition = 1;
    winner.finishedAt = now + 15_000;
    other.dnf = true;
    manager.recordCompletedMatch(room, room.game);
    manager.recordCompletedMatch(room, room.game);

    assert.equal(playerStore.getWallet(winnerAccount.id).balance, 50);
    assert.equal(playerStore.getWallet(otherAccount.id).balance, 0);
    assert.equal(room.matchRecorded, true);
    const recorded = playerStore.getRecentMatches(winnerAccount.id)[0];
    assert.equal(recorded.outcome, "win");
    assert.equal(recorded.gameId, "car-racing");
    assert.equal(recorded.details.trackId, "city-circuit");
    assert.equal(recorded.details.durationMs, 15_000);
    assert.equal(recorded.details.results.find(({ playerId }) => playerId === winnerAccount.id).position, 1);
  } finally {
    playerStore.close();
  }
});

test("racing rematches can proceed with the remaining connected racers", () => {
  const manager = new RoomManager({ scheduleTimeout: () => null, cancelTimeout: () => {} });
  const created = manager.createRoom("host-socket", { playerName: "RaceHost", gameId: "car-racing" });
  const joined = manager.joinRoom("guest-socket", { playerName: "RaceGuest", roomCode: created.room.code });
  const departed = manager.joinRoom("departed-socket", { playerName: "Departed", roomCode: created.room.code });
  for (const socketId of ["host-socket", "guest-socket", "departed-socket"]) {
    manager.setRacingReady(socketId, { roomCode: created.room.code, ready: true });
  }
  manager.startRoom("host-socket", created.room.code);
  const room = manager.rooms.get(created.room.code);
  const originalMatchId = room.matchId;
  room.game.status = "won";
  room.game.phase = "finished";
  room.game.winnerPlayerId = created.session.playerId;
  manager.leaveRoom("departed-socket");

  manager.requestGameRematch("host-socket", { roomCode: created.room.code });
  const rematch = manager.requestGameRematch("guest-socket", { roomCode: created.room.code });
  assert.equal(rematch.game.status, "countdown");
  assert.equal(rematch.game.players.length, 2);
  assert.deepEqual(rematch.game.players.map(({ playerId }) => playerId), [created.session.playerId, joined.session.playerId]);
  assert.notEqual(room.matchId, originalMatchId);
  assert.equal(room.players.has(departed.session.playerId), false);
});
