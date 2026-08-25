<template>
  <iframe
    class="safe-html-artifact"
    :srcdoc="source"
    sandbox=""
    referrerpolicy="no-referrer"
    title="受限 HTML 成果预览"
  />
</template>

<script setup>
import { computed } from "vue";
import DOMPurify from "dompurify";

const props = defineProps({ html: { type: String, default: "" } });
const source = computed(() => {
  const clean = DOMPurify.sanitize(props.html, {
    FORBID_TAGS: ["script", "iframe", "object", "embed", "link", "meta", "form", "input", "button"],
    FORBID_ATTR: ["srcdoc", "target", "formaction"],
  });
  const template = document.createElement("template");
  template.innerHTML = clean;
  for (const element of template.content.querySelectorAll("[href], [src]")) {
    element.removeAttribute("href");
    const source = element.getAttribute("src") || "";
    if (!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(source)) element.removeAttribute("src");
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'; media-src 'none'; frame-src 'none'"><style>body{margin:0;padding:18px;font:14px/1.65 system-ui,'Microsoft YaHei',sans-serif;color:#252827;background:#fff}table{border-collapse:collapse;width:100%}th,td{padding:7px 9px;border:1px solid #ddd;text-align:left}th{background:#f2f4f2}pre{overflow:auto;padding:10px;background:#f4f4f2}img{max-width:100%;height:auto}</style></head><body>${template.innerHTML}</body></html>`;
});
</script>

<style scoped>
.safe-html-artifact {
  width: 100%;
  min-height: 68vh;
  border: 1px solid #e2e2df;
  border-radius: 7px;
  background: #fff;
}
</style>
