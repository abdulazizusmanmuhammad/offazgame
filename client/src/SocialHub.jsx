import { useEffect, useState } from "react";
import { Clock3, Coins, Play, Search, UserPlus, Users, UserRoundX, X } from "lucide-react";
import { multiplayerSocket, requestRoomEvent } from "./multiplayer/socket.js";
import { gameName, games } from "./gameList.js";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./Leaderboard.css";

const inviteGames = games.filter((game) => game.id === "tic-tac-toe" || game.id === "connect-4" || game.id === "ludo" || game.id === "snake-and-ladders" || game.id === "8-ball-pool" || game.id === "chess" || game.id === "rock-paper-scissors" || game.id === "checkers" || game.id === "battleship" || game.id === "car-racing");

function MatchRow({ match, onOpenProfile }) {
  const roundSummary = match.gameId === "rock-paper-scissors"
    ? match.details?.rounds?.map((round) => Object.values(round.choices)
      .map((choice) => `${choice[0].toUpperCase()}${choice.slice(1)}`).join(" vs "))
      .join(" · ")
    : "";
  return (
    <div className="history-row">
      <span className={`result-pill ${match.outcome}`}>{match.outcome}</span>
      <div className="history-game-mark">{gameName(match.gameId).slice(0, 1)}</div>
      <div className="history-description">
        <strong>{gameName(match.gameId)}</strong>
        <span>vs <button type="button" className="inline-link" onClick={() => onOpenProfile(match.opponentId)}>{match.opponentUsername}</button></span>
        {roundSummary && <small className="rps-match-detail">Rounds: {roundSummary}</small>}
      </div>
      <time dateTime={new Date(match.finishedAt).toISOString()}>{new Date(match.finishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</time>
      <strong className="history-points">+{match.points}</strong>
    </div>
  );
}

function CoinTransactionRow({ transaction }) {
  const reason = transaction.reason === "match_win" ? "Match win reward"
    : transaction.reason === "match_draw" ? "Draw bonus"
      : transaction.reason === "shop_purchase" ? `Shop purchase · ${transaction.itemName ?? "Cosmetic"}`
        : transaction.reason === "daily_challenge" ? "Daily challenge reward"
          : transaction.reason === "milestone_reward" ? "Milestone reward" : "Coin transaction";
  const positive = transaction.coins > 0;
  return (
    <div className="coin-transaction-row">
      <span className={`coin-transaction-icon${positive ? " positive" : " negative"}`}><Coins size={17} /></span>
      <div className="coin-transaction-copy">
        <strong>{reason}</strong>
        <span>{transaction.gameId ? gameName(transaction.gameId) : transaction.reason === "shop_purchase" ? "Cosmetic added to inventory" : "OFFAZGAME rewards"}{transaction.opponentUsername ? ` · vs ${transaction.opponentUsername}` : ""}</span>
        <time dateTime={new Date(transaction.createdAt).toISOString()}>{new Date(transaction.createdAt).toLocaleString()}</time>
      </div>
      <div className={`coin-transaction-amount${positive ? " positive" : " negative"}`}><strong>{positive ? "+" : ""}{transaction.coins}</strong><span>{transaction.balanceAfter.toLocaleString()} balance</span></div>
    </div>
  );
}

function Presence({ player }) {
  const visible = player.presenceVisible !== false;
  const text = !visible
    ? "Send a request to connect"
    : player.online
      ? player.activity?.isPlaying ? `Playing ${player.activity.gameName}` : "Online"
      : player.lastSeenAt ? `Last seen ${new Date(player.lastSeenAt).toLocaleString()}` : "Offline";
  return <span className="friend-presence"><i className={visible && player.online ? "online" : "offline"} />{text}</span>;
}

function FriendPerson({ player, onOpenProfile }) {
  const id = player.id ?? player.playerId;
  return (
    <div className="friend-person">
      <button type="button" className="friend-player" onClick={() => onOpenProfile(id)}>
        <PlayerAvatar player={player} />
        <span className="friend-person-copy"><strong>{player.username}</strong><Presence player={player} /></span>
      </button>
      <button type="button" className="secondary-button small-action" onClick={() => onOpenProfile(id)}>Profile</button>
    </div>
  );
}

export default function SocialHub({ view, account, onNeedAccount, onOpenProfile, onInviteFriend }) {
  const [loadedData, setLoadedData] = useState({ accountId: null, payload: null });
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [historyTab, setHistoryTab] = useState("matches");
  const [searchInput, setSearchInput] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [selectedGameId, setSelectedGameId] = useState("tic-tac-toe");
  const accountId = account?.id;
  const searchQuery = searchInput.trim();

  useEffect(() => {
    if (!accountId) return undefined;
    let active = true;
    const load = async () => {
      setError("");
      try {
        let response;
        if (view === "friends") {
          response = await requestRoomEvent("friends:get", {});
        } else {
          const [matches, coins] = await Promise.all([
            requestRoomEvent("matches:mine", { limit: 30 }),
            requestRoomEvent("coins:mine", { limit: 50 }),
          ]);
          response = { matches: matches.matches, wallet: coins.wallet, transactions: coins.transactions };
        }
        if (active) setLoadedData({ accountId, payload: response });
      } catch (requestError) {
        if (active) setError(requestError.message);
      }
    };
    load();
    const onSocialUpdated = () => setReloadKey((key) => key + 1);
    multiplayerSocket.on("social:updated", onSocialUpdated);
    multiplayerSocket.on("presence:updated", onSocialUpdated);
    if (view === "history") {
      multiplayerSocket.on("wallet:updated", onSocialUpdated);
      multiplayerSocket.on("shop:updated", onSocialUpdated);
    }
    return () => {
      active = false;
      multiplayerSocket.off("social:updated", onSocialUpdated);
      multiplayerSocket.off("presence:updated", onSocialUpdated);
      multiplayerSocket.off("wallet:updated", onSocialUpdated);
      multiplayerSocket.off("shop:updated", onSocialUpdated);
    };
  }, [accountId, view, reloadKey]);

  useEffect(() => {
    if (!accountId || view !== "friends" || searchQuery.length < 2) return undefined;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const response = await requestRoomEvent("friends:search", { query: searchQuery, limit: 20 });
        if (active) {
          setSearchResults(response.players);
          setSearchError("");
        }
      } catch (requestError) {
        if (active) setSearchError(requestError.message);
      } finally {
        if (active) setSearchLoading(false);
      }
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [accountId, view, searchQuery, reloadKey]);

  const runFriendAction = async (busyKey, eventName, payload) => {
    setBusyId(busyKey);
    setError("");
    setSearchError("");
    try {
      await requestRoomEvent(eventName, payload);
      setReloadKey((key) => key + 1);
    } catch (requestError) {
      setError(requestError.message);
      setSearchError(requestError.message);
    } finally {
      setBusyId(null);
    }
  };

  const inviteFriend = async (player) => {
    const playerId = player.id ?? player.playerId;
    const key = `invite-${playerId}`;
    setBusyId(key);
    setError("");
    try {
      await onInviteFriend(playerId, selectedGameId);
    } catch (inviteError) {
      setError(inviteError.message);
    } finally {
      setBusyId(null);
    }
  };

  if (!account) {
    return (
      <div className="section-panel social-empty">
        {view === "friends" ? <Users /> : <Clock3 />}
        <h3>Sign in to continue</h3>
        <p>{view === "friends" ? "Build your friends list and play together." : "Your completed match history is saved with your account."}</p>
        <button type="button" className="create" onClick={onNeedAccount}>Go to account</button>
      </div>
    );
  }

  const data = loadedData.accountId === accountId ? loadedData.payload : null;
  if (!data && !error) {
    return <div className="section-panel social-empty"><span className="loading-dot" /><p>Loading {view === "friends" ? "friends" : "match history"}…</p></div>;
  }

  if (view === "history") {
    const showingCoins = historyTab === "coins";
    return (
      <div className="section-panel social-panel">
        <div className="social-heading">
          <div><span className="eyebrow">YOUR RECORD</span><h3>{showingCoins ? "Coin history" : "Match history"}</h3></div>
          <span className="history-wallet"><Coins size={14} /> {(data?.wallet?.balance ?? account.coins ?? 0).toLocaleString()} coins</span>
        </div>
        <div className="history-tabs" role="tablist" aria-label="History type">
          <button type="button" role="tab" aria-selected={!showingCoins} className={!showingCoins ? "active" : ""} onClick={() => setHistoryTab("matches")}>Matches</button>
          <button type="button" role="tab" aria-selected={showingCoins} className={showingCoins ? "active" : ""} onClick={() => setHistoryTab("coins")}><Coins size={14} /> Coins</button>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {showingCoins
          ? data?.transactions.length
            ? <div className="coin-history-list">{data.transactions.map((transaction) => <CoinTransactionRow key={transaction.id} transaction={transaction} />)}</div>
            : <div className="social-empty compact"><Coins /><h3>No coin rewards yet</h3><p>Win a completed ranked match to earn 50 coins. A draw earns 10 coins.</p></div>
          : data?.matches.length
            ? <div className="history-list">{data.matches.map((match) => <MatchRow key={match.id} match={match} onOpenProfile={onOpenProfile} />)}</div>
            : <div className="social-empty compact"><Clock3 /><h3>No completed matches yet</h3><p>Sign in on both seats before playing Tic Tac Toe or Connect 4 to save ranked results.</p></div>}
      </div>
    );
  }

  const doRequest = (player) => runFriendAction(player.id, "friends:request", { playerId: player.id });
  const renderSearchAction = (player) => {
    if (player.friendship === "accepted") {
      return <button type="button" className="secondary-button small-action" onClick={() => inviteFriend(player)} disabled={!player.online || player.activity?.isPlaying || busyId === `invite-${player.id}`}><Play size={13} /> Invite</button>;
    }
    if (player.friendship === "outgoing") {
      return <button type="button" className="secondary-button small-action" onClick={() => runFriendAction(player.requestId ?? player.id, "friends:cancel", { requestId: player.requestId })}>Cancel request</button>;
    }
    if (player.friendship === "incoming") {
      return <div className="friend-row-actions"><button type="button" className="create small-action" onClick={() => runFriendAction(player.requestId ?? player.id, "friends:accept", { requestId: player.requestId })}>Accept</button><button type="button" className="secondary-button small-action" onClick={() => runFriendAction(`decline-${player.id}`, "friends:decline", { requestId: player.requestId })}>Decline</button></div>;
    }
    return <button type="button" className="create small-action" onClick={() => doRequest(player)} disabled={busyId === player.id}><UserPlus size={13} /> Add friend</button>;
  };

  return (
    <div className="section-panel social-panel">
      <div className="social-heading"><div><span className="eyebrow">YOUR COMMUNITY</span><h3>Friends</h3></div><span>{data?.friends.length ?? 0} friends</span></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="friend-search-tools">
        <label className="friend-search-input"><Search size={17} /><input value={searchInput} onChange={(event) => { setSearchInput(event.target.value); setSearchError(""); setSearchLoading(event.target.value.trim().length >= 2); }} placeholder="Search players by username" aria-label="Search players by username" /></label>
        <label className="friend-game-select"><span>Invite game · currently playable</span><select value={selectedGameId} onChange={(event) => setSelectedGameId(event.target.value)}>{inviteGames.map((game) => <option key={game.id} value={game.id}>{game.name}</option>)}</select></label>
      </div>
      {searchQuery.length >= 2 && (
        <section className="friend-section friend-search-section">
          <h4>Player search</h4>
          {searchError && <p className="form-error" role="alert">{searchError}</p>}
          {searchLoading ? <p className="muted-copy">Searching players…</p> : searchResults.length ? (
            <div className="friend-list">{searchResults.map((player) => (
              <div className="friend-row" key={player.id}>
                <FriendPerson player={player} onOpenProfile={onOpenProfile} />
                <div className="friend-row-actions">{renderSearchAction(player)}</div>
              </div>
            ))}</div>
          ) : <p className="muted-copy">No players found for “{searchQuery}”.</p>}
        </section>
      )}
      <div className="friend-content">
        <section className="friend-section">
          <h4>Incoming requests <span>{data?.incoming.length ?? 0}</span></h4>
          {data?.incoming.length ? data.incoming.map((request) => (
            <div className="friend-row" key={request.requestId}>
              <FriendPerson player={request} onOpenProfile={onOpenProfile} />
              <div className="friend-row-actions">
                <button type="button" className="create small-action" disabled={busyId === request.requestId} onClick={() => runFriendAction(request.requestId, "friends:accept", { requestId: request.requestId })}><UserPlus size={13} /> Accept</button>
                <button type="button" className="secondary-button small-action" disabled={busyId === `decline-${request.requestId}`} onClick={() => runFriendAction(`decline-${request.requestId}`, "friends:decline", { requestId: request.requestId })}>Decline</button>
              </div>
            </div>
          )) : <p className="muted-copy">No incoming requests.</p>}
        </section>

        <section className="friend-section">
          <h4>Sent requests <span>{data?.outgoing.length ?? 0}</span></h4>
          {data?.outgoing.length ? data.outgoing.map((request) => (
            <div className="friend-row" key={request.requestId}>
              <FriendPerson player={request} onOpenProfile={onOpenProfile} />
              <button type="button" className="secondary-button small-action" disabled={busyId === request.requestId} onClick={() => runFriendAction(request.requestId, "friends:cancel", { requestId: request.requestId })}><X size={13} /> Cancel</button>
            </div>
          )) : <p className="muted-copy">No sent requests.</p>}
        </section>

        <section className="friend-section">
          <h4>Friends <span>{data?.friends.length ?? 0}</span></h4>
          {data?.friends.length ? data.friends.map((friend) => (
            <div className="friend-row" key={friend.friendshipId}>
              <FriendPerson player={friend} onOpenProfile={onOpenProfile} />
              <div className="friend-row-actions">
                <button type="button" className="create small-action" disabled={!friend.online || friend.activity?.isPlaying || busyId === `invite-${friend.id}`} title={friend.activity?.isPlaying ? `Already playing ${friend.activity.gameName}` : friend.online ? "Invite to a room" : "Friend is offline"} onClick={() => inviteFriend(friend)}>
                  <Play size={13} />{friend.activity?.isPlaying ? "Playing" : "Play"}
                </button>
                <button type="button" className="icon-button remove-friend" title={`Remove ${friend.username}`} aria-label={`Remove ${friend.username}`} disabled={busyId === friend.friendshipId} onClick={() => runFriendAction(friend.friendshipId, "friends:remove", { friendshipId: friend.friendshipId })}><UserRoundX size={16} /></button>
              </div>
            </div>
          )) : <div className="social-empty compact"><Users /><p>No friends yet. Search for a username above to connect.</p></div>}
        </section>
        <div className="friends-tip"><UserPlus size={15} /> Search players by username, then open a profile or send a request.</div>
      </div>
    </div>
  );
}
