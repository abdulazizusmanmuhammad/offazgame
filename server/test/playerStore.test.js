import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AccountError, PlayerStore } from "../src/playerStore.js";

function addMatch(store, { matchId, gameId = "tic-tac-toe", finishedAt, winner, loser, draw = false }) {
  const participants = draw
    ? [{ playerId: winner, outcome: "draw", coins: 999999 }, { playerId: loser, outcome: "draw", coins: 999999 }]
    : [{ playerId: winner, outcome: "win", coins: 999999 }, { playerId: loser, outcome: "loss", coins: 999999 }];
  return store.recordCompletedMatch({
    matchId,
    gameId,
    finishedAt,
    status: draw ? "draw" : "won",
    participants,
  });
}

function account(store, username) {
  return store.createAccount({ username, password: "correct horse battery" }).player;
}

test("completed matches award points once and keep global and game totals separate", () => {
  const store = new PlayerStore(":memory:");
  try {
    const alice = account(store, "Alice");
    const bob = account(store, "Bob");
    const cara = account(store, "Cara");
    const now = Date.UTC(2026, 6, 15, 12);

    assert.equal(addMatch(store, { matchId: "match-one", finishedAt: now, winner: alice.id, loser: bob.id }), true);
    assert.equal(addMatch(store, { matchId: "match-one", finishedAt: now, winner: bob.id, loser: alice.id }), false);
    assert.equal(addMatch(store, {
      matchId: "match-two", gameId: "connect-4", finishedAt: now + 1,
      winner: alice.id, loser: cara.id, draw: true,
    }), true);

    const global = store.getLeaderboard({ gameId: "global" });
    assert.equal(global.entries.find(({ id }) => id === alice.id).points, 25);
    assert.equal(global.entries.find(({ id }) => id === alice.id).wins, 1);
    assert.equal(global.entries.find(({ id }) => id === alice.id).draws, 1);
    assert.equal(global.entries.find(({ id }) => id === alice.id).matches, 2);
    assert.equal(global.entries.find(({ id }) => id === bob.id).points, 0);
    assert.equal(global.entries.find(({ id }) => id === bob.id).losses, 1);
    assert.equal(global.entries.find(({ id }) => id === cara.id).points, 5);
    assert.equal(global.entries.find(({ id }) => id === cara.id).draws, 1);
    assert.deepEqual(store.getWallet(alice.id), { playerId: alice.id, balance: 60 });
    assert.deepEqual(store.getWallet(bob.id), { playerId: bob.id, balance: 0 });
    assert.equal(store.getCoinHistory(bob.id).length, 0);
    assert.deepEqual(store.getWallet(cara.id), { playerId: cara.id, balance: 10 });
    assert.deepEqual(
      store.getCoinLeaderboard().entries.slice(0, 3).map(({ username, coins }) => [username, coins]),
      [["Alice", 60], ["Cara", 10], ["Bob", 0]],
    );
    assert.equal(store.getCoinHistory(alice.id).length, 2);
    assert.equal(store.getCoinHistory(alice.id)[0].coins, 10);
    assert.equal(store.getCoinHistory(alice.id)[0].reason, "match_draw");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM coin_transactions").get().count, 3);
    assert.throws(() => store.recordCompletedMatch({
      matchId: "abandoned", gameId: "tic-tac-toe", finishedAt: now + 2, status: "abandoned",
      participants: [{ playerId: alice.id, outcome: "win" }, { playerId: bob.id, outcome: "loss" }],
    }), { code: "INVALID_MATCH" });

    const ticTacToe = store.getLeaderboard({ gameId: "tic-tac-toe" });
    assert.equal(ticTacToe.entries.length, 2);
    assert.equal(ticTacToe.entries.find(({ id }) => id === alice.id).points, 20);
    assert.equal(ticTacToe.entries.find(({ id }) => id === cara.id), undefined);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 2);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM ranking_history").get().count, 8);
  } finally {
    store.close();
  }
});

test("four-player Ludo results award only the winner and duplicate records award nothing twice", () => {
  const store = new PlayerStore(":memory:");
  try {
    const red = account(store, "RedPlayer");
    const green = account(store, "GreenPlayer");
    const yellow = account(store, "YellowPlayer");
    const blue = account(store, "BluePlayer");
    const finishedAt = Date.UTC(2026, 10, 20, 12);
    const match = {
      matchId: "ludo-four-player-match",
      gameId: "ludo",
      finishedAt,
      status: "won",
      participants: [
        { playerId: red.id, outcome: "win" },
        { playerId: green.id, outcome: "loss" },
        { playerId: yellow.id, outcome: "loss" },
        { playerId: blue.id, outcome: "loss" },
      ],
    };

    assert.equal(store.recordCompletedMatch(match), true);
    assert.equal(store.recordCompletedMatch(match), false);
    assert.equal(store.getWallet(red.id).balance, 50);
    assert.equal(store.getWallet(green.id).balance, 0);
    const ludoBoard = store.getLeaderboard({ gameId: "ludo" });
    assert.equal(ludoBoard.entries.find(({ id }) => id === red.id).points, 20);
    for (const loser of [green, yellow, blue]) {
      const row = ludoBoard.entries.find(({ id }) => id === loser.id);
      assert.equal(row.points, 0);
      assert.equal(row.losses, 1);
    }
    assert.equal(store.getRecentMatches(red.id).length, 1);
    assert.equal(store.getCoinHistory(red.id).length, 1);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM matches WHERE id = ?").get(match.matchId).count, 1);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM ranking_history WHERE match_id = ?").get(match.matchId).count, 8);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM coin_transactions WHERE match_id = ?").get(match.matchId).count, 1);
  } finally {
    store.close();
  }
});

test("friends, search, and UTC weekly and monthly filters use real match dates", () => {
  let now = Date.UTC(2026, 2, 12, 12);
  const store = new PlayerStore(":memory:", { now: () => now });
  try {
    const alice = account(store, "Alice");
    const bob = account(store, "Bob");
    const cara = account(store, "Cara");
    const dave = account(store, "Dave");
    const old = Date.UTC(2026, 1, 28, 23, 59);
    const lastMonth = Date.UTC(2026, 2, 2, 12);
    const thisWeek = Date.UTC(2026, 2, 10, 12);

    addMatch(store, { matchId: "old", finishedAt: old, winner: cara.id, loser: dave.id });
    addMatch(store, { matchId: "march", finishedAt: lastMonth, winner: alice.id, loser: bob.id });
    addMatch(store, { matchId: "week", gameId: "connect-4", finishedAt: thisWeek, winner: bob.id, loser: alice.id });

    const request = store.requestFriend(alice.id, bob.id);
    const accepted = store.acceptFriend(bob.id, request.friendshipId);
    assert.equal(accepted.playerId, alice.id);
    assert.equal(store.getFriends(alice.id).friends[0].id, bob.id);
    assert.equal(store.getFriends(bob.id).incoming.length, 0);

    const friends = store.getLeaderboard({ gameId: "global", friendsOnly: true, viewerId: alice.id });
    assert.equal(friends.total, 2);
    assert.deepEqual(friends.entries.map(({ username }) => username).sort(), ["Alice", "Bob"]);
    assert.equal(store.getLeaderboard({ gameId: "global", search: "car" }).entries[0].username, "Cara");

    const weekly = store.getLeaderboard({ gameId: "global", period: "weekly" });
    assert.deepEqual(weekly.entries.map(({ username }) => username).sort(), ["Alice", "Bob"]);
    assert.equal(weekly.periodStart, Date.UTC(2026, 2, 9));
    const monthly = store.getLeaderboard({ gameId: "global", period: "monthly" });
    assert.equal(monthly.total, 2);
    assert.equal(monthly.periodStart, Date.UTC(2026, 2, 1));

    const profile = store.getProfile(alice.id, bob.id);
    assert.equal(profile.coins, 50);
    assert.equal(profile.player.coins, 50);
    assert.equal(profile.totals.matches, 2);
    assert.equal(profile.totals.winPercentage, 50);
    assert.equal(profile.favouriteGameId, "connect-4");
    assert.equal(profile.friendship.status, "accepted");
    assert.equal(profile.recentMatches.length, 2);
    assert.equal(store.getRecentMatches(alice.id)[0].gameId, "connect-4");
    now = Date.UTC(2026, 3, 1, 0);
    assert.equal(store.getLeaderboard({ gameId: "global", period: "weekly" }).total, 0);
  } finally {
    store.close();
  }
});

test("accounts are case-insensitive, password protected, and ranking data persists after reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "offazgame-rankings-"));
  const path = join(directory, "rankings.sqlite");
  let store = new PlayerStore(path);
  try {
    const alice = store.createAccount({ username: "Persisted", password: "a strong password" });
    assert.equal(store.getAccountForToken(alice.token).id, alice.player.id);
    assert.throws(() => store.createAccount({ username: "persisted", password: "another password" }), {
      code: "USERNAME_TAKEN",
    });
    assert.throws(() => store.login({ username: "Persisted", password: "wrong password" }), {
      code: "INVALID_CREDENTIALS",
    });
    assert.throws(() => store.createAccount({ username: "x", password: "short" }), AccountError);
    const bob = account(store, "OtherPlayer");
    addMatch(store, { matchId: "saved", finishedAt: Date.now(), winner: alice.player.id, loser: bob.id });
    store.logout(alice.token);
    assert.equal(store.getAccountForToken(alice.token), null);
    store.close();

    store = new PlayerStore(path);
    const persisted = store.getLeaderboard({ gameId: "global" });
    assert.equal(persisted.entries.length, 2);
    assert.equal(persisted.entries.find(({ username }) => username === "Persisted").points, 20);
    assert.equal(store.getRecentMatches(alice.player.id).length, 1);
    assert.equal(store.getWallet(alice.player.id).balance, 50);
    assert.equal(store.getCoinHistory(alice.player.id)[0].coins, 50);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});


test("persists RPS best-of format and round choices in match history", () => {
  const store = new PlayerStore(":memory:");
  try {
    const alice = account(store, "RpsHistoryAlice");
    const bob = account(store, "RpsHistoryBob");
    const details = { bestOf: 3, rounds: [{ round: 1, outcome: "win", choices: { [alice.id]: "rock", [bob.id]: "scissors" } }] };
    store.recordCompletedMatch({ matchId: "rps-history", gameId: "rock-paper-scissors", finishedAt: Date.now(), status: "won", details, participants: [{ playerId: alice.id, outcome: "win" }, { playerId: bob.id, outcome: "loss" }] });
    assert.deepEqual(store.getRecentMatches(alice.id)[0].details, details);
  } finally { store.close(); }
});
