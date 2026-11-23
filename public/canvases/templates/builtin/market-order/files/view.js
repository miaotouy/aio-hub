const stall = document.querySelector("#stall");
const lines = document.querySelector("#lines");
function render() {
  const shown = goods.filter(item => stall.value === "全部" || item.stall === stall.value);
  lines.innerHTML = shown.map((item, i) => `<tr><td>${item.name}</td><td>${money(item.cents)}</td>
    <td><button data-line="${i}" data-by="-1" aria-label="减少${item.name}">−</button>
    <span>${item.qty}</span> <button data-line="${i}" data-by="1" aria-label="增加${item.name}">+</button></td>
    <td>${money(item.cents * item.qty)}</td></tr>`).join("");
  document.querySelector("#total").textContent = money(shown.reduce((sum, item) => sum + item.cents * item.qty, 0));
}
lines.addEventListener("click", event => {
  const button = event.target.closest("button[data-line]");
  if (button) { adjustQuantity(Number(button.dataset.line), Number(button.dataset.by)); render(); }
});
stall.addEventListener("change", render);
render();
