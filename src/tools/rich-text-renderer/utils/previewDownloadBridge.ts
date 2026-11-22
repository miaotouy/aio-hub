import frameScript from "./preview-download-frame.js?raw";

/** Install before page scripts, including pages without an explicit head. */
export function withDownloadBridge(html: string) {
  const script = `<script>${frameScript}</script>`;
  const opening =
    /^(\s*(?:<!doctype[^>]*>\s*)?(?:<html\b[^>]*>\s*)?(?:<head\b[^>]*>)?)/i;
  return html.replace(opening, (prefix) => prefix + script);
}
