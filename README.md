# offAZgame

offAZgame includes a React/Vite dashboard and an Express + Socket.IO room/lobby server. Tic Tac Toe and Connect 4 are playable with server-authoritative moves, win and draw detection, rematches, and reconnect support. Registered players can search profiles, send and manage friend requests, see friend presence, invite accepted friends to waiting rooms, save completed results, view leaderboards, and review match history. The other eight games remain in the catalog and lobby phase and do not yet produce ranked matches.

## Requirements

- Node.js 20.19 or newer, or 22.12 or newer
- npm

## Install

In one terminal:

```powershell
cd server
Copy-Item .env.example .env
npm install
```

In a second terminal:

```powershell
cd client
Copy-Item .env.example .env
npm install
```

The client uses the Vite development proxy to forward Socket.IO traffic to `http://localhost:3001` by default.

## Start for development

Start the multiplayer backend:

```powershell
cd server
npm run dev
```

Start the dashboard in another terminal:

```powershell
cd client
npm run dev
```

Open the Vite URL printed in the client terminal (normally `http://localhost:5173`). The backend health endpoint is `http://localhost:3001/health`.

## Environment

Server settings are in `server/.env`:

- `PORT`: HTTP and Socket.IO port (default `3001`)
- `HOST`: bind address (default `0.0.0.0`)
- `CLIENT_ORIGINS`: comma-separated allowed browser origins
- `ROOM_CODE_LENGTH`: room code length from 4 to 10 (default `6`)
- `PLAYER_RECONNECT_GRACE_MS`: time a disconnected player can reclaim their seat (default `60000`)
- `DATABASE_PATH`: SQLite database path (default `./data/offazgame.sqlite`; relative paths resolve from the server process working directory)

Registered accounts use salted scrypt password hashes and randomly generated bearer sessions. Account sessions are stored in browser session storage and expire after 30 days. A result counts only when both room seats belong to different registered accounts and a supported server-side game engine reaches a win or draw. Guests can still play, but guest matches are not ranked. Rankings award 20 points for a win, 5 for a draw, and 0 for a loss. Coin wallets award 50 coins for a win, 10 for a draw, and 0 for a loss. Rewards are derived from server-validated outcomes and recorded once per match in SQLite alongside each wallet balance and transaction history. Weekly periods begin Monday at 00:00 UTC; monthly periods begin on day one at 00:00 UTC. Match records, all-time totals, ranking history, and coin data are stored persistently. Back up the configured database file when deploying.

Client settings are in `client/.env`:

- `VITE_SOCKET_URL`: set to the Socket.IO server URL when the frontend and backend are hosted separately; leave empty to use the browser's current origin
- `VITE_SOCKET_PROXY_TARGET`: Vite development proxy destination (default `http://localhost:3001`)

For LAN testing, start Vite with `npm run dev -- --host 0.0.0.0`, set `VITE_SOCKET_URL` to the host machine's LAN address if the proxy is not used, and add the dashboard's exact origin to `CLIENT_ORIGINS`.

## Tests

```powershell
cd server
npm test
```

The server tests cover Connect 4 and Tic Tac Toe rules, room creation and validation, join/capacity rules, host-only game start, room closure, disconnection/reconnection, host migration, account sessions, match persistence, duplicate result protection, point and coin awards, wallet persistence, coin history and rankings, game-specific rankings, friend search and request actions, offline requests, presence, room invitations, legacy friendship migration, UTC periods, and the health endpoint.

## Current multiplayer scope

Room state, Tic Tac Toe moves, and Connect 4 moves are authoritative on the Socket.IO server. Room codes, player presence, host ownership, capacity, lobby status, game state, and reconnect sessions are shared across connected clients. Rematches for both playable games start only after both players request one. Rooms and five-minute game invitations remain in memory and are cleared when the backend process restarts; accounts, match records, rankings, coin wallets, coin transactions, last-seen timestamps, and friendship/request status persist in SQLite. Accepted friend presence is shared only with the player's friends and request contacts. The current server uses one backend instance and does not configure a multi-instance Socket.IO adapter. The other eight catalog entries do not have playable game engines yet, so their lobbies cannot start playable matches or send game-specific invitations until those engines are added.
