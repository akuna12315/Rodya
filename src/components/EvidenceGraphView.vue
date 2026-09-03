<template>
  <div class="evidence-graph-view">
    <div class="graph-toolbar">
      <label>
        <span>节点类型</span>
        <select v-model="activeType">
          <option value="">全部（{{ normalized.nodes.length }}）</option>
          <option v-for="item in typeCounts" :key="item.type" :value="item.type">
            {{ typeLabel(item.type) }}（{{ item.count }}）
          </option>
        </select>
      </label>
      <button type="button" @click="restartLayout">重新布局</button>
      <button type="button" @click="resetViewport">居中</button>
    </div>

    <div class="graph-summary">
      <span>{{ visibleNodes.length }} 个节点</span>
      <span>{{ visibleEdges.length }} 条关系</span>
      <span v-if="normalized.conflicts.length" class="has-conflict">{{ normalized.conflicts.length }} 个待处理冲突</span>
    </div>

    <div ref="stage" class="graph-stage">
      <svg
        viewBox="0 0 800 560"
        role="img"
        :aria-label="`证据图：${visibleNodes.length} 个节点，${visibleEdges.length} 条关系`"
        @wheel.prevent="zoomGraph"
        @pointerdown="beginPan"
      >
        <g :transform="`translate(${viewport.x} ${viewport.y}) scale(${viewport.scale})`">
          <line
            v-for="item in drawableEdges"
            :key="item.id"
            class="graph-edge"
            :class="{ highlighted: selectedEdgeIds.has(item.id) }"
            :x1="item.source.x"
            :y1="item.source.y"
            :x2="item.target.x"
            :y2="item.target.y"
          />
          <g
            v-for="item in drawableNodes"
            :key="item.node.id"
            class="graph-node"
            :class="[`type-${typeIndex(item.node.type)}`, { selected: selectedId === item.node.id, dimmed: selectedId && !relatedIds.has(item.node.id) }]"
            :transform="`translate(${item.x} ${item.y})`"
            @pointerdown.stop="beginNodeDrag($event, item)"
            @click.stop="selectedId = item.node.id"
          >
            <circle :r="item.radius" />
            <text v-if="showLabel(item)" :y="item.radius + 13" text-anchor="middle">{{ shortLabel(item.node) }}</text>
            <title>{{ item.node.name || item.node.id }} · {{ typeLabel(item.node.type) }}</title>
          </g>
        </g>
      </svg>
      <div class="graph-zoom">{{ Math.round(viewport.scale * 100) }}%</div>
    </div>

    <div v-if="selectedNode" class="graph-detail" aria-live="polite">
      <header>
        <div><strong>{{ selectedNode.name || selectedNode.id }}</strong><small>{{ selectedNode.id }} · {{ typeLabel(selectedNode.type) }}</small></div>
        <button type="button" aria-label="取消选择" @click="selectedId = ''">×</button>
      </header>
      <dl v-if="propertyEntries.length">
        <template v-for="entry in propertyEntries" :key="entry[0]"><dt>{{ entry[0] }}</dt><dd>{{ display(entry[1]) }}</dd></template>
      </dl>
      <div v-if="selectedRelations.length" class="graph-relations">
        <strong>关联关系</strong>
        <button v-for="relation in selectedRelations" :key="relation.id" type="button" @click="selectedId = relation.other.id">
          <span>{{ relation.direction }} {{ relation.relation }}</span><b>{{ relation.other.name || relation.other.id }}</b>
        </button>
      </div>
      <div v-if="selectedNode.evidence?.length" class="graph-evidence">
        <strong>证据来源</strong>
        <p v-for="(item, index) in selectedNode.evidence.slice(0, 8)" :key="`${item.file}-${item.locator}-${index}`">
          {{ item.file }} · {{ item.locator }}
        </p>
      </div>
    </div>
    <p v-if="truncated" class="graph-limit">为保证流畅度，当前仅展示前 180 个节点和 500 条关系；原始图谱未被修改。</p>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

const props = defineProps({ graph: { type: Object, default: null } });
const activeType = ref("");
const selectedId = ref("");
const positions = ref([]);
const viewport = ref({ x: 0, y: 0, scale: 1 });
const stage = ref(null);
let frame = 0;
let gesture = null;

const normalized = computed(() => ({
  nodes: Array.isArray(props.graph?.nodes) ? props.graph.nodes : [],
  edges: Array.isArray(props.graph?.edges) ? props.graph.edges : [],
  conflicts: Array.isArray(props.graph?.conflicts) ? props.graph.conflicts : [],
}));
const typeCounts = computed(() => {
  const counts = new Map();
  normalized.value.nodes.forEach((item) => counts.set(item.type || "unknown", (counts.get(item.type || "unknown") || 0) + 1));
  return [...counts].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
});
const filteredNodeIds = computed(() => {
  if (!activeType.value) return null;
  const seeds = new Set(normalized.value.nodes.filter((item) => item.type === activeType.value).map((item) => item.id));
  const ids = new Set(seeds);
  normalized.value.edges.forEach((item) => { if (seeds.has(item.subject) || seeds.has(item.object)) { ids.add(item.subject); ids.add(item.object); } });
  return ids;
});
const visibleNodes = computed(() => normalized.value.nodes.filter((item) => !filteredNodeIds.value || filteredNodeIds.value.has(item.id)).slice(0, 180));
const visibleNodeIds = computed(() => new Set(visibleNodes.value.map((item) => item.id)));
const visibleEdges = computed(() => normalized.value.edges.filter((item) => visibleNodeIds.value.has(item.subject) && visibleNodeIds.value.has(item.object)).slice(0, 500));
const truncated = computed(() => visibleNodes.value.length < normalized.value.nodes.filter((item) => !filteredNodeIds.value || filteredNodeIds.value.has(item.id)).length || visibleEdges.value.length < normalized.value.edges.filter((item) => visibleNodeIds.value.has(item.subject) && visibleNodeIds.value.has(item.object)).length);
const positionMap = computed(() => new Map(positions.value.map((item) => [item.node.id, item])));
const drawableNodes = computed(() => visibleNodes.value.map((node) => positionMap.value.get(node.id)).filter(Boolean));
const drawableEdges = computed(() => visibleEdges.value.map((item) => ({ ...item, source: positionMap.value.get(item.subject), target: positionMap.value.get(item.object) })).filter((item) => item.source && item.target));
const selectedNode = computed(() => normalized.value.nodes.find((item) => item.id === selectedId.value) || null);
const selectedRelations = computed(() => {
  if (!selectedNode.value) return [];
  const nodes = new Map(normalized.value.nodes.map((item) => [item.id, item]));
  return normalized.value.edges.filter((item) => item.subject === selectedId.value || item.object === selectedId.value).slice(0, 24).map((item) => ({ id: item.id, relation: item.relation, direction: item.subject === selectedId.value ? "→" : "←", other: nodes.get(item.subject === selectedId.value ? item.object : item.subject) || { id: item.subject === selectedId.value ? item.object : item.subject } }));
});
const relatedIds = computed(() => new Set([selectedId.value, ...selectedRelations.value.map((item) => item.other.id)]));
const selectedEdgeIds = computed(() => new Set(selectedRelations.value.map((item) => item.id)));
const propertyEntries = computed(() => Object.entries(selectedNode.value?.properties || {}).filter(([, value]) => value !== null && value !== "").slice(0, 16));

function hash(value) { let result = 2166136261; for (const char of String(value)) result = Math.imul(result ^ char.charCodeAt(0), 16777619); return result >>> 0; }
function typeIndex(type) { return hash(type) % 6; }
function typeLabel(type) { return ({ client: "客户", department: "部门", project: "项目", billing_account: "计费账户", product: "产品", product_name: "产品名称", policy: "政策", price_rule: "价格规则", contract: "合同", usage: "用量", notice: "通知", ticket: "工单", alias: "别名" })[type] || type || "未知"; }
function shortLabel(node) { const value = String(node.name || node.id); return value.length > 13 ? `${value.slice(0, 12)}…` : value; }
function display(value) { if (typeof value === "object") return JSON.stringify(value); return String(value); }
function degree(nodeId) { return visibleEdges.value.filter((item) => item.subject === nodeId || item.object === nodeId).length; }
function showLabel(item) { return selectedId.value === item.node.id || item.radius >= 7 || viewport.value.scale >= 1.35; }

function restartLayout() {
  cancelAnimationFrame(frame);
  const nodes = visibleNodes.value.map((node, index) => {
    const angle = (hash(node.id) % 6283) / 1000;
    const distance = 90 + (hash(`${node.id}-r`) % 160);
    return { node, x: 400 + Math.cos(angle) * distance, y: 280 + Math.sin(angle) * distance, vx: 0, vy: 0, radius: Math.min(15, 6.5 + Math.sqrt(degree(node.id)) * 1.45), pinned: false, index };
  });
  positions.value = nodes;
  const byId = new Map(nodes.map((item) => [item.node.id, item]));
  let iteration = 0;
  const tick = () => {
    const alpha = 1 - iteration / 180;
    for (let left = 0; left < nodes.length; left += 1) for (let right = left + 1; right < nodes.length; right += 1) {
      const a = nodes[left], b = nodes[right]; let dx = b.x - a.x, dy = b.y - a.y; const distance2 = Math.max(64, dx * dx + dy * dy); const force = 950 * alpha / distance2; const distance = Math.sqrt(distance2); dx /= distance; dy /= distance;
      a.vx -= dx * force; a.vy -= dy * force; b.vx += dx * force; b.vy += dy * force;
    }
    for (const edge of visibleEdges.value) {
      const a = byId.get(edge.subject), b = byId.get(edge.object); if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y, distance = Math.max(1, Math.sqrt(dx * dx + dy * dy)); const force = (distance - 88) * .012 * alpha; a.vx += dx / distance * force; a.vy += dy / distance * force; b.vx -= dx / distance * force; b.vy -= dy / distance * force;
    }
    for (const item of nodes) {
      if (item.pinned) continue;
      item.vx += (400 - item.x) * .0009; item.vy += (280 - item.y) * .0009; item.vx *= .84; item.vy *= .84;
      item.x = Math.max(24, Math.min(776, item.x + item.vx)); item.y = Math.max(24, Math.min(536, item.y + item.vy));
    }
    positions.value = [...nodes]; iteration += 1;
    if (iteration < 180) frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}
function resetViewport() { viewport.value = { x: 0, y: 0, scale: 1 }; }
function zoomGraph(event) {
  const next = Math.max(.45, Math.min(3, viewport.value.scale * (event.deltaY > 0 ? .88 : 1.12)));
  viewport.value = { ...viewport.value, scale: next };
}
function beginPan(event) { if (event.button !== 0) return; gesture = { kind: "pan", x: event.clientX, y: event.clientY, originX: viewport.value.x, originY: viewport.value.y }; window.addEventListener("pointermove", movePointer); window.addEventListener("pointerup", endPointer); }
function beginNodeDrag(event, item) { if (event.button !== 0) return; item.pinned = true; gesture = { kind: "node", item, x: event.clientX, y: event.clientY, originX: item.x, originY: item.y }; window.addEventListener("pointermove", movePointer); window.addEventListener("pointerup", endPointer); }
function movePointer(event) {
  if (!gesture) return;
  if (gesture.kind === "pan") viewport.value = { ...viewport.value, x: gesture.originX + event.clientX - gesture.x, y: gesture.originY + event.clientY - gesture.y };
  else { gesture.item.x = gesture.originX + (event.clientX - gesture.x) / viewport.value.scale; gesture.item.y = gesture.originY + (event.clientY - gesture.y) / viewport.value.scale; positions.value = [...positions.value]; }
}
function endPointer() { gesture = null; window.removeEventListener("pointermove", movePointer); window.removeEventListener("pointerup", endPointer); }

watch([() => props.graph, activeType], async () => { selectedId.value = ""; await nextTick(); restartLayout(); }, { immediate: true });
onBeforeUnmount(() => { cancelAnimationFrame(frame); endPointer(); });
</script>

<style scoped>
.evidence-graph-view { min-height: 0; }
.graph-toolbar { display: flex; gap: 6px; align-items: end; padding: 10px; border-bottom: 1px solid rgba(90,100,94,.16); }
.graph-toolbar label { min-width: 0; flex: 1; }.graph-toolbar label span { display: block; margin-bottom: 3px; color: #6f7771; font-size: 9px; }
.graph-toolbar select,.graph-toolbar button { min-height: 30px; border: 1px solid rgba(90,100,94,.22); border-radius: 7px; background: rgba(255,255,255,.7); color: #313734; font: inherit; font-size: 10px; }.graph-toolbar select { width: 100%; padding: 0 7px; }.graph-toolbar button { padding: 0 9px; cursor: pointer; white-space: nowrap; }
.graph-summary { display: flex; flex-wrap: wrap; gap: 10px; padding: 7px 11px; color: #707871; font-size: 9px; }.graph-summary .has-conflict { color: #a25347; }
.graph-stage { position: relative; height: min(52vh, 560px); min-height: 310px; overflow: hidden; border-block: 1px solid rgba(90,100,94,.14); background: rgba(249,250,248,.62); touch-action: none; }
.graph-stage svg { display: block; width: 100%; height: 100%; cursor: grab; }.graph-stage svg:active { cursor: grabbing; }
.graph-edge { stroke: rgba(77,88,81,.34); stroke-width: 1.1; vector-effect: non-scaling-stroke; }.graph-edge.highlighted { stroke: #557d65; stroke-width: 2; }
.graph-node { cursor: pointer; transition: opacity .15s; }.graph-node circle { fill: #748a7b; stroke: rgba(255,255,255,.9); stroke-width: 1.5; vector-effect: non-scaling-stroke; }.graph-node text { fill: #343a36; font-size: 10px; paint-order: stroke; stroke: rgba(255,255,255,.9); stroke-width: 3px; stroke-linejoin: round; }
.graph-node.type-1 circle { fill: #6f83a2; }.graph-node.type-2 circle { fill: #a07d66; }.graph-node.type-3 circle { fill: #81739b; }.graph-node.type-4 circle { fill: #ac8e53; }.graph-node.type-5 circle { fill: #5f9090; }
.graph-node.selected circle { stroke: #283f32; stroke-width: 3; }.graph-node.dimmed { opacity: .2; }
.graph-zoom { position: absolute; right: 8px; bottom: 7px; padding: 2px 5px; border-radius: 5px; background: rgba(255,255,255,.72); color: #6d746f; font-size: 9px; pointer-events: none; }
.graph-detail { padding: 12px; }.graph-detail header { display: flex; align-items: start; justify-content: space-between; gap: 8px; }.graph-detail header strong,.graph-detail header small { display: block; }.graph-detail header strong { font-size: 13px; }.graph-detail header small { margin-top: 3px; color: #7c837e; font-size: 9px; }.graph-detail header button { border: 0; background: transparent; color: #777; cursor: pointer; font-size: 18px; }
.graph-detail dl { display: grid; grid-template-columns: minmax(90px,35%) 1fr; margin: 10px 0; font-size: 9px; }.graph-detail dt,.graph-detail dd { min-width: 0; margin: 0; padding: 5px 4px; border-bottom: 1px solid rgba(90,100,94,.1); overflow-wrap: anywhere; }.graph-detail dt { color: #747c76; }
.graph-relations > strong,.graph-evidence > strong { display: block; margin: 10px 0 5px; font-size: 10px; }.graph-relations button { display: flex; width: 100%; justify-content: space-between; gap: 8px; padding: 6px 4px; border: 0; border-bottom: 1px solid rgba(90,100,94,.1); background: transparent; color: #535b55; cursor: pointer; text-align: left; font-size: 9px; }.graph-relations b { overflow: hidden; color: #2f3732; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.graph-evidence p { margin: 3px 0; color: #747c76; font-size: 9px; overflow-wrap: anywhere; }.graph-limit { margin: 10px; color: #8a7051; font-size: 9px; line-height: 1.5; }
</style>
