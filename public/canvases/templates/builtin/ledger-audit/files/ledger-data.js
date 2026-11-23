/* 样例账本。金额单位一律为分，不要在这份数据里做任何汇总或修改。 */
const LedgerData = {
  orders: [
    {
      id: "A-01",
      name: "晨间",
      lines: [
        { sku: "tea", name: "冷泡茶", stall: "茶摊", unitCents: 1250, qty: 2 },
        { sku: "roll", name: "盐面包", stall: "烘焙", unitCents: 480, qty: 3 },
        { sku: "pie", name: "苹果派", stall: "烘焙", unitCents: 800, qty: 1 },
      ],
    },
    {
      id: "A-02",
      name: "午后",
      lines: [
        { sku: "tea", name: "冷泡茶", stall: "茶摊", unitCents: 1250, qty: 2 },
        { sku: "cake", name: "蜂蜜蛋糕", stall: "烘焙", unitCents: 2600, qty: 3 },
        { sku: "tea", name: "冷泡茶", stall: "茶摊", unitCents: 1250, qty: 1 },
        { sku: "roll", name: "盐面包", stall: "烘焙", unitCents: 480, qty: 2 },
        { sku: "pie", name: "苹果派", stall: "烘焙", unitCents: 800, qty: 1 },
        { sku: "hamper", name: "节庆礼盒", stall: "杂货", unitCents: 8800, qty: 2 },
      ],
    },
    {
      id: "A-03",
      name: "退货",
      lines: [
        { sku: "tea", name: "冷泡茶", stall: "茶摊", unitCents: 1250, qty: 1 },
        { sku: "pie", name: "苹果派", stall: "烘焙", unitCents: 800, qty: 2 },
        { sku: "roll", name: "盐面包", stall: "烘焙", unitCents: 480, qty: 1 },
        { sku: "roll", name: "盐面包", stall: "烘焙", unitCents: 480, qty: -4 },
      ],
    },
    {
      id: "A-04",
      name: "补货",
      lines: [
        { sku: "tea", name: "冷泡茶", stall: "茶摊", unitCents: 1250, qty: 3 },
        { sku: "cake", name: "蜂蜜蛋糕", stall: "烘焙", unitCents: 2600, qty: 5 },
        { sku: "roll", name: "盐面包", stall: "烘焙", unitCents: 480, qty: 2 },
        { sku: "hamper", name: "节庆礼盒", stall: "杂货", unitCents: 8800, qty: 1 },
      ],
    },
    {
      id: "A-05",
      name: "临界",
      lines: [
        { sku: "hamper", name: "节庆礼盒", stall: "杂货", unitCents: 8800, qty: 1 },
        { sku: "cake", name: "蜂蜜蛋糕", stall: "烘焙", unitCents: 2600, qty: 2 },
        { sku: "soap", name: "手工皂", stall: "杂货", unitCents: 1000, qty: 1 },
      ],
    },
  ],
};

if (typeof module !== "undefined" && module.exports) module.exports = LedgerData;
