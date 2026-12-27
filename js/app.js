/* Liens FC ポータル 画面ロジック */
(function () {
  "use strict";

  const CFG = window.LIENS_CONFIG;
  const MODE = CFG.mode === "sheets" && CFG.endpoint ? "sheets" : "local";
  const Calc = window.LiensCalc;
  let DATA = null;
  const app = document.getElementById("app");

  // ---------- 共通ユーティリティ ----------
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const gil = (n) => (n == null ? "—" : Math.round(n).toLocaleString("ja-JP") + " gil");
  const num = (n) => (n == null ? "—" : Number(n).toLocaleString("ja-JP"));
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
  const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  const fmtDate = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 2600);
  }

  let priceMap = new Map();
  let recipes = {};
  const hasRecipe = (n) => !!recipes[n];
  function setData(d) {
    DATA = d;
    priceMap = new Map(d.prices.items.map((p) => [p.name, p]));
    recipes = d.recipes;
  }

  // ---------- スプレッドシート(Apps Script)との通信 ----------
  class ApiError extends Error { constructor(code) { super(code); this.code = code; } }
  const Auth = {
    get member() { return localStorage.getItem("liens.memberKey") || ""; },
    set member(v) { v ? localStorage.setItem("liens.memberKey", v) : localStorage.removeItem("liens.memberKey"); },
    get crafter() { return sessionStorage.getItem("liens.crafterKey") || ""; },
    set crafter(v) { v ? sessionStorage.setItem("liens.crafterKey", v) : sessionStorage.removeItem("liens.crafterKey"); },
  };
  async function api(action, extra) {
    let res;
    try {
      // text/plain で送ると、Apps Script でも事前確認(CORS preflight)なしで通る
      res = await fetch(CFG.endpoint, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({ action, key: Auth.member }, extra || {})),
      });
    } catch (e) { throw new ApiError("network"); }
    let j;
    try { j = await res.json(); } catch (e) { throw new ApiError("bad-response"); }
    if (!j.ok) throw new ApiError(j.error || "error");
    return j;
  }
  function errorText(e) {
    const code = e && e.code;
    if (code === "network") return "通信できませんでした。電波の状態を確認して、もう一度お試しください。";
    if (code === "crafter-auth") return "製作者パスワードが違います。";
    if (code === "auth") return "合言葉が違います。";
    return "エラーが起きました: " + (e && e.message || e);
  }

  // ---------- 注文の保存先 ----------
  const LocalStore = {
    key: "liens.orders.v1",
    async list() { return load(this.key, []); },
    async add(order) {
      const all = load(this.key, []);
      order = Object.assign({}, order, { id: "L" + Date.now().toString(36).toUpperCase() });
      all.unshift(order); save(this.key, all); return order;
    },
    async update(id, patch) {
      const all = load(this.key, []);
      const o = all.find((x) => x.id === id);
      if (o) { Object.assign(o, patch, { updatedAt: new Date().toISOString() }); save(this.key, all); }
      return o;
    },
    async remove(id) { save(this.key, load(this.key, []).filter((x) => x.id !== id)); },
    async checkCrafter() { return true; },
  };
  const SheetsStore = {
    async list() { return (await api("orders")).orders; },
    async add(order) { return (await api("order", { order })).order; },
    async update(id, patch) { return (await api("update", { id, patch, crafterKey: Auth.crafter })).order; },
    async remove(id) { await api("delete", { id, crafterKey: Auth.crafter }); },
    async checkCrafter(pw) { try { await api("checkCrafter", { crafterKey: pw }); return true; } catch (e) { if (e.code === "crafter-auth") return false; throw e; } },
  };
  const Store = MODE === "sheets" ? SheetsStore : LocalStore;

  // ---------- カート（選んだ品目・持ち込み数） ----------
  const cart = {
    items: load("liens.cart.v1", {}),     // { 品目名: 個数 }
    brought: load("liens.brought.v1", {}), // { 素材名: 持ち込み数 }
    set(name, qty) {
      qty = Math.max(0, Math.min(999, Math.floor(Number(qty) || 0)));
      if (qty > 0) this.items[name] = qty; else delete this.items[name];
      save("liens.cart.v1", this.items);
    },
    add(name, d) { this.set(name, (this.items[name] || 0) + d); },
    setBrought(name, qty) {
      qty = Math.max(0, Math.floor(Number(qty) || 0));
      if (qty > 0) this.brought[name] = qty; else delete this.brought[name];
      save("liens.brought.v1", this.brought);
    },
    clear() { this.items = {}; this.brought = {}; save("liens.cart.v1", {}); save("liens.brought.v1", {}); },
    list() { return Object.entries(this.items).map(([name, qty]) => ({ name, qty })); },
  };

  // 入手手段の並び順（config の sourceOrder。上ほど入手が大変）
  function sourceRank(src) {
    const order = CFG.sourceOrder || [];
    const i = order.findIndex((k) => String(src || "").startsWith(k));
    return i < 0 ? order.length : i;
  }
  const bySource = (a, b) => sourceRank(a.source) - sourceRank(b.source)
    || (a.source || "").localeCompare(b.source || "", "ja") || a.name.localeCompare(b.name, "ja");

  function compute(items, brought) {
    const ex = Calc.expand(items, recipes);
    const pr = Calc.price(ex.leaves, priceMap, brought);
    pr.rows.sort(bySource);
    return { ...ex, ...pr, tokens: tokensOf(pr.rows) };
  }

  // 数理（トークン）: 買取価格表の備考「数理:10」から、素材1個に必要な数を読む
  function tokenCost(name) {
    const p = priceMap.get(name);
    const m = p && String(p.note || "").match(/数理\s*[:：]\s*(\d+)/);
    return m ? Number(m[1]) : 0;
  }
  // need: 必要な素材すべての分 ／ buy: 持ち込みを差し引いた分
  function tokensOf(rows) {
    let need = 0, buy = 0;
    rows.forEach((r) => { const c = tokenCost(r.name); need += c * r.need; buy += c * r.buy; });
    return { need, buy };
  }
  const tokenText = (t) => `${num(t.need)}${t.buy !== t.need ? `（持ち込み差引後 ${num(t.buy)}）` : ""}`;

  // =====================================================================
  // 発注ページ
  // =====================================================================
  const TABS = [
    { id: "combat", label: "戦闘職" },
    { id: "crafter", label: "クラフター" },
    { id: "gatherer", label: "ギャザラー" },
    { id: "consumable", label: "食事・薬" },
  ];
  let currentTab = load("liens.tab.v1", "combat");
  const currentGroup = load("liens.role.v2", {}); // タブごとに表示中のロール番号

  const jobIcon = (name, cls) => {
    const f = CFG.jobIcons && CFG.jobIcons[name];
    return f ? `<img class="${cls || "job-icon"}" src="img/jobs/${f}.png" alt="" width="24" height="24" loading="lazy">` : "";
  };

  // 「近接（モンク、侍）」→ ロール「近接」。同じロールの装備系統をまとめて1ページにする
  const roleOf = (g) => g.name.split("（")[0].trim();
  function rolesFor(kind) {
    const roles = [];
    DATA.catalog.groups.forEach((g, gi) => {
      if (g.kind !== kind) return;
      const name = roleOf(g);
      let r = roles.find((x) => x.name === name);
      if (!r) { r = { name, sets: [] }; roles.push(r); }
      r.sets.push(gi);
    });
    return roles;
  }

  // ジョブボタン: そのジョブの防具＋アクセサリ＋武器(道具)を追加。リングは2個。
  // 防具・アクセを複数頼むことはないので、追加済みなら武器(道具)だけ追加する。
  // 防具とアクセサリは別々に判定する（竜騎士→モンクのように、アクセだけ共通で防具は別の場合があるため）
  function jobAdds(g, job) {
    const added = (names) => names.some((n) => cart.items[n] > 0);
    const armorAdded = added(g.armor), accAdded = added(g.accessories);
    const list = []
      .concat(armorAdded ? [] : g.armor.map((name) => ({ name, qty: 1 })))
      .concat(accAdded ? [] : g.accessories.map((name) => ({ name, qty: setQty(name) })))
      .concat(job.items.map((name) => ({ name, qty: 1 })));
    return { list: list.filter((x) => hasRecipe(x.name)), toolsOnly: armorAdded && accAdded };
  }

  function qtyControl(name, opts) {
    const q = cart.items[name] || 0;
    if (!hasRecipe(name)) {
      return `<div class="item is-disabled" title="${esc(name)}">
        <span class="item-name">${esc(name)}</span>
        <span class="badge badge-muted">レシピ未登録</span></div>`;
    }
    return `<div class="item${q ? " is-selected" : ""}" title="${esc(name)}">
      <span class="item-name">${esc(name)}</span>
      <span class="stepper">
        <button type="button" class="step" data-step="-1" data-name="${esc(name)}" aria-label="${esc(name)}を1つ減らす">−</button>
        <input type="number" min="0" max="999" inputmode="numeric" value="${q}" data-qty="${esc(name)}" aria-label="${esc(name)}の個数">
        <button type="button" class="step" data-step="1" data-name="${esc(name)}" aria-label="${esc(name)}を1つ増やす">＋</button>
      </span>${opts && opts.stack ? `<button type="button" class="step-stack" data-step="99" data-name="${esc(name)}" title="1スタック（99個）増やす" aria-label="${esc(name)}を99個増やす">+99</button>` : ""}</div>`;
  }

  // opts.stack: 食事・薬のように99個単位で頼むものは「+99」ボタンを付ける
  function itemList(title, names, opts) {
    if (!names.length) return "";
    return `<div class="item-block">${title ? `<div class="item-block-head"><h4>${esc(title)}</h4></div>` : ""}
      <div class="items">${names.map((n) => qtyControl(n, opts)).join("")}</div></div>`;
  }

  // 一式: 防具＋アクセサリを1つずつ。リングは左右2つ必要なので2個
  const setQty = (name) => (/リング$/.test(name) && !/イヤリング$/.test(name) ? 2 : 1);

  function renderPicker() {
    let body = "";
    if (currentTab === "consumable") {
      const yieldNote = (n) => (recipes[n] && recipes[n].yield > 1 ? `（1回の製作で${recipes[n].yield}個）` : "");
      const f = DATA.catalog.foods, m = DATA.catalog.meds;
      body = `<div class="group-card"><h3>食事 <small>${esc(yieldNote(f[0]))}</small></h3>${itemList("", f, { stack: true })}</div>
              <div class="group-card"><h3>薬 <small>${esc(yieldNote(m[0]))}</small></h3>${itemList("", m, { stack: true })}</div>
              <p class="hint">個数は「欲しい個数」で入力してください。「+99」で1スタック（99個）ずつ増やせます。製作回数は自動で切り上げて計算します。</p>`;
    } else {
      const roles = rolesFor(currentTab);
      const idx = Math.min(currentGroup[currentTab] || 0, roles.length - 1);
      const role = roles[idx];
      const groupNames = (g) => [...g.armor, ...g.accessories, ...g.jobs.flatMap((j) => j.items)];
      const chips = roles.length > 1 ? `<div class="chips role-chips">${roles.map((r, i) => {
        const names = new Set(r.sets.flatMap((gi) => groupNames(DATA.catalog.groups[gi])));
        const n = [...names].reduce((s, name) => s + (cart.items[name] ? 1 : 0), 0);
        return `<button type="button" class="chip${i === idx ? " is-active" : ""}" data-group="${i}">${jobIcon(r.name, "chip-icon")}${esc(r.name)}${n ? ` <span class="chip-count">${n}</span>` : ""}</button>`;
      }).join("")}</div>` : "";
      const label = currentTab === "combat" ? "武器" : "道具";
      const jobButtons = role.sets.flatMap((gi) => DATA.catalog.groups[gi].jobs.map((j, ji) => {
        const { list } = jobAdds(DATA.catalog.groups[gi], j);
        const disabled = !list.length;
        return `<button type="button" class="job-btn" data-job="${gi}:${ji}"${disabled ? " disabled" : ""}
          title="${esc(disabled ? "レシピ未登録の装備です" : list.map((x) => `${x.name} ×${x.qty}`).join("\n"))}">${jobIcon(j.job)}<span>${esc(j.job)}</span><b>+1</b></button>`;
      })).join("");
      const jobHint = currentTab === "combat"
        ? "ジョブを押すと、そのジョブの防具・アクセサリ・武器をまとめて追加します（リングは2個）。防具・アクセサリが追加済みのときは武器だけを追加します。"
        : "ジョブを押すと、防具・アクセサリ・道具（メイン・サブ）を追加します。2つ目以降のジョブは道具だけを追加します。";
      const sets = role.sets.map((gi) => {
        const g = DATA.catalog.groups[gi];
        const m = g.name.match(/（([^）]+)）/);
        const title = role.sets.length > 1 && m ? `${m[1].replace(/、/g, "・")} 用` : "";
        const acc = itemList(g.accessoryNote ? `アクセサリ（${g.accessoryNote}）` : "アクセサリ", g.accessories);
        const jobs = g.jobs.length ? `<div class="item-block"><div class="item-block-head"><h4>${label}</h4></div>
          <div class="jobs">${g.jobs.map((j) => `<div class="job"><span class="job-name">${jobIcon(j.job)}${esc(j.job)}</span>
            <div class="items">${j.items.map(qtyControl).join("")}</div></div>`).join("")}</div></div>` : "";
        return `<div class="group-card">${title ? `<h3>${esc(title)}</h3>` : ""}${itemList("防具", g.armor)}${acc}${jobs}</div>`;
      }).join("");
      body = `${chips}<div class="job-bar"><div class="job-buttons">${jobButtons}</div><p class="hint">${jobHint}</p></div>${sets}`;
    }
    return `<div class="tabs" role="tablist">${TABS.map((t) =>
      `<button type="button" role="tab" class="tab${t.id === currentTab ? " is-active" : ""}" aria-selected="${t.id === currentTab}" data-tab="${t.id}">${t.label}</button>`).join("")}</div>
      <div class="picker-body">${body}</div>`;
  }

  function renderSummary(r) {
    const items = cart.list();
    if (!items.length) {
      return `<div class="summary-empty"><p>左の一覧から欲しいものを選んでください。</p>
        <p class="hint">必要な素材と金額が自動で計算されます。</p></div>`;
    }
    const warn = [];
    if (r.unpriced) warn.push(`価格が未設定の素材が ${r.unpriced} 種類あります（金額に含まれていません）`);
    if (r.cycles.length) warn.push(`レシピがループしています: ${r.cycles.join("、")}`);
    return `<ul class="cart-list">${items.map((it) => `<li><span>${esc(it.name)}</span>
        <span class="cart-qty">×${it.qty}<button type="button" class="x" data-remove="${esc(it.name)}" aria-label="${esc(it.name)}を外す">×</button></span></li>`).join("")}</ul>
      <button type="button" class="btn small btn-reset" data-clear>↺ 選択をリセット</button>
      <dl class="totals">
        <div><dt>素材費</dt><dd>${gil(r.gross)}</dd></div>
        <div><dt>持ち込み差引</dt><dd class="minus">${r.deduction ? "−" + gil(r.deduction) : "0 gil"}</dd></div>
        <div><dt>製作手数料</dt><dd class="muted">製作者が受付時に設定</dd></div>
        <div class="grand"><dt>現時点の合計</dt><dd>${gil(r.materialCost)}</dd></div>
      </dl>
      ${r.tokens.need ? `<dl class="totals tokens"><div><dt>必要な数理</dt><dd>${tokenText(r.tokens)}</dd></div></dl>` : ""}
      ${warn.map((w) => `<p class="warn">${esc(w)}</p>`).join("")}
      <a class="btn btn-primary block" href="#order-form">発注へ進む</a>`;
  }

  function renderMaterials(r) {
    if (!r.rows.length) return "";
    const rows = r.rows.map((m) => {
      const stock = m.buy === 0
        ? `<span class="badge badge-ok">持ち込みで足りる</span>`
        : m.inStock
          ? `<span class="badge badge-ok">在庫あり</span><span class="sub">在庫 ${num(m.stock)}</span>`
          : `<span class="badge badge-ng">あと ${num(m.shortage)} 必要</span><span class="sub">在庫 ${num(m.stock)}</span>`;
      return `<tr>
        <td class="mat-name" title="${esc(m.note)}">${esc(m.name)}</td>
        <td class="src">${esc(m.source)}</td>
        <td class="n">${num(m.need)}</td>
        <td class="n"><input type="number" min="0" max="${m.need}" inputmode="numeric" class="bring" value="${m.bring || ""}" placeholder="0" data-bring="${esc(m.name)}" aria-label="${esc(m.name)}の持ち込み数"></td>
        <td class="n strong">${num(m.buy)}</td>
        <td class="n col-unit">${m.unit == null ? '<span class="warn-inline">未設定</span>' : num(m.unit)}</td>
        <td class="n col-sub">${m.subtotal == null ? "—" : num(m.subtotal)}</td>
        <td class="stock">${stock}</td></tr>`;
    }).join("");
    const crafts = r.crafts.map((c) => `<tr><td>${esc(c.name)}${c.isOrdered ? ' <span class="badge badge-muted">完成品</span>' : ""}</td>
      <td class="n">${num(c.need)}</td><td class="n">${num(c.crafts)} 回${c.yield > 1 ? `（×${c.yield}）` : ""}</td>
      <td class="n">${c.made - c.need ? num(c.made - c.need) : ""}</td></tr>`).join("");
    return `<section class="panel">
      <h2>必要な素材</h2>
      <p class="hint">手持ちの素材を渡す場合は「持ち込み」に数を入れてください。その分が素材費から差し引かれます。</p>
      <div class="table-wrap"><table class="mat-table">
        <thead><tr><th>素材</th><th class="src">入手手段</th><th class="n">必要数</th><th class="n">持ち込み</th><th class="n">購入数</th><th class="n col-unit">単価</th><th class="n col-sub">小計</th><th>FC在庫</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <details class="crafts"><summary>製作工程（中間素材の製作回数）を見る</summary>
        <div class="table-wrap"><table><thead><tr><th>製作物</th><th class="n">必要数</th><th class="n">製作回数</th><th class="n">余り</th></tr></thead>
        <tbody>${crafts}</tbody></table></div></details>
    </section>`;
  }

  function renderOrderForm() {
    if (!cart.list().length) return "";
    const lastName = load("liens.requester.v1", "");
    return `<section class="panel" id="order-form">
      <h2>発注する</h2>
      <form id="orderForm" class="form">
        <label><span>キャラクター名 <span class="req">必須</span></span>
          <input name="requester" required maxlength="40" value="${esc(lastName)}" placeholder="例: Rita Weisenborn"></label>
        <label>メモ（希望の受け取り方法・期限など）
          <textarea name="note" rows="3" maxlength="500" placeholder="例: 週末までに欲しいです / ハウスのポストで受け取りたい"></textarea></label>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary">この内容で発注する</button>
          <button type="button" class="btn" data-copy>内容をコピー（Discord用）</button>
        </div>
      </form></section>`;
  }

  function renderOrder() {
    const r = compute(cart.list(), cart.brought);
    app.innerHTML = `<div class="page-head"><p class="eyebrow">Order</p><h1>製作依頼の発注</h1>
        <p>欲しい装備・食事・薬を選ぶと、必要な素材と金額を自動で計算します。</p></div>
      <div class="order-grid">
        <section class="picker panel">${renderPicker()}</section>
        <aside class="summary panel"><h2>選んだもの</h2><div id="summary">${renderSummary(r)}</div></aside>
      </div>
      <div id="materials">${renderMaterials(r)}</div>
      ${renderOrderForm()}`;
  }

  // 個数変更のたびに全体を描き直すと入力中のフォーカスが外れるため、集計部分だけを更新する
  function refreshOrderParts(opts) {
    const r = compute(cart.list(), cart.brought);
    document.getElementById("summary").innerHTML = renderSummary(r);
    if (!opts || !opts.keepMaterials) document.getElementById("materials").innerHTML = renderMaterials(r);
    else {
      // 持ち込み入力中: 表の数字だけ差し替える
      const tmp = document.createElement("div");
      tmp.innerHTML = renderMaterials(r);
      const fresh = tmp.querySelectorAll(".mat-table tbody tr");
      document.querySelectorAll("#materials .mat-table tbody tr").forEach((tr, i) => {
        if (!fresh[i]) return;
        [4, 6, 7].forEach((ci) => { tr.children[ci].innerHTML = fresh[i].children[ci].innerHTML; });
      });
      const crafts = document.querySelector("#materials details.crafts");
      const freshCrafts = tmp.querySelector("details.crafts tbody");
      if (crafts && freshCrafts) crafts.querySelector("tbody").innerHTML = freshCrafts.innerHTML;
    }
    const chips = document.querySelector(".role-chips");
    if (chips) {
      const tmp = document.createElement("div");
      tmp.innerHTML = renderPicker();
      const fresh = tmp.querySelector(".role-chips");
      if (fresh) chips.innerHTML = fresh.innerHTML;
    }
    const hasItems = cart.list().length > 0;
    const form = document.getElementById("order-form");
    if (hasItems && !form) app.insertAdjacentHTML("beforeend", renderOrderForm());
    if (!hasItems && form) form.remove();
  }

  function syncItemRow(name) {
    document.querySelectorAll(`[data-qty="${CSS.escape(name)}"]`).forEach((inp) => {
      inp.value = cart.items[name] || 0;
      inp.closest(".item").classList.toggle("is-selected", !!cart.items[name]);
    });
  }

  function orderText(o) {
    const lines = [`【製作依頼】${o.requester}`];
    o.items.forEach((it) => lines.push(`・${it.name} ×${it.qty}`));
    lines.push(`素材費: ${gil(o.materialCost)}${o.deduction ? `（持ち込み差引 −${gil(o.deduction)}）` : ""}`);
    const t = compute(o.items, o.brought || {}).tokens;
    if (t.need) lines.push(`必要な数理: ${tokenText(t)}`);
    if (o.note) lines.push(`メモ: ${o.note}`);
    return lines.join("\n");
  }

  function buildOrder(form) {
    const items = cart.list();
    const r = compute(items, cart.brought);
    const brought = {};
    r.rows.forEach((m) => { if (m.bring) brought[m.name] = m.bring; });
    return {
      createdAt: new Date().toISOString(),
      requester: form.requester.value.trim(),
      note: form.note.value.trim(),
      items, brought,
      gross: r.gross, deduction: r.deduction, materialCost: r.materialCost,
      fee: null, crafter: "", status: CFG.statuses[0],
    };
  }

  app.addEventListener("click", (e) => {
    const t = e.target.closest("button, a");
    if (!t) return;
    if (t.dataset.tab) { currentTab = t.dataset.tab; save("liens.tab.v1", currentTab); document.querySelector(".picker").innerHTML = renderPicker(); return; }
    if (t.dataset.group) { currentGroup[currentTab] = Number(t.dataset.group); save("liens.role.v2", currentGroup); document.querySelector(".picker").innerHTML = renderPicker(); return; }
    if (t.dataset.job) {
      const [gi, ji] = t.dataset.job.split(":").map(Number);
      const g = DATA.catalog.groups[gi], job = g.jobs[ji];
      const { list, toolsOnly } = jobAdds(g, job);
      list.forEach((s) => { cart.add(s.name, s.qty); syncItemRow(s.name); });
      refreshOrderParts();
      document.querySelector(".picker").innerHTML = renderPicker(); // ボタンの説明(追加内容)を更新
      const toolWord = g.kind === "combat" ? "武器" : "道具";
      toast(toolsOnly ? `${job.job}の${toolWord}を追加しました（防具・アクセサリは追加済み）` : `${job.job}の装備を追加しました`);
      return;
    }
    if (t.dataset.step) { const n = t.dataset.name; cart.add(n, Number(t.dataset.step)); syncItemRow(n); refreshOrderParts(); return; }
    if (t.dataset.remove) { const n = t.dataset.remove; cart.set(n, 0); syncItemRow(n); refreshOrderParts(); return; }
    if (t.hasAttribute("data-clear")) { if (confirm("選んだものと持ち込み数をすべてリセットしますか？")) { cart.clear(); renderOrder(); } return; }
    if (t.hasAttribute("data-copy")) {
      const form = document.getElementById("orderForm");
      const o = buildOrder(form); if (!o.requester) o.requester = "（名前未入力）";
      navigator.clipboard.writeText(orderText(o)).then(() => toast("コピーしました"), () => toast("コピーできませんでした"));
      return;
    }
    if (t.getAttribute("href") === "#order-form") { e.preventDefault(); document.getElementById("order-form").scrollIntoView({ behavior: "smooth" }); return; }
  });

  app.addEventListener("input", (e) => {
    const t = e.target;
    if (t.dataset.qty != null) { cart.set(t.dataset.qty, t.value); t.closest(".item").classList.toggle("is-selected", !!cart.items[t.dataset.qty]); refreshOrderParts(); }
    else if (t.dataset.bring != null) { cart.setBrought(t.dataset.bring, t.value); refreshOrderParts({ keepMaterials: true }); }
    else if (t.dataset.sell != null) { setSell(t.dataset.sell, t.value); updateSellTotal(); }
  });
  app.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.qty != null) syncItemRow(t.dataset.qty);
  });

  app.addEventListener("submit", async (e) => {
    if (e.target.id !== "orderForm") return;
    e.preventDefault();
    const o = buildOrder(e.target);
    if (!o.requester) { toast("キャラクター名を入力してください"); return; }
    if (!o.items.length) { toast("品目が選ばれていません"); return; }
    if (!confirm(`${o.items.length} 品目、素材費 ${gil(o.materialCost)} で発注します。よろしいですか？`)) return;
    save("liens.requester.v1", o.requester);
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = "送信中…";
    try {
      const saved = await Store.add(o);
      cart.clear();
      toast(`発注しました（注文番号 ${saved.id}）`);
      location.hash = "#status";
    } catch (err) {
      btn.disabled = false; btn.textContent = "この内容で発注する";
      if (err.code === "auth") { showGate("合言葉が変わったようです。もう一度入力してください。"); return; }
      alert("発注できませんでした。\n" + errorText(err));
    }
  });

  // =====================================================================
  // 注文状況ページ
  // =====================================================================
  let statusFilter = "進行中";
  let crafterMode = false;
  const CANCEL = "キャンセル";

  function statusClass(s) { return "st-" + Math.max(0, CFG.statuses.indexOf(s)); }

  // ---------- 製作手順（完成品 / 中間素材 / 末端素材、クラフターごと） ----------
  const openPlans = new Set();
  const craftersOf = (name) => (DATA.crafters && DATA.crafters[name]) || [];

  function craftLevel(name, memo) {
    if (memo.has(name)) return memo.get(name);
    memo.set(name, 0); // ループ対策
    const r = recipes[name];
    let lv = 0;
    if (r) lv = 1 + Math.max(0, ...r.materials.filter((m) => recipes[m.name] && m.name !== name).map((m) => craftLevel(m.name, memo)));
    memo.set(name, lv);
    return lv;
  }

  function groupByCrafter(list) {
    const order = CFG.crafterOrder || [];
    const groups = new Map();
    list.forEach((c) => {
      const jobs = craftersOf(c.name);
      const key = jobs.length ? jobs.join("・") : "";
      if (!groups.has(key)) groups.set(key, { key, jobs, items: [] });
      groups.get(key).items.push(c);
    });
    const rank = (g) => (g.jobs.length ? Math.min(...g.jobs.map((j) => { const i = order.indexOf(j); return i < 0 ? 99 : i; })) : 999);
    return [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key, "ja"));
  }

  // 製作マクロのページを、その品を選んだ状態で開くリンク
  const macroLink = (name) => MODE === "local" ? "" : `<a class="plan-macro" href="#macro?item=${encodeURIComponent(name)}" aria-label="${esc(name)}のマクロを確認する">マクロを確認する</a>`;
  let statusScroll = 0; // マクロのページから戻ったときに、元の位置を表示する

  function crafterGroupsHtml(list, showLevel) {
    return groupByCrafter(list).map((g) => `<div class="plan-group">
      <h5>${g.jobs.length ? g.jobs.map((j) => jobIcon(j)).join("") + esc(g.key) : '<span class="muted">製作職 未設定</span>'}</h5>
      <ul>${g.items.map((c) => `<li>
        <span class="plan-name">${showLevel ? `<span class="lv lv-${Math.min(c.level, 3)}">${c.level}段目</span>` : ""}${esc(c.name)}${macroLink(c.name)}</span>
        <span class="plan-num">${num(c.need)}個${c.yield > 1 ? `<small>${num(c.crafts)}回（1回${c.yield}個）</small>` : ""}</span></li>`).join("")}</ul></div>`).join("");
  }

  // ---------- 素材の入手に必要な通貨・採れる場所（買取価格表の「入手方法」から読む） ----------
  // 書き方の例: 「クラフタースクリップ：125」「ギャザラースクリップ：300」「バイカラージェム：3」「店売り：120」「数理:10」
  // 橙貨・紫貨の色は「入手手段」の列（例: 橙貨 / 紫貨 / 精選・橙貨）で見分ける
  const CURRENCIES = [
    { key: "token", label: "数理", icon: "token" },
    { key: "orange-craft", label: "橙貨（クラフター）", icon: "orange" },
    { key: "orange-gather", label: "橙貨（ギャザラー）", icon: "orange" },
    { key: "purple-craft", label: "紫貨（クラフター）", icon: "purple" },
    { key: "purple-gather", label: "紫貨（ギャザラー）", icon: "purple" },
    { key: "bicolor", label: "バイカラージェム", icon: "bicolor" },
    { key: "gil", label: "店売り", icon: "gil", suffix: " gil" },
  ];
  const CURRENCY_BY_KEY = Object.fromEntries(CURRENCIES.map((c) => [c.key, c]));
  const CURRENCY_WORD = /^(クラフタースクリップ|ギャザラースクリップ|コスモクレジット|バイカラージェム|店売り|数理)/;
  const curIcon = (c) => `<img class="cur-icon" src="img/currency/${c.icon}.png" alt="" width="16" height="16">`;

  function currencyCosts(name) {
    const p = priceMap.get(name);
    if (!p) return [];
    const note = String(p.note || ""), src = String(p.source || "");
    const read = (word) => { const m = note.match(new RegExp(word + "\\s*[:：]\\s*([\\d,]+)")); return m ? Number(m[1].replace(/,/g, "")) : 0; };
    const color = src.includes("紫貨") ? "purple" : src.includes("橙貨") ? "orange" : "";
    const out = [];
    const add = (key, per) => { if (per > 0) out.push({ key, per }); };
    add("token", read("数理"));
    if (color) { add(color + "-craft", read("クラフタースクリップ")); add(color + "-gather", read("ギャザラースクリップ")); }
    add("bicolor", read("バイカラージェム"));
    add("gil", read("店売り"));
    return out;
  }
  // 入手方法から通貨の部分を除いた残り（採れる場所・時間など）を行ごとに返す。
  // 「採掘：」「園芸：」「漁師：」のように職の名前で始まる部分は、別の行にする
  const GATHER_WORD = /^(採掘|園芸|漁師|釣り|狩猟)\s*[:：]/;
  function placeLines(name) {
    const p = priceMap.get(name);
    if (!p || !p.note) return [];
    const lines = [];
    String(p.note).split("\n").forEach((line) => {
      let cur = [];
      line.split(/[/／]/).map((s) => s.trim()).filter((s) => s && !CURRENCY_WORD.test(s)).forEach((s) => {
        if (GATHER_WORD.test(s) && cur.length) { lines.push(cur.join("/")); cur = []; }
        cur.push(s);
      });
      if (cur.length) lines.push(cur.join("/"));
    });
    return lines.map((l) => l.replace(/~/g, "〜")); // 半角の「~」はフォントによって「¯」のように見えるため
  }

  // 末端素材の見出し（入手手段）に付けるアイコン。入手手段に含まれる言葉の順に並べる
  const SOURCE_ICONS = [
    { word: "採掘", src: "img/jobs/Miner.png" },
    { word: "園芸", src: "img/jobs/Botanist.png" },
    { word: "釣り", src: "img/jobs/Fisher.png" },
    { word: "漁師", src: "img/jobs/Fisher.png" },
    { word: "狩猟", src: "img/jobs/DPSRole.png" },
    { word: "数理", src: "img/currency/token.png" },
    { word: "橙貨", src: "img/currency/orange.png" },
    { word: "紫貨", src: "img/currency/purple.png" },
    { word: "バイカラージェム", src: "img/currency/bicolor.png" },
    { word: "店売り", src: "img/currency/gil.png" },
  ];
  function sourceIcons(src) {
    const s = String(src || "");
    return SOURCE_ICONS.map((i) => ({ i, at: s.indexOf(i.word) })).filter((x) => x.at >= 0)
      .sort((a, b) => a.at - b.at)
      .filter((x, k, arr) => arr.findIndex((y) => y.i.src === x.i.src) === k)
      .map((x) => `<img class="src-icon" src="${x.i.src}" alt="" width="22" height="22">`).join("");
  }

  function renderPlan(o) {
    const ex = Calc.expand(o.items, recipes);
    const memo = new Map();
    ex.crafts.forEach((c) => { c.level = craftLevel(c.name, memo); });
    const finals = ex.crafts.filter((c) => c.isOrdered);
    const inter = ex.crafts.filter((c) => !c.isOrdered).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, "ja"));
    const leaves = [...ex.leaves].map(([name, need]) => {
      const p = priceMap.get(name) || {};
      return { name, need, source: p.source || "", note: p.note || "", bring: (o.brought && o.brought[name]) || 0 };
    }).sort(bySource);
    const bySrc = new Map();
    leaves.forEach((l) => { const k = l.source || "その他"; if (!bySrc.has(k)) bySrc.set(k, []); bySrc.get(k).push(l); });
    const noCrafter = ex.crafts.filter((c) => !craftersOf(c.name).length).length;

    // 通貨の合計（持ち込み分を除いた数で計算）
    const curTotals = new Map();
    const leafHtml = (l) => {
      const buy = Math.max(0, l.need - l.bring);
      const place = placeLines(l.name).map((t) => `<small class="plan-place">${esc(t)}</small>`).join("");
      const costs = currencyCosts(l.name).map((c) => {
        const cur = CURRENCY_BY_KEY[c.key];
        curTotals.set(c.key, (curTotals.get(c.key) || 0) + c.per * buy);
        return `<small class="plan-cost">${curIcon(cur)}${esc(cur.label)} ${num(c.per)} × ${num(buy)} = <b>${num(c.per * buy)}${cur.suffix || ""}</b></small>`;
      }).join("");
      return `<li title="${esc(l.note)}"><span class="plan-name">${esc(l.name)}${place}${costs}</span>
        <span class="plan-num">${num(l.need)}個${l.bring ? `<small>持ち込み ${num(l.bring)}</small>` : ""}</span></li>`;
    };
    const leafCol = [...bySrc].map(([src, ls]) => `<div class="plan-group"><h5>${sourceIcons(src)}${esc(src)}</h5><ul>${ls.map(leafHtml).join("")}</ul></div>`).join("");
    const curSummary = CURRENCIES.filter((c) => curTotals.get(c.key) > 0).map((c) =>
      `<div class="cur-total">${curIcon(c)}<span>${esc(c.label)}</span><b>${num(curTotals.get(c.key))}${c.suffix || ""}</b></div>`).join("");

    return `<div class="plan-cols">
      <section class="plan-col col-final"><h4>完成品</h4>${crafterGroupsHtml(finals, false)}</section>
      <section class="plan-col col-inter"><h4>中間素材 <small>1段目から順に作る</small></h4>
        ${inter.length ? crafterGroupsHtml(inter, true) : '<p class="muted">なし</p>'}</section>
      <section class="plan-col col-leaf"><h4>末端素材</h4>${leafCol}</section>
    </div>
    ${curSummary ? `<div class="cur-summary"><h5>素材の入手に必要な通貨 <small>持ち込み分を除いた合計</small></h5><div class="cur-totals">${curSummary}</div></div>` : ""}
    <p class="hint">「1段目」は末端素材だけで作れる中間素材です。2段目は1段目の中間素材を使うので、1段目のあとに作ってください。${noCrafter ? `製作職が未設定のものが ${noCrafter} 件あります（スプレッドシートの「製作職」シートで設定できます）。` : ""}</p>`;
  }

  function orderCard(o) {
    const total = o.materialCost + (Number(o.fee) || 0);
    const tokens = compute(o.items, o.brought || {}).tokens;
    const edit = crafterMode ? `<div class="crafter-edit" data-id="${esc(o.id)}">
        <label>製作者<input name="crafter" value="${esc(o.crafter)}" maxlength="40"></label>
        <label>手数料 (gil)<input name="fee" type="number" min="0" value="${o.fee == null ? "" : o.fee}"></label>
        <label>状態<select name="status">${CFG.statuses.map((s) => `<option${s === o.status ? " selected" : ""}>${s}</option>`).join("")}</select></label>
        <label class="comment-field">製作者コメント（注文した人・全員に見えます）
          <textarea name="comment" rows="2" maxlength="500" placeholder="例: 素材が揃い次第作ります / 金曜の夜に受け渡し予定です">${esc(o.comment || "")}</textarea></label>
        <div class="crafter-actions">
          <button type="button" class="btn small btn-delete" data-delete="${esc(o.id)}" title="この注文を一覧から完全に消します">削除</button>
          <button type="button" class="btn btn-primary small" data-save="${esc(o.id)}">保存</button></div></div>` : "";
    return `<article class="order-card${openPlans.has(o.id) ? " is-wide" : ""}" data-st="${Math.max(0, CFG.statuses.indexOf(o.status))}">
      <header><span class="status ${statusClass(o.status)}">${esc(o.status)}</span>
        <strong class="who">${esc(o.requester)}</strong>
        <span class="meta">#${esc(o.id)} ・ ${fmtDate(o.createdAt)}</span></header>
      <ul class="order-items">${o.items.map((it) => `<li>${esc(it.name)} <span>×${it.qty}</span></li>`).join("")}</ul>
      ${o.note ? `<p class="order-note">${esc(o.note)}</p>` : ""}
      ${o.comment ? `<div class="crafter-comment"><span class="crafter-comment-label">製作者より${o.crafter ? `（${esc(o.crafter)}）` : ""}</span>${esc(o.comment)}</div>` : ""}
      <dl class="order-money">
        <div><dt>素材費</dt><dd>${gil(o.materialCost)}${o.deduction ? `<small>（持ち込み −${num(o.deduction)}）</small>` : ""}</dd></div>
        <div><dt>手数料</dt><dd>${o.fee == null ? '<span class="muted">未設定</span>' : gil(o.fee)}</dd></div>
        <div class="grand"><dt>合計</dt><dd>${gil(total)}</dd></div>
        <div><dt>製作者</dt><dd>${o.crafter ? esc(o.crafter) : '<span class="muted">未定</span>'}</dd></div>
        ${tokens.need ? `<div class="tokens"><dt>必要な数理</dt><dd>${tokenText(tokens)}</dd></div>` : ""}
      </dl>${edit}
      <details class="plan" data-plan="${esc(o.id)}"${openPlans.has(o.id) ? " open" : ""}><summary>製作手順を見る</summary>${openPlans.has(o.id) ? renderPlan(o) : ""}</details>
      </article>`;
  }

  let ordersCache = null;
  async function renderStatus(force) {
    if (force || !ordersCache) {
      if (!ordersCache) app.innerHTML = `<div class="page-head"><p class="eyebrow">Status</p><h1>注文状況</h1></div><div class="panel empty">読み込み中…</div>`;
      try { ordersCache = await Store.list(); }
      catch (err) {
        if (err.code === "auth") { showGate("合言葉が変わったようです。もう一度入力してください。"); return; }
        app.innerHTML = `<div class="page-head"><p class="eyebrow">Status</p><h1>注文状況</h1></div><div class="panel empty">${esc(errorText(err))}<br><button type="button" class="btn small" data-reload>再読み込み</button></div>`;
        return;
      }
      if (!location.hash.startsWith("#status")) return; // 読み込み中に別ページへ移動した
    }
    // キャンセルした注文は製作者モードのときだけ表示する
    const all = crafterMode ? ordersCache : ordersCache.filter((o) => o.status !== CANCEL);
    const shownStatuses = crafterMode ? CFG.statuses : CFG.statuses.filter((s) => s !== CANCEL);
    if (statusFilter !== "進行中" && statusFilter !== "すべて" && !shownStatuses.includes(statusFilter)) statusFilter = "進行中";
    const q = (load("liens.statusQuery.v1", "") || "").trim();
    const active = CFG.statuses.slice(0, 3);
    const filters = ["進行中", ...shownStatuses, "すべて"];
    let list = all;
    if (statusFilter === "進行中") list = list.filter((o) => active.includes(o.status));
    else if (statusFilter !== "すべて") list = list.filter((o) => o.status === statusFilter);
    if (q) list = list.filter((o) => (o.requester + " " + o.crafter + " " + o.items.map((i) => i.name).join(" ")).includes(q));
    const count = (f) => f === "すべて" ? all.length : f === "進行中" ? all.filter((o) => active.includes(o.status)).length : all.filter((o) => o.status === f).length;
    app.innerHTML = `<div class="page-head"><p class="eyebrow">Status</p><h1>注文状況</h1><p>受け付けた製作依頼の一覧です。</p></div>
      <div class="toolbar">
        <div class="chips">${filters.map((f) => `<button type="button" class="chip${f === statusFilter ? " is-active" : ""}" data-filter="${f}">${f} <span>${count(f)}</span></button>`).join("")}</div>
        <input type="search" class="search" placeholder="名前・品目で検索" value="${esc(q)}" data-status-query>
        <button type="button" class="btn small" data-reload title="最新の状態を読み込む">↻ 更新</button>
        <label class="toggle"><input type="checkbox" data-crafter${crafterMode ? " checked" : ""}> 製作者として操作する</label>
      </div>
      ${list.length ? `<div class="order-cards">${list.map(orderCard).join("")}</div>`
        : `<div class="panel empty">該当する注文はありません。<a href="#order">発注ページへ</a></div>`}`;
  }

  app.addEventListener("click", async (e) => {
    if (e.target.closest(".plan-macro")) statusScroll = window.scrollY;
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.filter) { statusFilter = t.dataset.filter; renderStatus(); }
    if (t.hasAttribute("data-reload")) { t.disabled = true; await renderStatus(true); toast("最新の状態にしました"); }
    if (t.dataset.save) {
      const box = t.closest(".crafter-edit");
      const fee = box.querySelector("[name=fee]").value;
      const patch = {
        crafter: box.querySelector("[name=crafter]").value.trim(),
        fee: fee === "" ? null : Math.max(0, Math.floor(Number(fee))),
        status: box.querySelector("[name=status]").value,
        comment: box.querySelector("[name=comment]").value.trim(),
      };
      t.disabled = true; t.textContent = "保存中…";
      try {
        await Store.update(t.dataset.save, patch);
        const o = ordersCache && ordersCache.find((x) => x.id === t.dataset.save);
        if (o) Object.assign(o, patch);
        toast("保存しました");
        renderStatus(MODE === "local");
      } catch (err) {
        t.disabled = false; t.textContent = "保存";
        if (err.code === "crafter-auth") { Auth.crafter = ""; crafterMode = false; renderStatus(); }
        alert("保存できませんでした。\n" + errorText(err));
      }
    }
    if (t.dataset.delete) {
      const id = t.dataset.delete;
      const o = ordersCache && ordersCache.find((x) => x.id === id);
      const who = o ? `${o.requester} さんの注文（#${id}）` : `注文 #${id}`;
      if (!confirm(`${who}を削除します。\n一覧から完全に消えて、元に戻せません。よろしいですか？`)) return;
      t.disabled = true; t.textContent = "削除中…";
      try {
        await Store.remove(id);
        if (ordersCache) ordersCache = ordersCache.filter((x) => x.id !== id);
        openPlans.delete(id);
        toast("削除しました");
        renderStatus();
      } catch (err) {
        t.disabled = false; t.textContent = "削除";
        if (err.code === "crafter-auth") { Auth.crafter = ""; crafterMode = false; renderStatus(); }
        alert("削除できませんでした。\n" + errorText(err));
      }
    }
  });
  // 製作手順は開いたときに計算して表示する
  app.addEventListener("toggle", (e) => {
    const d = e.target;
    if (!d.matches || !d.matches("details.plan")) return;
    const id = d.dataset.plan;
    if (d.open) {
      openPlans.add(id);
      const o = ordersCache && ordersCache.find((x) => x.id === id);
      if (o && !d.querySelector(".plan-cols")) d.insertAdjacentHTML("beforeend", renderPlan(o));
    } else openPlans.delete(id);
    d.closest(".order-card").classList.toggle("is-wide", d.open);
  }, true);

  app.addEventListener("change", async (e) => {
    if (!e.target.matches("[data-crafter]")) return;
    if (e.target.checked && MODE === "sheets" && !Auth.crafter) {
      const pw = prompt("製作者パスワードを入力してください");
      if (!pw) { e.target.checked = false; return; }
      let ok = false;
      try { ok = await Store.checkCrafter(pw.trim()); } catch (err) { alert(errorText(err)); e.target.checked = false; return; }
      if (!ok) { alert("製作者パスワードが違います。"); e.target.checked = false; return; }
      Auth.crafter = pw.trim();
    }
    crafterMode = e.target.checked;
    renderStatus();
  });
  app.addEventListener("input", (e) => {
    if (e.target.matches("[data-status-query]")) {
      save("liens.statusQuery.v1", e.target.value);
      clearTimeout(renderStatus._t);
      renderStatus._t = setTimeout(async () => { const pos = e.target.selectionStart; await renderStatus(); const s = app.querySelector("[data-status-query]"); s.focus(); s.setSelectionRange(pos, pos); }, 250);
    }
  });

  // =====================================================================
  // 買取価格表ページ
  // =====================================================================
  function renderPrices() {
    const groups = new Map();
    DATA.prices.items.forEach((p) => { const k = p.source || "その他"; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); });
    app.innerHTML = `<div class="page-head"><p class="eyebrow">Price List</p><h1>素材買取価格表</h1>
        <p>FCが素材を買い取るときの価格です。発注の素材費もこの価格で計算しています。</p>
        <p class="updated">最終更新: ${esc(DATA.prices.updated || "—")}${DATA.prices.updatedBy ? `（${esc(DATA.prices.updatedBy)}）` : ""}</p></div>
      <div class="toolbar"><input type="search" class="search" placeholder="素材名で絞り込み" data-price-query></div>
      <div class="sell-bar panel"><span>売りたい数を入れると買取総額を計算します</span>
        <span class="sell-bar-right"><strong id="sellTotal">${gil(sellTotal())}</strong>
          <button type="button" class="btn small" data-sell-jump>買取票へ ↓</button></span></div>
      ${[...groups].map(([src, items]) => `<section class="panel price-group"><h2>${esc(src)}</h2>
        <div class="table-wrap"><table class="price-table"><thead><tr><th>素材</th><th class="n">買取価格</th><th class="n">FC在庫</th><th class="col-note">入手方法</th><th class="n">売る数</th></tr></thead><tbody>
        ${items.map((p) => {
          const note = esc(p.note || "").replace(/\n/g, "<br>");
          return `<tr data-name="${esc(p.name)}"><td class="mat-name">${esc(p.name)}${note ? `<span class="mat-note">${note}</span>` : ""}</td>
          <td class="n strong">${num(p.price)}</td>
          <td class="n">${p.stock == null ? "—" : num(p.stock)}</td><td class="note">${note}</td>
          <td class="n"><input type="number" min="0" inputmode="numeric" class="bring" placeholder="0" value="${sellQty[p.name] || ""}" data-sell="${esc(p.name)}" aria-label="${esc(p.name)}を売る数"></td></tr>`;
        }).join("")}
        </tbody></table></div></section>`).join("")}
      <section class="panel" id="sell-sheet">${renderSellSheet()}</section>`;
  }

  // ---------- 買取票（売る数を入れた素材の一覧） ----------
  const sellQty = load("liens.sell.v1", {}); // { 素材名: 売る数 }
  function setSell(name, v) {
    const n = Math.max(0, Math.min(99999, Math.floor(Number(v) || 0)));
    if (n > 0) sellQty[name] = n; else delete sellQty[name];
    save("liens.sell.v1", sellQty);
  }
  function sellRows() {
    return DATA.prices.items.filter((p) => sellQty[p.name] > 0).map((p) => ({
      name: p.name, qty: sellQty[p.name], unit: p.price, sub: p.price == null ? null : p.price * sellQty[p.name],
    }));
  }
  const sellTotal = () => sellRows().reduce((s, r) => s + (r.sub || 0), 0);
  function renderSellSheet() {
    const rows = sellRows();
    if (!rows.length) return `<h2>買取票</h2><p class="hint">売りたい素材の「売る数」を入れると、ここに買取票ができます。</p>`;
    return `<h2>買取票</h2>
      <div class="table-wrap"><table class="sell-table">
        <thead><tr><th>素材</th><th class="n">数</th><th class="n">単価</th><th class="n">小計</th><th></th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td class="mat-name">${esc(r.name)}</td><td class="n">${num(r.qty)}</td>
          <td class="n">${num(r.unit)}</td><td class="n strong">${r.sub == null ? "—" : num(r.sub)}</td>
          <td class="n"><button type="button" class="x" data-sell-remove="${esc(r.name)}" aria-label="${esc(r.name)}を外す">×</button></td></tr>`).join("")}</tbody>
        <tfoot><tr><td colspan="3">合計（${rows.length} 種類）</td><td class="n sell-grand">${gil(sellTotal())}</td><td></td></tr></tfoot>
      </table></div>
      <div class="form sell-form"><label>キャラクター名
        <input maxlength="40" value="${esc(load("liens.requester.v1", ""))}" placeholder="例: Rita Weisenborn" data-seller></label></div>
      <div class="form-actions" style="margin-top:16px">
        <button type="button" class="btn btn-primary" data-sell-copy>内容をコピー（Discord用）</button>
        <button type="button" class="btn" data-sell-clear>すべてクリア</button></div>`;
  }
  function sellText() {
    const name = (load("liens.requester.v1", "") || "").trim() || "（名前未入力）";
    const lines = [`【買取依頼】${name}`];
    sellRows().forEach((r) => lines.push(`・${r.name} ×${r.qty}（${r.unit == null ? "価格未設定" : `${num(r.unit)} × ${r.qty} = ${gil(r.sub)}`}）`));
    lines.push(`合計: ${gil(sellTotal())}`);
    return lines.join("\n");
  }
  function updateSellTotal() {
    const el = document.getElementById("sellTotal"); if (el) el.textContent = gil(sellTotal());
    const sheet = document.getElementById("sell-sheet"); if (sheet) sheet.innerHTML = renderSellSheet();
  }
  app.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.hasAttribute("data-sell-jump")) { document.getElementById("sell-sheet").scrollIntoView({ behavior: "smooth" }); return; }
    if (t.dataset.sellRemove) {
      const n = t.dataset.sellRemove;
      setSell(n, 0);
      const inp = app.querySelector(`[data-sell="${CSS.escape(n)}"]`); if (inp) inp.value = "";
      updateSellTotal(); return;
    }
    if (t.hasAttribute("data-sell-clear")) {
      if (!confirm("買取票をすべてクリアしますか？")) return;
      Object.keys(sellQty).forEach((n) => setSell(n, 0));
      app.querySelectorAll("[data-sell]").forEach((i) => { i.value = ""; });
      updateSellTotal(); return;
    }
    if (t.hasAttribute("data-sell-copy")) {
      navigator.clipboard.writeText(sellText()).then(() => toast("コピーしました"), () => toast("コピーできませんでした"));
    }
  });
  app.addEventListener("input", (e) => {
    if (e.target.matches("[data-seller]")) save("liens.requester.v1", e.target.value.trim());
  });
  app.addEventListener("input", (e) => {
    if (!e.target.matches("[data-price-query]")) return;
    const q = e.target.value.trim();
    app.querySelectorAll(".price-table tbody tr").forEach((tr) => { tr.hidden = q && !tr.dataset.name.includes(q); });
    app.querySelectorAll(".price-group").forEach((g) => { g.hidden = ![...g.querySelectorAll("tbody tr")].some((tr) => !tr.hidden); });
  });

  // =====================================================================
  // 初心者wikiページ（中身は今後追加）
  // =====================================================================
  function renderWiki() {
    app.innerHTML = `<div class="page-head"><p class="eyebrow">Guide</p><h1>初心者wiki</h1><p>FCの使い方や、ゲームの基本をまとめていく予定です。</p></div>
      <div class="wiki-grid">
        <article class="panel wiki-article"><h2>製作依頼の出し方</h2>
          <ol>
            <li>「発注」ページで、欲しい装備・食事・薬の個数を選びます。</li>
            <li>必要な素材と素材費が自動で計算されます。手持ちの素材を渡すなら「持ち込み」に数を入れると、その分が差し引かれます。</li>
            <li>キャラクター名を入れて「この内容で発注する」を押します。</li>
            <li>製作者が受け付けると、「注文状況」に製作者と手数料が表示されます。</li>
            <li>完成したら、素材費と手数料を製作者に支払って受け取ります。</li>
          </ol></article>
        <article class="panel wiki-article is-soon"><h2>準備中の記事</h2>
          <ul><li>FCハウスの使い方</li><li>マテリア・禁断のはじめ方</li><li>ギャザクラを始めるには</li><li>よく使う用語集</li></ul></article>
      </div>`;
  }

  // =====================================================================
  // 相談窓口ページ
  // 相談は「相談箱」の Apps Script（FCの注文とは別のスプレッドシート）に送る。
  // 匿名のため、相談内容はブラウザに保存しない。受付番号と合言葉も、本人が「この端末に覚えておく」を選んだときだけ保存する。
  // =====================================================================
  let consultTab = "new";        // "new"（相談する） | "view"（返信を見る）
  let consultTabChosen = false;  // 自分でタブを押したか
  let consultReplyDays = 3;
  let consultDone = null;        // 送信した直後の結果
  let consultSession = null;     // { code, pass, data } 返信を見ている相談
  const consultDraft = { body: "", pass: "", remember: false };

  // ---- 「この端末に覚えておく」 ----
  // 本人が選んだときだけ、受付番号と合言葉をこの端末（localStorage）に保存する。運営側には何も送らない。
  // seen = 最後に見たときの運営の返信数。サーバーの返信数がこれより多ければ「新しい返信」。
  const SAVED_KEY = "liens.consult.saved.v1";
  const savedConsults = () => load(SAVED_KEY, []);
  const setSavedConsults = (list) => { if (list.length) save(SAVED_KEY, list); else localStorage.removeItem(SAVED_KEY); };
  const staffCount = (r) => r.messages.filter((m) => m.from === "運営").length;
  const consultInfo = {};        // 受付番号 → { status, staff } または { error }
  const hasNew = (s) => !!consultInfo[s.code] && consultInfo[s.code].staff > s.seen;

  function rememberConsult(code, pass, data) {
    const list = savedConsults().filter((s) => s.code !== code);
    list.unshift({ code, pass, seen: data ? staffCount(data) : 0 });
    setSavedConsults(list.slice(0, 10));
    if (data) consultInfo[code] = { status: data.status, staff: staffCount(data) };
    updateConsultBadge();
  }
  function forgetConsult(code) {
    setSavedConsults(savedConsults().filter((s) => s.code !== code));
    delete consultInfo[code];
    updateConsultBadge();
  }
  function markConsultSeen(data) {
    consultInfo[data.code] = { status: data.status, staff: staffCount(data) };
    const list = savedConsults();
    const s = list.find((x) => x.code === data.code);
    if (s) { s.seen = staffCount(data); setSavedConsults(list); }
    updateConsultBadge();
  }
  function updateConsultBadge() {
    const a = document.querySelector('.nav a[data-route="consult"]');
    if (a) a.classList.toggle("has-new", savedConsults().some(hasNew));
  }
  let consultChecking = null;
  function checkSavedConsults() {
    const list = savedConsults();
    if (!CFG.consultEndpoint || !list.length) return Promise.resolve();
    if (consultChecking) return consultChecking;
    consultChecking = Promise.all(list.map((s) =>
      consultApi("view", { code: s.code, passphrase: s.pass })
        .then((j) => { consultInfo[s.code] = { status: j.result.status, staff: staffCount(j.result) }; })
        .catch((e) => { consultInfo[s.code] = { error: e.message, missing: /違います/.test(e.message) }; })
    )).then(() => {
      consultChecking = null;
      updateConsultBadge();
      // 入力途中の画面は描き直さない（「相談する」を書いている最中など）
      if (location.hash.startsWith("#consult") && !consultSession && !consultDone && (consultTab === "view" || (!consultTabChosen && list.some(hasNew)))) renderConsult();
    });
    return consultChecking;
  }
  // 合言葉は半角英数字のみ。スマホでは英字キーボードを出し、勝手な大文字化・変換候補を止める
  const PASS_ATTRS = `autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="email"`;
  const PASS_RE = /^[A-Za-z0-9]{4,32}$/;
  const passOf = (s) => s.normalize("NFKC").trim();   // 全角の英数字は半角に直す

  async function consultApi(action, extra) {
    let res;
    try {
      res = await fetch(CFG.consultEndpoint, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({ action }, extra || {})),
      });
    } catch (e) { throw new Error("通信できませんでした。電波の状態を確認して、もう一度お試しください。"); }
    let j;
    try { j = await res.json(); } catch (e) { throw new Error("相談窓口からの返事を読めませんでした。少し時間をおいてお試しください。"); }
    if (!j.ok) throw new Error(j.error || "エラーが起きました。");
    return j;
  }

  const consultStatusText = (s) => ({
    "未読": `まだ運営が読んでいません。${consultReplyDays}日以内を目安に返信します。`,
    "確認中": "運営が読みました。返信まで少しお待ちください。",
    "返信済み": "運営から返信があります。",
    "完了": "この相談は完了しています。続きを書くと、また運営に届きます。",
  }[s] || s);
  const replyDaysTag = () => `<span data-reply-days>${consultReplyDays}</span>`;

  function renderConsult() {
    const head = `<div class="page-head"><p class="eyebrow">Consultation</p><h1>相談窓口</h1>
      <p>名前を出さずに、FCの運営メンバーへ相談できます。内容は運営メンバーだけが読みます。</p></div>`;
    if (!CFG.consultEndpoint) { app.innerHTML = head + `<div class="panel empty">相談窓口は準備中です。</div>`; return; }
    if (!renderConsult.infoLoaded) {
      renderConsult.infoLoaded = true;
      consultApi("info").then((j) => {
        consultReplyDays = j.replyDays;
        document.querySelectorAll("[data-reply-days]").forEach((el) => { el.textContent = consultReplyDays; });
      }).catch(() => { renderConsult.infoLoaded = false; });
    }
    // 新しい返信があれば、自分でタブを選ぶまでは「返信を見る」から表示する
    if (!consultTabChosen && !consultDone && savedConsults().some(hasNew)) consultTab = "view";
    const tabs = `<div class="tabs" role="tablist">
      <button type="button" class="tab${consultTab === "new" ? " is-active" : ""}" data-ctab="new">相談する</button>
      <button type="button" class="tab${consultTab === "view" ? " is-active" : ""}${savedConsults().some(hasNew) ? " has-new" : ""}" data-ctab="view">返信を見る</button></div>`;
    app.innerHTML = head + `<div class="consult-grid">
      <section class="panel">${tabs}${consultTab === "new" ? consultNewHtml() : consultViewHtml()}</section>
      ${consultAboutHtml()}</div>`;
  }

  function consultNewHtml() {
    if (consultDone) {
      const again = `<div class="form-actions"><button type="button" class="btn" data-cact="again">もう一件相談する</button></div>`;
      if (!consultDone.wantsReply) return `<p>相談を受け付けました。ありがとうございます。運営メンバーが必ず目を通します。</p>${again}`;
      return `<p>相談を受け付けました。あなたの受付番号はこちらです。</p>
        <div class="consult-code">${esc(consultDone.code)}</div>
        ${consultDone.remembered
          ? `<p class="ok-note">この端末に受付番号と合言葉を保存しました。返信が届くと、ポータルを開いたときに「相談窓口」に<span class="new-dot"></span>印が出ます。</p>
             <p class="muted">別の端末から見るときや、ブラウザのデータを消したときのために、受付番号と合言葉も控えておくと安心です。</p>`
          : `<p class="warn">この受付番号と合言葉は、スクリーンショットなどで必ず控えてください。なくすと返信が読めなくなります。</p>`}
        <p>運営は <strong>${replyDaysTag()}日以内</strong> を目安に返信します。「返信を見る」から確認してください。</p>${again}`;
    }
    return `<form id="consultForm" class="form">
      <label>相談内容
        <textarea name="body" maxlength="2000" placeholder="困っていること、気になっていることを自由に書いてください。">${esc(consultDraft.body)}</textarea></label>
      <label><span>合言葉 <span class="muted" style="font-weight:400">（返信がほしい人だけ）</span></span>
        <span class="hint" style="margin:0;font-weight:400">運営からの返信を読むときに使います。<strong>半角の英数字4〜32文字</strong>で、自分で決めてください（大文字・小文字は区別しません）。返信が不要なら空欄のままで大丈夫です。</span>
        <input name="pass" maxlength="32" ${PASS_ATTRS} placeholder="例：Moogle1234" value="${esc(consultDraft.pass)}"></label>
      ${rememberCheckHtml(consultDraft.remember)}
      <div class="form-actions"><button type="submit" class="btn btn-primary">送信する</button></div>
    </form>`;
  }

  function rememberCheckHtml(checked) {
    return `<label class="check"><input type="checkbox" name="remember"${checked ? " checked" : ""}>
        <span>この端末に受付番号と合言葉を覚えておく<span class="hint">返信が届くと「相談窓口」に印が出ます。運営には送られません。家族などと共有している端末では使わないでください。</span></span></label>`;
  }

  function savedConsultsHtml() {
    const list = savedConsults();
    if (!list.length) return "";
    const rows = list.map((s) => {
      const i = consultInfo[s.code];
      const tag = !i ? `<span class="muted">確認中…</span>`
        : i.missing ? `<span class="muted">見つかりません（運営が削除した可能性があります）</span>`
        : i.error ? `<span class="muted">確認できませんでした</span>`
        : hasNew(s) ? `<span class="new-badge">新しい返信</span>`
        : `<span class="status cs-${esc(i.status)}">${esc(i.status)}</span>`;
      return `<div class="saved-row"><span class="code-sm">${esc(s.code)}</span>${tag}
        <span class="saved-actions">
          ${i && i.missing ? "" : `<button type="button" class="btn small" data-copen="${esc(s.code)}">開く</button>`}
          <button type="button" class="btn small btn-quiet" data-cforget="${esc(s.code)}">端末から消す</button></span></div>`;
    }).join("");
    return `<div class="saved-consults"><h3>この端末に保存した相談</h3>${rows}</div>
      <p class="muted" style="margin:0 0 12px">ほかの相談を見るときは、下に受付番号と合言葉を入力してください。</p>`;
  }

  function consultViewHtml() {
    if (!consultSession) {
      return savedConsultsHtml() + `<form id="consultViewForm" class="form">
        <label>受付番号<input name="code" maxlength="10" autocomplete="off" placeholder="例：K7R2" style="text-transform:uppercase"></label>
        <label>合言葉 <span class="muted" style="font-weight:400">（半角英数字）</span><input name="pass" type="password" maxlength="32" ${PASS_ATTRS}></label>
        ${rememberCheckHtml(false)}
        <div class="form-actions"><button type="submit" class="btn btn-primary">確認する</button></div>
      </form>`;
    }
    const r = consultSession.data;
    const isSaved = savedConsults().some((s) => s.code === r.code);
    return `<div class="consult-status"><span class="code-sm">${esc(r.code)}</span>
        <span class="status cs-${esc(r.status)}">${esc(r.status)}</span><span>${esc(consultStatusText(r.status))}</span>
        <button type="button" class="btn small btn-quiet saved-toggle" data-cact="${isSaved ? "forget" : "remember"}">${isSaved ? "この端末から消す" : "この端末に覚えておく"}</button></div>
      <div class="thread">${r.messages.map((m) => `<div class="bubble ${m.from === "運営" ? "staff" : "me"}"><span class="meta">${esc(m.from)}・${esc(m.at)}</span>${esc(m.text)}</div>`).join("")}</div>
      <form id="consultMoreForm" class="form">
        <label>続きを書く<textarea name="body" maxlength="2000" style="min-height:110px"></textarea></label>
        <div class="form-actions"><button type="submit" class="btn btn-primary">送信する</button>
          <button type="button" class="btn" data-cact="close">閉じる</button></div>
      </form>`;
  }

  function consultAboutHtml() {
    return `<aside class="panel consult-about"><h2>匿名について</h2>
      <ul>
        <li>名前・Discordアカウント・Googleアカウントは記録されません。</li>
        <li>運営にわかるのは、相談の内容と送られた日時だけです。</li>
        <li>合言葉は暗号化して保存されるので、運営にも見えません。</li>
        <li>「この端末に覚えておく」を選んだときは、受付番号と合言葉がその端末の中にだけ保存されます。</li>
        <li>運営は${replyDaysTag()}日以内を目安に返信します。</li>
      </ul>
      <p class="muted">ただし、内容に書いた出来事などから、誰の相談か想像できてしまうことはあります。</p></aside>`;
  }

  app.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.ctab) {
      consultTab = t.dataset.ctab;
      consultTabChosen = true;
      if (consultTab === "view") checkSavedConsults();
      renderConsult(); return;
    }
    if (t.dataset.cact === "again") { consultDone = null; renderConsult(); return; }
    if (t.dataset.cact === "close") { consultSession = null; renderConsult(); checkSavedConsults(); return; }
    if (t.dataset.cact === "remember" && consultSession) {
      rememberConsult(consultSession.code, consultSession.pass, consultSession.data);
      toast("この端末に覚えておきました"); renderConsult(); return;
    }
    if (t.dataset.cact === "forget" && consultSession) {
      forgetConsult(consultSession.code); toast("この端末から消しました"); renderConsult(); return;
    }
    if (t.dataset.cforget) {
      if (!confirm(`受付番号 ${t.dataset.cforget} をこの端末から消します。\n（相談そのものは消えません。また見るときは受付番号と合言葉が必要です）`)) return;
      forgetConsult(t.dataset.cforget); renderConsult(); return;
    }
    if (t.dataset.copen) {
      const s = savedConsults().find((x) => x.code === t.dataset.copen);
      if (!s) return;
      t.disabled = true; t.textContent = "読み込み中…";
      consultApi("view", { code: s.code, passphrase: s.pass }).then((j) => {
        consultSession = { code: j.result.code, pass: s.pass, data: j.result };
        markConsultSeen(j.result);
        renderConsult();
      }).catch((err) => { t.disabled = false; t.textContent = "開く"; toast(err.message); });
      return;
    }
  });
  app.addEventListener("input", (e) => {
    const f = e.target.form;
    if (f && f.id === "consultForm" && e.target.name in consultDraft) {
      consultDraft[e.target.name] = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    }
  });
  app.addEventListener("submit", async (e) => {
    const f = e.target;
    if (!["consultForm", "consultViewForm", "consultMoreForm"].includes(f.id)) return;
    e.preventDefault();
    const btn = f.querySelector("button[type=submit]");
    const label = btn.textContent;
    const fail = (msg) => {
      btn.disabled = false; btn.textContent = label;
      let w = f.querySelector(".warn");
      if (!w) { w = document.createElement("p"); w.className = "warn"; f.appendChild(w); }
      w.textContent = msg;
    };
    const v = (name) => f.elements[name].value.trim();
    btn.disabled = true; btn.textContent = "送信中…";
    try {
      let r;
      if (f.id === "consultForm") {
        const body = v("body"), pass = passOf(v("pass"));
        if (!body) return fail("相談内容を入力してください。");
        if (pass && !PASS_RE.test(pass)) return fail("合言葉は半角の英数字（a〜z・0〜9）で4〜32文字にしてください。ひらがな・記号は使えません。");
        const remember = !!pass && f.elements.remember.checked;
        r = (await consultApi("submit", { body, passphrase: pass })).result;
        if (remember && r.wantsReply) rememberConsult(r.code, pass.toLowerCase(), null);
        consultDone = Object.assign({}, r, { remembered: remember && r.wantsReply });
        consultDraft.body = ""; consultDraft.pass = ""; consultDraft.remember = false;
      } else if (f.id === "consultViewForm") {
        const code = v("code"), pass = passOf(v("pass"));
        if (!code || !pass) return fail("受付番号と合言葉を入力してください。");
        r = (await consultApi("view", { code, passphrase: pass })).result;
        consultSession = { code: r.code, pass, data: r };
        if (f.elements.remember.checked) rememberConsult(r.code, pass, r);
        markConsultSeen(r);
      } else {
        const body = v("body");
        if (!body) return fail("内容を入力してください。");
        r = (await consultApi("add", { code: consultSession.code, passphrase: consultSession.pass, body })).result;
        consultSession.data = r;
        markConsultSeen(r);
        toast("送信しました");
      }
      if (r.replyDays) consultReplyDays = r.replyDays;
      if (location.hash.startsWith("#consult")) renderConsult();
    } catch (err) { fail(err.message); }
  });

  // ---------- 製作マクロページ（中身は macro.js） ----------
  window.LiensMacro.init({ app, api, mode: MODE, esc, num, toast, load, save, showGate, errorText, jobIcon, crafterOrder: CFG.crafterOrder });

  // ---------- ルーティング ----------
  const routes = { order: renderOrder, status: openStatus, prices: renderPrices, macro: window.LiensMacro.render, wiki: renderWiki, consult: renderConsult };
  async function openStatus() {
    const y = statusScroll;
    statusScroll = 0;
    await renderStatus(true);
    if (y && location.hash.startsWith("#status")) window.scrollTo(0, y);
  }
  function route() {
    if (!DATA) return;
    const name = (location.hash.replace(/^#/, "") || "order").split("?")[0];
    if (name === "order-form") return;
    const fn = routes[name] || renderOrder;
    if (name !== "macro" && name !== "status") statusScroll = 0;
    document.querySelectorAll(".nav a").forEach((a) => a.classList.toggle("is-active", a.dataset.route === (routes[name] ? name : "order")));
    fn();
    window.scrollTo(0, 0);
  }

  // ---------- 合言葉の入力画面 ----------
  function showGate(message) {
    Auth.member = "";
    DATA = null;
    app.innerHTML = `<div class="gate panel"><p class="eyebrow">Members Only</p>
      <h1>${esc(CFG.siteName || "FC ポータル")}</h1>
      <p>FCメンバー用のページです。FCで共有されている合言葉を入力してください。</p>
      ${message ? `<p class="warn">${esc(message)}</p>` : ""}
      <form id="gateForm" class="form">
        <label>合言葉<input name="key" autocomplete="current-password" required autofocus></label>
        <button type="submit" class="btn btn-primary">入る</button>
      </form></div>`;
  }
  app.addEventListener("submit", async (e) => {
    if (e.target.id !== "gateForm") return;
    e.preventDefault();
    const btn = e.target.querySelector("button");
    btn.disabled = true; btn.textContent = "確認中…";
    Auth.member = e.target.key.value.trim();
    await boot();
  });

  // ---------- 起動 ----------
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(src + " を読み込めませんでした"));
      document.head.appendChild(s);
    });
  }
  async function boot() {
    try {
      if (MODE === "local") {
        if (!window.LIENS_DATA) await loadScript("data/data.js");
        setData(window.LIENS_DATA);
      } else {
        if (!Auth.member) { showGate(); return; }
        app.innerHTML = `<div class="panel empty">データを読み込み中…</div>`;
        setData((await api("data")).data);
      }
    } catch (err) {
      if (err.code === "auth") { showGate(Auth.member ? "合言葉が違います。" : ""); return; }
      app.innerHTML = `<div class="panel empty">${esc(errorText(err))}<br><button type="button" class="btn small" onclick="location.reload()">再読み込み</button></div>`;
      return;
    }
    document.getElementById("data-info").textContent =
      `データ: レシピ ${Object.keys(recipes).length} 件 ／ 買取価格 ${DATA.prices.items.length} 件（価格更新 ${DATA.prices.updated || "—"}）`;
    route();
    checkSavedConsults();   // この端末に保存した相談に、新しい返信が来ていないか見る
  }

  // ライト／ダーク切り替え
  function applyThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = document.documentElement.dataset.theme === "light" ? "#f4f6fc" : "#0a0e1a";
  }
  const themeBtn = document.getElementById("themeToggle");
  if (themeBtn) themeBtn.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("liens.theme", next);
    applyThemeColor();
  });
  applyThemeColor();

  document.getElementById("proto-banner").hidden = MODE !== "local";
  window.addEventListener("hashchange", route);
  boot();
})();
