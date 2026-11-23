// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
// The PowerShell driver supplies key and round to this WebDriver function body.
function inspectOrder(round) {
  const states = [];
  const stall = document.querySelector("#stall");
  function select(name) {
    stall.value = name;
    stall.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function click(name) {
    document.querySelector(`button[aria-label="${name}"]`).click();
  }
  function record() {
    states.push({
      stall: stall.value,
      rows: Array.from(document.querySelectorAll("#lines tr"), (row) =>
        row.innerText.replace(/\s+/g, " ")
      ),
      totals: document.querySelector("footer").innerText.replace(/\s+/g, " "),
    });
  }
  record();
  select("烘焙");
  record();
  if (round === 1) {
    click("增加盐面包");
    select("全部");
    record();
    select("烘焙");
    click("减少苹果派");
    click("减少苹果派");
  } else {
    click("减少苹果派");
    record();
    click("增加苹果派");
    record();
    select("全部");
  }
  record();
  return states;
}
function startOrderCheck(key, round) {
  const original = document.querySelector("iframe.preview-iframe");
  if (
    !original?.srcdoc?.includes("周末市集") ||
    !original.srcdoc.includes('id="stall"')
  )
    return false;
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText =
    "position:fixed;left:-10000px;top:0;width:800px;height:600px;pointer-events:none";
  function finish(result) {
    clearTimeout(timer);
    frame.remove();
    window.removeEventListener("message", receive);
    window[key] = result;
  }
  function receive(event) {
    if (
      event.source === frame.contentWindow &&
      event.origin === "null" &&
      event.data?.key === key
    )
      finish(event.data);
  }
  const timer = setTimeout(
    () => finish({ error: "试算超时，请检查预览能否加载" }),
    6000
  );
  window.addEventListener("message", receive);
  const run = `try{parent.postMessage({key:${JSON.stringify(key)},states:inspectOrder(${round})},'*')}catch(e){parent.postMessage({key:${JSON.stringify(key)},error:String(e)},'*')}`;
  frame.srcdoc =
    original.srcdoc +
    "<script>" +
    inspectOrder.toString() +
    "\n" +
    run +
    "</script>";
  document.body.appendChild(frame);
  return true;
}
