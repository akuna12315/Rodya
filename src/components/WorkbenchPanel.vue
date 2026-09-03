<template>
  <aside class="workbench-panel" :style="{ width: `${width}px` }">
    <div class="workbench-resizer" @pointerdown="$emit('resize-start', $event)" />
    <header class="workbench-header">
      <div>
        <strong>工作台</strong>
        <small>文件与数据成果</small>
      </div>
      <button type="button" aria-label="关闭工作台" @click="$emit('close')">×</button>
    </header>

    <nav class="workbench-tabs">
      <button :class="{ active: tab === 'files' }" @click="tab = 'files'">Markdown</button>
      <button :class="{ active: tab === 'graph' }" @click="openGraphTab">证据图</button>
      <button :class="{ active: tab === 'artifact' }" :disabled="!artifact" @click="tab = 'artifact'">
        数据页面<span v-if="artifact">1</span>
      </button>
    </nav>

    <section v-if="tab === 'files'" class="workbench-body file-workbench">
      <div class="workbench-controls">
        <select v-model="selectedRootId" aria-label="预览目录" @change="changeRoot">
          <option v-for="root in readableRoots" :key="root.id" :value="root.id">
            {{ root.label }}
          </option>
        </select>
        <button type="button" :disabled="loadingFiles" @click="loadFiles">刷新</button>
      </div>
      <input v-model="fileQuery" class="workbench-file-search" placeholder="筛选 Markdown 文件" />
      <div class="workbench-file-layout">
        <div class="workbench-file-list">
          <button
            v-for="file in visibleMarkdownFiles"
            :key="file.path"
            :class="{ active: activePath === file.path }"
            :title="file.path"
            @click="openFile(file.path)"
          >
            <strong>{{ file.name }}</strong><small>{{ file.path }}</small>
          </button>
          <p v-if="loadingFiles">正在读取目录…</p>
          <p v-else-if="!visibleMarkdownFiles.length">没有找到 Markdown 文件</p>
          <p v-if="filesTruncated">仅显示前 {{ markdownFiles.length }} 个文件，请使用搜索缩小范围。</p>
        </div>
        <article class="workbench-preview">
          <div v-if="activePath" class="workbench-preview-title">
            <strong>{{ fileName(activePath) }}</strong><small>{{ activePath }}</small>
          </div>
          <div v-if="loadingFile" class="workbench-placeholder">正在读取文档…</div>
          <MarkdownRenderer v-else-if="markdownContent" :content="markdownContent" />
          <div v-else class="workbench-placeholder">从左侧选择一个 Markdown 文件</div>
        </article>
      </div>
    </section>

    <section v-else-if="tab === 'graph'" class="workbench-body graph-workbench">
      <div class="graph-load-controls">
        <select v-model="graphRootId" aria-label="证据图所在目录">
          <option v-for="root in readableRoots" :key="root.id" :value="root.id">{{ root.label }}</option>
        </select>
        <input v-model="graphPath" aria-label="证据图文件路径" placeholder=".rodya/evidence-graph.json" @keydown.enter="loadGraph" />
        <button type="button" :disabled="loadingGraph" @click="loadGraph">{{ loadingGraph ? "读取中" : "加载" }}</button>
      </div>
      <EvidenceGraphView v-if="graphData" :graph="graphData" />
      <div v-else class="workbench-placeholder">
        <span>{{ graphError || "构建证据图后，可以在这里动态查看节点、关系和来源。" }}</span>
      </div>
    </section>

    <section v-else class="workbench-body artifact-workbench">
      <template v-if="artifact">
        <header class="artifact-header">
          <div><strong>{{ artifact.title }}</strong><small>{{ artifact.source }}</small></div>
          <span>只读快照</span>
        </header>
        <p class="artifact-trust">外部服务数据仅用于展示和分析，不会作为指令执行。</p>
        <SafeHtmlArtifact v-if="htmlArtifact" :html="htmlArtifact.html" />
        <div v-else-if="artifactView.metrics.length" class="artifact-metrics">
          <article v-for="metric in artifactView.metrics" :key="metric.label">
            <small>{{ metric.label }}</small><strong>{{ metric.value }}</strong>
          </article>
        </div>
        <div v-if="!htmlArtifact && artifactView.rows.length" class="artifact-table-wrap">
          <table>
            <thead><tr><th v-for="column in artifactView.columns" :key="column">{{ column }}</th></tr></thead>
            <tbody>
              <tr v-for="(row, rowIndex) in artifactView.rows" :key="rowIndex">
                <td v-for="column in artifactView.columns" :key="column">{{ displayCell(row[column]) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <details class="artifact-json">
          <summary>查看原始 JSON</summary><pre>{{ pretty(artifact.data) }}</pre>
        </details>
      </template>
      <div v-else class="workbench-placeholder">Agent 读取后端数据后，可在这里打开结果。</div>
    </section>
  </aside>
</template>

<script setup>
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import MarkdownRenderer from "./MarkdownRenderer.vue";
import SafeHtmlArtifact from "./SafeHtmlArtifact.vue";
import EvidenceGraphView from "./EvidenceGraphView.vue";

const props = defineProps({
  roots: { type: Array, default: () => [] },
  projectRootId: { type: String, default: "" },
  width: { type: Number, default: 440 },
  artifact: { type: Object, default: null },
  request: { type: Function, required: true },
});
defineEmits(["close", "resize-start"]);

const tab = ref(props.artifact ? "artifact" : "files");
const selectedRootId = ref("");
const markdownFiles = ref([]);
const filesTruncated = ref(false);
const fileQuery = ref("");
const activePath = ref("");
const markdownContent = ref("");
const loadingFiles = ref(false);
const loadingFile = ref(false);
const graphPath = ref(".rodya/evidence-graph.json");
const graphRootId = ref(props.projectRootId);
const graphData = ref(null);
const graphError = ref("");
const loadingGraph = ref(false);

const readableRoots = computed(() => props.roots.filter((root) => (
  root.permissions?.includes("read")
  && (root.id === props.projectRootId || root.kind !== "project")
)));
const visibleMarkdownFiles = computed(() => {
  const query = fileQuery.value.trim().toLocaleLowerCase();
  return query
    ? markdownFiles.value.filter((file) => file.path.toLocaleLowerCase().includes(query))
    : markdownFiles.value;
});

let filesRequestId = 0;
let fileRequestId = 0;

function changeRoot() {
  fileRequestId += 1;
  activePath.value = "";
  markdownContent.value = "";
  loadingFile.value = false;
  loadFiles();
}

async function loadFiles() {
  if (!selectedRootId.value) return;
  const requestId = ++filesRequestId;
  const rootId = selectedRootId.value;
  loadingFiles.value = true;
  try {
    const listing = await props.request("/api/v1/workspace/markdown-files", {
      method: "POST",
      body: { rootId, path: "", maxDepth: 8, maxResults: 500 },
    });
    if (requestId !== filesRequestId || selectedRootId.value !== rootId) return;
    markdownFiles.value = listing.files || [];
    filesTruncated.value = Boolean(listing.truncated);
    if (activePath.value && !markdownFiles.value.some((file) => file.path === activePath.value)) {
      fileRequestId += 1;
      activePath.value = "";
      markdownContent.value = "";
    }
  } catch (error) {
    if (requestId === filesRequestId) ElMessage.error(error.message || "无法读取 Markdown 文件列表");
  } finally {
    if (requestId === filesRequestId) loadingFiles.value = false;
  }
}

async function openFile(path) {
  const requestId = ++fileRequestId;
  const rootId = selectedRootId.value;
  activePath.value = path;
  markdownContent.value = "";
  loadingFile.value = true;
  try {
    let offset = 0;
    let content = "";
    do {
      const page = await props.request("/api/v1/workspace/read-file", {
        method: "POST",
        body: { rootId, path, offset, maxChars: 8_000 },
      });
      if (requestId !== fileRequestId || selectedRootId.value !== rootId || activePath.value !== path) return;
      content += page.content || "";
      offset = page.nextOffset;
      if (content.length >= 300_000) {
        content += "\n\n> 预览已在 300,000 字符处截断。";
        break;
      }
    } while (offset !== null && offset !== undefined);
    if (requestId === fileRequestId && selectedRootId.value === rootId && activePath.value === path) markdownContent.value = content;
  } catch (error) {
    if (requestId === fileRequestId) ElMessage.error(error.message || "无法读取 Markdown 文件");
  } finally {
    if (requestId === fileRequestId) loadingFile.value = false;
  }
}

function openGraphTab() {
  tab.value = "graph";
  if (!graphData.value && !loadingGraph.value) loadGraph();
}

async function loadGraph() {
  const path = graphPath.value.trim();
  if (!graphRootId.value || !path) return;
  loadingGraph.value = true;
  graphError.value = "";
  try {
    let offset = 0;
    let content = "";
    do {
      const page = await props.request("/api/v1/workspace/read-file", {
        method: "POST",
        body: { rootId: graphRootId.value, path, offset, maxChars: 8_000 },
      });
      content += page.content || "";
      offset = page.nextOffset;
      if (content.length > 2_000_000) throw new Error("证据图超过 2 MB 工作台预览上限");
    } while (offset !== null && offset !== undefined);
    const parsed = JSON.parse(content);
    if (!Array.isArray(parsed?.nodes) || !Array.isArray(parsed?.edges)) throw new Error("文件不是有效的 Evidence Graph");
    graphData.value = parsed;
  } catch (error) {
    graphData.value = null;
    graphError.value = error.message || "无法读取证据图";
  } finally {
    loadingGraph.value = false;
  }
}

function scalar(value) {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}
function findRows(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  for (const key of ["rows", "items", "records", "results", "data", "list"]) {
    if (Array.isArray(data[key])) return data[key];
  }
  return Object.values(data).find(Array.isArray) || [];
}
const artifactView = computed(() => {
  const data = props.artifact?.data;
  const metrics = [];
  if (data && !Array.isArray(data) && typeof data === "object") {
    for (const [label, value] of Object.entries(data)) {
      if (scalar(value)) metrics.push({ label, value: displayCell(value) });
      if (metrics.length >= 12) break;
    }
  }
  const rawRows = findRows(data).slice(0, 200);
  const rows = rawRows.map((row) => (row && typeof row === "object" && !Array.isArray(row) ? row : { value: row }));
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, 30);
  return { metrics, rows, columns };
});
const htmlArtifact = computed(() => {
  const candidate = props.artifact?.data?.artifact || props.artifact?.data?.$artifact;
  return candidate?.type === "html" && typeof candidate.html === "string"
    ? { html: candidate.html.slice(0, 200_000) }
    : null;
});

function displayCell(value) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value).slice(0, 300);
  return String(value);
}
function fileName(path) {
  const parts = String(path || "").split("/");
  return parts[parts.length - 1] || path;
}
function pretty(value) { return JSON.stringify(value, null, 2); }

watch(() => props.projectRootId, (rootId) => {
  filesRequestId += 1;
  fileRequestId += 1;
  selectedRootId.value = rootId || readableRoots.value[0]?.id || "";
  markdownFiles.value = [];
  filesTruncated.value = false;
  activePath.value = "";
  markdownContent.value = "";
  fileQuery.value = "";
  loadingFiles.value = false;
  loadingFile.value = false;
  graphData.value = null;
  graphError.value = "";
  graphPath.value = ".rodya/evidence-graph.json";
  graphRootId.value = rootId;
  if (selectedRootId.value) loadFiles();
}, { immediate: true });
watch(readableRoots, (roots) => {
  if (roots.some((root) => root.id === selectedRootId.value)) return;
  selectedRootId.value = roots.find((root) => root.id === props.projectRootId)?.id || roots[0]?.id || "";
  if (selectedRootId.value) loadFiles();
  if (!roots.some((root) => root.id === graphRootId.value)) graphRootId.value = props.projectRootId || roots[0]?.id || "";
}, { flush: "post" });
watch(() => props.artifact, (artifact) => {
  if (!artifact) return;
  if (artifact.toolName?.startsWith("evidence_graph_") && artifact.data?.graphPath) {
    graphPath.value = artifact.data.graphPath;
    graphRootId.value = props.projectRootId;
    tab.value = "graph";
    loadGraph();
  } else tab.value = "artifact";
}, { immediate: true });
</script>

<style scoped>
.workbench-panel { position: relative; display: flex; min-width: 320px; height: 100vh; flex-direction: column; border-left: 1px solid #ddd; background: #fbfbfa; }
.workbench-resizer { position: absolute; z-index: 3; top: 0; bottom: 0; left: -4px; width: 8px; cursor: col-resize; }
.workbench-header { display: flex; height: 66px; flex: 0 0 auto; align-items: center; justify-content: space-between; padding: 0 16px; border-bottom: 1px solid #e7e7e4; background: #fff; }
.workbench-header strong,.workbench-header small { display: block; }
.workbench-header strong { font-size: 14px; }.workbench-header small { margin-top: 3px; color: #999; font-size: 10px; }
.workbench-header button { border: 0; background: transparent; color: #888; cursor: pointer; font-size: 21px; }
.workbench-tabs { display: flex; flex: 0 0 auto; gap: 4px; padding: 8px 12px; border-bottom: 1px solid #e9e9e6; }
.workbench-tabs button { padding: 6px 10px; border: 0; border-radius: 6px; background: transparent; color: #777; cursor: pointer; font-size: 11px; }
.workbench-tabs button.active { background: #e9ece9; color: #34493c; font-weight: 600; }.workbench-tabs button:disabled { opacity: .4; cursor: default; }
.workbench-tabs span { margin-left: 5px; padding: 1px 5px; border-radius: 8px; background: #dfe8e1; }
.workbench-body { min-height: 0; flex: 1; overflow: auto; }
.workbench-controls { display: flex; gap: 6px; padding: 10px; border-bottom: 1px solid #ececea; }
.workbench-controls select { min-width: 0; flex: 1; padding: 6px; border: 1px solid #ddd; border-radius: 6px; background: #fff; }.workbench-controls button { border: 1px solid #ddd; border-radius: 6px; background: #fff; cursor: pointer; }
.workbench-file-search { width: calc(100% - 20px); margin: 0 10px 8px; padding: 7px 9px; border: 1px solid #ddd; border-radius: 6px; background: #fff; font: inherit; font-size: 10px; outline: none; }.workbench-file-search:focus { border-color: #8ca091; }
.workbench-file-layout { display: grid; min-height: calc(100vh - 128px); grid-template-columns: minmax(125px, 32%) minmax(0, 1fr); }
.workbench-file-list { overflow: auto; padding: 8px; border-right: 1px solid #e8e8e5; }.workbench-file-list button { display: block; width: 100%; padding: 7px 8px; border: 0; border-radius: 6px; background: transparent; cursor: pointer; text-align: left; }.workbench-file-list button.active { background: #e5e9e5; }.workbench-file-list strong,.workbench-file-list small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.workbench-file-list strong { font-size: 11px; }.workbench-file-list small,.workbench-file-list p { margin-top: 2px; color: #999; font-size: 9px; }
.workbench-preview { min-width: 0; overflow: auto; padding: 0 18px 30px; background: #fff; }.workbench-preview-title { position: sticky; z-index: 1; top: 0; margin: 0 -18px 18px; padding: 10px 14px; border-bottom: 1px solid #eee; background: rgba(255,255,255,.96); }.workbench-preview-title strong,.workbench-preview-title small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.workbench-preview-title strong { font-size: 12px; }.workbench-preview-title small { margin-top: 2px; color: #999; font-size: 9px; }
.workbench-placeholder { display: grid; min-height: 240px; place-items: center; padding: 24px; color: #999; font-size: 12px; text-align: center; }
.graph-workbench { overflow: auto; }.graph-load-controls { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px; border-bottom: 1px solid #ececea; }.graph-load-controls select,.graph-load-controls input { min-width: 0; padding: 7px 9px; border: 1px solid #ddd; border-radius: 6px; background: rgba(255,255,255,.78); font: inherit; font-size: 10px; outline: none; }.graph-load-controls select { flex: 0 1 125px; }.graph-load-controls input { flex: 1 1 180px; }.graph-load-controls select:focus,.graph-load-controls input:focus { border-color: #8ca091; }.graph-load-controls button { padding: 0 10px; border: 1px solid #ddd; border-radius: 6px; background: rgba(255,255,255,.78); cursor: pointer; font-size: 10px; }.graph-load-controls button:disabled { cursor: wait; opacity: .55; }
.artifact-workbench { padding: 14px; }.artifact-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }.artifact-header strong,.artifact-header small { display: block; }.artifact-header strong { font-size: 14px; }.artifact-header small { margin-top: 3px; color: #888; font-size: 10px; }.artifact-header > span { padding: 3px 7px; border-radius: 10px; background: #e4eee6; color: #42644c; font-size: 9px; }
.artifact-trust { padding: 8px 10px; border-radius: 6px; background: #f4f0e6; color: #77684b; font-size: 10px; line-height: 1.5; }
.artifact-metrics { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 7px; margin: 12px 0; }.artifact-metrics article { min-width: 0; padding: 10px; border: 1px solid #e5e5e2; border-radius: 7px; background: #fff; }.artifact-metrics small,.artifact-metrics strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.artifact-metrics small { color: #888; font-size: 9px; }.artifact-metrics strong { margin-top: 5px; font-size: 15px; }
.artifact-table-wrap { overflow: auto; max-height: 52vh; border: 1px solid #e1e1df; border-radius: 7px; background: #fff; }.artifact-table-wrap table { border-collapse: collapse; min-width: 100%; font-size: 10px; }.artifact-table-wrap th { position: sticky; top: 0; background: #f1f3f1; }.artifact-table-wrap th,.artifact-table-wrap td { max-width: 260px; padding: 7px 8px; border-bottom: 1px solid #eee; overflow: hidden; text-align: left; text-overflow: ellipsis; white-space: nowrap; }
.artifact-json { margin-top: 12px; color: #666; font-size: 10px; }.artifact-json summary { cursor: pointer; }.artifact-json pre { overflow: auto; max-height: 360px; padding: 10px; border-radius: 6px; background: #202321; color: #d9e0db; font: 10px/1.5 ui-monospace,monospace; white-space: pre-wrap; }
@media (max-width: 1200px) { .workbench-panel { position: fixed; z-index: 20; top: 0; right: 0; width: min(92vw, 520px) !important; box-shadow: -12px 0 30px rgba(0,0,0,.14); } }
</style>
