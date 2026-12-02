export const SHOP_CATEGORIES = Object.freeze([
  { id: "player-avatar", label: "Player Avatars" },
  { id: "profile-frame", label: "Profile Frames" },
  { id: "player-icon", label: "Player Icons" },
  { id: "animated-avatar", label: "Animated Avatars" },
  { id: "dice-skin", label: "Dice Skins" },
  { id: "board-theme", label: "Game Board Themes" },
  { id: "battleship-fleet", label: "Battleship Fleets" },
  { id: "racing-car", label: "Racing Cars" },
  { id: "chat-emoji", label: "Chat Emojis" },
  { id: "victory-effect", label: "Victory Effects" },
  { id: "player-badge", label: "Player Badges" },
]);

// The server owns this catalog. Clients may request item IDs but cannot set prices or rarity.
export const SHOP_ITEMS = Object.freeze([
  { id: "avatar-arcade-ace", category: "player-avatar", name: "Arcade Ace", description: "A bright pixel champion.", price: 90, rarity: "Common", icon: "🕹️", background: "linear-gradient(145deg,#52e5b2,#116c73)", accent: "#b8ffe1" },
  { id: "avatar-toon-cat", category: "player-avatar", name: "Toon Cat", description: "A playful cartoon competitor.", price: 160, rarity: "Rare", icon: "🐱", background: "linear-gradient(145deg,#ffb45d,#da4d83)", accent: "#fff0bd" },
  { id: "avatar-cyber-nova", category: "player-avatar", name: "Cyber Nova", description: "A neon runner from the future.", price: 260, rarity: "Epic", icon: "🦊", background: "linear-gradient(145deg,#25d8df,#613ee8)", accent: "#c7ffff" },
  { id: "avatar-mech-sentinel", category: "player-avatar", name: "Mech Sentinel", description: "A calm guardian bot.", price: 240, rarity: "Epic", icon: "🤖", background: "linear-gradient(145deg,#a8bed8,#405079)", accent: "#e3f3ff" },
  { id: "avatar-star-mage", category: "player-avatar", name: "Star Mage", description: "A fantasy traveler with a little stardust.", price: 320, rarity: "Epic", icon: "🧙", background: "linear-gradient(145deg,#a76bff,#422b8f)", accent: "#f1d8ff" },
  { id: "avatar-dragon-king", category: "player-avatar", name: "Dragon King", description: "A legendary guardian of the arena.", price: 520, rarity: "Legendary", icon: "🐉", background: "linear-gradient(145deg,#ffbd50,#b33568)", accent: "#fff0a6" },
  { id: "animated-fox-spark", category: "animated-avatar", name: "Spark Fox", description: "A lively fox with a pulsing aura.", price: 440, rarity: "Epic", icon: "🦊", background: "linear-gradient(145deg,#ff9a56,#a52d83)", accent: "#ffe0a9", animated: true },
  { id: "animated-neon-ghost", category: "animated-avatar", name: "Neon Ghost", description: "A friendly animated arcade spirit.", price: 560, rarity: "Legendary", icon: "👻", background: "linear-gradient(145deg,#6af3e6,#6257ec)", accent: "#e4fffc", animated: true },

  { id: "frame-copper", category: "profile-frame", name: "Copper Circuit", description: "Warm metal with a clean edge.", price: 80, rarity: "Common", icon: "◉", background: "linear-gradient(145deg,#f9ae64,#9b4d40)", accent: "#ffd5a0" },
  { id: "frame-neon", category: "profile-frame", name: "Neon Orbit", description: "A bright ring for your profile.", price: 170, rarity: "Rare", icon: "◎", background: "linear-gradient(145deg,#67e5ff,#6857ff)", accent: "#c5f8ff" },
  { id: "frame-aurora", category: "profile-frame", name: "Aurora Halo", description: "Shifting colors inspired by the night sky.", price: 340, rarity: "Epic", icon: "✧", background: "linear-gradient(145deg,#68efc6,#875cff,#ff71c8)", accent: "#e8d8ff", animated: true },

  { id: "icon-controller", category: "player-icon", name: "Joystick", description: "A classic player mark.", price: 60, rarity: "Common", icon: "🎮", background: "linear-gradient(145deg,#a2bbff,#4d53a8)", accent: "#e0e8ff" },
  { id: "icon-comet", category: "player-icon", name: "Comet", description: "A little streak of speed.", price: 120, rarity: "Rare", icon: "☄️", background: "linear-gradient(145deg,#ffbd64,#e65384)", accent: "#ffe4b0" },
  { id: "icon-crystal", category: "player-icon", name: "Prism Crystal", description: "A colorful mark for your player card.", price: 230, rarity: "Epic", icon: "💎", background: "linear-gradient(145deg,#64ebf4,#635cf7)", accent: "#c3ffff" },

  { id: "dice-obsidian", category: "dice-skin", name: "Obsidian Dice", description: "A dark polished finish.", price: 140, rarity: "Rare", icon: "⚄", background: "linear-gradient(145deg,#747c9d,#202437)", accent: "#d4deff" },
  { id: "dice-ember", category: "dice-skin", name: "Ember Dice", description: "A warm glow for every roll.", price: 220, rarity: "Epic", icon: "⚄", background: "linear-gradient(145deg,#ffb447,#d64053)", accent: "#fff0a5" },
  { id: "dice-prism", category: "dice-skin", name: "Prism Dice", description: "A shifting spectrum finish.", price: 360, rarity: "Legendary", icon: "⚄", background: "linear-gradient(145deg,#52e5c5,#695bff,#f45eb2)", accent: "#f5e7ff", animated: true },

  { id: "board-jade", category: "board-theme", name: "Jade Arcade", description: "Deep green with warm gold lines.", price: 190, rarity: "Rare", icon: "▦", background: "linear-gradient(145deg,#51d7a3,#174f55)", accent: "#c4ffe4" },
  { id: "board-cosmic", category: "board-theme", name: "Cosmic Dusk", description: "A purple arena under the stars.", price: 290, rarity: "Epic", icon: "✦", background: "linear-gradient(145deg,#9b6bff,#211b4e)", accent: "#eadbff" },
  { id: "board-solar", category: "board-theme", name: "Solar Flare", description: "Bright amber accents on midnight blue.", price: 390, rarity: "Legendary", icon: "☼", background: "linear-gradient(145deg,#ffd66b,#e15f5d,#31284f)", accent: "#fff2bc" },

  { id: "fleet-golden-armada", category: "battleship-fleet", name: "Golden Armada", description: "Gold-finished hulls for your Battleship fleet.", price: 280, rarity: "Epic", icon: "??", background: "linear-gradient(145deg,#ffe47b,#9d672f,#342718)", accent: "#ffd36a" },
  { id: "fleet-deep-current", category: "battleship-fleet", name: "Deep Current", description: "A luminous teal finish inspired by open water.", price: 190, rarity: "Rare", icon: "?", background: "linear-gradient(145deg,#54e8df,#0d5368,#102936)", accent: "#75f4e3" },

  { id: "car-city-sprint", category: "racing-car", name: "City Sprint", description: "A balanced arcade coupe with a bright red finish.", price: 260, rarity: "Rare", icon: "\u{1F697}", background: "linear-gradient(145deg,#ff7182,#852b51)", accent: "#ff7182" },
  { id: "car-neon-gt", category: "racing-car", name: "Neon GT", description: "A midnight grand tourer with a vivid cyan finish.", price: 420, rarity: "Epic", icon: "\u{1F3CE}\uFE0F", background: "linear-gradient(145deg,#59e4fa,#26429a)", accent: "#59e4fa" },
  { id: "car-rally-fox", category: "racing-car", name: "Rally Fox", description: "A forest-ready rally car in warm amber paint.", price: 350, rarity: "Epic", icon: "\u{1F3C1}", background: "linear-gradient(145deg,#ffc46b,#a64f35)", accent: "#ffc46b" },

  { id: "emoji-gg", category: "chat-emoji", name: "GG Spark", description: "A good game, with extra shine.", price: 35, rarity: "Common", icon: "✨", background: "linear-gradient(145deg,#9e8bff,#4846a6)", accent: "#efeaff" },
  { id: "emoji-wow", category: "chat-emoji", name: "Wow Face", description: "For those unexpected plays.", price: 55, rarity: "Common", icon: "😮", background: "linear-gradient(145deg,#ffd66b,#e56e52)", accent: "#fff3bd" },
  { id: "emoji-crown", category: "chat-emoji", name: "Crown Pop", description: "Celebrate a well-earned win.", price: 110, rarity: "Rare", icon: "👑", background: "linear-gradient(145deg,#ffd66b,#bc6b39)", accent: "#fff0a5" },

  { id: "effect-confetti", category: "victory-effect", name: "Confetti Burst", description: "A colorful celebration at the finish.", price: 180, rarity: "Rare", icon: "🎉", background: "linear-gradient(145deg,#fd7abe,#9d53e8)", accent: "#ffe3fb" },
  { id: "effect-lightning", category: "victory-effect", name: "Lightning Crown", description: "A quick electric victory flash.", price: 300, rarity: "Epic", icon: "⚡", background: "linear-gradient(145deg,#74e9ff,#5250c9)", accent: "#d2ffff", animated: true },
  { id: "effect-starfall", category: "victory-effect", name: "Starfall", description: "A golden shower of arena stars.", price: 460, rarity: "Legendary", icon: "🌟", background: "linear-gradient(145deg,#ffe76a,#ed8b4b,#713c99)", accent: "#fff6b5", animated: true },

  { id: "badge-early-bird", category: "player-badge", name: "Early Bird", description: "A bright badge for a fresh start.", price: 70, rarity: "Common", icon: "☀️", background: "linear-gradient(145deg,#ffde72,#ec8b4d)", accent: "#fff6bd" },
  { id: "badge-streak", category: "player-badge", name: "Streak Keeper", description: "A mark for a run of great games.", price: 210, rarity: "Epic", icon: "🔥", background: "linear-gradient(145deg,#ff906b,#a63662)", accent: "#ffe0b2" },
  { id: "badge-champion", category: "player-badge", name: "Arena Champion", description: "A golden symbol for your player card.", price: 420, rarity: "Legendary", icon: "🏆", background: "linear-gradient(145deg,#ffe47b,#d58a37,#70452d)", accent: "#fff6c4" },
]);

const itemMap = new Map(SHOP_ITEMS.map((item) => [item.id, item]));

export function getShopItem(itemId) {
  return itemMap.get(itemId) ?? null;
}
