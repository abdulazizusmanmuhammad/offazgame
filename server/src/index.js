import "dotenv/config";
import { createMultiplayerServer } from "./server.js";
import { readConfig } from "./config.js";

const config = readConfig();
const { httpServer, io, playerStore } = createMultiplayerServer({ config });

httpServer.listen(config.port, config.host, () => {
  console.log(`offAZgame multiplayer server listening on ${config.host}:${config.port}`);
});

function shutdown() {
  io.close(() => {
    playerStore.close();
    process.exit(0);
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
