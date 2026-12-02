import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { PlayerStore } from "../src/playerStore.js";
import { RoomManager } from "../src/roomManager.js";
import { createMultiplayerServer } from "../src/server.js";
import { SHOP_CATEGORIES, SHOP_ITEMS } from "../src/shopCatalog.js";

function recordWin(store, matchId, winnerId, loserId, finishedAt) {
  return store.recordCompletedMatch({
    matchId,
    gameId: "tic-tac-toe",
    finishedAt,
    status: "won",
    participants: [
      { playerId: winnerId, outcome: "win" },
      { playerId: loserId, outcome: "loss" },
    ],
  });
}

test("shop purchases use trusted prices, persist ownership and equip only owned items", () => {
  let now = Date.UTC(2026, 10, 28, 12);
  const store = new PlayerStore(":memory:", { now: () => now });
  try {
    const alice = store.createAccount({ username: "ShopAlice", password: "correct horse battery" }).player;
    const bob = store.createAccount({ username: "ShopBob", password: "correct horse battery" }).player;
    recordWin(store, "shop-match-one", alice.id, bob.id, now - 1_000);
    recordWin(store, "shop-match-two", alice.id, bob.id, now - 500);
    assert.equal(store.getWallet(alice.id).balance, 100);
    assert.equal(SHOP_CATEGORIES.length, 11);
    assert.ok(SHOP_ITEMS.some(({ id, category }) => id === "car-city-sprint" && category === "racing-car"));
    assert.ok(SHOP_ITEMS.some(({ id }) => id === "animated-fox-spark"));
    assert.ok(SHOP_ITEMS.some(({ id, category }) => id === "fleet-golden-armada" && category === "battleship-fleet"));

    const item = store.getShopSnapshot(alice.id).catalog.find(({ id }) => id === "avatar-arcade-ace");
    assert.equal(item.owned, false);
    assert.equal(item.price, 90);
    const purchase = store.purchaseShopItem(alice.id, item.id);
    assert.equal(purchase.wallet.balance, 10);
    assert.throws(() => store.purchaseShopItem(alice.id, item.id), { code: "ITEM_OWNED" });
    assert.throws(() => store.purchaseShopItem(alice.id, "board-solar"), { code: "INSUFFICIENT_COINS" });
    assert.throws(() => store.equipShopItem(alice.id, "board-solar"), { code: "ITEM_NOT_OWNED" });
    assert.equal(store.getWallet(alice.id).balance, 10);

    const equipped = store.equipShopItem(alice.id, item.id);
    assert.equal(equipped.customization["player-avatar"].id, item.id);
    const shop = store.getShopSnapshot(alice.id);
    assert.equal(shop.inventory.length, 1);
    assert.equal(shop.catalog.find(({ id }) => id === item.id).equipped, true);
    assert.equal(shop.catalog.find(({ id }) => id === "frame-neon").owned, false);
    assert.equal(store.getProfile(alice.id).player.customization["player-avatar"].id, item.id);
    assert.equal(store.getLeaderboard({ gameId: "global" }).entries.find(({ id }) => id === alice.id).customization["player-avatar"].id, item.id);
    assert.equal(store.getCoinHistory(alice.id)[0].reason, "shop_purchase");
    assert.equal(store.getCoinHistory(alice.id)[0].coins, -90);
    assert.equal(store.getCoinHistory(alice.id)[0].itemName, "Arcade Ace");
    assert.equal(store.getWallet(alice.id).balance >= 0, true);
  } finally {
    store.close();
  }
});

test("daily challenges and match milestones are computed from completed results and pay once", () => {
  let now = Date.UTC(2026, 10, 28, 12);
  const store = new PlayerStore(":memory:", { now: () => now });
  try {
    const alice = store.createAccount({ username: "ChallengeAlice", password: "correct horse battery" }).player;
    const bob = store.createAccount({ username: "ChallengeBob", password: "correct horse battery" }).player;
    assert.throws(() => store.claimDailyChallenge(alice.id, "play-one"), { code: "CHALLENGE_INCOMPLETE" });
    assert.throws(() => store.claimMilestone(alice.id, "first-win"), { code: "MILESTONE_INCOMPLETE" });
    recordWin(store, "challenge-match-one", alice.id, bob.id, now - 2_000);
    recordWin(store, "challenge-match-two", bob.id, alice.id, now - 1_000);

    const challenges = store.getDailyChallenges(alice.id);
    assert.deepEqual(challenges.map(({ id, progress, available }) => [id, progress, available]), [
      ["play-one", 2, true], ["win-one", 1, true], ["play-three", 2, false],
    ]);
    const first = store.claimDailyChallenge(alice.id, "play-one");
    assert.equal(first.wallet.balance, 65);
    assert.throws(() => store.claimDailyChallenge(alice.id, "play-one"), { code: "REWARD_CLAIMED" });
    assert.equal(store.claimDailyChallenge(alice.id, "win-one").wallet.balance, 90);
    assert.equal(store.claimMilestone(alice.id, "first-win").wallet.balance, 115);
    assert.throws(() => store.claimMilestone(alice.id, "first-win"), { code: "REWARD_CLAIMED" });
    assert.equal(store.getWallet(alice.id).balance, 115);
    assert.equal(store.getCoinHistory(alice.id).filter(({ reason }) => reason === "daily_challenge").length, 2);
    assert.equal(store.getCoinHistory(alice.id).filter(({ reason }) => reason === "milestone_reward").length, 1);

    now = Date.UTC(2026, 10, 29, 0, 1);
    assert.deepEqual(store.getDailyChallenges(alice.id).map(({ progress, claimed }) => [progress, claimed]), [
      [0, false], [0, false], [0, false],
    ]);
  } finally {
    store.close();
  }
});

test("shop Socket.IO endpoints require the account, ignore client prices, and update live rooms", async () => {
  const directory = mkdtempSync(join(tmpdir(), "offazgame-shop-"));
  const path = join(directory, "shop.sqlite");
  const playerStore = new PlayerStore(path);
  const roomManager = new RoomManager({ onMatchCompleted: (match) => playerStore.recordCompletedMatch(match) });
  const service = createMultiplayerServer({
    playerStore,
    roomManager,
    config: {
      host: "127.0.0.1", port: 0, clientOrigins: ["http://localhost:5173"],
      roomCodeLength: 6, playerReconnectGraceMs: 2_000, databasePath: path,
    },
  });
  const clients = [];
  try {
    await new Promise((resolve, reject) => {
      service.httpServer.once("error", reject);
      service.httpServer.listen(0, "127.0.0.1", resolve);
    });
    const url = `http://127.0.0.1:${service.httpServer.address().port}`;
    const connect = async () => {
      const socket = createClient(url, { forceNew: true, reconnection: false, transports: ["websocket"] });
      clients.push(socket);
      await new Promise((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", reject);
      });
      return socket;
    };
    const request = (socket, event, payload = {}) => new Promise((resolve, reject) => {
      socket.timeout(3_000).emit(event, payload, (timeoutError, response) => {
        if (timeoutError) reject(timeoutError);
        else resolve(response);
      });
    });
    const first = await connect();
    const second = await connect();
    const alice = await request(first, "auth:register", { username: "ShopSocketAlice", password: "correct horse battery" });
    const bob = await request(second, "auth:register", { username: "ShopSocketBob", password: "correct horse battery" });
    assert.equal((await request(first, "shop:get")).error.code, "AUTH_REQUIRED");
    recordWin(playerStore, "shop-socket-match", alice.player.id, bob.player.id, Date.now());

    const purchased = await request(first, "shop:purchase", {
      authToken: alice.token, playerId: bob.player.id, itemId: "emoji-gg", price: 0, coins: 0,
    });
    assert.equal(purchased.ok, true);
    assert.equal(purchased.wallet.balance, 15);
    assert.equal(playerStore.getWallet(bob.player.id).balance, 0);
    assert.equal(playerStore.getCoinHistory(alice.player.id)[0].coins, -35);
    const duplicate = await request(first, "shop:purchase", { authToken: alice.token, itemId: "emoji-gg" });
    assert.equal(duplicate.error.code, "ITEM_OWNED");
    assert.equal((await request(second, "shop:equip", { authToken: bob.token, itemId: "emoji-gg" })).error.code, "ITEM_NOT_OWNED");
    assert.equal((await request(first, "shop:equip", { authToken: alice.token, itemId: "emoji-gg" })).ok, true);

    const room = await request(first, "room:create", { authToken: alice.token, gameId: "tic-tac-toe" });
    assert.equal(room.room.players[0].customization["chat-emoji"].id, "emoji-gg");
    const joined = await request(second, "room:join", { authToken: bob.token, roomCode: room.room.code });
    assert.deepEqual(joined.room.players[1].customization, {});
    const updated = await request(first, "shop:get", { authToken: alice.token });
    assert.equal(updated.shop.wallet.balance, 15);
    assert.equal(updated.shop.inventory[0].id, "emoji-gg");

    const reopenedStore = new PlayerStore(path);
    try {
      assert.equal(reopenedStore.getWallet(alice.player.id).balance, 15);
      assert.equal(reopenedStore.getPlayerCustomization(alice.player.id)["chat-emoji"].id, "emoji-gg");
      assert.equal(reopenedStore.getShopSnapshot(alice.player.id).inventory.length, 1);
    } finally {
      reopenedStore.close();
    }
  } finally {
    for (const socket of clients) socket.disconnect();
    await new Promise((resolve) => service.io.close(resolve));
    playerStore.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
