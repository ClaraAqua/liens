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
  let pending = 0;           // 数値がまだ入っていないレシピの数
  let noSheet = false;       // スプレッドシートに「製作レシピ」シートがない
  let query = "", jobFilter = "", levelFilter = "";
  let picked = null;         // 選んだレシピ
  let pickedJob = "";
  let hq = { mode: "none", value: "" };
  let running = null;        // 計算中の情報
  let result = null;         // 最後の結果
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
    return [...map.values()].sort((a, b) => b.level - a.level || b.volume - a.volume); // レベルが高く、新しい秘伝書のものから
  }

  // ---------- 数値 ----------
  function savedStats(job) {
    const all = C.load(K_STATS, {});
    return Object.assign({ craftsmanship: "", control: "", cp: "", level: 100, manipulation: true }, all._last, all[job]);
  }
  function saveStats(job, s) {
    const all = C.load(K_STATS, {});
    all[job] = s; all._last = s; // まだ入れていない職には、最後に入れた数値を仮に出す
    C.save(K_STATS, all);
  }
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
  const hqFull = (r) => Math.floor(r.quality * r.hqMax / 100);
  function initialQuality(r) {
    if (!r.hqMax || hq.mode === "none") return 0;
    if (hq.mode === "all") return hqFull(r);
    return Math.max(0, Math.min(r.quality, Math.floor(Number(hq.value) || 0)));
  }

  // ---------- 画面 ----------
  const head = `<div class="page-head"><p class="eyebrow">Macro</p><h1>製作マクロ</h1>
    <p>作りたい物とあなたの数値を入れると、ゲームにそのまま貼れる製作マクロを作ります。</p></div>`;
  const credit = `<p class="hint">計算には <a href="https://github.com/KonaeAkira/raphael-rs" target="_blank" rel="noopener">Raphael</a>（<a href="macro/LICENSE-raphael.txt" target="_blank" rel="noopener">Apache License 2.0</a>）を使っています。レシピの数値は公式サイトの製作手帳のものです。</p>`;
  const stars = (n) => (n ? `<span class="macro-stars" aria-label="星${n}">${"★".repeat(n)}</span>` : "");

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
      noSheet = !!data.noSheet;
      pending = data.pending;
      if (!isOpen()) return;
    }
    if (!recipes.length) { C.app.innerHTML = head + `<div class="panel empty" id="macroPage">${noSheet
      ? "スプレッドシートに「製作レシピ」シートが見つかりません。管理している人に知らせてください。"
      : "レシピを集めているところです。しばらくしてから、もう一度開いてください。"}</div>`; recipes = null; return; }
    C.app.innerHTML = head + `<div id="macroPage">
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
    const rows = [r.items === "なし" ? "" : r.items, r.crystals].filter(Boolean).join(" / ").split(" / ").map((s) => {
      const i = s.lastIndexOf("×");
      return `<li><span>${C.esc(s.slice(0, i))}</span><b>×${C.esc(s.slice(i + 1))}</b></li>`;
    }).join("");
    return `<h3 class="macro-items-title">必要な素材<small>1回分${r.makes ? `（${r.makes}個できる）` : ""}</small></h3><ul class="macro-items">${rows}</ul>`;
  }

  function renderSettings() {
    const box = $("macroSettings");
    if (!picked) { box.innerHTML = `<h2>あなたの数値</h2><p class="muted">先に「作る物」を選んでください。</p>`; return; }
    const r = picked;
    const info = `<h2>${C.esc(r.name)} ${stars(r.stars)}</h2>
      <p class="hint">Lv${r.level} ／ 工数 ${C.num(r.progress)} ／ 耐久 ${r.durability} ／ 品質 ${C.num(r.quality)}${r.book ? " ／ " + C.esc(r.book) : ""}</p>${itemsHtml(r)}`;
    if (r.expert) { box.innerHTML = info + `<p class="warn">高難易度レシピは、製作中の状態に合わせて手順を変える必要があるため、マクロには向きません。</p>`; return; }
    if (!coefficients(r)) { box.innerHTML = info + `<p class="warn">製作レベル${r.level}のレシピの計算には、まだ対応していません。</p>`; return; }
    const s = savedStats(pickedJob), o = formOpts();
    box.innerHTML = info + `<form id="macroForm" class="form macro-form" novalidate>
      ${r.jobs.length > 1 ? `<label>製作職<select name="job">${r.jobs.map((j) => `<option${j === pickedJob ? " selected" : ""}>${j}</option>`).join("")}</select></label>`
        : `<p class="macro-job">${C.jobIcon(pickedJob)}<b>${C.esc(pickedJob)}</b>の数値 <span class="muted">（食事・薬を使う前）</span></p>`}
      <div class="macro-stats">${STATS.map((f) => `<label>${f.label}<input type="number" name="${f.key}" min="1" max="${f.max}" inputmode="numeric" value="${C.esc(s[f.key])}"></label>`).join("")}</div>
      <label class="check"><input type="checkbox" name="manipulation"${s.manipulation ? " checked" : ""}><span>マニピュレーションを習得している</span></label>
      <div class="macro-pair"><label>食事<select name="food">${options(FOODS, o.food)}</select></label>
        <label>薬<select name="potion">${options(POTIONS, o.potion)}</select></label></div>
      <p class="hint macro-total" id="macroTotal"></p>
      ${r.hqMax ? `<label>HQ素材<select name="hqMode">
          <option value="none"${hq.mode === "none" ? " selected" : ""}>使わない</option>
          <option value="all"${hq.mode === "all" ? " selected" : ""}>全部HQにする（初期品質 ${C.num(hqFull(r))}）</option>
          <option value="custom"${hq.mode === "custom" ? " selected" : ""}>一部だけ使う（初期品質を入れる）</option></select></label>
        <label id="macroHqValue"${hq.mode === "custom" ? "" : " hidden"}>初期品質<span class="hint">製作手帳でHQ素材を選んだときに表示される、最初の品質です。</span>
          <input type="number" name="hqValue" min="0" max="${r.quality}" inputmode="numeric" value="${C.esc(hq.value)}"></label>`
        : `<p class="hint">このレシピは、HQ素材を使っても最初の品質は上がりません。</p>`}
      <label>目標<select name="goal">
        <option value="quality"${o.goal === "quality" ? " selected" : ""}>品質をできるだけ上げる</option>
        <option value="finish"${o.goal === "finish" ? " selected" : ""}>完成だけを目指す（短いマクロ）</option></select></label>
      <div class="form-actions"><button type="submit" class="btn btn-primary" id="macroRun">マクロを作る</button>
        <button type="button" class="btn" id="macroStop" data-m-stop hidden>やめる</button></div>
      <p id="macroStatus" role="status" class="macro-status"></p></form>`;
    updateTotal(); showRunning();
  }

  function readForm() {
    const f = $("macroForm");
    const stats = { manipulation: f.elements.manipulation.checked };
    let bad = null;
    STATS.forEach((x) => {
      const v = f.elements[x.key].value === "" ? NaN : Number(f.elements[x.key].value);
      stats[x.key] = v;
      if (!bad && (!Number.isInteger(v) || v < 1 || v > x.max)) bad = x;
    });
    return { stats, bad, opts: { food: f.elements.food.value, potion: f.elements.potion.value, goal: f.elements.goal.value } };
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
    // 目標が「完成だけ」でも、完成に品質が必要なレシピは、その品質までは上げる
    const target = opts.goal === "finish" ? r.needQuality : r.quality;
    const input = Object.assign({
      level: stats.level, manipulation: stats.manipulation ? 1 : 0, recipeLevel: r.level,
      maxProgress: r.progress, maxQuality: Math.max(0, target - initial), maxDurability: r.durability,
    }, total, coefficients(r));

    const worker = new Worker(withVer("js/macro-worker.js"));
    const job = { recipe: r, crafter: pickedJob, stats, total, opts, initial, goal: opts.goal, started: performance.now(), best: null };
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

  function renderResult() {
    const box = $("macroResult");
    if (!box) return;
    if (!result) { box.innerHTML = ""; return; }
    const { res, recipe: r, total, opts, initial } = result;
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
      initial ? `初期品質 ${C.num(initial)}` : "HQ素材なし"].filter(Boolean).join(" ／ ");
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
      <p class="hint">使う条件：${C.esc(cond)}<br>数値・食事・薬・HQ素材が違うと、途中で失敗することがあります。初めて使うときは製作練習で試してください。</p>
      <div class="macro-outs">${macros.map((m, i) => `<div class="macro-out"><div class="macro-out-head"><h3>${macros.length > 1 ? `マクロ${i + 1}` : "マクロ"}</h3>
        <button type="button" class="btn btn-primary small" data-m-copy="${i}">コピー</button></div><pre>${C.esc(m)}</pre></div>`).join("")}</div>
      ${macros.length > 1 ? `<p class="hint">1つ終わるごとに音が鳴ります。順番に押してください。</p>` : ""}</section>`;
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
      if (next !== picked) { picked = next; hq = { mode: hq.mode === "all" ? "all" : "none", value: "" }; }
      pickedJob = jobFilter && picked.jobs.includes(jobFilter) ? jobFilter : picked.jobs[0];
      document.querySelectorAll("[data-m-pick]").forEach((x) => { const on = x === t; x.classList.toggle("is-active", on); x.setAttribute("aria-pressed", on); });
      renderSettings();
      // スマホでは入力欄が一覧の下にあるので、そこまで動かす
      if (window.matchMedia("(max-width: 900px)").matches) $("macroSettings").scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (d.mStop != null) { if (running) running.finish({ status: "cancelled" }); }
    else if (d.mRetry != null) render();
    else if (d.mCopy != null) {
      const text = t.closest(".macro-out").querySelector("pre").textContent;
      navigator.clipboard.writeText(text).then(() => C.toast("コピーしました"), () => C.toast("コピーできませんでした"));
    }
  }

  function onInput(e) {
    const t = e.target;
    if (t.matches("[data-m-query]")) { query = t.value; renderList(); return; }
    if (t.matches("[data-m-level]")) { levelFilter = t.value; renderList(); return; }
    if (!t.form || t.form.id !== "macroForm") return;
    if (t.name === "job") { pickedJob = t.value; renderSettings(); return; }
    if (t.name === "hqMode") { hq.mode = t.value; $("macroHqValue").hidden = hq.mode !== "custom"; return; }
    if (t.name === "hqValue") { hq.value = t.value; return; }
    const { stats, bad, opts } = readForm();
    if (!bad) saveStats(pickedJob, stats);
    C.save(K_FORM, opts);
    updateTotal();
  }

  function init(ctx) {
    C = ctx;
    C.app.addEventListener("click", onClick);
    C.app.addEventListener("input", onInput);
    C.app.addEventListener("submit", (e) => {
      if (e.target.id !== "macroForm") return;
      e.preventDefault();
      if (!running) start();
    });
  }

  return { init, render };
})();
