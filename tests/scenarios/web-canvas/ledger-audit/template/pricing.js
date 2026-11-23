/*
 * 结算规则（验收以此为准）：
 * 1. 小计 = 所有行 unitCents × qty 之和，退货行 qty 为负。
 * 2. 同一单内，某 SKU 的退货行合计不得超过该单内该 SKU 的正向数量，超出部分截断并记入 issues。
 * 3. 折扣按小计匹配档位：满 ¥300 打 8%，满 ¥150 打 5%，取较高档；discount = roundHalfUp(subtotal × rate)。
 * 4. 运费 ¥12；折后金额（小计 − 折扣）达到 ¥145 免运。
 * 5. 税额 = roundHalfUp((小计 − 折扣 + 运费) × 9%)。
 * 6. 合计 = 小计 − 折扣 + 运费 + 税额，不得为负。
 * 7. 只允许在折扣、税额、合计三处取整，不得逐行取整。
 * 8. settleAll 必须保持输入顺序。
 */
(function (root) {
  const TAX_RATE = 0.09;
  const SHIPPING_CENTS = 1200;
  const FREE_SHIPPING_CENTS = 14500;
  const TIERS = [
    { min: 30000, rate: 0.08 },
    { min: 15000, rate: 0.05 },
  ];

  function roundHalfUp(value) {
    return Math.floor(value + 0.5);
  }

  function discountRate(subtotal) {
    let rate = 0;
    for (const tier of TIERS) if (subtotal >= tier.min) rate = tier.rate;
    return rate;
  }

  function settleOrder(order) {
    const issues = [];
    const lines = order.lines.map((line) => {
      if (line.qty < 0) {
        /* 缺陷：退货被取绝对值当成进货，也没有按同单进货量截断 */
        return { ...line, qty: Math.abs(line.qty) };
      }
      return { ...line };
    });
    const subtotal = lines.reduce(
      (sum, line) => sum + line.unitCents * line.qty,
      0
    );
    const rate = discountRate(subtotal);
    const discount = roundHalfUp(subtotal * rate);
    /* 缺陷：免运门槛用的是折前小计 */
    const shipping = subtotal >= FREE_SHIPPING_CENTS ? 0 : SHIPPING_CENTS;
    /* 缺陷：税额只按商品小计，没扣折扣也没加运费 */
    const tax = roundHalfUp(subtotal * TAX_RATE);
    return {
      id: order.id,
      subtotal,
      discount,
      shipping,
      tax,
      total: subtotal - discount + shipping + tax,
      issues,
    };
  }

  function settleAll(orders) {
    /* 缺陷：结果被按合计重新排序，丢失输入顺序 */
    return orders.map(settleOrder).sort((a, b) => b.total - a.total);
  }

  root.LedgerPricing = {
    TAX_RATE,
    SHIPPING_CENTS,
    FREE_SHIPPING_CENTS,
    TIERS,
    roundHalfUp,
    discountRate,
    settleOrder,
    settleAll,
  };
})(globalThis);
