import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import test from "node:test";
import { PlayerStore } from "../src/playerStore.js";
import { createMultiplayerServer } from "../src/server.js";
import { io as createClient } from "socket.io-client";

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

async function register(socket, username) {
  const response = await request(socket, "auth:register", { username, password: "a very secure password" });
  assert.equal(response.ok, true);
  return response;
}

test("friend actions, search, offline requests, presence, and room invitations use authenticated accounts", async () => {
  const harness = await startHarness();
  try {
    const aliceSocket = await harness.connect();
    const bobSocket = await harness.connect();
    const alice = await register(aliceSocket, "FriendAlice");
    const bob = await register(bobSocket, "FriendBob");
    const offline = harness.playerStore.createAccount({ username: "OfflinePlayer", password: "a very secure password" });

    const bobSearch = await request(bobSocket, "friends:search", { query: "friend", authToken: bob.token });
    assert.deepEqual(bobSearch.players.map(({ username, friendship }) => [username, friendship]), [
      ["FriendAlice", "none"],
    ]);
    assert.equal(bobSearch.players[0].presenceVisible, false);
    assert.equal(bobSearch.players[0].online, null);
    assert.equal((await request(bobSocket, "friends:search", { query: "Fr", authToken: bob.token })).players.length, 1);
    assert.equal((await request(bobSocket, "friends:search", { query: "FriendBob", authToken: bob.token })).players.length, 0);

    const offlineRequest = await request(aliceSocket, "friends:request", {
      playerId: offline.player.id,
      authToken: alice.token,
    });
    assert.equal(offlineRequest.status, "pending");
    assert.equal(harness.playerStore.getFriends(offline.player.id).incoming[0].playerId, alice.player.id);
    const cancelled = await request(aliceSocket, "friends:cancel", {
      requestId: offlineRequest.friendshipId,
      authToken: alice.token,
    });
    assert.equal(cancelled.status, "cancelled");

    const pendingOfflineRequest = await request(aliceSocket, "friends:request", {
      playerId: offline.player.id,
      authToken: alice.token,
    });
    const offlineSocket = await harness.connect();
    const offlineLogin = await request(offlineSocket, "auth:login", {
      username: "OfflinePlayer",
      password: "a very secure password",
    });
    assert.equal(offlineLogin.ok, true);
    const offlineFriends = await request(offlineSocket, "friends:get", { authToken: offlineLogin.token });
    assert.equal(offlineFriends.incoming[0].requestId, pendingOfflineRequest.friendshipId);
    const declined = await request(offlineSocket, "friends:decline", {
      requestId: pendingOfflineRequest.friendshipId,
      authToken: offlineLogin.token,
    });
    assert.equal(declined.status, "declined");
    assert.equal(harness.playerStore.db.prepare("SELECT status FROM friendships WHERE id = ?")
      .get(pendingOfflineRequest.friendshipId).status, "declined");

    const selfRequest = await request(aliceSocket, "friends:request", {
      playerId: alice.player.id,
      authToken: alice.token,
    });
    assert.equal(selfRequest.ok, false);
    assert.equal(selfRequest.error.code, "INVALID_FRIEND");

    const firstNotification = once(bobSocket, "friend:request:new");
    const requestToBob = await request(aliceSocket, "friends:request", {
      playerId: bob.player.id,
      authToken: alice.token,
    });
    assert.equal(requestToBob.status, "pending");
    const [notification] = await firstNotification;
    assert.equal(notification.player.id, alice.player.id);
    assert.equal(notification.player.username, "FriendAlice");
    assert.equal(Object.hasOwn(notification, "token"), false);
    let duplicateNotifications = 0;
    const countDuplicateNotification = () => { duplicateNotifications += 1; };
    bobSocket.on("friend:request:new", countDuplicateNotification);
    const duplicate = await request(aliceSocket, "friends:request", {
      playerId: bob.player.id,
      authToken: alice.token,
    });
    assert.equal(duplicate.created, false);
    await new Promise((resolve) => setTimeout(resolve, 25));
    bobSocket.off("friend:request:new", countDuplicateNotification);
    assert.equal(duplicateNotifications, 0);

    const deniedAccept = await request(aliceSocket, "friends:accept", {
      requestId: requestToBob.friendshipId,
      authToken: alice.token,
    });
    assert.equal(deniedAccept.ok, false);
    assert.equal(deniedAccept.error.code, "REQUEST_NOT_FOUND");
    const acceptedNotice = once(aliceSocket, "friend:request:accepted");
    const accepted = await request(bobSocket, "friends:accept", {
      requestId: requestToBob.friendshipId,
      authToken: bob.token,
    });
    assert.equal(accepted.status, "accepted");
    assert.equal((await acceptedNotice)[0].playerId, bob.player.id);
    const relationship = harness.playerStore.db.prepare("SELECT sender_id, receiver_id, status, accepted_at FROM friendships WHERE id = ?")
      .get(requestToBob.friendshipId);
    assert.deepEqual([relationship.sender_id, relationship.receiver_id, relationship.status], [alice.player.id, bob.player.id, "accepted"]);
    assert.ok(Number.isInteger(relationship.accepted_at));
    const bobProfile = await request(aliceSocket, "player:profile", { playerId: bob.player.id, authToken: alice.token });
    assert.equal(bobProfile.profile.presence.online, true);

    const invitationEvent = once(bobSocket, "game:invitation");
    const room = await request(aliceSocket, "room:create", { gameId: "tic-tac-toe", authToken: alice.token });
    assert.equal(room.ok, true);
    const strangerInvite = await request(aliceSocket, "friends:invite", {
      playerId: offline.player.id,
      roomCode: room.room.code,
      authToken: alice.token,
    });
    assert.equal(strangerInvite.ok, false);
    assert.equal(strangerInvite.error.code, "FRIEND_REQUIRED");
    const wrongRoomInvite = await request(aliceSocket, "friends:invite", {
      playerId: bob.player.id,
      roomCode: "ZZZZZZ",
      authToken: alice.token,
    });
    assert.equal(wrongRoomInvite.ok, false);
    assert.equal(wrongRoomInvite.error.code, "NOT_IN_ROOM");
    const sentInvitation = await request(aliceSocket, "friends:invite", {
      playerId: bob.player.id,
      roomCode: room.room.code,
      authToken: alice.token,
    });
    assert.equal(sentInvitation.ok, true);
    const [deliveredInvitation] = await invitationEvent;
    assert.equal(deliveredInvitation.gameName, "Tic Tac Toe");
    assert.equal(deliveredInvitation.roomCode, room.room.code);
    assert.equal(Object.hasOwn(deliveredInvitation, "authToken"), false);
    const stolenInvitation = await request(offlineSocket, "friends:invitation:accept", {
      invitationId: deliveredInvitation.invitationId,
      authToken: offlineLogin.token,
    });
    assert.equal(stolenInvitation.ok, false);
    assert.equal(stolenInvitation.error.code, "INVITATION_NOT_FOUND");

    const declinedStatus = once(aliceSocket, "game:invitation:status");
    const invitationDeclined = await request(bobSocket, "friends:invitation:decline", {
      invitationId: deliveredInvitation.invitationId,
      authToken: bob.token,
    });
    assert.equal(invitationDeclined.declined, true);
    assert.equal((await declinedStatus)[0].status, "declined");

    const nextInvitationEvent = once(bobSocket, "game:invitation");
    await request(aliceSocket, "friends:invite", {
      playerId: bob.player.id,
      roomCode: room.room.code,
      authToken: alice.token,
    });
    const [nextInvitation] = await nextInvitationEvent;
    const joinedStatus = once(aliceSocket, "game:invitation:status");
    const joined = await request(bobSocket, "friends:invitation:accept", {
      invitationId: nextInvitation.invitationId,
      authToken: bob.token,
    });
    assert.equal(joined.ok, true);
    assert.equal(joined.room.code, room.room.code);
    assert.equal(harness.service.roomManager.getRoomForSocket(bobSocket.id).accountId, bob.player.id);
    assert.equal((await joinedStatus)[0].status, "accepted");

    const bobSecondSocket = await harness.connect();
    const bobSecondSession = await request(bobSecondSocket, "auth:login", {
      username: "FriendBob",
      password: "a very secure password",
    });
    assert.equal(bobSecondSession.ok, true);
    let offlineEvents = 0;
    const countOfflinePresence = (presence) => {
      if (!presence.online) offlineEvents += 1;
    };
    aliceSocket.on("presence:updated", countOfflinePresence);
    bobSocket.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(offlineEvents, 0);
    aliceSocket.off("presence:updated", countOfflinePresence);
    const offlineNotice = once(aliceSocket, "presence:updated");
    bobSecondSocket.disconnect();
    const [offlinePresence] = await offlineNotice;
    assert.equal(offlinePresence.playerId, bob.player.id);
    assert.equal(offlinePresence.online, false);
    assert.ok(Number.isInteger(offlinePresence.lastSeenAt));

    const bobAgainSocket = await harness.connect();
    const onlineNotice = once(aliceSocket, "presence:updated");
    const bobAgain = await request(bobAgainSocket, "auth:login", { username: "FriendBob", password: "a very secure password" });
    assert.equal(bobAgain.ok, true);
    assert.equal((await onlineNotice)[0].online, true);

    const removed = await request(aliceSocket, "friends:remove", {
      friendshipId: requestToBob.friendshipId,
      authToken: alice.token,
    });
    assert.equal(removed.removed, true);
    assert.equal((await request(aliceSocket, "friends:get", { authToken: alice.token })).friends.length, 0);
    assert.equal(harness.playerStore.db.prepare("SELECT status FROM friendships WHERE id = ?")
      .get(requestToBob.friendshipId).status, "removed");
  } finally {
    await harness.close();
  }
});

test("legacy friendship rows migrate with sender, receiver, acceptance, and last-seen fields", () => {
  const directory = mkdtempSync(join(tmpdir(), "offazgame-friends-migration-"));
  const path = join(directory, "legacy.sqlite");
  const legacyDb = new Database(path);
  legacyDb.exec(`
    CREATE TABLE players (
      id TEXT PRIMARY KEY, username TEXT NOT NULL, username_key TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, avatar_url TEXT, created_at INTEGER NOT NULL
    );
    INSERT INTO players VALUES ('a-player', 'LegacyAlice', 'legacyalice', 'salt-a', 'hash-a', NULL, 100);
    INSERT INTO players VALUES ('b-player', 'LegacyBob', 'legacybob', 'salt-b', 'hash-b', NULL, 110);
    CREATE TABLE friendships (
      id TEXT PRIMARY KEY,
      player_low_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      player_high_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      requested_by TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('pending', 'accepted')),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      UNIQUE(player_low_id, player_high_id), CHECK(player_low_id < player_high_id)
    );
    INSERT INTO friendships VALUES ('legacy-friendship', 'a-player', 'b-player', 'a-player', 'accepted', 120, 130);
  `);
  legacyDb.close();

  let store;
  try {
    store = new PlayerStore(path);
    const friends = store.getFriends("a-player");
    assert.equal(friends.friends[0].id, "b-player");
    assert.equal(friends.friends[0].acceptedAt, 130);
    const migrated = store.db.prepare("SELECT sender_id, receiver_id, status, accepted_at FROM friendships WHERE id = ?")
      .get("legacy-friendship");
    assert.deepEqual(migrated, {
      sender_id: "a-player",
      receiver_id: "b-player",
      status: "accepted",
      accepted_at: 130,
    });
    assert.equal(store.getLastSeen("a-player"), null);
  } finally {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("accepted friend relationships survive a database reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "offazgame-friends-persist-"));
  const path = join(directory, "friends.sqlite");
  let store = new PlayerStore(path);
  try {
    const alice = store.createAccount({ username: "PersistentAlice", password: "a very secure password" });
    const bob = store.createAccount({ username: "PersistentBob", password: "a very secure password" });
    const requestResult = store.requestFriend(alice.player.id, bob.player.id);
    store.acceptFriend(bob.player.id, requestResult.friendshipId);
    store.close();

    store = new PlayerStore(path);
    const friends = store.getFriends(alice.player.id);
    assert.equal(friends.friends[0].id, bob.player.id);
    assert.ok(Number.isInteger(friends.friends[0].acceptedAt));
    assert.equal(friends.incoming.length, 0);
    assert.equal(friends.outgoing.length, 0);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
