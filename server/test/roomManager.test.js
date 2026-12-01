import assert from "node:assert/strict";
import test from "node:test";
import { RoomManager } from "../src/roomManager.js";

test("room codes remain unique when a generated code collides", () => {
  const generatedCodes = ["ABC234", "ABC234", "DEF567"];
  const manager = new RoomManager({
    codeGenerator: () => generatedCodes.shift(),
  });

  const firstRoom = manager.createRoom("socket-host-one", {
    playerName: "Host One",
    gameId: "tic-tac-toe",
  });
  const secondRoom = manager.createRoom("socket-host-two", {
    playerName: "Host Two",
    gameId: "tic-tac-toe",
  });

  assert.equal(firstRoom.room.code, "ABC234");
  assert.equal(secondRoom.room.code, "DEF567");
  assert.notEqual(firstRoom.room.code, secondRoom.room.code);
});
