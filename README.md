# offAZgame

offAZgame includes a React/Vite dashboard and an Express + Socket.IO room/lobby server. Tic Tac Toe, Connect 4, Ludo, Snakes and Ladders, 8 Ball Pool, Chess, Rock Paper Scissors, Checkers, Battleship, and Car Racing are playable. Chess uses chess.js for server-authoritative legal moves, special moves, checkmate/draw detection, selectable clocks, rematches, friend rooms, and quick matchmaking. Rock Paper Scissors supports server-controlled best-of-1/3/5/7/9 room matches, friend invitations, random matchmaking, ready/countdown phases, hidden simultaneous choices, round history, rematches, and persisted choices/results with existing platform points and coin rewards. Checkers implements server-validated English draughts, forced captures and multi-jumps, kings, promotion, repetition/no-progress draws, clocks, resignation, draw offers, rematches, friend rooms, and matchmaking. Battleship supports private server-validated fleet placement, random fleets, undo/reset, ready states, per-player secret-safe room views, alternating attacks, hit/miss/sinking, match records and rewards, rematches, friend rooms, and quick matchmaking. Battleship fleet skins use the existing Coin Shop and player inventory. Car Racing adds server-simulated two-to-four-player races with room-code and quick matchmaking, configurable circuits/laps, authoritative controls and checkpoint progress, reconnect handling, result recording, and racing-car cosmetics from the Coin Shop. Registered players can search profiles, manage friends and invitations, save completed results, view leaderboards, and review match history. Chess currently uses the platform's standard match points and coin rewards; Elo ratings and chess cosmetics are not implemented.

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

Registered accounts use salted scrypt password hashes and randomly generated bearer sessions. Account sessions are stored in browser session storage and expire after 30 days. A result counts only when all participants belong to different registered accounts and a supported server-side game engine reaches a win or draw. Guests can still play, but guest matches are not ranked. Rankings award 20 points for a win, 5 for a draw, and 0 for a loss. Coin wallets award 50 coins for a win, 10 for a draw, and 0 for a loss. Rewards are derived from server-validated outcomes and recorded once per match in SQLite alongside each wallet balance and transaction history. Weekly periods begin Monday at 00:00 UTC; monthly periods begin on day one at 00:00 UTC. Match records, all-time totals, ranking history, and coin data are stored persistently. Back up the configured database file when deploying.

Client settings are in `client/.env`:

- `VITE_SOCKET_URL`: set to the Socket.IO server URL when the frontend and backend are hosted separately; leave empty to use the browser's current origin
- `VITE_SOCKET_PROXY_TARGET`: Vite development proxy destination (default `http://localhost:3001`)

For LAN testing, start Vite with `npm run dev -- --host 0.0.0.0`, set `VITE_SOCKET_URL` to the host machine's LAN address if the proxy is not used, and add the dashboard's exact origin to `CLIENT_ORIGINS`.

## Tests

```powershell
cd server
npm test
```

The server tests cover racing option validation, bounded driving physics, track boundaries, ordered checkpoints, lap completion, four-player room setup, readiness, server-side control validation, quick matchmaking, secure rewards, and synchronized race state; Battleship placement, fleet secrecy, attack rules, turn switching, sunk ships, win conditions, rematches, rewards, and matchmaking; Checkers board setup, legal moves, captures, multi-jumps, king movement and promotion, draw/win conditions, multiplayer synchronization, reconnects, and matchmaking; Chess moves, promotion, en passant, castling, repetition claims, checkmate, clocks, room synchronization, and matchmaking, Rock Paper Scissors choice combinations, selection secrecy, round progression, room synchronization, matchmaking, rewards, and saved history, as well as other playable game rules, room lifecycle, disconnection/reconnection, account sessions, match persistence, duplicate result protection, point and coin awards, leaderboards, friends, invitations, and the health endpoint.

## Current multiplayer scope

Room state and game moves are authoritative on the Socket.IO server. Chess games support room-code and friend-invite play, quick matchmaking, all chess.js legal moves including castling/en passant/promotion, server-timed clocks, draw offers/claims, resignation, timeout, result rewards, and mutual rematches with sides swapped. Chess uses the platform's generic performance leaderboard, not Elo. Chess AI/local/practice/spectator modes, rating profiles, chess-specific Elo rankings, cosmetic unlocks, and configurable board/audio themes remain unimplemented. Checkers local two-player mode, ranked match types/Elo ratings, checker-specific Coin Shop cosmetics, and background music are not implemented. Battleship local two-player mode, ranked/casual match variants, Battleship Elo ratings, ship-placement and turn clocks beyond the placement deadline and elapsed-match display, and detailed cumulative Battleship leaderboard totals are not implemented. Car Racing does not yet include ranked/casual queues, Elo, local practice, lap-time leaderboards, placement-based rewards, or a garage screen for equipped car cosmetics. Rock Paper Scissors practice-vs-computer, tournament brackets, and sound effects/settings are also not implemented; no controls are shown for these modes. Rooms, queues, and five-minute invitations are in memory and are cleared when the backend restarts; accounts and match records persist in SQLite. The server is single-instance and has no multi-instance Socket.IO adapter.
