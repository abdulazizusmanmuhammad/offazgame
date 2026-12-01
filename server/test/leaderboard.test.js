import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { PlayerStore } from "../src/playerStore.js";
import { createMultiplayerServer } from "../src/server.js";

async function startHarness() {
  const playerStore = new PlayerStore(":memory:");
  const service = createMultiplayerServer({
    playerStore,
    config: {
      host: "127.0.0.1",
      port: 0,
      clientOrigins: ["http://localhost:5173"],
      roomCodeLength: 6,
      playerReconnectGraceMs: 250,
      databasePath: ":memory:",
    },
  });
  await new Promise((resolve, reject) => {
    service.httpServer.once("error", reject);
    service.httpServer.listen(0, "127.0.0.1", resolve);
  });
  const address = service.httpServer.address();
  const clients = new Set();
  return {
    service,
    playerStore,
    async connect() {
      const socket = createClient(`http://127.0.0.1:${address.port}`, {
        forceNew: true,
        reconnection: false,
        transports: ["websocket"],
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

function waitForRoom(socket, predicate) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("room:updated", onUpdate);
      reject(new Error("Timed out waiting for the expected room state."));
    }, 3_000);
    const onUpdate = (room) => {
      if (!predicate(room)) return;
      clearTimeout(timeout);
      socket.off("room:updated", onUpdate);
      resolve(room);
    };
    socket.on("room:updated", onUpdate);
  });
}

test("registered server-completed wins, losses, draws, friends, and match history reach Socket.IO clients", async () => {
  const harness = await startHarness();
  try {
    const aliceSocket = await harness.connect();
    const bobSocket = await harness.connect();
    const alice = await request(aliceSocket, "auth:register", {
      username: "RankedAlice",
      password: "alice strong password",
    });
    const bob = await request(bobSocket, "auth:register", {
      username: "RankedBob",
      password: "bob strong password",
    });
    assert.equal(alice.ok, true);
    assert.equal(bob.ok, true);

    const created = await request(aliceSocket, "room:create", {
      playerName: "Spoofed host name",
      gameId: "tic-tac-toe",
      authToken: alice.token,
    });
    const joined = await request(bobSocket, "room:join", {
      playerName: "Spoofed guest name",
      roomCode: created.room.code,
      authToken: bob.token,
    });
    assert.deepEqual(created.room.players.map((player) => player.name), ["RankedAlice"]);
    assert.deepEqual(joined.room.players.map((player) => player.name), ["RankedAlice", "RankedBob"]);
    await request(aliceSocket, "room:start", { roomCode: created.room.code });

    const sync = waitForRoom(bobSocket, (room) => room.game?.moveCount === 1);
    const firstMove = await request(aliceSocket, "game:move", { roomCode: created.room.code, index: 0 });
    assert.equal(firstMove.ok, true);
    assert.equal((await sync).game.board[0], "X");
    await request(bobSocket, "game:move", { roomCode: created.room.code, index: 3 });
    await request(aliceSocket, "game:move", { roomCode: created.room.code, index: 1 });
    await request(bobSocket, "game:move", { roomCode: created.room.code, index: 4 });
    const winWalletEvents = [once(aliceSocket, "wallet:updated"), once(bobSocket, "wallet:updated")];
    const win = await request(aliceSocket, "game:move", { roomCode: created.room.code, index: 2 });
    assert.equal(win.room.game.status, "won");
    const [aliceWinWallet] = await winWalletEvents[0];
    const [bobLossWallet] = await winWalletEvents[1];
    assert.equal(aliceWinWallet.balance, 50);
    assert.equal(bobLossWallet.balance, 0);

    const afterWin = await request(aliceSocket, "leaderboard:get", {
      gameId: "tic-tac-toe", period: "all-time", authToken: alice.token,
    });
    const aliceRow = afterWin.leaderboard.entries.find(({ id }) => id === alice.player.id);
    const bobRow = afterWin.leaderboard.entries.find(({ id }) => id === bob.player.id);
    assert.equal(aliceRow.points, 20);
    assert.equal(aliceRow.wins, 1);
    assert.equal(bobRow.points, 0);
    assert.equal(bobRow.losses, 1);
    assert.equal(bobRow.winPercentage, 0);
    assert.equal(aliceRow.coins, 50);
    assert.equal(bobRow.coins, 0);
    const winCoinHistory = await request(aliceSocket, "coins:mine", { authToken: alice.token });
    assert.equal(winCoinHistory.wallet.balance, 50);
    assert.deepEqual(winCoinHistory.transactions.map(({ coins, reason }) => [coins, reason]), [[50, "match_win"]]);
    const firstCoinBoard = await request(bobSocket, "coins:leaderboard", { authToken: bob.token });
    assert.deepEqual(firstCoinBoard.leaderboard.entries.map(({ username, coins }) => [username, coins]), [
      ["RankedAlice", 50], ["RankedBob", 0],
    ]);

    const requestResult = await request(aliceSocket, "friends:request", {
      playerId: bob.player.id,
      authToken: alice.token,
    });
    assert.equal(requestResult.status, "pending");
    const incoming = await request(bobSocket, "friends:get", { authToken: bob.token });
    assert.equal(incoming.incoming[0].playerId, alice.player.id);
    const accepted = await request(bobSocket, "friends:accept", {
      requestId: requestResult.friendshipId,
      authToken: bob.token,
    });
    assert.equal(accepted.status, "accepted");
    const friendsBoard = await request(aliceSocket, "leaderboard:get", {
      friendsOnly: true,
      authToken: alice.token,
    });
    assert.equal(friendsBoard.leaderboard.total, 2);

    const history = await request(aliceSocket, "matches:mine", { authToken: alice.token });
    assert.equal(history.matches.length, 1);
    assert.equal(history.matches[0].opponentUsername, "RankedBob");
    assert.equal(history.matches[0].outcome, "win");
    const profile = await request(bobSocket, "player:profile", {
      playerId: alice.player.id,
      authToken: bob.token,
    });
    assert.equal(profile.profile.totals.matches, 1);
    assert.equal(profile.profile.friendship.status, "accepted");

    await request(aliceSocket, "game:rematch", { roomCode: created.room.code });
    const rematch = await request(bobSocket, "game:rematch", { roomCode: created.room.code });
    assert.equal(rematch.room.game.status, "playing");
    const drawMoves = [[aliceSocket, 0], [bobSocket, 1], [aliceSocket, 2], [bobSocket, 4],
      [aliceSocket, 3], [bobSocket, 5], [aliceSocket, 7], [bobSocket, 6], [aliceSocket, 8]];
    const drawWalletEvents = [once(aliceSocket, "wallet:updated"), once(bobSocket, "wallet:updated")];
    let finalMove;
    for (const [socket, index] of drawMoves) {
      finalMove = await request(socket, "game:move", { roomCode: created.room.code, index });
      assert.equal(finalMove.ok, true);
    }
    assert.equal(finalMove.room.game.status, "draw");
    const [aliceDrawWallet] = await drawWalletEvents[0];
    const [bobDrawWallet] = await drawWalletEvents[1];
    assert.equal(aliceDrawWallet.balance, 60);
    assert.equal(bobDrawWallet.balance, 10);
    const aliceCoinHistory = await request(aliceSocket, "coins:mine", { authToken: alice.token });
    assert.deepEqual(aliceCoinHistory.transactions.map(({ coins, reason }) => [coins, reason]), [
      [10, "match_draw"], [50, "match_win"],
    ]);
    assert.ok(aliceCoinHistory.transactions[0].matchId);
    assert.equal(aliceCoinHistory.transactions[0].gameId, "tic-tac-toe");
    const afterDraw = await request(aliceSocket, "leaderboard:get", {
      gameId: "global", period: "all-time", authToken: alice.token,
    });
    const aliceFinal = afterDraw.leaderboard.entries.find(({ id }) => id === alice.player.id);
    const bobFinal = afterDraw.leaderboard.entries.find(({ id }) => id === bob.player.id);
    assert.deepEqual([aliceFinal.points, aliceFinal.wins, aliceFinal.draws, aliceFinal.matches], [25, 1, 1, 2]);
    assert.deepEqual([bobFinal.points, bobFinal.losses, bobFinal.draws, bobFinal.matches], [5, 1, 1, 2]);

    await request(aliceSocket, "room:leave", {});
    await request(bobSocket, "room:leave", {});
    const connectFourRoom = await request(aliceSocket, "room:create", {
      gameId: "connect-4", playerName: "Alice", authToken: alice.token,
    });
    await request(bobSocket, "room:join", {
      roomCode: connectFourRoom.room.code, playerName: "Bob", authToken: bob.token,
    });
    await request(aliceSocket, "room:start", { roomCode: connectFourRoom.room.code });
    const connectFourWalletEvents = [once(aliceSocket, "wallet:updated"), once(bobSocket, "wallet:updated")];
    for (const [socket, column] of [
      [aliceSocket, 0], [bobSocket, 1], [aliceSocket, 0], [bobSocket, 1],
      [aliceSocket, 0], [bobSocket, 1], [aliceSocket, 0],
    ]) {
      finalMove = await request(socket, "game:move", { roomCode: connectFourRoom.room.code, column });
    }
    assert.equal(finalMove.room.game.status, "won");
    const [aliceConnectFourWallet] = await connectFourWalletEvents[0];
    const [bobConnectFourWallet] = await connectFourWalletEvents[1];
    assert.equal(aliceConnectFourWallet.balance, 110);
    assert.equal(bobConnectFourWallet.balance, 10);
    const connectFourBoard = await request(aliceSocket, "leaderboard:get", {
      gameId: "connect-4", authToken: alice.token,
    });
    assert.deepEqual(
      connectFourBoard.leaderboard.entries.map(({ username, points }) => [username, points]),
      [["RankedAlice", 20], ["RankedBob", 0]],
    );
    const globalAfterConnectFour = await request(aliceSocket, "leaderboard:get", {
      gameId: "global", authToken: alice.token,
    });
    assert.equal(globalAfterConnectFour.leaderboard.entries.find(({ id }) => id === alice.player.id).points, 45);
    assert.equal(globalAfterConnectFour.leaderboard.entries.find(({ id }) => id === bob.player.id).points, 5);
    assert.equal(globalAfterConnectFour.leaderboard.entries.find(({ id }) => id === alice.player.id).coins, 110);
    const coinBoardAfterConnectFour = await request(aliceSocket, "coins:leaderboard", { authToken: alice.token });
    assert.equal(coinBoardAfterConnectFour.leaderboard.currentPlayer.coins, 110);

    const guestA = await harness.connect();
    const guestB = await harness.connect();
    const guestRoom = await request(guestA, "room:create", { playerName: "Guest A", gameId: "tic-tac-toe" });
    await request(guestB, "room:join", { playerName: "Guest B", roomCode: guestRoom.room.code });
    await request(guestA, "room:start", { roomCode: guestRoom.room.code });
    for (const [socket, index] of [[guestA, 0], [guestB, 3], [guestA, 1], [guestB, 4], [guestA, 2]]) {
      finalMove = await request(socket, "game:move", { roomCode: guestRoom.room.code, index });
    }
    assert.equal(finalMove.room.game.status, "won");
    assert.equal((await request(aliceSocket, "coins:mine", { authToken: alice.token })).wallet.balance, 110);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 3);
  } finally {
    await harness.close();
  }
});

test("invalid account sessions cannot attach registered identity to a room", async () => {
  const harness = await startHarness();
  try {
    const socket = await harness.connect();
    const response = await request(socket, "room:create", {
      playerName: "Guest",
      gameId: "tic-tac-toe",
      authToken: "invalid-token-with-enough-length-to-be-checked",
    });
    assert.equal(response.ok, false);
    assert.equal(response.error.code, "SESSION_EXPIRED");
    assert.equal(harness.service.roomManager.rooms.size, 0);
  } finally {
    await harness.close();
  }
});
