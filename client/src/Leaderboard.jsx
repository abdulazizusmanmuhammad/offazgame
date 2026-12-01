import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Coins, Search, Trophy, Users } from "lucide-react";
import { multiplayerSocket, requestRoomEvent } from "./multiplayer/socket.js";
import { gameName, games } from "./gameList.js";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./Leaderboard.css";

const PAGE_SIZE = 20;

function LeaderboardRow({ player, currentPlayer, onOpenProfile, rankingMode }) {
  const isCurrentPlayer = currentPlayer?.id === player.id;
  return (
    <tr className={isCurrentPlayer ? "leaderboard-current-player" : ""}>
      <td><span className={`rank-badge rank-${player.position <= 3 ? player.position : "other"}`}>{player.position}</span></td>
      <td>
        <button className="leaderboard-player" type="button" onClick={() => onOpenProfile(player.id)}>
          <PlayerAvatar player={player} />
          <span>{player.username}{isCurrentPlayer && <small>YOU</small>}</span>
        </button>
      </td>
      {rankingMode === "coins" ? (
        <td className="coins-cell"><Coins size={14} />{player.coins.toLocaleString()}</td>
      ) : (
        <>
          <td>{player.wins}</td>
          <td>{player.losses}</td>
          <td>{player.draws}</td>
          <td>{player.matches}</td>
          <td>{player.winPercentage}%</td>
          <td className="points-cell">{player.points.toLocaleString()}</td>
          <td className="coins-cell"><Coins size={13} />{player.coins.toLocaleString()}</td>
        </>
      )}
    </tr>
  );
}

function Podium({ entries, onOpenProfile, rankingMode }) {
  if (entries.length < 3) return null;
  const ranked = [entries[1], entries[0], entries[2]];
  return (
    <div className="leaderboard-podium" aria-label="Top three players">
      {ranked.map((player) => (
        <button
          className={`podium-player podium-place-${player.position}`}
          key={player.id}
          type="button"
          onClick={() => onOpenProfile(player.id)}
        >
          <span className={`rank-badge rank-${player.position}`}>{player.position}</span>
          <PlayerAvatar player={player} className="player-avatar podium-avatar" />
          <strong>{player.username}</strong>
          <span>{rankingMode === "coins" ? `${player.coins.toLocaleString()} coins` : `${player.points.toLocaleString()} pts`}</span>
        </button>
      ))}
    </div>
  );
}

export default function Leaderboard({ account, onNeedAccount, onOpenProfile }) {
  const [rankingMode, setRankingMode] = useState("performance");
  const [gameId, setGameId] = useState("global");
  const [period, setPeriod] = useState("all-time");
  const [friendsOnly, setFriendsOnly] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setError("");
      try {
        const response = rankingMode === "coins"
          ? await requestRoomEvent("coins:leaderboard", { search, page, pageSize: PAGE_SIZE })
          : await requestRoomEvent("leaderboard:get", {
            gameId,
            period,
            friendsOnly,
            search,
            page,
            pageSize: PAGE_SIZE,
          });
        if (active) setData(response.leaderboard);
      } catch (requestError) {
        if (active) {
          setData(null);
          setError(requestError.message);
        }
      }
    };
    load();
    const updateEvent = rankingMode === "coins" ? "coins:leaderboard:updated" : "leaderboard:updated";
    const onUpdate = () => setReloadKey((key) => key + 1);
    const onCosmeticUpdate = () => setReloadKey((key) => key + 1);
    multiplayerSocket.on(updateEvent, onUpdate);
    multiplayerSocket.on("player:customization:updated", onCosmeticUpdate);
    return () => {
      active = false;
      multiplayerSocket.off(updateEvent, onUpdate);
      multiplayerSocket.off("player:customization:updated", onCosmeticUpdate);
    };
  }, [rankingMode, gameId, period, friendsOnly, search, page, account?.id, reloadKey]);

  const changeFriendsOnly = (checked) => {
    if (checked && !account) {
      onNeedAccount();
      return;
    }
    setPage(1);
    setFriendsOnly(checked);
  };

  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const entries = data?.entries ?? [];

  return (
    <div className="section-panel leaderboard-panel">
      <div className="ranking-mode-switch" role="tablist" aria-label="Leaderboard type">
        <button type="button" role="tab" aria-selected={rankingMode === "performance"} className={rankingMode === "performance" ? "active" : ""} onClick={() => { setRankingMode("performance"); setPage(1); }}>
          <Trophy size={15} /> Match performance
        </button>
        <button type="button" role="tab" aria-selected={rankingMode === "coins"} className={rankingMode === "coins" ? "active" : ""} onClick={() => { setRankingMode("coins"); setPage(1); }}>
          <Coins size={15} /> Coin leaderboard
        </button>
      </div>

      <div className="leaderboard-toolbar">
        {rankingMode === "performance" && (
          <>
            <label className="leaderboard-filter">
              <span>Ranking</span>
              <select value={gameId} onChange={(event) => { setGameId(event.target.value); setPage(1); }}>
                <option value="global">Global</option>
                {games.map((game) => <option key={game.id} value={game.id}>{game.name}</option>)}
              </select>
            </label>
            <label className="leaderboard-filter">
              <span>Period</span>
              <select value={period} onChange={(event) => { setPeriod(event.target.value); setPage(1); }}>
                <option value="all-time">All time</option>
                <option value="weekly">This week</option>
                <option value="monthly">This month</option>
              </select>
            </label>
          </>
        )}
        <label className="leaderboard-search">
          <Search size={16} />
          <input value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Search username" aria-label="Search players by username" />
        </label>
        {rankingMode === "performance" && (
          <label className={`friends-filter ${friendsOnly ? "selected" : ""}`}>
            <input type="checkbox" checked={friendsOnly} onChange={(event) => changeFriendsOnly(event.target.checked)} />
            <Users size={15} /> Friends
          </label>
        )}
      </div>

      <div className="ranking-caption">
        <div>{rankingMode === "coins" ? <Coins size={17} /> : <Trophy size={17} />}<span>{rankingMode === "coins" ? "Coin leaderboard" : gameId === "global" ? "Global leaderboard" : `${gameName(gameId)} leaderboard`}</span></div>
        <span>{rankingMode === "coins" ? "Win +50 coins · Draw +10 coins · Loss +0" : "Win +20 · Draw +5 · Loss +0"}</span>
      </div>

      {error ? (
        <div className="leaderboard-empty"><Trophy /><h3>{friendsOnly && !account ? "Sign in to see friends" : "Leaderboard unavailable"}</h3><p>{error}</p></div>
      ) : !data ? (
        <div className="leaderboard-empty"><span className="loading-dot" /><p>Loading rankings…</p></div>
      ) : data.total === 0 ? (
        <div className="leaderboard-empty">
          {rankingMode === "coins" ? <Coins /> : <Trophy />}
          <h3>{search ? "No players found" : rankingMode === "coins" ? "No registered players yet" : "No ranked matches yet"}</h3>
          <p>{search ? "Try a different username." : rankingMode === "coins" ? "Player coin balances will appear here." : "Completed matches between signed-in players will appear here."}</p>
          {data.periodStart && <small>Period starts {new Date(data.periodStart).toLocaleDateString()}</small>}
        </div>
      ) : (
        <>
          {page === 1 && !search && entries.length >= 3 && (
            <Podium entries={entries.slice(0, 3)} onOpenProfile={onOpenProfile} rankingMode={rankingMode} />
          )}
          <div className="leaderboard-table-wrap">
            <table className="leaderboard-table">
              {rankingMode === "coins" ? (
                <thead><tr><th>Rank</th><th>Player</th><th>Coin balance</th></tr></thead>
              ) : (
                <thead><tr><th>Rank</th><th>Player</th><th>Wins</th><th>Losses</th><th>Draws</th><th>Matches</th><th>Win %</th><th>Points</th><th>Coins</th></tr></thead>
              )}
              <tbody>{entries.map((player) => <LeaderboardRow key={`${player.id}-${player.position}`} player={player} currentPlayer={data.currentPlayer} onOpenProfile={onOpenProfile} rankingMode={rankingMode} />)}</tbody>
            </table>
          </div>
          <div className="leaderboard-footer">
            <span>{data.total.toLocaleString()} player{data.total === 1 ? "" : "s"} · {account && data.currentPlayer ? `Your ${rankingMode === "coins" ? "coin " : ""}rank #${data.currentPlayer.position}` : "Sign in to track your rank"}</span>
            <div>
              <button type="button" className="page-button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1}><ChevronLeft size={16} /> Previous</button>
              <span>Page {page} of {totalPages}</span>
              <button type="button" className="page-button" onClick={() => setPage((current) => Math.min(totalPages, current + 1))} disabled={page >= totalPages}><ChevronRight size={16} /> Next</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
