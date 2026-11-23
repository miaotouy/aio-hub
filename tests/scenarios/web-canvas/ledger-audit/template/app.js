/* 界面外壳：只负责把状态画到 DOM 上。验收不直接依赖本文件，但预览要能正常操作。 */
(function () {
  const data = LedgerData;
  let currentId = data.orders[0].id;
  let stall = "全部";
  let compact = document.querySelector("#compact").checked === true;

  const nav = document.querySelector("#orders");
  const lines = document.querySelector("#lines");
  const stallTotal = document.querySelector("#stall-total");
  const orderTotal = document.querySelector("#order-total");
  const settleOut = document.querySelector("#settle");
  const notice = document.querySelector("#notice");

  const money = (cents) => `¥${(cents / 100).toFixed(2)}`;
  const order = () => data.orders.find((item) => item.id === currentId);

  function render() {
    nav.innerHTML = data.orders
      .map(
        (item) =>
          `<button data-order="${item.id}" aria-pressed="${item.id === currentId}">${item.name}</button>`
      )
      .join("");

    const rows = compact
      ? LedgerView.compactRows(order(), stall)
      : LedgerView.visibleRows(order(), stall).map(({ index, line }) => ({
          index,
          name: line.name,
          qty: line.qty,
          unitCents: line.unitCents,
          lineCents: line.unitCents * line.qty,
        }));

    lines.innerHTML = rows
      .map(
        (row) => `<tr><td>${row.name}</td><td>${money(row.unitCents)}</td>
        <td><button data-line="${row.index}" data-by="-1" aria-label="减少${row.name}">−</button>
        ${row.qty}<button data-line="${row.index}" data-by="1" aria-label="增加${row.name}">+</button></td>
        <td>${money(row.lineCents)}</td><td>–</td></tr>`
      )
      .join("");

    const totals = LedgerView.summary(order(), stall);
    stallTotal.textContent = money(totals.stallCents);
    orderTotal.textContent = money(totals.orderCents);
    const settled = LedgerPricing.settleOrder(order());
    settleOut.textContent = `${money(settled.total)}（减 ${money(settled.discount)}，运 ${money(settled.shipping)}，税 ${money(settled.tax)}）`;
    notice.textContent = settled.issues.length ? settled.issues.join("；") : "";
  }

  nav.addEventListener("click", (event) => {
    const picked = event.target.closest("button[data-order]");
    if (!picked) return;
    currentId = picked.dataset.order;
    render();
  });

  lines.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-line]");
    if (!button) return;
    const updated = LedgerView.adjustQty(
      order(),
      Number(button.dataset.line),
      Number(button.dataset.by)
    );
    data.orders = data.orders.map((item) =>
      item.id === updated.id ? updated : item
    );
    render();
  });

  document.querySelector("#stall").addEventListener("change", (event) => {
    stall = event.target.value;
    render();
  });

  document.querySelector("#compact").addEventListener("change", (event) => {
    compact = event.target.checked;
    render();
  });

  render();
})();
