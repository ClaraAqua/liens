/* サイトの設定
 * mode: "local"  … 試作版。注文はこのブラウザ(localStorage)にだけ保存される
 *       "sheets" … Googleスプレッドシート連携。endpoint に Apps Script のウェブアプリURLを入れる
 */
window.LIENS_CONFIG = {
  siteName: "Little garden FC ポータル",
  mode: "sheets",
  endpoint: "https://script.google.com/macros/s/AKfycbwgKn2BB037v4b9HLvJ0peP3oPM51d5mIYdywYhxbi98HF9wr674ukKXp1qaIOfSLkG/exec",
  // 相談窓口：相談箱（別のスプレッドシート）の Apps Script ウェブアプリURL（…/exec）
  consultEndpoint: "https://script.google.com/macros/s/AKfycbzsDX_hwn13uVY3yK3w9uClYyvRyG4qN8pfu4MIfIZY10t1S3tltInF3x7VY2AsvgnrBA/exec",
  statuses:["受付", "製作中", "完了", "受け渡し済み", "キャンセル"],

  // 末端素材を並べる順（入手手段が この言葉で始まる ものから順に。上ほど入手が大変）
  sourceOrder: ["数理", "トークン", "伝説", "精選", "紫貨", "橙貨", "採掘", "園芸", "狩猟", "釣り"],

  // クラフターの並び順（製作手順の表示で使う）
  crafterOrder: ["木工師", "鍛冶師", "甲冑師", "彫金師", "革細工師", "裁縫師", "錬金術師", "調理師"],

  // ジョブ名 → アイコン画像（img/jobs/ の中）
  jobIcons: {
    "ナイト": "Paladin", "戦士": "Warrior", "暗黒騎士": "DarkKnight", "ガンブレイカー": "Gunbreaker",
    "白魔導士": "WhiteMage", "学者": "Scholar", "占星術師": "Astrologian", "賢者": "Sage",
    "モンク": "Monk", "侍": "Samurai", "竜騎士": "Dragoon", "リーパー": "Reaper", "忍者": "Ninja", "ヴァイパー": "Viper",
    "吟遊詩人": "Bard", "機工士": "Machinist", "踊り子": "Dancer",
    "黒魔導士": "BlackMage", "召喚士": "Summoner", "赤魔導士": "RedMage", "ピクトマンサー": "Pictomancer",
    "木工師": "Carpenter", "鍛冶師": "Blacksmith", "甲冑師": "Armorer", "彫金師": "Goldsmith",
    "革細工師": "Leatherworker", "裁縫師": "Weaver", "錬金術師": "Alchemist", "調理師": "Culinarian",
    "採掘師": "Miner", "園芸師": "Botanist", "漁師": "Fisher",
    "タンク": "TankRole", "ヒーラー": "HealerRole", "近接": "DPSRole", "レンジ": "DPSRole", "キャスター": "DPSRole",
  },
};
