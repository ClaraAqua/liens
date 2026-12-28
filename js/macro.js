/* 製作マクロのページ
 * レシピの数値は「製作レシピ」シート（gas/MacroRecipes.gs がロドストから集める）を使う。
 * 計算は macro-worker.js（裏側）で行う。app.js から init と render だけが呼ばれる。 */
window.LiensMacro = (function () {
  "use strict";

  // 公開用に付く版番号（?v=…）を、裏側で読むファイルにも付けて、古いものが使われ続けないようにする
  const VER = (document.currentScript.src.split("?")[1] || "");
  const withVer = (path) => new URL(path + (VER ? "?" + VER : ""), document.baseURI).href;

  // ---------- 計算に使う表（新しいパッチで足すのはここ） ----------
  // 製作レベルと★の数 → 計算用の係数（高難易度レシピは別の値なので対象外）
  const MAX_LEVEL = 100;
  const QUALITY_DIV = [39, 43, 43, 44, 45, 46, 47, 48, 49, 50, // Lv51〜60
    58, 61, 64, 65, 66, 66, 68, 68, 68, 70, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, // Lv61〜80
    105, 106, 107, 108, 109, 110, 111, 112, 113, 115, 123, 126, 129, 132, 135, 138, 141, 144, 147, 150]; // Lv81〜100
  function coefficients(r) {
    const lv = r.level;
    if (!(lv >= 1 && lv <= MAX_LEVEL)) return null;
    const progressDiv = lv <= 50 ? 50 : lv <= 90 ? lv + Math.ceil((lv - 50) / 10) * 10 : 143 + (lv - 91) * 3;
    // 自分のレベルがレシピのレベル以下のときだけ掛かる割合
    const [progressMod, qualityMod] = lv === 100 ? [90, 75] : lv % 10 || lv < 50 ? [100, 100]
      : r.stars >= 2 ? [80, 70] : lv === 90 ? [90, 80] : [100, 100];
    return { progressDiv, qualityDiv: lv <= 50 ? 30 : QUALITY_DIV[lv - 51], progressMod, qualityMod };
  }
  // 素材のアイテムレベル（初期品質の計算用）。ロドストには載っていないので、その素材を作るレシピから求める。
  // Lv50・60・…・100 は [工数, アイテムレベル, 品質最大値（同じ工数で2種類あるときだけ）]。新しい★の素材が出たら足す
  const ITEM_LEVEL_TOP = {
    50: [[105, 55], [125, 70], [180, 50], [250, 70], [420, 90], [480, 110]],
    60: [[290, 150], [297, 160], [330, 160], [580, 150], [660, 160], [740, 180], [880, 210], [900, 220], [1000, 250]],
    70: [[540, 290], [720, 320], [1147, 350], [1200, 320], [1275, 380], [1350, 340]],
    80: [[890, 430], [1640, 450], [2240, 480], [2340, 510]],
    90: [[2925, 580], [3010, 590], [3696, 610, 8200], [3696, 620, 8600], [4488, 640]],
    100: [[3783, 720], [4125, 710], [5130, 740, 12716], [5130, 750, 13110], [5622, 770]],
  };
  const ITEM_LEVEL = { // Lv51〜99（0 は上の表）。Lv49以下は製作レベルと同じ
    50: [0, 120, 130, 130, 136, 139, 142, 145, 148, 148], 60: [0, 255, 265, 270, 273, 276, 279, 282, 285, 289],
    70: [0, 390, 395, 400, 403, 406, 409, 414, 415, 418], 80: [0, 515, 525, 548, 533, 536, 539, 542, 545, 554],
    90: [0, 650, 653, 656, 660, 665, 670, 675, 680, 689],
  };
  // 上の決まりから大きく外れる素材
  const ITEM_LEVEL_EXCEPT = {
    ガラス板: 13, ラバー: 3, ラノリン: 25, 重曹: 13, ジェリーオイル: 10, クラブオイル: 20, ソルトコッド: 9, クローヴオイル: 10, 毒消し: 10,
    アマチュアアレンビック: 12, ルーフタイル: 16, スチールネイル: 30, スチールフィッティング: 30, ゼーメル家風グラタン: 55, ドドレレザー: 55, ウラエウスレザー: 55,
    超硬ガーロンド鋼: 160, ルミナスファイバー: 220, カンファー材: 210, 樟脳: 210,
    剛力の錬金溶剤G3: 210, 眼力の錬金溶剤G3: 210, 活力の錬金溶剤G3: 210, 心力の錬金溶剤G3: 210, 知力の錬金溶剤G3: 210,
  };
  // 採取などで手に入る素材のうち、HQがあるもの
  const HQ_GATHERED = { カマサイト鉱石: 180, ブラッドペッパー: 160, クリプトメリア原木: 300, ピュアチタン鉱: 300, 赤モコ草: 130, 鉄刀木: 139, 強化キメラ生物の粗皮: 136, 天青石: 133, 藍鉄鉱: 125 };
  // 食事・薬の効果 [割合％, 上限]。HQ / NQ の順
  const FOODS = [
    { name: "アリペブレ", hq: { control: [5, 115], cp: [26, 100] }, nq: { control: [4, 92], cp: [21, 80] } },
    { name: "セビーチェ", hq: { craftsmanship: [5, 150], cp: [26, 96] }, nq: { craftsmanship: [4, 120], cp: [21, 76] } },
    { name: "ロネークステーキ", hq: { control: [5, 97], cp: [26, 92] }, nq: { control: [4, 77], cp: [21, 73] } },
    { name: "サーモンジャーキー", hq: { craftsmanship: [5, 98], control: [9, 215] }, nq: { craftsmanship: [4, 78], control: [7, 172] } },
    { name: "ガトーショコラ", hq: { craftsmanship: [9, 240], cp: [10, 38] }, nq: { craftsmanship: [7, 192], cp: [8, 30] } },
    { name: "ジンガビリヤニ", hq: { control: [5, 90], cp: [26, 86] }, nq: { control: [4, 72], cp: [21, 69] } },
  ];
  const POTIONS = [
    { name: "魔匠の薬液", hq: { cp: [6, 27] }, nq: { cp: [5, 21] } },
    { name: "巨匠の薬液", hq: { control: [3, 63] }, nq: { control: [2, 50] } },
    { name: "名匠の薬液", hq: { craftsmanship: [3, 63] }, nq: { craftsmanship: [2, 50] } },
  ];
  // 品質の割合（0〜100％）→ HQになる確率
  const HQ_RATE = [1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7, 8, 8, 8,
    9, 9, 9, 10, 10, 10, 11, 11, 11, 12, 12, 12, 13, 13, 13, 14, 14, 14, 15, 15, 15, 16, 16, 17,
    17, 17, 18, 18, 18, 19, 19, 20, 20, 21, 22, 23, 24, 26, 28, 31, 34, 38, 42, 47, 52, 58, 64, 68,
    71, 74, 76, 78, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 94, 96, 98, 100];

  const STATS = [
    { key: "craftsmanship", label: "作業精度", max: 9999 },
    { key: "control", label: "加工精度", max: 9999 },
    { key: "cp", label: "CP", max: 999 },
    { key: "level", label: "レベル", max: 100 },
  ];
  const LEVEL_BANDS = [[100, 999], [90, 99], [80, 89], [70, 79], [60, 69], [50, 59], [1, 49]];
  const LIST_MAX = 40;
  const K_STATS = "liens.macro.stats.v1", K_FORM = "liens.macro.form.v1";

  let C = null;              // app.js から渡される共通部品
  let recipes = null;        // 読み込んだレシピ
  let byName = new Map();    // 品名 → レシピ（素材を調べる用）
  let pending = 0;           // 数値がまだ入っていないレシピの数
  let noSheet = false;       // スプレッドシートに「製作レシピ」シートがない
  let query = "", jobFilter = "", levelFilter = "";
  let picked = null;         // 選んだレシピ
  let pickedJob = "";
  let hq = { mode: "none", value: "", picks: [] }; // picks は素材ごとのHQの個数
  let running = null;        // 計算中の情報
  let result = null;         // 最後の結果
  let tableOpen = false;     // 「職ごとの数値をまとめて入れる」を開いているか
  let ps5Text = "";          // PS5用の「日記用に全部コピー」の中身
  const $ = (id) => document.getElementById(id);
  const isOpen = () => !!$("macroPage");

  // ---------- レシピ ----------
  // 検索用に、全角・半角、ひらがな・カタカナ、「・」の有無の違いをならす
  const fold = (s) => String(s).normalize("NFKC").toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).replace(/[・･]/g, "");
  const volume = (book) => { const m = String(book).match(/第(\d+)巻/); return m ? Number(m[1]) : 0; };

  /** 同じ品を複数の職で作れるとき（数値と素材も同じなら）1件にまとめる */
  function mergeRecipes(rows) {
    const map = new Map();
    rows.forEach((r) => {
      r.name = r.name.replace(/[\ue000-\uf8ff]/g, "").trim(); // ゲーム専用の記号（収集品マーク）は表示できないので消す
      const key = [r.name, r.level, r.stars, r.progress, r.durability, r.quality, r.hqMax, r.needCraft, r.needControl, r.expert, r.conds, r.items, r.crystals].join("|");
      const same = map.get(key);
      if (same) { if (!same.jobs.includes(r.job)) same.jobs.push(r.job); return; }
      const m = String(r.conds).match(/完成に必要な品質：(\d+)以上/);
      map.set(key, Object.assign({}, r, {
        key, jobs: [r.job], volume: volume(r.book), search: fold(r.name),
        needQuality: m ? Number(m[1]) : 0, noHq: /HQ製作不可|収集品製作専用/.test(r.conds),
      }));
    });
    // 難しい順：レベル → ★ → 新しい秘伝書 → 必要な精度 → 品質 → 工数。マクロの対象外（高難易度）は、同じ★の中で最後にする
    return [...map.values()].sort((a, b) => b.level - a.level || b.stars - a.stars || a.expert - b.expert || b.volume - a.volume
      || (b.needCraft + b.needControl) - (a.needCraft + a.needControl) || b.quality - a.quality || b.progress - a.progress);
  }

  // ---------- 数値 ----------
  function savedStats(job) {
    const all = C.load(K_STATS, {});
    return Object.assign({ craftsmanship: "", control: "", cp: "", level: 100, manipulation: true }, all._last, all[job]);
  }
  function saveStats(job, s) {
    const all = C.load(K_STATS, {});
    all[job] = s; all._last = s; all._lastJob = job; // まだ入れていない職には、最後に入れた数値を仮に出す
    C.save(K_STATS, all);
  }
  /** 1〜上限の整数でない最初の項目。全部正しければ null */
  const badField = (s) => STATS.find((f) => !Number.isInteger(s[f.key]) || s[f.key] < 1 || s[f.key] > f.max) || null;
  const toNumber = (v) => (v === "" ? NaN : Number(v));
  const formOpts = () => Object.assign({ food: "", potion: "", goal: "quality" }, C.load(K_FORM, {}));
  function findConsumable(list, value) {
    const [name, q] = String(value).split(":");
    const item = list.find((x) => x.name === name);
    return item ? item[q] : null;
  }
  /** 食事・薬で増える量。割合は切り捨て、上限まで */
  function bonus(stats, opts) {
    const out = { craftsmanship: 0, control: 0, cp: 0 };
    [findConsumable(FOODS, opts.food), findConsumable(POTIONS, opts.potion)].forEach((c) => {
      if (c) Object.keys(c).forEach((k) => { out[k] += Math.min(c[k][1], Math.floor(stats[k] * c[k][0] / 100)); });
    });
    return out;
  }
  /** 「メープル原木×3 / …」→ [{ name, amount }] */
  const parseItems = (text) => String(text || "").split(" / ").filter((s) => s.includes("×")).map((s) => {
    const i = s.lastIndexOf("×");
    return { name: s.slice(0, i).replace(/[\ue000-\uf8ff]/g, "").trim(), amount: Number(s.slice(i + 1)) || 0 };
  });
  /** その品のアイテムレベル。分からなければ 0 */
  function itemLevel(r) {
    if (ITEM_LEVEL_EXCEPT[r.name]) return ITEM_LEVEL_EXCEPT[r.name];
    if (r.level < 50) return r.level;
    const top = r.level % 10 ? null : ITEM_LEVEL_TOP[r.level];
    if (!top) return (ITEM_LEVEL[Math.floor(r.level / 10) * 10] || [])[r.level % 10] || 0;
    const hit = top.find((x) => Math.abs(x[0] - r.progress) <= 2 && (!x[2] || Math.abs(x[2] - r.quality) <= 2));
    return hit ? hit[1] : 0;
  }
  /** HQにできる素材 [{ name, amount, lv }]。まだ情報がそろっていなければ null */
  function hqItems(r) {
    if (!r.items || !r.mids) return null;
    const mids = r.mids === "-" ? [] : String(r.mids).split(",").map(Number);
    const out = [];
    for (const [i, x] of parseItems(r.items).entries()) {
      let lv = HQ_GATHERED[x.name] || 0;
      if (!lv && !mids.includes(i)) continue; // HQのない採取素材など
      if (!lv) {
        const made = byName.get(x.name);
        if (!made) return null;
        const able = made.filter((m) => !m.noHq).sort((a, b) => a.level - b.level)[0];
        if (!able) continue;
        lv = itemLevel(able);
        if (!lv) return null;
      }
      out.push({ name: x.name, amount: x.amount, lv });
    }
    return out;
  }
  function pickedQuality(r) {
    const list = hqItems(r) || [];
    const sum = (f) => list.reduce((n, x, i) => n + x.lv * f(x, i), 0);
    const all = sum((x) => x.amount);
    return all ? Math.floor(Math.floor(r.quality * r.hqMax * sum((x, i) => Math.min(x.amount, hq.picks[i] || 0)) / all) / 100) : 0;
  }
  const hqFull = (r) => Math.floor(r.quality * r.hqMax / 100);
  function initialQuality(r) {
    if (!r.hqMax || hq.mode === "none") return 0;
    const list = hqItems(r);
    if (list && !list.length) return 0; // HQにできる素材がない
    if (hq.mode === "all") return hqFull(r);
    if (hq.mode === "pick") return pickedQuality(r);
    return Math.max(0, Math.min(r.quality, Math.floor(Number(hq.value) || 0)));
  }

  // ---------- 画面 ----------
  const head = `<div class="page-head"><p class="eyebrow">Macro</p><h1>製作マクロ</h1>
    <p>作りたい物とあなたの数値を入れると、ゲームにそのまま貼れる製作マクロを作ります。</p></div>`;
  const credit = `<p class="hint">計算には <a href="https://github.com/KonaeAkira/raphael-rs" target="_blank" rel="noopener">Raphael</a>（<a href="macro/LICENSE-raphael.txt" target="_blank" rel="noopener">Apache License 2.0</a>）を使っています。レシピの数値は公式サイトの製作手帳のものです。</p>`;
  const stars = (n) => (n ? `<span class="macro-stars" aria-label="星${n}">${"★".repeat(n)}</span>` : "");

  /** 注文状況の「マクロを確認する」から来たとき（#macro?item=品名）、その品を選んだ状態にする */
  function openLinked() {
    const name = new URLSearchParams(location.hash.split("?")[1] || "").get("item");
    if (!name) return "";
    query = name; jobFilter = ""; levelFilter = "";
    const next = recipes.find((r) => r.search === fold(name)) || null;
    if (next !== picked) {
      picked = next;
      pickedJob = next ? next.jobs[0] : "";
      hq = { mode: hq.mode === "all" ? "all" : "none", value: "", picks: [] };
      result = null; // 別の品の結果を残さない
    }
    return name;
  }

  async function render() {
    if (!recipes) {
      C.app.innerHTML = head + `<div class="panel empty" id="macroPage">レシピを読み込み中…</div>`;
      if (C.mode === "local") { $("macroPage").textContent = "製作マクロは、スプレッドシート連携をしたサイトで使えます。"; return; }
      let data;
      try { data = await C.api("macroRecipes"); }
      catch (err) {
        if (!isOpen()) return; // 読み込み中に別ページへ移動した
        if (err.code === "auth") { C.showGate("合言葉が変わったようです。もう一度入力してください。"); return; }
        $("macroPage").innerHTML = err.code === "unknown-action" ? "製作マクロは準備中です。"
          : `${C.esc(C.errorText(err))}<br><button type="button" class="btn small" data-m-retry>再読み込み</button>`;
        return;
      }
      // cols がないのは、スプレッドシート側が前の版のとき
      recipes = mergeRecipes(data.cols ? data.rows.map((v) => Object.fromEntries(data.cols.map((k, i) => [k, v[i]]))) : data.recipes);
      byName = new Map();
      recipes.forEach((r) => { if (byName.has(r.name)) byName.get(r.name).push(r); else byName.set(r.name, [r]); });
      noSheet = !!data.noSheet;
      pending = data.pending;
      if (!isOpen()) return;
    }
    if (!recipes.length) { C.app.innerHTML = head + `<div class="panel empty" id="macroPage">${noSheet
      ? "スプレッドシートに「製作レシピ」シートが見つかりません。管理している人に知らせてください。"
      : "レシピを集めているところです。しばらくしてから、もう一度開いてください。"}</div>`; recipes = null; return; }
    const linked = openLinked();
    C.app.innerHTML = head + `<div id="macroPage">
      ${tableHtml()}
      ${linked ? `<p><a class="btn small" href="#status">← 注文状況に戻る</a></p>${picked ? "" : `<p class="warn">「${C.esc(linked)}」のレシピは、まだ集まっていません。集まると、ここにマクロの設定が出ます。</p>`}` : ""}
      <div class="macro-grid">
        <section class="panel"><h2>作る物</h2>
          <input type="search" class="search macro-search" placeholder="品名で検索（例：ピーコック リング）" aria-label="品名で検索" value="${C.esc(query)}" data-m-query>
          <div class="chips macro-jobs">${["", ...C.crafterOrder].map((j) =>
            `<button type="button" class="chip${j === jobFilter ? " is-active" : ""}" data-m-filter="${j}" aria-pressed="${j === jobFilter}">${j ? C.jobIcon(j, "chip-icon") + j : "すべて"}</button>`).join("")}</div>
          <label class="macro-level">レベル<select data-m-level><option value="">すべて</option>${LEVEL_BANDS.map(([a, b], i) =>
            `<option value="${i}"${levelFilter === String(i) ? " selected" : ""}>${b > MAX_LEVEL ? a + "以上" : a + "〜" + b}</option>`).join("")}</select></label>
          <div id="macroList"></div></section>
        <section class="panel" id="macroSettings"></section>
      </div>
      <div id="macroResult"></div>${credit}</div>`;
    renderList(); renderSettings(); renderResult();
    // スマホでは入力欄が一覧の下にあるので、そこまで動かす（ページ切り替えで一番上に戻ったあとに行う）
    if (linked && picked && window.matchMedia("(max-width: 900px)").matches) setTimeout(() => { if (isOpen()) $("macroSettings").scrollIntoView({ block: "start" }); }, 0);
  }

  function renderList() {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const band = levelFilter === "" ? null : LEVEL_BANDS[levelFilter];
    const list = recipes.filter((r) => (!band || (r.level >= band[0] && r.level <= band[1])) && (!jobFilter || r.jobs.includes(jobFilter)) && words.every((w) => r.search.includes(w)));
    $("macroList").innerHTML = (list.length ? `<ul class="macro-list">${list.slice(0, LIST_MAX).map((r) => `<li><button type="button" class="macro-item${r === picked ? " is-active" : ""}" data-m-pick="${recipes.indexOf(r)}" aria-pressed="${r === picked}">
        <span class="macro-item-name">${C.esc(r.name)}</span>
        <span class="macro-item-meta">Lv${r.level} ${stars(r.stars)}${C.esc(r.jobs.join("・"))}${r.expert ? ` <span class="badge badge-muted">対象外</span>` : ""}</span></button></li>`).join("")}</ul>`
      : `<p class="muted">見つかりませんでした。言葉を短くするか、製作職とレベルを「すべて」にしてみてください。まだ集めていないレシピの可能性もあります。</p>`)
      + (list.length > LIST_MAX ? `<p class="hint">ほか ${list.length - LIST_MAX} 件。品名を入れると絞り込めます。</p>` : "")
      + (pending ? `<p class="hint">まだ ${pending} 件のレシピを集めている途中です。</p>` : "");
  }

  const options = (list, value) => `<option value="">使わない</option>` + list.flatMap((x) => [["hq", "HQ"], ["nq", "NQ"]].map(([q, label]) =>
    `<option value="${x.name}:${q}"${value === x.name + ":" + q ? " selected" : ""}>${x.name} ${label}</option>`)).join("");

  /** 「メープル原木×3 / …」を一覧にする */
  function itemsHtml(r) {
    if (!r.items) return `<p class="hint">素材は、いま集めている途中です。</p>`;
    const rows = [...parseItems(r.items), ...parseItems(r.crystals)].map((x) => `<li><span>${C.esc(x.name)}</span><b>×${x.amount}</b></li>`).join("");
    return `<h3 class="macro-items-title">必要な素材<small>1回分${r.makes ? `（${r.makes}個できる）` : ""}</small></h3><ul class="macro-items">${rows}</ul>`;
  }

  /** HQ素材の選び方。素材ごとの個数は、必要な情報がそろったレシピだけで選べる */
  function hqHtml(r) {
    const list = r.hqMax ? hqItems(r) : [];
    if (!r.hqMax || (list && !list.length)) return `<p class="hint">このレシピは、HQ素材で最初の品質を上げることはできません。</p>`;
    const opt = (mode, text) => `<option value="${mode}"${hq.mode === mode ? " selected" : ""}>${text}</option>`;
    return `<label>HQ素材<select name="hqMode">${opt("none", "使わない")}${opt("all", `全部HQにする（初期品質 ${C.num(hqFull(r))}）`)}
        ${list ? opt("pick", "素材ごとに個数を選ぶ") : ""}${opt("custom", "初期品質を直接入れる")}</select></label>
      ${list ? `<div class="macro-hq" id="macroHqPick"${hq.mode === "pick" ? "" : " hidden"}>
        ${list.map((x, i) => `<label><span>${C.esc(x.name)}</span><select name="hqPick" data-i="${i}">${Array.from({ length: x.amount + 1 }, (_, n) =>
          `<option value="${n}"${n === (hq.picks[i] || 0) ? " selected" : ""}>HQ ${n} / ${x.amount}</option>`).join("")}</select></label>`).join("")}
        <p class="macro-hq-sum" id="macroHqSum" role="status"></p>
        <p class="hint">計算した目安です。製作手帳の「初期品質」と違うときは、「初期品質を直接入れる」でゲームの数字を入れてください。</p></div>`
      : `<p class="hint">素材ごとに個数を選ぶには、素材の情報が足りません。集まると選べるようになります。</p>`}
      <label id="macroHqValue"${hq.mode === "custom" ? "" : " hidden"}>初期品質<span class="hint">製作手帳でHQ素材を選んだときに表示される、最初の品質です。</span>
        <input type="number" name="hqValue" min="0" max="${r.quality}" inputmode="numeric" value="${C.esc(hq.value)}"></label>`;
  }
  function updateHqSum() {
    const el = $("macroHqSum");
    if (el) el.textContent = `初期品質 ${C.num(pickedQuality(picked))}`;
  }

  // ---------- 職ごとの数値をまとめて入れる欄 ----------
  function tableHtml() {
    const all = C.load(K_STATS, {});
    const cells = (attr, s, who) => STATS.map((f) => `<label><span>${f.label}</span><input type="number" ${attr} data-key="${f.key}" min="1" max="${f.max}" inputmode="numeric" aria-label="${who}の${f.label}" value="${C.esc(s[f.key])}"></label>`).join("")
      + `<label class="check"><input type="checkbox" ${attr} data-key="manipulation"${s.manipulation ? " checked" : ""} aria-label="${who}はマニピュレーションを習得している"><span>マニピュ</span></label>`;
    const blank = { craftsmanship: "", control: "", cp: "", level: 100, manipulation: true };
    return `<details class="panel macro-table" id="macroTable"${tableOpen ? " open" : ""}><summary>職ごとの数値をまとめて入れる</summary>
      <p class="hint">食事・薬を使う前の数値です。入れるとすぐ、この端末のブラウザに保存されます。「マニピュ」は、マニピュレーションを習得していればチェックします。</p>
      <div class="macro-row is-common"><b>全職同じ</b>${cells("data-m-common", blank, "全職")}<button type="button" class="btn small" data-m-fill>全職に同じ数値を入れる</button></div>
      ${C.crafterOrder.map((j) => `<div class="macro-row" data-row="${j}"><b>${C.jobIcon(j)}${j}</b>${cells("data-m-cell", Object.assign({}, blank, all[j]), j)}<small class="macro-row-note"></small></div>`).join("")}
      <p id="macroTableStatus" role="status" class="hint"></p></details>`;
  }
  function readRow(row) {
    const s = {};
    row.querySelectorAll("[data-key]").forEach((x) => { s[x.dataset.key] = x.type === "checkbox" ? x.checked : toNumber(x.value); });
    return s;
  }
  function writeRow(row, s) {
    row.querySelectorAll("[data-key]").forEach((x) => { if (x.type === "checkbox") x.checked = s.manipulation; else x.value = s[x.dataset.key]; });
    row.querySelector(".macro-row-note").textContent = "";
  }
  /** 表の1行を保存する。3つとも空にしたら、その職の数値を消す */
  function saveRow(row) {
    const job = row.dataset.row, s = readRow(row), note = row.querySelector(".macro-row-note");
    if (["craftsmanship", "control", "cp"].every((k) => Number.isNaN(s[k]))) {
      const all = C.load(K_STATS, {});
      delete all[job];
      if (all._lastJob === job) { delete all._last; delete all._lastJob; }
      C.save(K_STATS, all);
      note.textContent = "";
    } else {
      const bad = badField(s);
      note.textContent = bad ? `まだ保存していません（${bad.label}は1〜${bad.max}）` : "保存しました";
      note.classList.toggle("is-ng", !!bad);
      if (bad) return;
      saveStats(job, s);
    }
    if (picked) renderSettings(); // 仮の数値を出している職にも反映する
  }
  function fillAll() {
    const s = readRow(document.querySelector(".macro-row.is-common")), bad = badField(s), el = $("macroTableStatus");
    if (bad) { el.textContent = `「全職同じ」の${bad.label}を、1〜${bad.max}の数字で入れてください。`; return; }
    const all = C.load(K_STATS, {});
    const same = (x) => ["manipulation", ...STATS.map((f) => f.key)].every((k) => x[k] === s[k]);
    const other = C.crafterOrder.filter((j) => all[j] && !same(all[j]));
    if (other.length && !confirm(`${other.join("・")}には、別の数値が入っています。同じ数値に書き換えてよいですか？`)) return;
    document.querySelectorAll(".macro-row[data-row]").forEach((row) => { saveStats(row.dataset.row, Object.assign({}, s)); writeRow(row, s); });
    el.textContent = "全職に入れました。違う職だけ、その職の欄で直してください。";
    if (picked) renderSettings();
  }

  /** まだ数値を入れていない職に、別の職の数値を仮で出しているときのお知らせ */
  function provisionalHtml() {
    const all = C.load(K_STATS, {});
    if (all[pickedJob] || !all._last) return "";
    return `<div class="warn macro-provisional" id="macroProvisional"><p>${all._lastJob ? C.esc(all._lastJob) + "の" : "前に入れた別の職の"}数値を仮に入れています。${C.esc(pickedJob)}の数値と同じか確認してください。</p>
      <button type="button" class="btn small" data-m-same>同じなので、この数値を使う</button></div>`;
  }
  /** 入力欄の数値を、選んでいる職の数値として保存する */
  function saveFromForm() {
    const { stats, bad } = readForm();
    if (bad) return bad;
    saveStats(pickedJob, stats);
    if ($("macroProvisional")) $("macroProvisional").remove();
    const row = document.querySelector(`.macro-row[data-row="${pickedJob}"]`);
    if (row) writeRow(row, stats);
    return null;
  }

  function renderSettings() {
    const box = $("macroSettings");
    if (!picked) { box.innerHTML = `<h2>あなたの数値</h2><p class="muted">先に「作る物」を選んでください。</p>`; return; }
    const r = picked;
    const info = `<h2>${C.esc(r.name)} ${stars(r.stars)}</h2>
      <p class="hint">Lv${r.level} ／ 工数 ${C.num(r.progress)} ／ 耐久 ${r.durability} ／ 品質 ${C.num(r.quality)}${r.book ? " ／ " + C.esc(r.book) : ""}</p>${itemsHtml(r)}`;
    if (r.expert) { box.innerHTML = info + `<p class="warn">このレシピは高難易度のため、マクロは作れません。製作中の状態を見ながら、1手ずつ手動で作る必要があります。</p><p class="hint">${r.items ? "必要な素材は上で確認できます。" : ""}素材を使う前に、「製作練習」で試すのがおすすめです。</p>`; return; }
    if (!coefficients(r)) { box.innerHTML = info + `<p class="warn">製作レベル${r.level}のレシピの計算には、まだ対応していません。</p>`; return; }
    const s = savedStats(pickedJob), o = formOpts();
    box.innerHTML = info + `<form id="macroForm" class="form macro-form" novalidate>
      ${r.jobs.length > 1 ? `<label>製作職<select name="job">${r.jobs.map((j) => `<option${j === pickedJob ? " selected" : ""}>${j}</option>`).join("")}</select></label>`
        : `<p class="macro-job">${C.jobIcon(pickedJob)}<b>${C.esc(pickedJob)}</b>の数値 <span class="muted">（食事・薬を使う前）</span></p>`}
      ${provisionalHtml()}
      <div class="macro-stats">${STATS.map((f) => `<label>${f.label}<input type="number" name="${f.key}" min="1" max="${f.max}" inputmode="numeric" value="${C.esc(s[f.key])}"></label>`).join("")}</div>
      <label class="check"><input type="checkbox" name="manipulation"${s.manipulation ? " checked" : ""}><span>マニピュレーションを習得している</span></label>
      <div class="macro-pair"><label>食事<select name="food">${options(FOODS, o.food)}</select></label>
        <label>薬<select name="potion">${options(POTIONS, o.potion)}</select></label></div>
      <p class="hint macro-total" id="macroTotal"></p>
      ${hqHtml(r)}
      <label>目標<select name="goal">
        <option value="quality"${o.goal === "quality" ? " selected" : ""}>品質をできるだけ上げる</option>
        <option value="finish"${o.goal === "finish" ? " selected" : ""}>完成だけを目指す（短いマクロ）</option></select></label>
      <div class="form-actions"><button type="submit" class="btn btn-primary" id="macroRun">マクロを作る</button>
        <button type="button" class="btn" id="macroStop" data-m-stop hidden>やめる</button></div>
      <p id="macroStatus" role="status" class="macro-status"></p></form>`;
    updateTotal(); updateHqSum(); showRunning();
  }

  function readForm() {
    const f = $("macroForm");
    const stats = { manipulation: f.elements.manipulation.checked };
    STATS.forEach((x) => { stats[x.key] = toNumber(f.elements[x.key].value); });
    return { stats, bad: badField(stats), opts: { food: f.elements.food.value, potion: f.elements.potion.value, goal: f.elements.goal.value } };
  }

  /** 食事・薬を使ったあとの数値を表示する */
  function updateTotal() {
    const { stats, opts } = readForm();
    const b = bonus(stats, opts);
    $("macroTotal").textContent = opts.food || opts.potion
      ? "使ったあと：" + STATS.slice(0, 3).map((f) => `${f.label} ${stats[f.key] ? stats[f.key] + b[f.key] : "—"}${b[f.key] ? `（+${b[f.key]}）` : ""}`).join("、") : "";
  }

  const status = (text, ng) => { const el = $("macroStatus"); if (el) { el.textContent = text; el.classList.toggle("warn", !!ng); } };

  function showRunning() {
    const run = $("macroRun");
    if (!run) return;
    run.disabled = !!running;
    $("macroStop").hidden = !running;
    if (running) {
      const sec = Math.floor((performance.now() - running.started) / 1000);
      status(`「${running.recipe.name}」を計算中… ${sec}秒${sec >= 20 ? "（条件によっては1分以上かかることがあります）" : ""}`);
    }
  }

  function start() {
    const { stats, bad, opts } = readForm();
    if (bad) { status(`${bad.label}を1〜${bad.max}の数字で入れてください。`, true); $("macroForm").elements[bad.key].focus(); return; }
    const r = picked, b = bonus(stats, opts);
    const total = { craftsmanship: stats.craftsmanship + b.craftsmanship, control: stats.control + b.control, cp: stats.cp + b.cp };
    if (total.craftsmanship < r.needCraft || total.control < r.needControl) {
      status(`数値が足りないので作れません。作業精度 ${r.needCraft || "—"} 以上、加工精度 ${r.needControl || "—"} 以上が必要です。`, true);
      return;
    }
    if (hq.mode === "custom" && r.hqMax && hq.value === "") { status("初期品質を入れてください。", true); $("macroForm").elements.hqValue.focus(); return; }
    const initial = initialQuality(r);
    const hqText = hq.mode === "pick" && initial ? hqItems(r).map((x, i) => (hq.picks[i] ? `${x.name} HQ×${hq.picks[i]}` : "")).filter(Boolean).join("、") : "";
    // 目標が「完成だけ」でも、完成に品質が必要なレシピは、その品質までは上げる
    const target = opts.goal === "finish" ? r.needQuality : r.quality;
    const input = Object.assign({
      level: stats.level, manipulation: stats.manipulation ? 1 : 0, recipeLevel: r.level,
      maxProgress: r.progress, maxQuality: Math.max(0, target - initial), maxDurability: r.durability,
    }, total, coefficients(r));

    const worker = new Worker(withVer("js/macro-worker.js"));
    const job = { recipe: r, crafter: pickedJob, stats, total, opts, initial, hqText, goal: opts.goal, started: performance.now(), best: null };
    job.finish = (res) => {
      if (running !== job) return;
      clearInterval(job.timer);
      worker.terminate(); // 使ったメモリを返す
      running = null;
      result = Object.assign(job, { res, seconds: (performance.now() - job.started) / 1000 });
      if (!isOpen()) return;
      showRunning();
      status(res.status === "cancelled" ? "やめました。" : "");
      renderResult();
      $("macroResult").scrollIntoView({ behavior: "smooth", block: "start" });
    };
    worker.onmessage = (e) => {
      if (e.data.type === "solution") { if (e.data.solution.status === "ok") job.best = e.data.solution; }
      else job.finish(e.data.result);
    };
    worker.onerror = (e) => job.finish({ status: "error", message: e.message || "計算を始められませんでした" });
    running = job; result = null;
    job.timer = setInterval(() => { if (isOpen()) showRunning(); }, 500);
    worker.postMessage({ input, wasmUrl: withVer("macro/craft_macro.wasm") });
    renderResult(); status(""); showRunning();
  }

  /** ゲームのマクロは15行まで。分けるときは、最後の行を「終わった合図」にする */
  function toMacros(actions) {
    const line = (a) => `/ac ${a.name} <wait.${a.wait}>`;
    if (actions.length <= 15) return [actions.map(line).join("\n")];
    const out = [];
    for (let i = 0; i < actions.length; i += 14) {
      out.push([...actions.slice(i, i + 14).map(line), `/echo マクロ${out.length + 1} 終了 <se.1>`].join("\n"));
    }
    return out;
  }

  // ---------- PS5用（貼り付けると改行が消え、1行に全角90文字までしか入らないため、短く区切る） ----------
  const PS5_MAX = 90;
  /** マクロの文字 → 90文字以内にまとめたかたまりの配列。行の途中では区切らない */
  function ps5Parts(macro) {
    const parts = [];
    macro.split("\n").forEach((line) => {
      const last = parts.length - 1;
      if (last >= 0 && (parts[last] + " " + line).length <= PS5_MAX) parts[last] += " " + line;
      else parts.push(line);
    });
    return parts;
  }
  const ps5List = (macros) => macros.flatMap((m, i) => ps5Parts(m).map((text, k, all) => ({ title: `マクロ${i + 1}の${k + 1}/${all.length}`, text })));
  function ps5Html(macros) {
    return `<details class="macro-ps5"><summary class="btn">PS5で使う（貼り付け用の表示とやり方）</summary>
      <p class="warn">お試し中の方法です。PS5で使えたか、どこで止まったか（方法Aの6番、など）を教えてもらえると助かります。</p>
      <p>PS5では、貼り付けると改行が消え、1行に入る文字数にも限りがあります。そのため、${PS5_MAX}文字以内に区切ってあります。</p>
      <p>キーボードがある人は<b>方法A</b>、ない人は<b>方法B</b>を試してください。</p>
      <h3>方法A：キーボードを使う（ロドスト日記の下書き）</h3>
      <p class="hint">用意する物：スマホかパソコン、PS5につないだキーボード（USBかBluetooth）</p>
      <ol>
        <li>スマホかパソコンで、下の「日記用に全部コピー」を押します。</li>
        <li>ロドストで自分の日記の作成画面を開き、本文に貼り付けて、<b>公開せずに下書き保存</b>します。</li>
        <li>PS5のFF14で「システムメニュー」からロドストを開き、ログインします。見つからないときは、チャットに <code>/playguide</code> と入れると開けます。</li>
        <li>さっきの下書きの編集画面を開きます。「/ac」で始まる1かたまりを Shift＋矢印キー で選び、Ctrl＋C でコピーします。【 】の見出しは選びません。</li>
        <li>ロドストを閉じて、「ユーザーマクロ」の編集画面で、入力する行を選びます。</li>
        <li>△ボタンでソフトウェアキーボードを出し、OPTIONSボタンを押して「貼り付け」を選びます（Ctrl＋V では貼れないことがあります）。</li>
        <li>1行につながって入るので、2つ目からの「/」の前で改行します。「/ac」が1行に1つずつ並べば大丈夫です。</li>
        <li>次のかたまりも、続きの行に同じように貼り付けます。${macros.length > 1 ? "マクロ2からは、別のマクロ欄に入れます。" : ""}</li>
      </ol>
      <p><button type="button" class="btn btn-primary" data-m-ps5>日記用に全部コピー</button></p>
      <h3>方法B：キーボードなし（スマホのPSリモートプレイ）</h3>
      <p class="hint">用意する物：スマホと「PS Remote Play」アプリ。先に、PS5の「設定」→「システム」→「リモートプレイ」で有効にし、アプリにPS5と同じアカウントでサインインしておきます。</p>
      <ol>
        <li>PS5のFF14で「ユーザーマクロ」の編集画面を開き、入力する行を選んで、文字を入れられる状態にします。</li>
        <li>スマホで、下の区切ったマクロの「コピー」を押します。最初は「${ps5List(macros)[0].title}」です。</li>
        <li>スマホで「PS Remote Play」を開き、PS5につなぎます。</li>
        <li><b>スマホの画面に出ている△</b>を押して、文字の入力欄を出します。PS5のコントローラーで△を押してしまったら、○で閉じてやり直します。</li>
        <li>スマホの入力欄を長押しして貼り付け、確定します。</li>
        <li>1行につながって入るので、2つ目からの「/」の前で改行します。「/ac」が1行に1つずつ並べば大丈夫です。</li>
        <li>スマホでこのページに戻り、次のかたまりも同じように、続きの行へ入れます。${macros.length > 1 ? "マクロ2からは、別のマクロ欄に入れます。" : ""}</li>
      </ol>
      <p class="hint">スマホでアプリを切り替えると、リモートプレイの接続が切れることがあります。そのときは、つなぎ直してください。</p>
      <h3>区切ったマクロ</h3>
      <div class="macro-outs">${ps5List(macros).map((x) => `<div class="macro-out"><div class="macro-out-head"><h3>${x.title}</h3>
        <button type="button" class="btn small" data-m-copy>コピー</button></div><pre>${C.esc(x.text)}</pre></div>`).join("")}</div></details>`;
  }

  function renderResult() {
    const box = $("macroResult");
    if (!box) return;
    if (!result) { box.innerHTML = ""; return; }
    const { res, recipe: r, total, opts, initial, hqText } = result;
    const a = res.status === "ok" ? res : res.status === "cancelled" ? result.best : null;
    const title = `<h2>${C.esc(r.name)}</h2>`;
    if (!a) {
      box.innerHTML = res.status === "cancelled" ? "" : `<section class="panel">${title}<p class="warn">${res.status === "no_solution"
        ? "この数値では、完成できる手順がありませんでした。装備や食事・薬で作業精度やCPを上げてみてください。"
        : "計算できませんでした。" + C.esc(res.message)}</p></section>`;
      return;
    }
    const quality = Math.min(r.quality, a.quality + initial);
    const pct = r.quality ? Math.floor(quality / r.quality * 100) : 100;
    const wait = a.actions.reduce((n, x) => n + x.wait, 0);
    const macros = toMacros(a.actions);
    const label = (v) => (v ? v.replace(":hq", " HQ").replace(":nq", " NQ") : "");
    const cond = [`作業精度 ${total.craftsmanship}`, `加工精度 ${total.control}`, `CP ${total.cp}`, label(opts.food), label(opts.potion),
      initial ? `初期品質 ${C.num(initial)}${hqText ? `（${hqText}）` : ""}` : "HQ素材なし"].filter(Boolean).join(" ／ ");
    const short = r.needQuality && quality < r.needQuality;
    const tip = short ? `<p class="warn">完成に必要な品質（${C.num(r.needQuality)}）に届いていません。このマクロでは完成しません。</p>`
      : pct < 100 && result.goal === "quality" ? `<p class="hint">${r.hqMax && initial < hqFull(r) ? "HQ素材を増やすか、食事・薬" : "食事・薬や装備"}を変えると、品質がもっと上がることがあります。</p>` : "";
    box.innerHTML = `<section class="panel">${title}
      ${res.status === "cancelled" ? `<p class="warn">途中でやめたときの仮の答えです。最後まで計算すると、もっと良くなることがあります。</p>` : ""}
      <dl class="macro-summary">
        <div><dt>品質</dt><dd>${pct}％<small>${C.num(quality)} / ${C.num(r.quality)}</small></dd></div>
        ${r.noHq ? "" : `<div><dt>HQになる確率</dt><dd>${HQ_RATE[pct]}％</dd></div>`}
        <div><dt>手数</dt><dd>${a.actions.length}手<small>約${wait}秒</small></dd></div>
        <div><dt>残り</dt><dd>CP ${a.cp}<small>耐久 ${a.durability}</small></dd></div></dl>
      ${tip}
      <p class="hint">使う条件：${C.esc(cond)}<br>数値・食事・薬が違うと、途中で失敗することがあります。${r.hqMax ? "HQ素材は、これより多く使う分には大丈夫です。少ないと品質が足りなくなります。" : ""}初めて使うときは製作練習で試してください。</p>
      <div class="macro-outs">${macros.map((m, i) => `<div class="macro-out"><div class="macro-out-head"><h3>${macros.length > 1 ? `マクロ${i + 1}` : "マクロ"}</h3>
        <button type="button" class="btn btn-primary small" data-m-copy="${i}">コピー</button></div><pre>${C.esc(m)}</pre></div>`).join("")}</div>
      ${macros.length > 1 ? `<p class="hint">1つ終わるごとに音が鳴ります。順番に押してください。</p>` : ""}
      ${ps5Html(macros)}</section>`;
    ps5Text = ps5List(macros).map((x) => `【${x.title}】\n${x.text}`).join("\n\n");
    box.dataset.count = macros.length;
  }

  // ---------- 操作 ----------
  function onClick(e) {
    const t = e.target.closest("button");
    if (!t || !isOpen()) return;
    const d = t.dataset;
    if (d.mFilter != null) {
      jobFilter = d.mFilter;
      document.querySelectorAll("[data-m-filter]").forEach((x) => { const on = x === t; x.classList.toggle("is-active", on); x.setAttribute("aria-pressed", on); });
      renderList();
    } else if (d.mPick != null) {
      const next = recipes[Number(d.mPick)];
      if (next !== picked) { picked = next; hq = { mode: hq.mode === "all" ? "all" : "none", value: "", picks: [] }; }
      pickedJob = jobFilter && picked.jobs.includes(jobFilter) ? jobFilter : picked.jobs[0];
      document.querySelectorAll("[data-m-pick]").forEach((x) => { const on = x === t; x.classList.toggle("is-active", on); x.setAttribute("aria-pressed", on); });
      renderSettings();
      // スマホでは入力欄が一覧の下にあるので、そこまで動かす
      if (window.matchMedia("(max-width: 900px)").matches) $("macroSettings").scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (d.mStop != null) { if (running) running.finish({ status: "cancelled" }); }
    else if (d.mRetry != null) render();
    else if (d.mFill != null) fillAll();
    else if (d.mSame != null) {
      const bad = saveFromForm();
      if (bad) status(`${bad.label}を1〜${bad.max}の数字で入れてください。`, true);
      else C.toast(`${pickedJob}の数値として保存しました`);
    }
    else if (d.mCopy != null || d.mPs5 != null) {
      const text = d.mPs5 != null ? ps5Text : t.closest(".macro-out").querySelector("pre").textContent;
      navigator.clipboard.writeText(text).then(() => C.toast("コピーしました"), () => C.toast("コピーできませんでした"));
    }
  }

  function onInput(e) {
    const t = e.target;
    if (t.matches("[data-m-query]")) { query = t.value; renderList(); return; }
    if (t.matches("[data-m-level]")) { levelFilter = t.value; renderList(); return; }
    if (t.matches("[data-m-cell]")) { saveRow(t.closest(".macro-row")); return; }
    if (!t.form || t.form.id !== "macroForm") return;
    if (t.name === "job") { pickedJob = t.value; renderSettings(); return; }
    if (t.name === "hqMode") { 
      hq.mode = t.value;
      $("macroHqValue").hidden = hq.mode !== "custom";
      if ($("macroHqPick")) $("macroHqPick").hidden = hq.mode !== "pick";
      return;
    }
    if (t.name === "hqPick") { hq.picks[Number(t.dataset.i)] = Number(t.value); updateHqSum(); return; }
    if (t.name === "hqValue") { hq.value = t.value; return; }
    // 食事や目標を変えただけのときは、仮の数値をその職のものとして保存しない
    if (t.name === "manipulation" || STATS.some((f) => f.key === t.name)) saveFromForm();
    C.save(K_FORM, readForm().opts);
    updateTotal();
  }

  function init(ctx) {
    C = ctx;
    C.app.addEventListener("click", onClick);
    C.app.addEventListener("input", onInput);
    C.app.addEventListener("toggle", (e) => { if (e.target.id === "macroTable") tableOpen = e.target.open; }, true);
    C.app.addEventListener("submit", (e) => {
      if (e.target.id !== "macroForm") return;
      e.preventDefault();
      if (!running) start();
    });
  }

  return { init, render };
})();
