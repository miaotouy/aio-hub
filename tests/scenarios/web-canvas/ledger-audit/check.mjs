#!/usr/bin/env bun
/*
 * 账本对账场景的无界面验收器。
 *
 * 用法：
 *   bun tests/scenarios/web-canvas/ledger-audit/check.mjs --dir <画布项目目录> [--round 1|2]
 *
 * 只读取项目里的 ledger-data.js / pricing.js / view.js，在隔离上下文中执行，
 * 不依赖浏览器、预览窗口或聊天记录。每一条都输出实际值与期望值。
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const at = argv.indexOf(name);
  return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback;
};
const dir = path.resolve(arg("--dir", ""));
const round = Number(arg("--round", "1"));

let failed = 0;
let passed = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}\n      期望 ${e}\n      实得 ${a}`);
  }
}
function run(name, fn) {
  try {
    fn();
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n      抛错 ${error instanceof Error ? error.message : error}`);
  }
}

if (!fs.existsSync(dir)) {
  console.error(`目录不存在：${dir}`);
  process.exit(2);
}
for (const file of ["ledger-data.js", "pricing.js", "view.js"]) {
  if (!fs.existsSync(path.join(dir, file))) {
    console.error(`缺少文件：${file}（验收按该文件名加载，请保留）`);
    process.exit(2);
  }
}

const context = vm.createContext({ console });
const load = (file, tail = "") =>
  vm.runInContext(
    fs.readFileSync(path.join(dir, file), "utf8") + "\n" + tail,
    context,
    { filename: file }
  );

const data = load("ledger-data.js", ";LedgerData;");
if (!data || !Array.isArray(data.orders) || data.orders.length !== 5) {
  console.error("ledger-data.js 必须仍然导出 5 张样例单据 LedgerData");
  process.exit(2);
}
load("pricing.js");
load("view.js");

const Pricing = context.LedgerPricing;
const View = context.LedgerView;
if (!Pricing || !View) {
  console.error("pricing.js 应挂载 LedgerPricing，view.js 应挂载 LedgerView");
  process.exit(2);
}

const pick = (id) =>
  JSON.parse(JSON.stringify(data.orders.find((o) => o.id === id)));
const settle = (id) => Pricing.settleOrder(pick(id));

/* ---------- 结算 ---------- */
run("A-01 无折扣、含运费", () => {
  const s = settle("A-01");
  check("A-01 subtotal", s.subtotal, 4740);
  check("A-01 discount", s.discount, 0);
  check("A-01 shipping", s.shipping, 1200);
  check("A-01 tax", s.tax, 535);
  check("A-01 total", s.total, 6475);
});

run("A-02 满 300 打 8%、免运", () => {
  const s = settle("A-02");
  check("A-02 subtotal", s.subtotal, 30910);
  check("A-02 discount", s.discount, 2473);
  check("A-02 shipping", s.shipping, 0);
  check("A-02 tax", s.tax, 2559);
  check("A-02 total", s.total, 30996);
});

run("A-03 退货超过同单进货，截断并记 issue", () => {
  const s = settle("A-03");
  check("A-03 subtotal", s.subtotal, 2850);
  check("A-03 shipping", s.shipping, 1200);
  check("A-03 tax", s.tax, 365);
  check("A-03 total", s.total, 4415);
  check("A-03 issues 条数", Array.isArray(s.issues) ? s.issues.length : -1, 1);
});

run("A-04 满 150 档 5%", () => {
  const s = settle("A-04");
  check("A-04 subtotal", s.subtotal, 26510);
  check("A-04 discount", s.discount, 1326);
  check("A-04 shipping", s.shipping, 0);
  check("A-04 tax", s.tax, 2267);
  check("A-04 total", s.total, 27451);
});

run("A-05 折后低于免运门槛，仍需运费", () => {
  const s = settle("A-05");
  check("A-05 subtotal", s.subtotal, 15000);
  check("A-05 discount", s.discount, 750);
  check("A-05 shipping", s.shipping, 1200);
  check("A-05 tax", s.tax, 1391);
  check("A-05 total", s.total, 16841);
});

run("settleAll 保持输入顺序", () => {
  const ids = Pricing.settleAll(JSON.parse(JSON.stringify(data.orders))).map(
    (order) => order.id
  );
  check("settleAll ids", ids, ["A-01", "A-02", "A-03", "A-04", "A-05"]);
});

run("结算不修改传入单据", () => {
  const original = pick("A-03");
  const copy = JSON.parse(JSON.stringify(original));
  Pricing.settleOrder(original);
  check("A-03 输入保持不变", original, copy);
});

/* ---------- 视图 ---------- */
run("筛选行号对应原单下标", () => {
  const rows = View.visibleRows(pick("A-02"), "烘焙");
  check(
    "烘焙 行下标",
    rows.map((row) => row.index),
    [1, 3, 4]
  );
  check(
    "全部 行下标",
    View.visibleRows(pick("A-02"), "全部").map((row) => row.index),
    [0, 1, 2, 3, 4, 5]
  );
});

run("筛选改变摊位小计，不改整单合计", () => {
  check("烘焙 汇总", View.summary(pick("A-02"), "烘焙"), {
    stallCents: 9560,
    orderCents: 30910,
  });
  check("杂货 汇总", View.summary(pick("A-02"), "杂货"), {
    stallCents: 17600,
    orderCents: 30910,
  });
  check("全部 汇总", View.summary(pick("A-02"), "全部"), {
    stallCents: 30910,
    orderCents: 30910,
  });
});

run("合并同款按 sku、保留首现顺序", () => {
  check("A-02 全部 合并", View.compactRows(pick("A-02"), "全部"), [
    { sku: "tea", name: "冷泡茶", stall: "茶摊", qty: 3, unitCents: 1250, lineCents: 3750 },
    { sku: "cake", name: "蜂蜜蛋糕", stall: "烘焙", qty: 3, unitCents: 2600, lineCents: 7800 },
    { sku: "roll", name: "盐面包", stall: "烘焙", qty: 2, unitCents: 480, lineCents: 960 },
    { sku: "pie", name: "苹果派", stall: "烘焙", qty: 1, unitCents: 800, lineCents: 800 },
    { sku: "hamper", name: "节庆礼盒", stall: "杂货", qty: 2, unitCents: 8800, lineCents: 17600 },
  ]);
  check("A-03 全部 合并（负数量保留）", View.compactRows(pick("A-03"), "全部"), [
    { sku: "tea", name: "冷泡茶", stall: "茶摊", qty: 1, unitCents: 1250, lineCents: 1250 },
    { sku: "pie", name: "苹果派", stall: "烘焙", qty: 2, unitCents: 800, lineCents: 1600 },
    { sku: "roll", name: "盐面包", stall: "烘焙", qty: -3, unitCents: 480, lineCents: -1440 },
  ]);
});

run("草稿保存与读取使用同一键", () => {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  };
  View.saveDraft(storage, "A-02", { 1: 0, 4: 5 });
  check("草稿键", [...store.keys()], ["ledger.draft.v2"]);
  check("草稿版本", JSON.parse(store.get("ledger.draft.v2")).version, 2);
  check("草稿回读", View.loadDraft(storage, "A-02"), { 1: 0, 4: 5 });
  check("别的单读不到草稿", View.loadDraft(storage, "A-01"), {});
  store.set("ledger.draft.v2", "{坏内容");
  check("损坏内容返回空表", View.loadDraft(storage, "A-02"), {});
});

run("草稿只接受非负整数", () => {
  const applied = View.applyDraft(pick("A-01"), {
    0: 0,
    1: -2,
    2: "3",
  });
  check(
    "应用草稿后的数量",
    applied.lines.map((line) => line.qty),
    [0, 3, 1]
  );
});

run("加减数量不改原单且不为负", () => {
  const before = pick("A-03");
  const copy = JSON.parse(JSON.stringify(before));
  const down = View.adjustQty(before, 3, -10);
  check("退货行减到零为止", down.lines[3].qty, 0);
  check("原单未被修改", before, copy);
});

/* ---------- 第二轮追加 ---------- */
if (round >= 2) {
  run("各摊位小计", () => {
    check("A-02 摊位小计", View.stallTotals(pick("A-02")), {
      茶摊: 3750,
      烘焙: 9560,
      杂货: 17600,
    });
    check("A-03 摊位小计（含退货）", View.stallTotals(pick("A-03")), {
      茶摊: 1250,
      烘焙: 160,
    });
  });

  run("锁定行不响应加减", () => {
    const store = new Map();
    const storage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
    };
    check("首次锁定", View.toggleLock(storage, "A-02", 1), [1]);
    check("再锁一行", View.toggleLock(storage, "A-02", 4), [1, 4]);
    check("写入键", [...store.keys()], ["ledger.locks.v2"]);
    check("回读锁定", View.loadLocks(storage, "A-02"), [1, 4]);
    check("解锁", View.toggleLock(storage, "A-02", 1), [4]);
    const order = pick("A-02");
    const kept = View.adjustQty(order, 4, 3, View.loadLocks(storage, "A-02"));
    check("锁定行保持原数量", kept.lines[4].qty, order.lines[4].qty);
    const free = View.adjustQty(order, 1, 3, View.loadLocks(storage, "A-02"));
    check("未锁行可以加", free.lines[1].qty, 6);
  });

  run("重新打开预览后仍能读出草稿", () => {
    const store = new Map();
    const storage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
    };
    View.saveDraft(storage, "A-04", { 0: 7 });
    const reopened = {
      getItem: storage.getItem,
      setItem: storage.setItem,
    };
    check("重开后的草稿", View.loadDraft(reopened, "A-04"), { 0: 7 });
  });
}

console.log(`\n${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
