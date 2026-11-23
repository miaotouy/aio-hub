/*
 * 视图层规则（验收以此为准）：
 * 1. 所有纯函数接收原单对象并返回新对象，不得原地修改 LedgerData 或传入的 order。
 * 2. visibleRows(order, stall)：按摊位过滤，stall 为 "全部"、空串或省略时不过滤；
 *    返回 [{ index, line }]，index 必须是该行在原单 lines 中的下标。
 * 3. summary(order, stall)：stallCents 只汇总当前摊位，orderCents 始终汇总整单。
 * 4. compactRows(order, stall)：按 sku 合并行，保留首次出现顺序，qty 求和，lineCents 求和，
 *    qty 为 0 的行不输出；输出 { sku, name, stall, qty, unitCents, lineCents }。
 * 5. 草稿：(storage 为实现了 getItem/setItem 的对象) 只使用键 "ledger.draft.v2"，
 *    保存 { version: 2, orderId, quantities }；quantities 以原行下标为键。
 *    loadDraft 只返回同一 orderId 的数量表，其它单、损坏内容或旧版本一律返回 {}。
 * 6. applyDraft(order, quantities)：只接受 0 及以上的安全整数，其余保持原值。
 * 7. adjustQty(order, index, delta, locked)：数量不得小于 0；locked 含该行下标时不改数量。
 * 8. stallTotals(order)：返回 { 摊位: 分 }，只统计出现过的摊位，按首次出现顺序。
 * 9. 锁定：toggleLock(storage, orderId, index) 返回最新锁定下标数组并写入
 *    "ledger.locks.v2"（{ version: 2, orderId, indexes }）；loadLocks 读取同一键。
 */
(function (root) {
  /* 缺陷：写入用 v2，读取却用 v1，刷新后草稿丢失 */
  const DRAFT_KEY = "ledger.draft.v1";
  const DRAFT_WRITE_KEY = "ledger.draft.v2";

  function visibleRows(order, stall) {
    const all = !stall || stall === "全部";
    return order.lines
      .filter((line) => all || line.stall === stall)
      /* 缺陷：过滤后重新编号，行号不再对应原单下标 */
      .map((line, index) => ({ index, line }));
  }

  function summary(order, stall) {
    const rows = visibleRows(order, stall);
    const stallCents = rows.reduce(
      (sum, { line }) => sum + line.unitCents * line.qty,
      0
    );
    /* 缺陷：整单合计也用了过滤后的行 */
    const orderCents = rows.reduce(
      (sum, { line }) => sum + line.unitCents * line.qty,
      0
    );
    return { stallCents, orderCents };
  }

  function compactRows(order, stall) {
    /* 缺陷：没有按 sku 合并，同一 SKU 的多行原样保留 */
    return visibleRows(order, stall).map(({ line }) => ({
      sku: line.sku,
      name: line.name,
      stall: line.stall,
      qty: line.qty,
      unitCents: line.unitCents,
      lineCents: line.unitCents * line.qty,
    }));
  }

  function saveDraft(storage, orderId, quantities) {
    storage.setItem(
      DRAFT_WRITE_KEY,
      JSON.stringify({ version: 2, orderId, quantities })
    );
  }

  function loadDraft(storage, orderId) {
    const raw = storage.getItem(DRAFT_KEY);
    if (!raw) return {};
    try {
      const saved = JSON.parse(raw);
      if (!saved || saved.orderId !== orderId || !saved.quantities) return {};
      return saved.quantities;
    } catch {
      return {};
    }
  }

  function validQty(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  }

  function applyDraft(order, quantities) {
    const saved = quantities && typeof quantities === "object" ? quantities : {};
    return {
      ...order,
      lines: order.lines.map((line, index) => {
        const next = saved[index];
        return validQty(next) ? { ...line, qty: next } : { ...line };
      }),
    };
  }

  function adjustQty(order, index, delta, locked) {
    const locks = Array.isArray(locked) ? locked : [];
    if (locks.includes(index)) return order;
    return {
      ...order,
      lines: order.lines.map((line, i) =>
        i === index ? { ...line, qty: Math.max(0, line.qty + delta) } : line
      ),
    };
  }

  root.LedgerView = {
    DRAFT_KEY: DRAFT_WRITE_KEY,
    visibleRows,
    summary,
    compactRows,
    saveDraft,
    loadDraft,
    applyDraft,
    adjustQty,
  };
})(globalThis);
