import assert from "node:assert/strict";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { PlayerStore } from "../src/playerStore.js";
import { RoomManager } from "../src/roomManager.js";
import { createMultiplayerServer } from "../src/server.js";

async function startHarness() {
  const playerStore = new PlayerStore(":memory:");
  let dieResult = 2;
  const roomManager = new RoomManager({
    rollDie: () => dieResult,
    reconnectGraceMs: 2_000,
    onMatchCompleted: (match) => playerStore.recordCompletedMatch(match),
  });
  const service = createMultiplayerServer({
    playerStore,
    roomManager,
    config: {
      host: "127.0.0.1",
      port: 0,
      clientOrigins: ["http://localhost:5173"],
      roomCodeLength: 6,
      playerReconnectGraceMs: 2_000,
      databasePath: ":memory:",
    },
  });
  await new Promise((resolve, reject) => {
    service.httpServer.once("error", reject);
    service.httpServer.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${service.httpServer.address().port}`;
  const clients = new Set();
  async function connect() {
    const socket = createClient(url, { forceNew: true, reconnection: false, transports: ["websocket"] });
    clients.add(socket);
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    return socket;
  }
  return {
    service,
    roomManager,
    playerStore,
    connect,
    setDie(value) { dieResult = value; },
    async close() {
      for (const socket of clients) socket.disconnect();
      await new Promise((resolve) => service.io.close(resolve));
      playerStore.close();
    },
  };
}

function request(socket, eventName, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.timeout(3_000).emit(eventName, payload, (timeoutError, response) => {
      if (timeoutError) reject(timeoutError);
      else resolve(response);
    });
  });
}

function waitForRoom(socket, predicate, timeoutMs = 3_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("room:updated", onUpdate);
      reject(new Error("Timed out waiting for synchronized Snakes and Ladders state."));
    }, timeoutMs);
    const onUpdate = (room) => {
      if (!predicate(room)) return;
      clearTimeout(timer);
      socket.off("room:updated", onUpdate);
      resolve(room);
    };
    socket.on("room:updated", onUpdate);
  });
}

test("Four-player room syncs server dice, reconnects, rewards once, and rematches by vote", async () => {
  const harness = await startHarness();
  try {
    const sockets = await Promise.all([harness.connect(), harness.connect(), harness.connect(), harness.connect()]);
    const accounts = await Promise.all(sockets.map((socket, index) => request(socket, "auth:register", {
      username: `SnakePlayer0${index + 1}`,
      password: "correct horse battery",
    })));
    const created = await request(sockets[0], "room:create", { authToken: accounts[0].token, gameId: "snake-and-ladders" });
    const joined = [created.session];
    for (let index = 1; index < sockets.length; index += 1) {
      const result = await request(sockets[index], "room:join", {
        authToken: accounts[index].token,
        roomCode: created.room.code,
      });
      joined.push(result.session);
    }
    const started = await request(sockets[0], "room:start", { roomCode: created.room.code });
    assert.equal(started.room.game.players.length, 4);
    assert.deepEqual(started.room.game.players.map(({ position }) => position), [0, 0, 0, 0]);

    const outOfTurn = await request(sockets[1], "game:move", { roomCode: created.room.code, action: "roll", dieValue: 6 });
    assert.equal(outOfTurn.ok, false);
    assert.equal(outOfTurn.error.code, "NOT_YOUR_TURN");

    const sync = waitForRoom(sockets[1], (room) => room.game?.turnCount === 1);
    const rolled = await request(sockets[0], "game:move", { roomCode: created.room.code, action: "roll", dieValue: 6 });
    assert.equal(rolled.ok, true);
    assert.equal(rolled.room.game.lastTurn.dieValue, 2, "the frontend's requested die result is ignored");
    assert.deepEqual(rolled.room.game.lastTurn.special, { type: "ladder", from: 2, to: 38 });
    assert.equal(rolled.room.game.players[0].position, 38);
    assert.equal(rolled.room.game.phase, "animating");
    const synchronized = await sync;
    assert.equal(synchronized.game.lastTurn.id, rolled.room.game.lastTurn.id);
    assert.deepEqual(synchronized.game.players.map(({ position }) => position), [38, 0, 0, 0]);

    const duplicateRoll = await request(sockets[1], "game:move", { roomCode: created.room.code, action: "roll" });
    assert.equal(duplicateRoll.ok, false);
    assert.equal(duplicateRoll.error.code, "ANIMATION_IN_PROGRESS");

    const disconnectUpdate = waitForRoom(sockets[0], (room) => room.players.some(({ id, status }) => id === joined[1].playerId && status === "reconnecting"));
    sockets[1].disconnect();
    await disconnectUpdate;
    const resumedSocket = await harness.connect();
    const reconnectUpdate = waitForRoom(sockets[0], (room) => room.players.some(({ id, status }) => id === joined[1].playerId && status === "connected"));
    const resumed = await request(resumedSocket, "room:resume", joined[1]);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.room.game.lastTurn.id, rolled.room.game.lastTurn.id);
    assert.equal(resumed.room.game.players[0].position, 38);
    await reconnectUpdate;
    harness.roomManager.finishSnakesAndLaddersTurn(created.room.code, rolled.room.game.lastTurn.id);
    assert.equal(harness.roomManager.rooms.get(created.room.code).game.currentPlayerId, joined[1].playerId);

    const room = harness.roomManager.rooms.get(created.room.code);
    room.game = {
      ...room.game,
      status: "playing",
      phase: "roll",
      currentPlayerId: joined[0].playerId,
      players: room.game.players.map((player, index) => ({ ...player, position: index === 0 ? 99 : 0 })),
      lastTurn: null,
      pendingTransition: null,
      animationEndsAt: null,
      winnerPlayerId: null,
    };
    harness.setDie(1);
    const victorySync = waitForRoom(resumedSocket, (updated) => updated.game?.status === "won");
    const won = await request(sockets[0], "game:move", { roomCode: room.code, action: "roll", dieValue: 6 });
    assert.equal(won.ok, true);
    assert.equal(won.room.game.winnerPlayerId, joined[0].playerId);
    assert.equal(won.room.game.lastTurn.to, 100);
    assert.equal((await victorySync).game.winnerPlayerId, joined[0].playerId);

    assert.equal(harness.playerStore.getWallet(accounts[0].player.id).balance, 50);
    for (const account of accounts.slice(1)) assert.equal(harness.playerStore.getWallet(account.player.id).balance, 0);
    assert.equal(harness.playerStore.getLeaderboard({ gameId: "snake-and-ladders" }).entries.find(({ id }) => id === accounts[0].player.id).points, 20);
    assert.equal(harness.playerStore.getLeaderboard({ gameId: "global" }).entries.find(({ id }) => id === accounts[0].player.id).wins, 1);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 1);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM match_players WHERE match_id = ?").get(room.matchId).count, 4);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM coin_transactions WHERE player_id = ?").get(accounts[0].player.id).count, 1);

    const duplicateResult = await request(sockets[0], "game:move", { roomCode: room.code, action: "roll" });
    assert.equal(duplicateResult.ok, false);
    assert.equal(duplicateResult.error.code, "GAME_NOT_ACTIVE");
    harness.roomManager.recordCompletedMatch(room, room.game);
    assert.equal(harness.playerStore.getWallet(accounts[0].player.id).balance, 50);
    harness.roomManager.finishSnakesAndLaddersTurn(room.code, room.game.lastTurn.id);

    await request(sockets[0], "game:rematch", { roomCode: room.code });
    await request(resumedSocket, "game:rematch", { roomCode: room.code });
    await request(sockets[2], "game:rematch", { roomCode: room.code });
    const rematch = await request(sockets[3], "game:rematch", { roomCode: room.code });
    assert.equal(rematch.ok, true);
    assert.equal(rematch.room.game.status, "playing");
    assert.equal(rematch.room.game.players.length, 4);
    assert.deepEqual(rematch.room.game.players.map(({ position }) => position), [0, 0, 0, 0]);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 1);

    const abandoned = await request(sockets[0], "game:surrender", { roomCode: room.code });
    assert.equal(abandoned.room.game.status, "abandoned");
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 1);
  } finally {
    await harness.close();
  }
});

test("Snakes and Ladders quick matchmaking pairs real players and can be cancelled", async () => {
  const harness = await startHarness();
  try {
    const first = await harness.connect();
    const second = await harness.connect();
    const third = await harness.connect();
    const accounts = await Promise.all([first, second, third].map((socket, index) => request(socket, "auth:register", {
      username: `SnakeQueue0${index + 1}`,
      password: "correct horse battery",
    })));

    const friendRequest = await request(first, "friends:request", {
      authToken: accounts[0].token,
      playerId: accounts[1].player.id,
    });
    await request(second, "friends:accept", {
      authToken: accounts[1].token,
      requestId: friendRequest.friendshipId,
    });
    const inviteRoom = await request(first, "room:create", {
      authToken: accounts[0].token,
      gameId: "snake-and-ladders",
    });
    const invitationEvent = new Promise((resolve) => second.once("game:invitation", resolve));
    await request(first, "friends:invite", {
      authToken: accounts[0].token,
      playerId: accounts[1].player.id,
      roomCode: inviteRoom.room.code,
    });
    const invitation = await invitationEvent;
    assert.equal(invitation.gameName, "Snakes and Ladders");
    const acceptedInvite = await request(second, "friends:invitation:accept", {
      authToken: accounts[1].token,
      invitationId: invitation.invitationId,
    });
    assert.equal(acceptedInvite.room.gameId, "snake-and-ladders");
    assert.equal(acceptedInvite.room.players.length, 2);
    await request(first, "room:leave");
    await request(second, "room:leave");

    const queued = await request(first, "snakes:matchmaking:join", { authToken: accounts[0].token });
    assert.equal(queued.queued, true);
    const foundEvent = new Promise((resolve) => first.once("snakes:matchmaking:found", resolve));
    const paired = await request(second, "snakes:matchmaking:join", { authToken: accounts[1].token });
    assert.equal(paired.queued, false);
    assert.equal(paired.room.gameId, "snake-and-ladders");
    assert.equal(paired.room.status, "started");
    assert.equal(paired.room.game.players.length, 2);
    const found = await foundEvent;
    assert.equal(found.session.playerId, paired.room.game.players[0].playerId);
    assert.equal(new Set(paired.room.game.players.map(({ playerId }) => playerId)).size, 2);
    assert.equal((await request(third, "snakes:matchmaking:join", { authToken: accounts[2].token })).queued, true);
    assert.equal((await request(third, "snakes:matchmaking:cancel")).cancelled, true);
  } finally {
    await harness.close();
  }
});
