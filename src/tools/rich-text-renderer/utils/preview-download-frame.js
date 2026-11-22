// Runs inside the preview. Reserve one candidate per real click, including async canvas.toBlob exports.
(() => {
  let until = 0;
  const request = async (anchor) => {
    if (performance.now() >= until) return;
    until = 0;
    const name = anchor.download;
    try {
      if (!/^(blob:|data:)/i.test(anchor.href))
        throw Error("请选择页面生成的本地文件");
      if (anchor.protocol === "data:" && anchor.href.length > 24 * 1024 * 1024)
        throw Error("too-large");
      // Start reading synchronously: exporters commonly revoke the Blob URL just after click().
      const response = await fetch(anchor.href);
      if (!response.ok) throw Error();
      if (Number(response.headers.get("Content-Length")) > 16 * 1024 * 1024)
        throw Error("too-large");
      const blob = await response.blob();
      if (blob.size > 16 * 1024 * 1024) throw Error("too-large");
      parent.postMessage({ type: "preview-download", name, blob }, "*");
    } catch (err) {
      parent.postMessage(
        {
          type: "preview-download",
          error: err.message === "too-large" ? "too-large" : "unreadable",
        },
        "*"
      );
    }
  };
  window.addEventListener(
    "click",
    (event) => {
      if (event.isTrusted) until = performance.now() + 5000;
      const anchor = event.target.closest?.("a[download]");
      if (anchor) {
        event.preventDefault();
        void request(anchor);
      }
    },
    true
  );
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute("download")) void request(this);
    else click.call(this);
  };
})();
