/* 製作マクロの計算を裏側（Worker）で動かす。画面側は macro.js
 * 計算の本体は macro/craft_macro.wasm（Raphael v0.29.3 を Liens-Craft-Macro-Test で組み立てたもの） */
"use strict";

// 計算プログラムに渡す順番（Liens-Craft-Macro-Test/src/lib.rs の solve と同じ）
const ORDER = [
  "craftsmanship", "control", "cp", "level", "manipulation",
  "recipeLevel", "maxProgress", "maxQuality", "maxDurability",
  "progressDiv", "qualityDiv", "progressMod", "qualityMod",
];

function parseResult(text) {
  const lines = text.split("\n");
  if (lines[0] === "no_solution") return { status: "no_solution" };
  if (lines[0] !== "ok") return { status: "error", message: lines.slice(1).join("\n") };
  const [progress, quality, cp, durability] = lines[1].split(",").map(Number);
  const actions = lines[2].split(",").map((s) => { const [name, wait] = s.split(":"); return { name, wait: Number(wait) }; });
  return { status: "ok", progress, quality, cp, durability, actions };
}

self.onmessage = async (e) => {
  const { input, wasmUrl } = e.data;
  let memory = null, lastLog = "";
  const read = (ptr, len) => new TextDecoder().decode(new Uint8Array(memory.buffer, ptr >>> 0, len >>> 0));
  const done = (result) => self.postMessage({ type: "done", result });
  try {
    const args = ORDER.map((key) => {
      const v = Number(input[key]);
      if (!Number.isInteger(v) || v < 0 || v > 65535) throw new Error("数値が正しくありません（" + key + "）");
      return v;
    });
    const res = await fetch(wasmUrl);
    if (!res.ok) throw new Error("計算プログラムを読み込めませんでした（HTTP " + res.status + "）");
    const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), {
      env: {
        js_progress: () => {},
        js_solution: (ptr, len) => self.postMessage({ type: "solution", solution: parseResult(read(ptr, len)) }),
        js_log: (ptr, len) => { lastLog = read(ptr, len); },
      },
    });
    memory = instance.exports.memory;
    const ptr = instance.exports.solve(...args);
    done(parseResult(read(ptr, instance.exports.result_len())));
  } catch (err) {
    const oom = err instanceof WebAssembly.RuntimeError;
    done({ status: "error", message: lastLog || (oom ? "計算が途中で止まりました（メモリ不足の可能性があります）" : err.message) });
  }
};
