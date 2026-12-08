/* 素材計算ロジック（画面に依存しない純粋な計算だけを置く）
 *
 * recipes: { 完成品名: { category, yield, materials: [{ name, qty }] } }
 * 「レシピがある素材 = 中間素材」「レシピがない素材 = 末端素材（買取価格表で値段を付ける）」として扱う。
 */
(function (global) {
  "use strict";

  /** 注文品目を末端素材まで展開する。
   *  orderItems: [{ name, qty }]
   *  戻り値: { leaves: Map(素材名→必要数), crafts: [{ name, need, yield, crafts, isOrdered }],
   *            noRecipe: [品目名], cycles: [素材名] } */
  function expand(orderItems, recipes) {
    const need = new Map();
    const ordered = new Set();
    const noRecipe = [];
    for (const it of orderItems) {
      if (!it.qty || it.qty <= 0) continue;
      if (!recipes[it.name]) { noRecipe.push(it.name); continue; }
      ordered.add(it.name);
      need.set(it.name, (need.get(it.name) || 0) + it.qty);
    }

    // 使う側 → 使われる側 の順に処理するため、トポロジカル順を作る。
    // 同じ中間素材を複数の品目が使うとき、必要数を合算してから製作回数を切り上げられる。
    const order = [];
    const state = new Map(); // 1 = 探索中, 2 = 完了
    const cycles = new Set();
    function visit(name) {
      const s = state.get(name);
      if (s === 2) return;
      if (s === 1) { cycles.add(name); return; }
      state.set(name, 1);
      const r = recipes[name];
      if (r) for (const m of r.materials) if (m.name !== name) visit(m.name); else cycles.add(name);
      state.set(name, 2);
      order.push(name);
    }
    for (const name of ordered) visit(name);
    order.reverse();

    const leaves = new Map();
    const crafts = [];
    for (const name of order) {
      const n = need.get(name) || 0;
      if (n <= 0) continue;
      const r = recipes[name];
      if (!r || cycles.has(name)) { leaves.set(name, (leaves.get(name) || 0) + n); continue; }
      const yieldN = r.yield > 0 ? r.yield : 1;
      const times = Math.ceil(n / yieldN);
      crafts.push({ name, need: n, yield: yieldN, crafts: times, made: times * yieldN, isOrdered: ordered.has(name), category: r.category });
      for (const m of r.materials) {
        if (m.name === name) continue;
        need.set(m.name, (need.get(m.name) || 0) + times * m.qty);
      }
    }
    return { leaves, crafts, noRecipe, cycles: [...cycles] };
  }

  /** 末端素材に価格・持ち込み・在庫を当てて、金額と在庫判定を出す。
   *  prices: Map(素材名→{ price, source, stock, note })
   *  brought: { 素材名: 持ち込み数 } */
  function price(leaves, prices, brought) {
    const rows = [];
    let gross = 0, deduction = 0, unpriced = 0;
    for (const [name, needQty] of leaves) {
      const p = prices.get(name) || null;
      const unit = p && typeof p.price === "number" ? p.price : null;
      const bring = Math.min(Math.max(0, Math.floor(Number(brought[name]) || 0)), needQty);
      const buy = needQty - bring;
      const stock = p && typeof p.stock === "number" ? p.stock : 0;
      const shortage = Math.max(0, buy - stock);
      if (unit === null) unpriced++;
      else { gross += needQty * unit; deduction += bring * unit; }
      rows.push({
        name, need: needQty, bring, buy, unit,
        subtotal: unit === null ? null : buy * unit,
        source: p ? p.source || "" : "",
        note: p ? p.note || "" : "",
        stock, inStock: shortage === 0, shortage,
      });
    }
    rows.sort((a, b) => (a.source || "").localeCompare(b.source || "", "ja") || a.name.localeCompare(b.name, "ja"));
    return { rows, gross, deduction, materialCost: gross - deduction, unpriced };
  }

  global.LiensCalc = { expand, price };
})(typeof window !== "undefined" ? window : globalThis);
