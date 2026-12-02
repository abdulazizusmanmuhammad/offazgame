import { useEffect, useRef, useState } from "react";
import {
  Check, Coins, Copy, Crown, DoorOpen, Gamepad2, History, LogOut, Play, Plus,
  Settings, Store, Trophy, UserRound, Users, Wifi, Zap
} from "lucide-react";
import { multiplayerSocket, requestRoomEvent } from "./multiplayer/socket.js";
import TicTacToe from "./TicTacToe.jsx";
import ConnectFour from "./ConnectFour.jsx";
import Ludo from "./Ludo.jsx";
import SnakesAndLadders from "./SnakesAndLadders.jsx";
import EightBallPool from "./EightBallPool.jsx";
import ChessGame from "./ChessGame.jsx";
import CheckersGame from "./CheckersGame.jsx";
import BattleshipGame from "./BattleshipGame.jsx";
import CarRacing from "./CarRacing.jsx";
import RockPaperScissors from "./RockPaperScissors.jsx";
import LoadingIndicator from "./LoadingIndicator.jsx";
import AccountPanel, { PlayerAvatar } from "./AccountPanel.jsx";
import Leaderboard from "./Leaderboard.jsx";
import PlayerProfile from "./PlayerProfile.jsx";
import SocialHub from "./SocialHub.jsx";
import CoinShop from "./CoinShop.jsx";
import "./App.css";

const SESSION_STORAGE_KEY = "offazgame.room-session";
const PLAYER_NAME_KEY = "offazgame.player-name";
const ACCOUNT_TOKEN_KEY = "offazgame.account-token";

const games = [
  { id: "tic-tac-toe", name: "Tic Tac Toe", players: "2 Players", icon: "❌", color: "#7557ff" },
  { id: "ludo", name: "Ludo", players: "2–4 Players", icon: "🎲", color: "#ff7043" },
  { id: "snake-and-ladders", name: "Snakes and Ladders", players: "2–4 Players", icon: "🐍", color: "#24b47e" },
  { id: "connect-4", name: "Connect 4", players: "2 Players", icon: "🔴", color: "#e9a23b" },
  { id: "8-ball-pool", name: "8 Ball Pool", players: "2 Players", icon: "🎱", color: "#358caa" },
  { id: "rock-paper-scissors", name: "Rock Paper Scissors", players: "2 Players", icon: "✊", color: "#ec65a5" },
  { id: "chess", name: "Chess", players: "2 Players", icon: "♟️", color: "#5688e8" },
  { id: "checkers", name: "Checkers", players: "2 Players", icon: "🔴", color: "#d65c5c" },
  { id: "battleship", name: "Battleship", players: "2 Players", icon: "🚢", color: "#358caa" },
  { id: "car-racing", name: "Car Racing", players: "2–4 Players", icon: "🏎️", color: "#df873b" },
];

const playableGameIds = new Set([
  "tic-tac-toe",
  "ludo",
  "snake-and-ladders",
  "connect-4",
  "8-ball-pool",
  "rock-paper-scissors",
  "chess",
  "checkers",
  "battleship",
  "car-racing",
]);

const playableGames = games.filter((game) => playableGameIds.has(game.id));

const navigation = [
  { id: "games", label: "Games", icon: Gamepad2 },
  { id: "multiplayer", label: "Multiplayer", icon: Users },
  { id: "leaderboard", label: "Leaderboard", icon: Trophy },
  { id: "shop", label: "Coin Shop", icon: Store },
  { id: "friends", label: "Friends", icon: Users },
  { id: "history", label: "Match History", icon: History },
  { id: "account", label: "Account", icon: UserRound },
  { id: "settings", label: "Settings", icon: Settings },
];

function readSavedSession() {
  try {
    const saved = sessionStorage.getItem(SESSION_STORAGE_KEY);
    return saved ? JSON.parse(saved) : null;
  } catch (error) {
    console.error("Could not read the saved multiplayer session.", error);
    clearSavedSession();
    return null;
  }
}

function readSavedPlayerName() {
  try {
    return sessionStorage.getItem(PLAYER_NAME_KEY) || "";
  } catch {
    return "";
  }
}

function clearSavedSession() {
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // The live room still works when browser storage is unavailable.
  }
}

function App() {
  const [activeSection, setActiveSection] = useState("games");
  const [selectedGame, setSelectedGame] = useState(null);
  const [roomDialog, setRoomDialog] = useState(null);
  const [room, setRoom] = useState(null);
  const [connectFourView, setConnectFourView] = useState("game");
  const [ludoQueueWaiting, setLudoQueueWaiting] = useState(false);
  const [ludoQueueBusy, setLudoQueueBusy] = useState(false);
  const [chessQueueWaiting, setChessQueueWaiting] = useState(false);
  const [chessQueueBusy, setChessQueueBusy] = useState(false);
  const [checkersQueueWaiting, setCheckersQueueWaiting] = useState(false);
  const [checkersQueueBusy, setCheckersQueueBusy] = useState(false);
  const [battleshipQueueWaiting, setBattleshipQueueWaiting] = useState(false);
  const [battleshipQueueBusy, setBattleshipQueueBusy] = useState(false);
  const [racingQueueWaiting, setRacingQueueWaiting] = useState(false);
  const [racingQueueBusy, setRacingQueueBusy] = useState(false);
  const [rpsQueueWaiting, setRpsQueueWaiting] = useState(false);
  const [rpsQueueBusy, setRpsQueueBusy] = useState(false);
  const [poolQueueWaiting, setPoolQueueWaiting] = useState(false);
  const [poolQueueBusy, setPoolQueueBusy] = useState(false);
  const [snakesQueueWaiting, setSnakesQueueWaiting] = useState(false);
  const [snakesQueueBusy, setSnakesQueueBusy] = useState(false);
  const [snakesView, setSnakesView] = useState("game");
  const [session, setSession] = useState(readSavedSession);
  const [account, setAccount] = useState(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [profilePlayerId, setProfilePlayerId] = useState(null);
  const [friendRequestCount, setFriendRequestCount] = useState(0);
  const [friendNotice, setFriendNotice] = useState("");
  const [roomEmoji, setRoomEmoji] = useState(null);
  const [gameInvitations, setGameInvitations] = useState([]);
  const [invitationBusy, setInvitationBusy] = useState(false);
  const [invitationError, setInvitationError] = useState("");
  const [playerName, setPlayerName] = useState(readSavedPlayerName);
  const [selectedGameId, setSelectedGameId] = useState(games[0].id);
  const [chessTimeControl, setChessTimeControl] = useState("blitz-5");
  const [chessIncrementMs, setChessIncrementMs] = useState(0);
  const [rpsBestOf, setRpsBestOf] = useState(3);
  const [joinCode, setJoinCode] = useState("");
  const [connectionStatus, setConnectionStatus] = useState("connecting");
  const [roomError, setRoomError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const socketRef = useRef(multiplayerSocket);
  const sessionRef = useRef(session);
  const isLeavingRoomRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (roomDialog) setRoomDialog(null);
      if (selectedGame) setSelectedGame(null);
      if (profilePlayerId) setProfilePlayerId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [roomDialog, selectedGame, profilePlayerId]);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    if (!roomEmoji) return undefined;
    const timer = window.setTimeout(() => setRoomEmoji(null), Math.max(0, roomEmoji.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [roomEmoji]);

  useEffect(() => {
    const socket = socketRef.current;

    const onConnect = async () => {
      setConnectionStatus("connected");
      try {
        const authResponse = await requestRoomEvent("auth:me", {});
        setAccount(authResponse.player);
        if (authResponse.player) {
          setPlayerName(authResponse.player.username);
          const [friendsResponse, invitationsResponse] = await Promise.all([
            requestRoomEvent("friends:get", {}),
            requestRoomEvent("friends:invitations", {}),
          ]);
          setFriendRequestCount(friendsResponse.incoming.length);
          setGameInvitations(invitationsResponse.invitations);
        } else {
          setFriendRequestCount(0);
          setGameInvitations([]);
        }
      } catch (error) {
        console.error("Could not restore the account session.", error);
        try { sessionStorage.removeItem(ACCOUNT_TOKEN_KEY); } catch { /* Storage may be unavailable. */ }
        setAccount(null);
      } finally {
        setAccountLoading(false);
      }
      const savedSession = readSavedSession();
      if (!savedSession) return;

      try {
        const response = await requestRoomEvent("room:resume", savedSession);
        setSession(response.session);
        sessionRef.current = response.session;
        setRoom(response.room);
        setRoomError("");
      } catch (error) {
        clearSavedSession();
        setSession(null);
        sessionRef.current = null;
        setRoom(null);
        setRoomError(error.message);
      }
    };

    const onDisconnect = () => {
      setConnectionStatus("reconnecting");
    };

    const onConnectError = (error) => {
      console.error("Multiplayer server connection failed.", error);
      setConnectionStatus("offline");
      setAccountLoading(false);
    };

    const onRoomUpdated = (updatedRoom) => {
      if (updatedRoom.code === sessionRef.current?.roomCode) setRoom(updatedRoom);
    };

    const onRoomClosed = ({ roomCode }) => {
      if (roomCode !== sessionRef.current?.roomCode) return;
      clearSavedSession();
      sessionRef.current = null;
      setSession(null);
      setRoom(null);
      setLudoQueueWaiting(false);
      if (!isLeavingRoomRef.current) {
        setRoomError("This room has closed because all players left.");
      }
    };

    const onWalletUpdated = (wallet) => {
      if (!wallet || !Number.isInteger(wallet.balance)) return;
      setAccount((current) => current ? { ...current, coins: wallet.balance } : current);
    };

    const onRoomEmoji = (emoji) => setRoomEmoji(emoji);

    const onCustomizationUpdated = ({ playerId, customization } = {}) => {
      if (!playerId || !customization) return;
      setAccount((current) => current?.id === playerId ? { ...current, customization } : current);
    };

    const onFriendRequest = (request) => {
      setFriendRequestCount((count) => count + 1);
      setFriendNotice(`${request.player.username} sent you a friend request.`);
    };

    const onFriendAccepted = (request) => {
      setFriendNotice(`${request.username} accepted your friend request.`);
    };

    const onSocialUpdated = async () => {
      try {
        const response = await requestRoomEvent("friends:get", {});
        setFriendRequestCount(response.incoming.length);
      } catch {
        // The player may have signed out while the update was in flight.
      }
    };

    const onGameInvitation = (invitation) => {
      setGameInvitations((current) => current.some(({ invitationId }) => invitationId === invitation.invitationId)
        ? current
        : [...current, invitation]);
      setInvitationError("");
    };

    const onInvitationClosed = ({ invitationId }) => {
      setGameInvitations((current) => current.filter((invitation) => invitation.invitationId !== invitationId));
    };

    const onInvitationStatus = ({ status, username }) => {
      if (status === "accepted") setFriendNotice(`${username} joined your room.`);
      if (status === "declined") setFriendNotice(`${username} declined your game invitation.`);
    };

    const onLudoMatchFound = ({ room: foundRoom, session: foundSession }) => {
      if (!foundRoom || !foundSession) return;
      setLudoQueueWaiting(false);
      setLudoQueueBusy(false);
      try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(foundSession)); } catch { /* Live room can continue without saved storage. */ }
      sessionRef.current = foundSession;
      setSession(foundSession);
      setRoom(foundRoom);
      setActiveSection("multiplayer");
    };

    const onChessMatchFound = ({ room: foundRoom, session: foundSession }) => {
      if (!foundRoom || !foundSession) return;
      setChessQueueWaiting(false);
      setChessQueueBusy(false);
      try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(foundSession)); } catch { /* The live match continues without saved session storage. */ }
      sessionRef.current = foundSession;
      setSession(foundSession);
      setRoom(foundRoom);
      setActiveSection("multiplayer");
    };

    const onCheckersMatchFound = ({ room: foundRoom, session: foundSession }) => {
      if (!foundRoom || !foundSession) return;
      setCheckersQueueWaiting(false);
      setCheckersQueueBusy(false);
      try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(foundSession)); } catch { /* The match continues without saved session storage. */ }
      sessionRef.current = foundSession;
      setSession(foundSession);
      setRoom(foundRoom);
      setActiveSection("multiplayer");
    };

    const onBattleshipMatchFound = ({ room: foundRoom, session: foundSession }) => {
      if (!foundRoom || !foundSession) return;
      setBattleshipQueueWaiting(false);
      setBattleshipQueueBusy(false);
      try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(foundSession)); } catch { /* The match continues without saved session storage. */ }
      sessionRef.current = foundSession;
      setSession(foundSession);
      setRoom(foundRoom);
      setActiveSection("multiplayer");
    };

    const onRacingMatchFound = ({ room: foundRoom, session: foundSession }) => {
      if (!foundRoom || !foundSession) return;
      setRacingQueueWaiting(false);
      setRacingQueueBusy(false);
      try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(foundSession)); } catch { /* The active race does not depend on saved storage. */ }
      sessionRef.current = foundSession;
      setSession(foundSession);
      setRoom(foundRoom);
      setActiveSection("multiplayer");
    };

    const onRpsMatchFound = ({ room: foundRoom, session: foundSession }) => {
      if (!foundRoom || !foundSession) return;
      setRpsQueueWaiting(false);
      setRpsQueueBusy(false);
      try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(foundSession)); } catch { /* The live match continues without saved session storage. */ }
      sessionRef.current = foundSession;
      setSession(foundSession);
      setRoom(foundRoom);
      setActiveSection("multiplayer");
    };

    const onPoolMatchFound = ({ room: foundRoom, session: foundSession }) => {
      if (!foundRoom || !foundSession) return;
      setPoolQueueWaiting(false);
      setPoolQueueBusy(false);
      try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(foundSession)); } catch { /* The live match can continue without session storage. */ }
      sessionRef.current = foundSession;
      setSession(foundSession);
      setRoom(foundRoom);
      setActiveSection("multiplayer");
    };

    const onSnakesMatchFound = ({ room: foundRoom, session: foundSession }) => {
      if (!foundRoom || !foundSession) return;
      setSnakesQueueWaiting(false);
      setSnakesQueueBusy(false);
      try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(foundSession)); } catch { /* The live room can continue without saved session storage. */ }
      sessionRef.current = foundSession;
      setSession(foundSession);
      setRoom(foundRoom);
      setSnakesView("game");
      setActiveSection("multiplayer");
    };

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectError);
    socket.on("room:updated", onRoomUpdated);
    socket.on("room:closed", onRoomClosed);
    socket.on("game:started", onRoomUpdated);
    socket.on("wallet:updated", onWalletUpdated);
    socket.on("room:emoji", onRoomEmoji);
    socket.on("player:customization:updated", onCustomizationUpdated);
    socket.on("friend:request:new", onFriendRequest);
    socket.on("friend:request:accepted", onFriendAccepted);
    socket.on("social:updated", onSocialUpdated);
    socket.on("game:invitation", onGameInvitation);
    socket.on("game:invitation:closed", onInvitationClosed);
    socket.on("game:invitation:status", onInvitationStatus);
    socket.on("ludo:matchmaking:found", onLudoMatchFound);
    socket.on("pool:matchmaking:found", onPoolMatchFound);
    socket.on("rps:matchmaking:found", onRpsMatchFound);
    socket.on("checkers:matchmaking:found", onCheckersMatchFound);
    socket.on("battleship:matchmaking:found", onBattleshipMatchFound);
    socket.on("racing:matchmaking:found", onRacingMatchFound);
    socket.on("chess:matchmaking:found", onChessMatchFound);
    socket.on("snakes:matchmaking:found", onSnakesMatchFound);
    socket.connect();

    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
      socket.off("room:updated", onRoomUpdated);
      socket.off("room:closed", onRoomClosed);
      socket.off("game:started", onRoomUpdated);
      socket.off("wallet:updated", onWalletUpdated);
      socket.off("room:emoji", onRoomEmoji);
      socket.off("player:customization:updated", onCustomizationUpdated);
      socket.off("friend:request:new", onFriendRequest);
      socket.off("friend:request:accepted", onFriendAccepted);
      socket.off("social:updated", onSocialUpdated);
      socket.off("game:invitation", onGameInvitation);
      socket.off("game:invitation:closed", onInvitationClosed);
      socket.off("game:invitation:status", onInvitationStatus);
      socket.off("ludo:matchmaking:found", onLudoMatchFound);
      socket.off("pool:matchmaking:found", onPoolMatchFound);
      socket.off("rps:matchmaking:found", onRpsMatchFound);
      socket.off("checkers:matchmaking:found", onCheckersMatchFound);
      socket.off("battleship:matchmaking:found", onBattleshipMatchFound);
      socket.off("racing:matchmaking:found", onRacingMatchFound);
      socket.off("chess:matchmaking:found", onChessMatchFound);
      socket.off("snakes:matchmaking:found", onSnakesMatchFound);
      socket.disconnect();
    };
  }, []);

  const rememberSession = (nextSession, nextRoom) => {
    try {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(nextSession));
      sessionStorage.setItem(PLAYER_NAME_KEY, nextSession.playerName);
    } catch (error) {
      console.error("Could not save the multiplayer session for reconnection.", error);
      setRoomError("The room is active, but this browser could not save its reconnect session.");
    }
    sessionRef.current = nextSession;
    setSession(nextSession);
    setRoom(nextRoom);
    setConnectFourView("game");
    setSnakesView("game");
  };

  const rememberAccount = (token, player) => {
    try {
      sessionStorage.setItem(ACCOUNT_TOKEN_KEY, token);
    } catch (error) {
      console.error("Could not save the account session.", error);
      setRoomError("You are signed in, but this browser could not save the session.");
    }
    setAccount(player);
    setPlayerName(player.username);
    setActiveSection("leaderboard");
    void Promise.all([
      requestRoomEvent("friends:get", {}),
      requestRoomEvent("friends:invitations", {}),
    ]).then(([friendsResponse, invitationsResponse]) => {
      setFriendRequestCount(friendsResponse.incoming.length);
      setGameInvitations(invitationsResponse.invitations);
    }).catch(() => {});
  };

  const signOut = async () => {
    try {
      await requestRoomEvent("auth:logout", {});
    } catch (error) {
      setRoomError(error.message);
    }
    try { sessionStorage.removeItem(ACCOUNT_TOKEN_KEY); } catch { /* Storage may be unavailable. */ }
    setAccount(null);
    setFriendRequestCount(0);
    setGameInvitations([]);
    setActiveSection("account");
  };

  const goToAccount = () => {
    setProfilePlayerId(null);
    setActiveSection("account");
  };

  const openRoomDialog = (mode) => {
    setRoomError("");
    setRoomDialog(mode);
  };

  const selectGameToPlay = (game) => {
    if (playableGameIds.has(game.id)) {
      setSelectedGameId(game.id);
      setSnakesView("game");
      openRoomDialog("create");
      return;
    }
    setSelectedGame(game);
  };

  const submitRoomForm = async (event) => {
    event.preventDefault();
    setRoomError("");
    setIsSubmitting(true);

    try {
      const eventName = roomDialog === "create" ? "room:create" : "room:join";
      const payload = roomDialog === "create"
        ? { playerName, gameId: selectedGameId, chessTimeControl, chessIncrementMs, rpsBestOf }
        : { playerName, roomCode: joinCode };
      const response = await requestRoomEvent(eventName, payload);
      rememberSession(response.session, response.room);
      setRoomDialog(null);
      setActiveSection("multiplayer");
    } catch (error) {
      setRoomError(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const leaveRoom = async () => {
    setRoomError("");
    const currentSession = sessionRef.current;
    isLeavingRoomRef.current = true;
    sessionRef.current = null;
    try {
      await requestRoomEvent("room:leave", {});
      clearSavedSession();
      sessionRef.current = null;
      setSession(null);
      setRoom(null);
    } catch (error) {
      sessionRef.current = currentSession;
      setRoomError(error.message);
    } finally {
      isLeavingRoomRef.current = false;
    }
  };

  const inviteFriendToPlay = async (playerId, gameId) => {
    if (!account) throw new Error("Sign in to invite friends to a game.");
    let inviteRoom = room;
    if (inviteRoom && inviteRoom.status !== "waiting") {
      throw new Error("Finish or leave your current game before inviting a friend.");
    }
    if (!inviteRoom) {
      const response = await requestRoomEvent("room:create", { playerName: account.username, gameId });
      rememberSession(response.session, response.room);
      inviteRoom = response.room;
      setActiveSection("multiplayer");
    }
    await requestRoomEvent("friends:invite", { playerId, roomCode: inviteRoom.code });
    setFriendNotice("Game invitation sent.");
  };

  const acceptGameInvitation = async (invitation) => {
    setInvitationBusy(true);
    setInvitationError("");
    try {
      const response = await requestRoomEvent("friends:invitation:accept", { invitationId: invitation.invitationId });
      rememberSession(response.session, response.room);
      setGameInvitations((current) => current.filter(({ invitationId }) => invitationId !== invitation.invitationId));
      setActiveSection("multiplayer");
    } catch (error) {
      setInvitationError(error.message);
    } finally {
      setInvitationBusy(false);
    }
  };

  const declineGameInvitation = async (invitation) => {
    setInvitationBusy(true);
    setInvitationError("");
    try {
      await requestRoomEvent("friends:invitation:decline", { invitationId: invitation.invitationId });
      setGameInvitations((current) => current.filter(({ invitationId }) => invitationId !== invitation.invitationId));
    } catch (error) {
      setInvitationError(error.message);
    } finally {
      setInvitationBusy(false);
    }
  };

  const startGame = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("room:start", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) {
      setRoomError(error.message);
    }
  };

  const configureRacingRoom = async (options) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("racing:configure", { roomCode: room.code, ...options });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const setRacingReady = async (ready) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("racing:ready", { roomCode: room.code, ready });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const sendRacingInput = async (input) => {
    if (!room) return;
    try {
      await requestRoomEvent("game:move", { roomCode: room.code, action: "control", input });
    } catch (error) { setRoomError(error.message); }
  };

  const requestRacingRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const playTicTacToeMove = async (index) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, index });
      setRoom(response.room);
    } catch (error) {
      setRoomError(error.message);
    }
  };

  const playBattleshipAction = async (action, move = {}) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action, ...move });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); throw error; }
  };

  const requestBattleshipRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); throw error; }
  };

  const playCheckersAction = async (action, move = {}) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action, ...move });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const requestCheckersRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const playRpsAction = async (action, move = {}) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action, ...move });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const playChessAction = async (action, move = {}) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action, ...move });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const requestRpsRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const requestChessRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const dropConnectFourDisc = async (column) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, column });
      setRoom(response.room);
    } catch (error) {
      setRoomError(error.message);
    }
  };

  const requestTicTacToeRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) {
      setRoomError(error.message);
    }
  };

  const requestConnectFourRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) {
      setRoomError(error.message);
    }
  };

  const rollLudo = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action: "roll" });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const moveLudoToken = async (tokenIndex) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action: "move", tokenIndex });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const surrenderLudo = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:surrender", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const shootPool = async (angle, power) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action: "shot", angle, power });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const placePoolCue = async ({ x, y }) => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action: "place-cue", x, y });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const surrenderPool = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:surrender", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const requestPoolRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const rollSnakesAndLadders = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:move", { roomCode: room.code, action: "roll" });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const surrenderSnakesAndLadders = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:surrender", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const requestSnakesAndLaddersRematch = async () => {
    if (!room) return;
    setRoomError("");
    try {
      const response = await requestRoomEvent("game:rematch", { roomCode: room.code });
      setRoom(response.room);
    } catch (error) { setRoomError(error.message); }
  };

  const joinLudoMatchmaking = async () => {
    setRoomError("");
    setLudoQueueBusy(true);
    try {
      const response = await requestRoomEvent("ludo:matchmaking:join", {
        playerName: account?.username ?? playerName,
      });
      if (response.queued) {
        setLudoQueueWaiting(true);
      } else {
        rememberSession(response.session, response.room);
        setLudoQueueWaiting(false);
      }
    } catch (error) {
      setRoomError(error.message);
      setLudoQueueWaiting(false);
    } finally {
      setLudoQueueBusy(false);
      setActiveSection("multiplayer");
    }
  };

  const cancelLudoMatchmaking = async () => {
    try { await requestRoomEvent("ludo:matchmaking:cancel", {}); } catch (error) { setRoomError(error.message); }
    setLudoQueueWaiting(false);
  };

  const findAnotherLudoPlayer = async () => {
    await leaveRoom();
    await joinLudoMatchmaking();
  };

  const returnToDashboard = async () => {
    await leaveRoom();
    setActiveSection("games");
  };

  const joinChessMatchmaking = async () => {
    setRoomError("");
    setChessQueueBusy(true);
    try {
      const response = await requestRoomEvent("chess:matchmaking:join", { playerName: account?.username ?? playerName });
      if (response.queued) setChessQueueWaiting(true);
      else {
        rememberSession(response.session, response.room);
        setChessQueueWaiting(false);
      }
    } catch (error) {
      setRoomError(error.message);
      setChessQueueWaiting(false);
    } finally {
      setChessQueueBusy(false);
      setActiveSection("multiplayer");
    }
  };

  const cancelChessMatchmaking = async () => {
    try { await requestRoomEvent("chess:matchmaking:cancel", {}); } catch (error) { setRoomError(error.message); }
    setChessQueueWaiting(false);
  };

  const joinCheckersMatchmaking = async () => {
    setRoomError("");
    setCheckersQueueBusy(true);
    try {
      const response = await requestRoomEvent("checkers:matchmaking:join", { playerName: account?.username ?? playerName });
      if (response.queued) setCheckersQueueWaiting(true);
      else { rememberSession(response.session, response.room); setCheckersQueueWaiting(false); }
    } catch (error) { setRoomError(error.message); setCheckersQueueWaiting(false); }
    finally { setCheckersQueueBusy(false); setActiveSection("multiplayer"); }
  };

  const cancelCheckersMatchmaking = async () => {
    try { await requestRoomEvent("checkers:matchmaking:cancel", {}); } catch (error) { setRoomError(error.message); }
    setCheckersQueueWaiting(false);
  };

  const joinBattleshipMatchmaking = async () => {
    setRoomError("");
    setBattleshipQueueBusy(true);
    try {
      const response = await requestRoomEvent("battleship:matchmaking:join", { playerName: account?.username ?? playerName });
      if (response.queued) setBattleshipQueueWaiting(true);
      else { rememberSession(response.session, response.room); setBattleshipQueueWaiting(false); }
    } catch (error) { setRoomError(error.message); setBattleshipQueueWaiting(false); }
    finally { setBattleshipQueueBusy(false); setActiveSection("multiplayer"); }
  };

  const cancelBattleshipMatchmaking = async () => {
    try { await requestRoomEvent("battleship:matchmaking:cancel", {}); } catch (error) { setRoomError(error.message); }
    setBattleshipQueueWaiting(false);
  };

  const joinRacingMatchmaking = async () => {
    setRoomError("");
    setRacingQueueBusy(true);
    try {
      const response = await requestRoomEvent("racing:matchmaking:join", { playerName: account?.username ?? playerName });
      if (response.queued) setRacingQueueWaiting(true);
      else { rememberSession(response.session, response.room); setRacingQueueWaiting(false); }
    } catch (error) { setRoomError(error.message); setRacingQueueWaiting(false); }
    finally { setRacingQueueBusy(false); setActiveSection("multiplayer"); }
  };

  const cancelRacingMatchmaking = async () => {
    try { await requestRoomEvent("racing:matchmaking:cancel", {}); } catch (error) { setRoomError(error.message); }
    setRacingQueueWaiting(false);
  };

  const joinRpsMatchmaking = async () => {
    setRoomError("");
    setRpsQueueBusy(true);
    try {
      const response = await requestRoomEvent("rps:matchmaking:join", { playerName: account?.username ?? playerName });
      if (response.queued) setRpsQueueWaiting(true);
      else { rememberSession(response.session, response.room); setRpsQueueWaiting(false); }
    } catch (error) { setRoomError(error.message); setRpsQueueWaiting(false); }
    finally { setRpsQueueBusy(false); setActiveSection("multiplayer"); }
  };

  const cancelRpsMatchmaking = async () => {
    try { await requestRoomEvent("rps:matchmaking:cancel", {}); } catch (error) { setRoomError(error.message); }
    setRpsQueueWaiting(false);
  };

  const joinPoolMatchmaking = async () => {
    setRoomError("");
    setPoolQueueBusy(true);
    try {
      const response = await requestRoomEvent("pool:matchmaking:join", { playerName: account?.username ?? playerName });
      if (response.queued) setPoolQueueWaiting(true);
      else {
        rememberSession(response.session, response.room);
        setPoolQueueWaiting(false);
      }
    } catch (error) {
      setRoomError(error.message);
      setPoolQueueWaiting(false);
    } finally {
      setPoolQueueBusy(false);
      setActiveSection("multiplayer");
    }
  };

  const cancelPoolMatchmaking = async () => {
    try { await requestRoomEvent("pool:matchmaking:cancel", {}); } catch (error) { setRoomError(error.message); }
    setPoolQueueWaiting(false);
  };

  const findAnotherPoolOpponent = async () => {
    await leaveRoom();
    await joinPoolMatchmaking();
  };

  const joinSnakesAndLaddersMatchmaking = async () => {
    setRoomError("");
    setSnakesQueueBusy(true);
    try {
      const response = await requestRoomEvent("snakes:matchmaking:join", { playerName: account?.username ?? playerName });
      if (response.queued) setSnakesQueueWaiting(true);
      else {
        rememberSession(response.session, response.room);
        setSnakesQueueWaiting(false);
      }
    } catch (error) {
      setRoomError(error.message);
      setSnakesQueueWaiting(false);
    } finally {
      setSnakesQueueBusy(false);
      setActiveSection("multiplayer");
    }
  };

  const cancelSnakesAndLaddersMatchmaking = async () => {
    try { await requestRoomEvent("snakes:matchmaking:cancel", {}); } catch (error) { setRoomError(error.message); }
    setSnakesQueueWaiting(false);
  };

  const findAnotherSnakesAndLaddersMatch = async () => {
    await leaveRoom();
    await joinSnakesAndLaddersMatchmaking();
  };

  const copyRoomCode = async () => {
    if (!room) return;
    setRoomError("");
    try {
      await navigator.clipboard.writeText(room.code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch (error) {
      console.error("Could not copy the room code.", error);
      setRoomError("Could not access the clipboard. Select and copy the room code instead.");
    }
  };

  const sendRoomEmoji = async (itemId) => {
    if (!room) return;
    setRoomError("");
    try {
      await requestRoomEvent("room:send-emoji", { roomCode: room.code, itemId });
    } catch (error) { setRoomError(error.message); }
  };

  const connectedPlayers = room?.players.filter((player) => player.status === "connected").length ?? 0;
  const isHost = Boolean(room && session && room.hostPlayerId === session.playerId);
  const readyRacers = room?.players.filter((player) => player.status === "connected" && player.isReady).length ?? 0;
  const ownRacingPlayer = room?.players.find((player) => player.id === session?.playerId);
  const canStart = Boolean(
    room
    && isHost
    && room.status === "waiting"
    && (room.gameId === "car-racing"
      ? readyRacers >= room.minPlayers && readyRacers === connectedPlayers
      : connectedPlayers >= room.minPlayers),
  );

  return (
    <div className="app">
      <aside className="sidebar">
        <h2><img src="/offazgame-logo.png" alt="offAZgame" /></h2>

        <nav>
          <p className="nav-title">MENU</p>
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              className={activeSection === id ? "active" : ""}
              type="button"
              key={id}
              onClick={() => setActiveSection(id)}
              aria-current={activeSection === id ? "page" : undefined}
            >
              <Icon /> <span>{label}</span>{id === "friends" && friendRequestCount > 0 && <b className="nav-count">{friendRequestCount > 99 ? "99+" : friendRequestCount}</b>}
            </button>
          ))}
        </nav>

        <div className="connection">
          <Wifi color={connectionStatus === "connected" ? "#35d49a" : "#f1ad61"} />
          <span>Multiplayer Server</span>
          <small className={`connection-${connectionStatus}`} aria-live="polite">
            {connectionStatus === "connected" && "Connected"}
            {connectionStatus === "connecting" && "Connecting…"}
            {connectionStatus === "reconnecting" && "Reconnecting…"}
            {connectionStatus === "offline" && "Offline"}
          </small>
        </div>
      </aside>

      <main className="main">
        <header>
          <div>
            <p className="welcome">YOUR LOCAL MULTIPLAYER HUB</p>
            <h1>Let's Play Together<span>.</span></h1>
            <p className="subtitle">Choose from the games below and race your friends online.</p>
          </div>
          <div className="header-actions">
            {account && (
              <button className="coin-wallet-chip" type="button" onClick={() => setActiveSection("shop")} aria-label={`${account.coins ?? 0} coins in wallet, open the coin shop`}>
                <Coins size={17} /> <strong>{(account.coins ?? 0).toLocaleString()}</strong> <span>coins</span>
              </button>
            )}
            <button
              className="join-room-button"
              type="button"
              onClick={() => openRoomDialog("join")}
            >
              <DoorOpen size={17} /> Join Room
            </button>
            <button
              className="create"
              type="button"
              onClick={() => openRoomDialog("create")}
            >
              <Plus size={18} /> Create Room
            </button>
          </div>
        </header>

        {activeSection === "games" ? (
          <>
            <section className="hero">
              <div>
                <span className="hero-tag"><Zap size={14} /> LOCAL MULTIPLAYER</span>
                <h2>Game together.<br />Stay connected.</h2>
                <p>Enjoy your favourite games with friends on the same Wi-Fi network.</p>
              </div>
              <div className="hero-icon">🎮</div>
            </section>

            <div className="section-heading">
              <div>
                <h2>Explore Games</h2>
                <p>Choose your next challenge.</p>
              </div>
              <span>{playableGames.length} PLAYABLE · {games.length - playableGames.length} COMING SOON</span>
            </div>

            <section className="games-grid">
              {games.map((game) => (
                <article className={`game-card${playableGameIds.has(game.id) ? "" : " coming-soon"}`} key={game.id}>
                  <div className="game-icon" style={{ background: game.color }}>
                    {game.icon}
                  </div>
                  <h3>{game.name}</h3>
                  <p>{game.players}</p>
                  <button type="button" onClick={() => selectGameToPlay(game)}>
                    <Play size={15} /> {playableGameIds.has(game.id) ? "Play now" : "Coming soon"}
                  </button>
                </article>
              ))}
            </section>
          </>
        ) : (
          <section className="section-page">
            <div className="section-heading">
              <div>
                <h2>{navigation.find(({ id }) => id === activeSection)?.label}</h2>
                <p>
                  {activeSection === "multiplayer" && "Create a room or join friends using a room code."}
                  {activeSection === "leaderboard" && "Rankings from completed matches played by signed-in players."}
                  {activeSection === "shop" && "Spend coins earned in completed matches on player cosmetics."}
                  {activeSection === "friends" && "Connect with players and compare your results."}
                  {activeSection === "history" && "Review your saved match results."}
                  {activeSection === "account" && "Manage your OFFAZGAME player account."}
                  {activeSection === "settings" && "Application preferences and connection details."}
                </p>
              </div>
            </div>

            {activeSection === "multiplayer" && (
              <div className="section-panel multiplayer-panel">
                {room ? (
                  <>
                    <div className="lobby-header">
                      <div>
                        <span className="lobby-eyebrow">MULTIPLAYER LOBBY</span>
                        <h3>{room.gameName}</h3>
                        <p>{room.players.length} / {room.maxPlayers} players</p>
                      </div>
                      <div className="room-code-box">
                        <span>ROOM CODE</span>
                        <div>
                          <strong>{room.code}</strong>
                          <button
                            className="copy-code"
                            type="button"
                            onClick={copyRoomCode}
                            aria-label={copiedCode ? "Room code copied" : "Copy room code"}
                            title={copiedCode ? "Room code copied" : "Copy room code"}
                          >
                            {copiedCode ? <Check size={16} /> : <Copy size={16} />}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="players-heading">
                      <h4><Users size={16} /> Players</h4>
                      <span>{connectedPlayers} connected</span>
                    </div>
                    <ul className="player-list">
                      {room.players.map((player) => (
                        <li className="player-row" key={player.id}>
                          <span className={`player-presence ${player.status}`} />
                          <PlayerAvatar player={{ username: player.name, avatarUrl: player.avatarUrl, customization: player.customization }} className="player-avatar lobby-player-avatar" />
                          <span className="player-name">
                            {player.name}
                            {player.id === session?.playerId && <small>YOU</small>}
                            {player.id === session?.playerId && player.customization?.["chat-emoji"] && <button type="button" className="room-emoji-button" onClick={() => sendRoomEmoji(player.customization["chat-emoji"].id)} aria-label={`Send ${player.customization["chat-emoji"].name}`} title={`Send ${player.customization["chat-emoji"].name}`}>{player.customization["chat-emoji"].icon}</button>}
                          </span>
                          {player.isHost && (
                            <span className="host-label"><Crown size={13} /> Host</span>
                          )}
                          {room.gameId === "car-racing" && room.status === "waiting" && <span className={`player-status ${player.isReady ? "connected" : "reconnecting"}`}>{player.isReady ? "Ready" : "Not ready"}</span>}
                          <span className={`player-status ${player.status}`}>
                            {player.status === "connected" ? "Connected" : "Reconnecting"}
                          </span>
                          {roomEmoji?.roomCode === room.code && roomEmoji.playerId === player.id && <span className="room-player-emoji" aria-label={`${roomEmoji.playerName} sent ${roomEmoji.name}`}>{roomEmoji.icon}</span>}
                        </li>
                      ))}
                    </ul>

                    {room.gameId === "car-racing" && room.status === "waiting" && room.raceOptions && (
                      <div className="racing-lobby-settings">
                        <div className="racing-lobby-title"><span>RACE SETUP</span><strong>Choose your circuit</strong><small>Every connected racer must be ready before the host can start.</small></div>
                        <label>Track<select value={room.raceOptions.trackId} disabled={!isHost} onChange={(event) => configureRacingRoom({ trackId: event.target.value })}>
                          <option value="city-circuit">City Circuit</option><option value="desert-circuit">Desert Circuit</option><option value="forest-circuit">Forest Circuit</option>
                        </select></label>
                        <label>Laps<select value={room.raceOptions.laps} disabled={!isHost} onChange={(event) => configureRacingRoom({ laps: Number(event.target.value) })}>
                          {[1, 2, 3, 5].map((laps) => <option key={laps} value={laps}>{laps} {laps === 1 ? "lap" : "laps"}</option>)}
                        </select></label>
                        <label className="racing-option-toggle"><input type="checkbox" checked={room.raceOptions.collisionsEnabled} disabled={!isHost} onChange={(event) => configureRacingRoom({ collisionsEnabled: event.target.checked })} /> Collisions</label>
                        <label className="racing-option-toggle"><input type="checkbox" checked={room.raceOptions.nitroEnabled} disabled={!isHost} onChange={(event) => configureRacingRoom({ nitroEnabled: event.target.checked })} /> Nitro boost</label>
                      </div>
                    )}
                    {room.status === "started" && room.gameId === "car-racing" && room.game && (
                      <CarRacing room={room} playerId={session?.playerId} connected={connectionStatus === "connected"} onInput={sendRacingInput} onRematch={requestRacingRematch} onReturnToDashboard={returnToDashboard} />
                    )}
                    {room.status === "started" && room.gameId === "tic-tac-toe" && room.game && (
                      <TicTacToe
                        room={room}
                        playerId={session?.playerId}
                        connected={connectionStatus === "connected"}
                        onMove={playTicTacToeMove}
                        onRematch={requestTicTacToeRematch}
                      />
                    )}
                    {room.status === "started" && room.gameId === "connect-4" && room.game && (
                      connectFourView === "game" ? (
                        <ConnectFour
                          room={room}
                          playerId={session?.playerId}
                          connected={connectionStatus === "connected"}
                          onDrop={dropConnectFourDisc}
                          onRematch={requestConnectFourRematch}
                          onReturnToLobby={() => setConnectFourView("lobby")}
                        />
                      ) : (
                        <div className="connect-four-lobby-return">
                          <div>
                            <strong>Connect 4 match in progress</strong>
                            <span>Room {room.code} · {room.players.length} players</span>
                          </div>
                          <button type="button" className="create" onClick={() => setConnectFourView("game")}>
                            <Play size={15} /> Return to match
                          </button>
                        </div>
                      )
                    )}
                    {room.status === "started" && room.gameId === "rock-paper-scissors" && room.game && (
                      <RockPaperScissors room={room} playerId={session?.playerId} connected={connectionStatus === "connected"} onAction={playRpsAction} onRematch={requestRpsRematch} />
                    )}
                    {room.status === "started" && room.gameId === "checkers" && room.game && (
                      <CheckersGame room={room} playerId={session?.playerId} connected={connectionStatus === "connected"} onAction={playCheckersAction} onRematch={requestCheckersRematch} />
                    )}
                    {room.status === "started" && room.gameId === "battleship" && room.game && (
                      <BattleshipGame room={room} playerId={session?.playerId} connected={connectionStatus === "connected"} onAction={playBattleshipAction} onRematch={requestBattleshipRematch} onReturnToLobby={returnToDashboard} />
                    )}
                    {room.status === "started" && room.gameId === "chess" && room.game && (
                      <ChessGame room={room} playerId={session?.playerId} connected={connectionStatus === "connected"} onAction={playChessAction} onRematch={requestChessRematch} />
                    )}
                    {room.status === "started" && room.gameId === "ludo" && room.game && (
                      <Ludo
                        room={room}
                        playerId={session?.playerId}
                        connected={connectionStatus === "connected"}
                        onRoll={rollLudo}
                        onMove={moveLudoToken}
                        onSurrender={surrenderLudo}
                        onRematch={requestConnectFourRematch}
                        onFindAnother={findAnotherLudoPlayer}
                        onReturnToDashboard={returnToDashboard}
                      />
                    )}
                    {room.status === "started" && room.gameId === "snake-and-ladders" && room.game && (
                      snakesView === "game" ? (
                        <SnakesAndLadders
                          room={room}
                          playerId={session?.playerId}
                          connected={connectionStatus === "connected"}
                          onRoll={rollSnakesAndLadders}
                          onSurrender={surrenderSnakesAndLadders}
                          onRematch={requestSnakesAndLaddersRematch}
                          onFindAnother={findAnotherSnakesAndLaddersMatch}
                          onReturnToLobby={() => setSnakesView("lobby")}
                          onReturnToDashboard={returnToDashboard}
                        />
                      ) : (
                        <div className="connect-four-lobby-return">
                          <div>
                            <strong>Snakes and Ladders match in progress</strong>
                            <span>Room {room.code} · {room.players.length} players</span>
                          </div>
                          <button type="button" className="create" onClick={() => setSnakesView("game")}>
                            <Play size={15} /> Return to match
                          </button>
                        </div>
                      )
                    )}
                    {room.status === "started" && room.gameId === "8-ball-pool" && room.game && (
                      <EightBallPool
                        room={room}
                        playerId={session?.playerId}
                        connected={connectionStatus === "connected"}
                        onShoot={shootPool}
                        onPlaceCue={placePoolCue}
                        onSurrender={surrenderPool}
                        onRematch={requestPoolRematch}
                        onFindAnother={findAnotherPoolOpponent}
                        onReturnToDashboard={returnToDashboard}
                      />
                    )}
                    {room.status === "started" && !room.game && (
                      <p className="game-started-message" role="status">
                        <Check size={17} /> Lobby started. This game is not playable yet.
                      </p>
                    )}
                    {roomError && <p className="form-error" role="alert">{roomError}</p>}

                    <div className="lobby-actions">
                      {room.gameId === "car-racing" && room.status === "waiting" && (
                        <button className={ownRacingPlayer?.isReady ? "secondary-button" : "create"} type="button" onClick={() => setRacingReady(!ownRacingPlayer?.isReady)} disabled={connectionStatus !== "connected"}>
                          <Check size={15} /> {ownRacingPlayer?.isReady ? "Ready ? click to change" : "I'm ready to race"}
                        </button>
                      )}
                      {isHost && room.status === "waiting" && (
                        <button
                          className="create"
                          type="button"
                          onClick={startGame}
                          disabled={!canStart}
                        >
                          <Play size={15} />
                          Start Game
                        </button>
                      )}
                      {isHost && room.status === "waiting" && room.gameId === "car-racing" && connectedPlayers >= room.minPlayers && readyRacers < connectedPlayers && (
                        <span className="lobby-hint">Waiting for every connected racer to be ready ({readyRacers}/{connectedPlayers}).</span>
                      )}
                      {isHost && room.status === "waiting" && connectedPlayers < room.minPlayers && (
                        <span className="lobby-hint">
                          Waiting for {room.minPlayers - connectedPlayers} more player
                          {room.minPlayers - connectedPlayers === 1 ? "" : "s"} to start.
                        </span>
                      )}
                      <button className="leave-room-button" type="button" onClick={leaveRoom}>
                        <LogOut size={15} /> Leave Room
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="empty-lobby">
                    <Users size={30} />
                    <h3>No active room</h3>
                    <p>Create a room or join one with a room code to open a live lobby.</p>
                    {roomError && <p className="form-error" role="alert">{roomError}</p>}
                    {ludoQueueWaiting ? (
                      <div className="ludo-queue-status" role="status">
                        <LoadingIndicator label="Finding another player" />
                        <button type="button" className="leave-room-button" onClick={cancelLudoMatchmaking}>Cancel search</button>
                      </div>
                    ) : (
                      <button className="create ludo-queue-button" type="button" onClick={joinLudoMatchmaking} disabled={ludoQueueBusy || connectionStatus !== "connected"}>
                        <Play size={16} /> {ludoQueueBusy ? "Joining queue…" : "Quick Match · Ludo"}
                      </button>
                    )}
                    {checkersQueueWaiting ? (
                      <div className="ludo-queue-status" role="status">
                        <LoadingIndicator label="Finding a Checkers opponent" />
                        <button type="button" className="leave-room-button" onClick={cancelCheckersMatchmaking}>Cancel search</button>
                      </div>
                    ) : (
                      <button className="create ludo-queue-button" type="button" onClick={joinCheckersMatchmaking} disabled={checkersQueueBusy || connectionStatus !== "connected"}>
                        <Play size={16} /> {checkersQueueBusy ? "Joining queue…" : "Quick Match · Checkers"}
                      </button>
                    )}
                    {battleshipQueueWaiting ? (
                      <div className="ludo-queue-status" role="status">
                        <LoadingIndicator label="Finding a Battleship opponent" />
                        <button type="button" className="leave-room-button" onClick={cancelBattleshipMatchmaking}>Cancel search</button>
                      </div>
                    ) : (
                      <button className="create ludo-queue-button" type="button" onClick={joinBattleshipMatchmaking} disabled={battleshipQueueBusy || connectionStatus !== "connected"}>
                        <Play size={16} /> {battleshipQueueBusy ? "Joining queue..." : "Quick Match - Battleship"}
                      </button>
                    )}
                    {racingQueueWaiting ? (
                      <div className="ludo-queue-status" role="status">
                        <LoadingIndicator label="Finding racers" />
                        <button type="button" className="leave-room-button" onClick={cancelRacingMatchmaking}>Cancel search</button>
                      </div>
                    ) : (
                      <button className="create ludo-queue-button" type="button" onClick={joinRacingMatchmaking} disabled={racingQueueBusy || connectionStatus !== "connected"}>
                        <Play size={16} /> {racingQueueBusy ? "Joining queue?" : "Quick Race ? Car Racing"}
                      </button>
                    )}
                    {chessQueueWaiting ? (
                      <div className="ludo-queue-status" role="status">
                        <LoadingIndicator label="Finding a chess opponent" />
                        <button type="button" className="leave-room-button" onClick={cancelChessMatchmaking}>Cancel search</button>
                      </div>
                    ) : (
                      <button className="create ludo-queue-button" type="button" onClick={joinChessMatchmaking} disabled={chessQueueBusy || connectionStatus !== "connected"}>
                        <Play size={16} /> {chessQueueBusy ? "Joining queue…" : "Quick Match · Chess"}
                      </button>
                    )}
                    {rpsQueueWaiting ? (
                      <div className="ludo-queue-status" role="status">
                        <LoadingIndicator label="Finding a Rock Paper Scissors opponent" />
                        <button type="button" className="leave-room-button" onClick={cancelRpsMatchmaking}>Cancel search</button>
                      </div>
                    ) : (
                      <button className="create ludo-queue-button" type="button" onClick={joinRpsMatchmaking} disabled={rpsQueueBusy || connectionStatus !== "connected"}>
                        <Play size={16} /> {rpsQueueBusy ? "Joining queue…" : "Quick Match · Rock Paper Scissors"}
                      </button>
                    )}
                    {poolQueueWaiting ? (
                      <div className="ludo-queue-status" role="status">
                        <LoadingIndicator label="Finding a pool opponent" />
                        <button type="button" className="leave-room-button" onClick={cancelPoolMatchmaking}>Cancel search</button>
                      </div>
                    ) : (
                      <button className="create ludo-queue-button" type="button" onClick={joinPoolMatchmaking} disabled={poolQueueBusy || connectionStatus !== "connected"}>
                        <Play size={16} /> {poolQueueBusy ? "Joining queue…" : "Quick Match · 8 Ball Pool"}
                      </button>
                    )}
                    {snakesQueueWaiting ? (
                      <div className="ludo-queue-status" role="status">
                        <LoadingIndicator label="Finding a Snakes and Ladders opponent" />
                        <button type="button" className="leave-room-button" onClick={cancelSnakesAndLaddersMatchmaking}>Cancel search</button>
                      </div>
                    ) : (
                      <button className="create ludo-queue-button" type="button" onClick={joinSnakesAndLaddersMatchmaking} disabled={snakesQueueBusy || connectionStatus !== "connected"}>
                        <Play size={16} /> {snakesQueueBusy ? "Joining queue…" : "Quick Match · Snakes and Ladders"}
                      </button>
                    )}
                    <div className="empty-lobby-actions">
                      <button className="join-room-button" type="button" onClick={() => openRoomDialog("join")}>
                        <DoorOpen size={16} /> Join Room
                      </button>
                      <button className="create" type="button" onClick={() => openRoomDialog("create")}>
                        <Plus size={17} /> Create Room
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeSection === "leaderboard" && (
              <Leaderboard account={account} onNeedAccount={goToAccount} onOpenProfile={setProfilePlayerId} />
            )}
            {activeSection === "shop" && (
              <CoinShop account={account} onNeedAccount={goToAccount} />
            )}
            {activeSection === "friends" && (
              <SocialHub view="friends" account={account} onNeedAccount={goToAccount} onOpenProfile={setProfilePlayerId} onInviteFriend={inviteFriendToPlay} />
            )}
            {activeSection === "history" && (
              <SocialHub view="history" account={account} onNeedAccount={goToAccount} onOpenProfile={setProfilePlayerId} />
            )}
            {activeSection === "account" && (
              <AccountPanel account={account} onAuthenticated={rememberAccount} onLogout={signOut} busy={accountLoading} />
            )}
            {activeSection === "settings" && (
              <div className="section-panel">
                <h3>Connection</h3>
                <p>Multiplayer server · {connectionStatus}</p>
              </div>
            )}
          </section>
        )}

        {selectedGame && (
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="game-dialog-title" onMouseDown={(event) => event.target === event.currentTarget && setSelectedGame(null)}>
            <div className="modal-content">
              <h2 id="game-dialog-title">{selectedGame.name}</h2>
              <p>{selectedGame.players} · This game is coming soon. Choose an available game to start now.</p>
              <button type="button" onClick={() => setSelectedGame(null)}>Close</button>
            </div>
          </div>
        )}

        {profilePlayerId && (
          <PlayerProfile
            playerId={profilePlayerId}
            account={account}
            onClose={() => setProfilePlayerId(null)}
            onNeedAccount={goToAccount}
          />
        )}

        {gameInvitations[0] && (
          <div className="modal" role="presentation">
            <section className="modal-content invitation-modal" role="dialog" aria-modal="true" aria-labelledby="game-invitation-title">
              <span className="eyebrow">GAME INVITATION</span>
              <h2 id="game-invitation-title">{gameInvitations[0].fromUsername} invited you</h2>
              <p>Join their {gameInvitations[0].gameName} room <strong>{gameInvitations[0].roomCode}</strong>.</p>
              <p className="invitation-expiry">Invitations expire after five minutes.</p>
              {invitationError && <p className="form-error" role="alert">{invitationError}</p>}
              <div className="room-actions">
                <button type="button" className="secondary-button" disabled={invitationBusy} onClick={() => declineGameInvitation(gameInvitations[0])}>Decline</button>
                <button type="button" className="create" disabled={invitationBusy || connectionStatus !== "connected"} onClick={() => acceptGameInvitation(gameInvitations[0])}>
                  <Play size={15} /> {invitationBusy ? "Joining…" : "Accept & join"}
                </button>
              </div>
            </section>
          </div>
        )}

        {friendNotice && (
          <div className="friend-notice" role="status">
            <span>{friendNotice}</span>
            <button type="button" aria-label="Dismiss notification" onClick={() => setFriendNotice("")}>×</button>
          </div>
        )}

        {roomDialog && (
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="room-dialog-title" onMouseDown={(event) => event.target === event.currentTarget && setRoomDialog(null)}>
            <div className="modal-content room-dialog">
              <h2 id="room-dialog-title">
                {roomDialog === "create" ? "Create a room" : "Join a room"}
              </h2>
              <p>
                {roomDialog === "create"
                  ? "Choose a game and invite players with your room code."
                  : "Enter your name and the room code from the host."}
              </p>
              <form className="room-form" onSubmit={submitRoomForm}>
                {!account && (
                  <>
                    <label htmlFor="player-name">Player name</label>
                    <input
                      id="player-name"
                      value={playerName}
                      onChange={(event) => setPlayerName(event.target.value)}
                      placeholder="Your name"
                      maxLength={24}
                      autoComplete="nickname"
                      required
                    />
                  </>
                )}
                {account && <p className="account-room-note">Playing as <strong>{account.username}</strong>. Sign in on both seats to record a ranked match.</p>}
                {roomDialog === "create" ? (
                  <>
                    <label htmlFor="room-game">Game</label>
                    <select
                      id="room-game"
                      value={selectedGameId}
                      onChange={(event) => setSelectedGameId(event.target.value)}
                    >
                      {playableGames.map((game) => (
                        <option key={game.id} value={game.id}>{game.name}</option>
                      ))}
                    </select>
                    {selectedGameId === "rock-paper-scissors" && <>
                      <label htmlFor="rps-format">Match format</label>
                      <select id="rps-format" value={rpsBestOf} onChange={(event) => setRpsBestOf(Number(event.target.value))}>
                        {[1, 3, 5, 7, 9].map((format) => <option key={format} value={format}>Best of {format}</option>)}
                      </select>
                    </>}
                    {selectedGameId === "chess" && <>
                      <label htmlFor="chess-time-control">Time control</label>
                      <select id="chess-time-control" value={chessTimeControl} onChange={(event) => setChessTimeControl(event.target.value)}>
                        <option value="bullet-1">Bullet · 1 minute</option><option value="bullet-2">Bullet · 2 minutes</option>
                        <option value="blitz-3">Blitz · 3 minutes</option><option value="blitz-5">Blitz · 5 minutes</option>
                        <option value="rapid-10">Rapid · 10 minutes</option><option value="rapid-15">Rapid · 15 minutes</option>
                        <option value="classical-30">Classical · 30 minutes</option>
                      </select>
                      <label htmlFor="chess-increment">Increment</label>
                      <select id="chess-increment" value={chessIncrementMs} onChange={(event) => setChessIncrementMs(Number(event.target.value))}>
                        <option value={0}>No increment</option><option value={1000}>+1 second</option><option value={2000}>+2 seconds</option><option value={3000}>+3 seconds</option>
                      </select>
                    </>}
                  </>
                ) : (
                  <>
                    <label htmlFor="room-code">Room code</label>
                    <input
                      id="room-code"
                      value={joinCode}
                      onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
                      placeholder="ABC123"
                      maxLength={10}
                      autoComplete="off"
                      required
                    />
                  </>
                )}

                {roomError && <p className="form-error" role="alert">{roomError}</p>}
                {(isSubmitting || connectionStatus !== "connected") && (
                  <div className="room-loading-indicator">
                    <LoadingIndicator
                      label={isSubmitting
                        ? roomDialog === "create" ? "Creating room" : "Joining room"
                        : "Connecting"}
                    />
                  </div>
                )}
                <div className="room-actions">
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => setRoomDialog(null)}
                  >
                    Cancel
                  </button>
                  <button type="submit" disabled={isSubmitting || connectionStatus !== "connected"}>
                    {roomDialog === "create" ? <Plus size={16} /> : <DoorOpen size={16} />}
                    {isSubmitting
                      ? "Working…"
                      : roomDialog === "create" ? "Create Room" : "Join Room"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
