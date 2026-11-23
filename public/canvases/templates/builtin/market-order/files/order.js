const goods = [
  { sku: "tea", name: "冷泡茶", stall: "茶摊", cents: 1250, qty: 2 },
  { sku: "roll", name: "盐面包", stall: "烘焙", cents: 480, qty: 3 },
  { sku: "pie", name: "苹果派", stall: "烘焙", cents: 800, qty: 1 },
];
const money = cents => `¥${(cents / 100).toFixed(2)}`;
function adjustQuantity(lineNumber, delta) {
  const line = goods[lineNumber];
  line.qty = Math.max(0, line.qty + delta);
}
