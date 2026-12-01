import { useCallback, useEffect, useMemo, useState } from "react";
import { BadgeCheck, Check, Coins, LockKeyhole, Package, ShoppingBag, Sparkles, Store } from "lucide-react";
import { multiplayerSocket, requestRoomEvent } from "./multiplayer/socket.js";
import "./CoinShop.css";

function ItemArt({ item }) {
  return <div className={`shop-item-art${item.animated ? " animated" : ""}`} style={{ "--item-bg": item.background, "--item-accent": item.accent }}><span>{item.icon}</span><i /></div>;
}

function RewardCard({ reward, type, pending, onClaim }) {
  const ready = reward.available;
  const percentage = Math.min(100, Math.round((reward.progress / reward.target) * 100));
  return (
    <article className={`shop-reward-card ${ready ? "ready" : ""}`}>
      <div className="shop-reward-top"><span className="shop-reward-icon">{type === "daily" ? "✦" : "🏅"}</span><span className="shop-reward-amount"><Coins size={13} /> {reward.reward}</span></div>
      <strong>{reward.title}</strong>
      <p>{reward.description}</p>
      <div className="shop-progress"><span style={{ width: `${percentage}%` }} /></div>
      <div className="shop-reward-bottom"><span>{Math.min(reward.progress, reward.target)} / {reward.target}</span>
        {reward.claimed ? <span className="shop-claimed"><Check size={13} /> Claimed</span>
          : <button type="button" className="shop-claim-button" disabled={!ready || pending} onClick={() => onClaim(reward)}>{pending ? "Claiming…" : ready ? "Claim" : "In progress"}</button>}
      </div>
    </article>
  );
}

function ShopItemCard({ item, onBuy, onEquip, busy }) {
  const owned = item.owned;
  return (
    <article className={`shop-item-card rarity-${item.rarity.toLowerCase()}${item.equipped ? " is-equipped" : ""}`}>
      <div className="shop-item-visual">
        <ItemArt item={item} />
        <span className={`shop-rarity rarity-${item.rarity.toLowerCase()}`}>{item.rarity}</span>
        {item.equipped && <span className="shop-equipped-tag"><Check size={11} /> Equipped</span>}
      </div>
      <div className="shop-item-copy"><span>{item.categoryLabel}</span><h3>{item.name}</h3><p>{item.description}</p></div>
      <div className="shop-item-actions">
        {owned ? (
          <button type="button" className={item.equipped ? "shop-equipped-button" : "shop-equip-button"} onClick={() => onEquip(item)} disabled={item.equipped || busy}>
            {item.equipped ? <><BadgeCheck size={15} /> Equipped</> : <><Sparkles size={15} /> Equip</>}
          </button>
        ) : (
          <button type="button" className="shop-buy-button" onClick={() => onBuy(item)} disabled={busy}>
            <Coins size={15} /> {item.price.toLocaleString()}
          </button>
        )}
      </div>
    </article>
  );
}

export default function CoinShop({ account, onNeedAccount }) {
  const accountId = account?.id;
  const [loadedShop, setLoadedShop] = useState({ accountId: null, shop: null });
  const shop = loadedShop.accountId === accountId ? loadedShop.shop : null;
  const [mode, setMode] = useState("shop");
  const [category, setCategory] = useState("all");
  const [confirmItem, setConfirmItem] = useState(null);
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    if (!accountId) return;
    try {
      const response = await requestRoomEvent("shop:get", {});
      setLoadedShop({ accountId, shop: response.shop });
      setError("");
    } catch (requestError) {
      setError(requestError.message);
    }
  }, [accountId]);

  useEffect(() => {
    if (!accountId) return undefined;
    let active = true;
    const load = async () => {
      try {
        const response = await requestRoomEvent("shop:get", {});
        if (active) {
          setLoadedShop({ accountId, shop: response.shop });
          setError("");
        }
      } catch (requestError) {
        if (active) setError(requestError.message);
      }
    };
    void load();
    const onUpdated = () => { void refresh(); };
    multiplayerSocket.on("shop:updated", onUpdated);
    multiplayerSocket.on("wallet:updated", onUpdated);
    return () => {
      active = false;
      multiplayerSocket.off("shop:updated", onUpdated);
      multiplayerSocket.off("wallet:updated", onUpdated);
    };
  }, [accountId, refresh]);

  const items = useMemo(() => (shop?.catalog ?? []).map((item) => ({
    ...item,
    categoryLabel: shop?.categories.find(({ id }) => id === item.category)?.label ?? item.category,
  })), [shop]);
  const visibleItems = items.filter((item) => (category === "all" || item.category === category)
    && (mode === "shop" ? !item.owned : item.owned));
  const ownedCount = shop?.inventory.length ?? 0;
  const wallet = shop?.wallet?.balance ?? account?.coins ?? 0;

  const buy = async () => {
    if (!confirmItem) return;
    setBusyKey(confirmItem.id);
    setError("");
    setNotice("");
    try {
      await requestRoomEvent("shop:purchase", { itemId: confirmItem.id });
      setConfirmItem(null);
      setNotice(`${confirmItem.name} added to your inventory.`);
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyKey("");
    }
  };

  const equip = async (item) => {
    setBusyKey(item.id);
    setError("");
    setNotice("");
    try {
      await requestRoomEvent("shop:equip", { itemId: item.id });
      setNotice(`${item.name} equipped.`);
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyKey("");
    }
  };

  const claim = async (reward, type) => {
    const key = `${type}:${reward.id}`;
    setBusyKey(key);
    setError("");
    setNotice("");
    try {
      await requestRoomEvent(type === "daily" ? "shop:challenge:claim" : "shop:milestone:claim",
        type === "daily" ? { challengeId: reward.id } : { milestoneId: reward.id });
      setNotice(`${reward.reward} coins added to your wallet.`);
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyKey("");
    }
  };

  if (!account) {
    return (
      <div className="section-panel coin-shop-panel shop-sign-in">
        <div className="shop-hero-icon"><Store size={26} /></div><span className="eyebrow">OFFAZGAME MARKET</span>
        <h3>Sign in to open the Coin Shop</h3><p>Your earned coins and cosmetic inventory are saved to your OFFAZGAME account.</p>
        <button type="button" className="create" onClick={onNeedAccount}>Sign in or create account</button>
      </div>
    );
  }

  return (
    <section className="section-panel coin-shop-panel" aria-labelledby="coin-shop-title">
      <div className="shop-hero">
        <div className="shop-hero-copy"><span className="eyebrow">OFFAZGAME MARKET</span><h3 id="coin-shop-title">Coin Shop</h3><p>Make your player card yours with cosmetics earned from real matches.</p></div>
        <div className="shop-wallet"><span><Coins size={15} /> YOUR COINS</span><strong>{wallet.toLocaleString()}</strong><small>Earn coins by playing and winning.</small></div>
      </div>

      <div className="shop-reward-section">
        <div className="shop-section-heading"><div><span className="eyebrow">PLAY AND EARN</span><h3>Daily challenges</h3></div><span>Resets at 00:00 UTC</span></div>
        <div className="shop-reward-grid">{(shop?.dailyChallenges ?? []).map((reward) => <RewardCard key={reward.id} reward={reward} type="daily" pending={busyKey === `daily:${reward.id}`} onClaim={(item) => claim(item, "daily")} />)}</div>
        <div className="shop-section-heading shop-milestone-heading"><div><span className="eyebrow">LONG-TERM PROGRESS</span><h3>Milestones</h3></div><span>Earned from completed ranked matches</span></div>
        <div className="shop-reward-grid">{(shop?.milestones ?? []).map((reward) => <RewardCard key={reward.id} reward={reward} type="milestone" pending={busyKey === `milestone:${reward.id}`} onClaim={(item) => claim(item, "milestone")} />)}</div>
      </div>

      <div className="shop-toolbar">
        <div className="shop-tabs" role="tablist" aria-label="Shop and inventory">
          <button type="button" role="tab" aria-selected={mode === "shop"} className={mode === "shop" ? "active" : ""} onClick={() => setMode("shop")}><ShoppingBag size={15} /> Shop</button>
          <button type="button" role="tab" aria-selected={mode === "inventory"} className={mode === "inventory" ? "active" : ""} onClick={() => setMode("inventory")}><Package size={15} /> Inventory <span>{ownedCount}</span></button>
        </div>
        <div className="shop-category-list" aria-label="Shop categories">
          <button type="button" className={category === "all" ? "active" : ""} onClick={() => setCategory("all")}>All</button>
          {(shop?.categories ?? []).map((item) => <button type="button" key={item.id} className={category === item.id ? "active" : ""} onClick={() => setCategory(item.id)}>{item.label}</button>)}
        </div>
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="shop-notice" role="status"><Check size={15} /> {notice}</p>}
      {!shop ? <div className="shop-loading"><span className="loading-dot" /><p>Loading your shop…</p></div> : visibleItems.length ? (
        <div className="shop-item-grid">{visibleItems.map((item) => <ShopItemCard key={item.id} item={item} onBuy={setConfirmItem} onEquip={equip} busy={busyKey !== ""} />)}</div>
      ) : (
        <div className="shop-empty"><Package size={25} /><h3>{mode === "inventory" ? "No cosmetics in this category yet" : "You own every item in this category"}</h3><p>{mode === "inventory" ? "Shop for an item and it will stay in your inventory." : "Choose another category to browse more cosmetics."}</p></div>
      )}

      {mode === "inventory" && shop && (
        <div className="shop-locked-section"><div><LockKeyhole size={16} /><strong>Locked items</strong><span>Cosmetics you have not unlocked yet</span></div>
          <div className="shop-locked-list">{items.filter((item) => !item.owned && (category === "all" || item.category === category)).map((item) => <span key={item.id}><span>{item.icon}</span>{item.name}<b>{item.price} coins</b></span>)}</div>
        </div>
      )}

      {confirmItem && (
        <div className="shop-confirm-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setConfirmItem(null)}>
          <section className="shop-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="shop-confirm-title">
            <button type="button" className="shop-dialog-close" onClick={() => setConfirmItem(null)} aria-label="Cancel purchase">×</button>
            <ItemArt item={confirmItem} /><span className="eyebrow">PURCHASE ITEM</span><h3 id="shop-confirm-title">{confirmItem.name}</h3><p>{confirmItem.description}</p>
            <div className="shop-confirm-cost"><span>Cost</span><strong><Coins size={16} /> {confirmItem.price.toLocaleString()}</strong><small>Balance after purchase: {Math.max(0, wallet - confirmItem.price).toLocaleString()}</small></div>
            {wallet < confirmItem.price && <p className="form-error">You need {(confirmItem.price - wallet).toLocaleString()} more coins.</p>}
            <div className="shop-confirm-actions"><button type="button" className="secondary-button" onClick={() => setConfirmItem(null)}>Cancel</button><button type="button" className="create" onClick={buy} disabled={busyKey === confirmItem.id || wallet < confirmItem.price}><Coins size={15} /> {busyKey === confirmItem.id ? "Purchasing…" : "Confirm purchase"}</button></div>
          </section>
        </div>
      )}
    </section>
  );
}
