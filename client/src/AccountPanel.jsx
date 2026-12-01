import { useState } from "react";
import { Coins, LogOut, ShieldCheck, UserRound } from "lucide-react";
import { requestRoomEvent } from "./multiplayer/socket.js";

function PlayerAvatar({ player, className = "player-avatar" }) {
  const initials = player?.username?.slice(0, 2).toUpperCase() || "?";
  const customization = player?.customization ?? {};
  const avatar = customization["player-avatar"] ?? customization["animated-avatar"] ?? customization["player-icon"];
  const frame = customization["profile-frame"];
  const badge = customization["player-badge"];
  const icon = avatar?.icon ?? initials;
  if (avatar || frame || badge || customization["player-icon"]) {
    return (
      <span
        className={`player-avatar-custom-shell ${className}${avatar?.animated ? " animated" : ""}`}
        style={{ "--cosmetic-bg": avatar?.background ?? "linear-gradient(145deg,#7785b7,#30344e)", "--cosmetic-accent": frame?.accent ?? avatar?.accent ?? "#c5c9ed" }}
        aria-label={`${player?.username ?? "Player"}'s avatar${badge ? `, ${badge.name} badge` : ""}`}
        title={badge?.name}
      >
        {player?.avatarUrl
          ? <img className="player-avatar-custom-image" src={player.avatarUrl} alt="" />
          : <span className="player-avatar-custom-art">{icon}</span>}
        {customization["player-icon"] && avatar && <i className="player-avatar-icon-mark">{customization["player-icon"].icon}</i>}
        {badge && <i className="player-avatar-badge" title={badge.name}>{badge.icon}</i>}
      </span>
    );
  }
  return player?.avatarUrl
    ? <img className={className} src={player.avatarUrl} alt={`${player.username}'s avatar`} />
    : <span className={`${className} player-avatar-fallback`} aria-label={`${player?.username ?? "Player"} avatar`}>{initials}</span>;
}

export { PlayerAvatar };

export default function AccountPanel({ account, onAuthenticated, onLogout, busy = false }) {
  const [mode, setMode] = useState("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const response = await requestRoomEvent(mode === "register" ? "auth:register" : "auth:login", {
        username,
        password,
      });
      onAuthenticated(response.token, response.player);
      setPassword("");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSubmitting(false);
    }
  };

  if (account) {
    return (
      <div className="section-panel account-panel">
        <div className="account-heading">
          <PlayerAvatar player={account} className="player-avatar player-avatar-large" />
          <div>
            <span className="eyebrow">SIGNED IN</span>
            <h3>{account.username}</h3>
          </div>
        </div>
        <div className="account-wallet"><Coins size={18} /><div><span>COIN BALANCE</span><strong>{(account.coins ?? 0).toLocaleString()}</strong></div></div>
        <div className="account-note"><ShieldCheck size={17} /> Ranked matches are saved to this account.</div>
        <p className="account-copy">Only results completed by the game server count toward your rankings.</p>
        <button type="button" className="leave-room-button" onClick={onLogout} disabled={busy}>
          <LogOut size={16} /> Sign out
        </button>
      </div>
    );
  }

  return (
    <div className="section-panel account-panel">
      <div className="account-heading">
        <span className="player-avatar player-avatar-large player-avatar-fallback"><UserRound size={25} /></span>
        <div>
          <span className="eyebrow">PLAYER ACCOUNT</span>
          <h3>{mode === "register" ? "Create your account" : "Welcome back"}</h3>
        </div>
      </div>
      <p className="account-copy">Sign in to save match results, build your rankings, and connect with friends. You can still play as a guest.</p>
      <form className="account-form" onSubmit={submit}>
        <label htmlFor="account-username">Username</label>
        <input
          id="account-username"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          autoComplete="username"
          minLength={3}
          maxLength={20}
          pattern="[A-Za-z0-9_]{3,20}"
          placeholder="Your username"
          required
        />
        <label htmlFor="account-password">Password</label>
        <input
          id="account-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete={mode === "register" ? "new-password" : "current-password"}
          minLength={mode === "register" ? 10 : undefined}
          maxLength={128}
          placeholder={mode === "register" ? "At least 10 characters" : "Your password"}
          required
        />
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="create" disabled={submitting || busy}>
          {submitting ? "Working…" : mode === "register" ? "Create account" : "Sign in"}
        </button>
      </form>
      <button
        className="text-button"
        type="button"
        onClick={() => {
          setError("");
          setMode(mode === "register" ? "login" : "register");
        }}
      >
        {mode === "register" ? "Already have an account? Sign in" : "New to OFFAZGAME? Create an account"}
      </button>
    </div>
  );
}
