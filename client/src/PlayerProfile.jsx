import { useCallback, useEffect, useState } from "react";
import { Coins, UserPlus, UserRoundCheck, UserRoundX, X } from "lucide-react";
import { multiplayerSocket, requestRoomEvent } from "./multiplayer/socket.js";
import { gameName } from "./gameList.js";
import { PlayerAvatar } from "./AccountPanel.jsx";

function formatDate(timestamp) {
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export default function PlayerProfile({ playerId, account, onClose, onNeedAccount, onSocialChange }) {
  const [profile, setProfile] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await requestRoomEvent("player:profile", { playerId });
      setError("");
      setProfile(response.profile);
    } catch (requestError) {
      setError(requestError.message);
    }
  }, [playerId]);

  useEffect(() => {
    let active = true;
    requestRoomEvent("player:profile", { playerId })
      .then((response) => {
        if (!active) return;
        setError("");
        setProfile(response.profile);
      })
      .catch((requestError) => {
        if (active) setError(requestError.message);
      });
    return () => { active = false; };
  }, [playerId]);

  useEffect(() => {
    const onSocialUpdated = () => { void refresh(); };
    const onCustomizationUpdated = ({ playerId: updatedPlayerId } = {}) => {
      if (updatedPlayerId === playerId) void refresh();
    };
    multiplayerSocket.on("social:updated", onSocialUpdated);
    multiplayerSocket.on("presence:updated", onSocialUpdated);
    multiplayerSocket.on("player:customization:updated", onCustomizationUpdated);
    return () => {
      multiplayerSocket.off("social:updated", onSocialUpdated);
      multiplayerSocket.off("presence:updated", onSocialUpdated);
      multiplayerSocket.off("player:customization:updated", onCustomizationUpdated);
    };
  }, [playerId, refresh]);

  useEffect(() => {
    if (account?.id !== playerId) return undefined;
    const onWalletUpdated = (wallet) => {
      if (!Number.isInteger(wallet?.balance)) return;
      setProfile((current) => current?.player.id === playerId
        ? { ...current, coins: wallet.balance }
        : current);
    };
    multiplayerSocket.on("wallet:updated", onWalletUpdated);
    return () => multiplayerSocket.off("wallet:updated", onWalletUpdated);
  }, [account?.id, playerId]);

  const visibleProfile = profile?.player.id === playerId ? profile : null;

  const updateFriendship = async (action) => {
    if (!account) {
      onNeedAccount();
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (action === "accept") {
        await requestRoomEvent("friends:accept", { requestId: visibleProfile.friendship.requestId });
      } else if (action === "decline") {
        await requestRoomEvent("friends:decline", { requestId: visibleProfile.friendship.requestId });
      } else if (action === "cancel") {
        await requestRoomEvent("friends:cancel", { requestId: visibleProfile.friendship.requestId });
      } else if (action === "remove") {
        await requestRoomEvent("friends:remove", { friendshipId: visibleProfile.friendship.requestId });
      } else {
        await requestRoomEvent("friends:request", { playerId });
      }
      await refresh();
      onSocialChange?.();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };

  const friendship = visibleProfile?.friendship;

  return (
    <div className="modal" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-content profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-title">
        <button type="button" className="icon-button profile-close" onClick={onClose} aria-label="Close player profile">
          <X size={18} />
        </button>
        {visibleProfile ? (
          <>
            <div className="profile-heading">
              <PlayerAvatar player={visibleProfile.player} className="player-avatar player-avatar-profile" />
              <div>
                <span className="eyebrow">PLAYER PROFILE</span>
                <h2 id="profile-title">{visibleProfile.player.username}</h2>
                <p>{visibleProfile.ranking ? `Global rank #${visibleProfile.ranking}` : "No ranked matches yet"}{visibleProfile.presence ? visibleProfile.presence.online ? " · Online" : " · Offline" : ""}</p>
              </div>
            </div>
            <div className="profile-wallet"><Coins size={18} /><span>Coin balance</span><strong>{visibleProfile.coins.toLocaleString()}</strong></div>
            <div className="profile-cosmetics" aria-label="Equipped player cosmetics">
              <span><b>LV {visibleProfile.level}</b> Level</span>
              {Object.values(visibleProfile.player.customization ?? {}).map((item) => <span key={item.id} title={item.description}>{item.icon} {item.name}</span>)}
              {!Object.keys(visibleProfile.player.customization ?? {}).length && <span>Default look · equip cosmetics in the Coin Shop</span>}
            </div>
            {account?.id !== playerId && (
              <div className="profile-friend-actions">
                {friendship?.status === "accepted" ? (
                  <>
                    <button type="button" className="secondary-button profile-friend-button" disabled><UserRoundCheck size={16} /> Friends</button>
                    <button type="button" className="secondary-button profile-friend-button" disabled={busy} onClick={() => updateFriendship("remove")}><UserRoundX size={15} /> Remove friend</button>
                  </>
                ) : friendship?.status === "incoming" ? (
                  <>
                    <button type="button" className="create profile-friend-button" disabled={busy} onClick={() => updateFriendship("accept")}><UserRoundCheck size={16} /> Accept request</button>
                    <button type="button" className="secondary-button profile-friend-button" disabled={busy} onClick={() => updateFriendship("decline")}><X size={15} /> Decline</button>
                  </>
                ) : friendship?.status === "outgoing" ? (
                  <>
                    <button type="button" className="secondary-button profile-friend-button" disabled><UserRoundCheck size={16} /> Request sent</button>
                    <button type="button" className="secondary-button profile-friend-button" disabled={busy} onClick={() => updateFriendship("cancel")}><X size={15} /> Cancel request</button>
                  </>
                ) : (
                  <button type="button" className="create profile-friend-button" disabled={busy} onClick={() => updateFriendship("add")}><UserPlus size={16} /> Add friend</button>
                )}
              </div>
            )}
            <div className="profile-stat-grid">
              <div><strong>{visibleProfile.totals.matches}</strong><span>Matches</span></div>
              <div><strong>{visibleProfile.totals.wins}</strong><span>Wins</span></div>
              <div><strong>{visibleProfile.totals.losses}</strong><span>Losses</span></div>
              <div><strong>{visibleProfile.totals.draws}</strong><span>Draws</span></div>
              <div><strong>{visibleProfile.totals.winPercentage}%</strong><span>Win rate</span></div>
              <div><strong>{visibleProfile.totals.points}</strong><span>Points</span></div>
              <div><strong>Lv {visibleProfile.level}</strong><span>Level</span></div>
            </div>
            <p className="profile-favourite"><span>Favourite game</span><strong>{visibleProfile.favouriteGameId ? gameName(visibleProfile.favouriteGameId) : "No matches yet"}</strong></p>
            <div className="profile-section">
              <h3>Game statistics</h3>
              {visibleProfile.gameStats.length ? (
                <div className="profile-game-list">
                  {visibleProfile.gameStats.map((stat) => (
                    <div className="profile-game-row" key={stat.gameId}>
                      <strong>{gameName(stat.gameId)}</strong>
                      <span>{stat.wins}W · {stat.losses}L · {stat.draws}D</span>
                      <b>{stat.points} pts</b>
                    </div>
                  ))}
                </div>
              ) : <p className="muted-copy">No game results have been recorded.</p>}
            </div>
            <div className="profile-section">
              <h3>Recent matches</h3>
              {visibleProfile.recentMatches.length ? (
                <div className="profile-game-list">
                  {visibleProfile.recentMatches.slice(0, 8).map((match) => (
                    <div className="profile-match-row" key={match.id}>
                      <span className={`result-pill ${match.outcome}`}>{match.outcome}</span>
                      <span><strong>{gameName(match.gameId)}</strong><small> vs {match.opponentUsername} · {formatDate(match.finishedAt)}</small></span>
                      <b>+{match.points}</b>
                    </div>
                  ))}
                </div>
              ) : <p className="muted-copy">No completed matches yet.</p>}
            </div>
          </>
        ) : (
          <div className="profile-loading"><span className="eyebrow">PLAYER PROFILE</span><p>{error || "Loading profile…"}</p></div>
        )}
        {error && visibleProfile && <p className="form-error" role="alert">{error}</p>}
      </section>
    </div>
  );
}
