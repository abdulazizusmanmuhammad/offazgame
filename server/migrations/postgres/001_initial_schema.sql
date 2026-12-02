CREATE TABLE IF NOT EXISTS public.players (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_key TEXT NOT NULL UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  avatar_url TEXT,
  last_seen_at BIGINT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.sessions (
  token_hash TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_player_idx ON public.sessions(player_id);

CREATE TABLE IF NOT EXISTS public.friendships (
  id TEXT PRIMARY KEY,
  player_low_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  player_high_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  receiver_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending', 'accepted', 'declined', 'cancelled', 'removed')),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  accepted_at BIGINT,
  UNIQUE(player_low_id, player_high_id),
  CHECK(player_low_id COLLATE "C" < player_high_id COLLATE "C"),
  CHECK(sender_id <> receiver_id),
  CHECK((sender_id = player_low_id AND receiver_id = player_high_id)
    OR (sender_id = player_high_id AND receiver_id = player_low_id))
);
CREATE INDEX IF NOT EXISTS friendships_players_idx ON public.friendships(player_low_id, player_high_id, status);

CREATE TABLE IF NOT EXISTS public.matches (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  finished_at BIGINT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('won', 'draw')),
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS matches_finished_idx ON public.matches(finished_at, game_id);

CREATE TABLE IF NOT EXISTS public.match_players (
  match_id TEXT NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  opponent_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK(outcome IN ('win', 'loss', 'draw')),
  points BIGINT NOT NULL CHECK(points IN (0, 5, 20)),
  PRIMARY KEY(match_id, player_id),
  CHECK(player_id <> opponent_id)
);
CREATE INDEX IF NOT EXISTS match_players_player_idx ON public.match_players(player_id, match_id);

CREATE TABLE IF NOT EXISTS public.ranking_totals (
  player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  scope_id TEXT NOT NULL,
  wins BIGINT NOT NULL DEFAULT 0,
  losses BIGINT NOT NULL DEFAULT 0,
  draws BIGINT NOT NULL DEFAULT 0,
  matches BIGINT NOT NULL DEFAULT 0,
  points BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY(player_id, scope_id)
);

CREATE TABLE IF NOT EXISTS public.ranking_history (
  match_id TEXT NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  scope_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('win', 'loss', 'draw')),
  points_awarded BIGINT NOT NULL CHECK(points_awarded IN (0, 5, 20)),
  points_after BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY(match_id, player_id, scope_id)
);
CREATE INDEX IF NOT EXISTS ranking_history_player_idx ON public.ranking_history(player_id, created_at);

CREATE TABLE IF NOT EXISTS public.coin_wallets (
  player_id TEXT PRIMARY KEY REFERENCES public.players(id) ON DELETE CASCADE,
  balance BIGINT NOT NULL DEFAULT 0 CHECK(balance >= 0),
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS coin_wallets_balance_idx ON public.coin_wallets(balance DESC, player_id);

CREATE TABLE IF NOT EXISTS public.coin_transactions (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  coins BIGINT NOT NULL CHECK(coins IN (10, 50)),
  reason TEXT NOT NULL CHECK(reason IN ('match_win', 'match_draw')),
  balance_after BIGINT NOT NULL CHECK(balance_after >= 0),
  created_at BIGINT NOT NULL,
  UNIQUE(match_id, player_id)
);
CREATE INDEX IF NOT EXISTS coin_transactions_player_idx ON public.coin_transactions(player_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.player_inventory (
  player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  purchased_at BIGINT NOT NULL,
  PRIMARY KEY(player_id, item_id)
);
CREATE INDEX IF NOT EXISTS player_inventory_player_idx ON public.player_inventory(player_id, purchased_at DESC);

CREATE TABLE IF NOT EXISTS public.player_equipped_items (
  player_id TEXT NOT NULL,
  category TEXT NOT NULL,
  item_id TEXT NOT NULL,
  equipped_at BIGINT NOT NULL,
  PRIMARY KEY(player_id, category),
  FOREIGN KEY(player_id, item_id) REFERENCES public.player_inventory(player_id, item_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.coin_economy_transactions (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  item_id TEXT,
  delta BIGINT NOT NULL CHECK(delta <> 0),
  reason TEXT NOT NULL CHECK(reason IN ('shop_purchase', 'daily_challenge', 'milestone_reward')),
  source_key TEXT NOT NULL,
  balance_after BIGINT NOT NULL CHECK(balance_after >= 0),
  created_at BIGINT NOT NULL,
  UNIQUE(player_id, source_key)
);
CREATE INDEX IF NOT EXISTS coin_economy_player_idx ON public.coin_economy_transactions(player_id, created_at DESC);