<template>
  <div class="wallpaper-layer" aria-hidden="true">
    <img
      v-if="config.type === 'image' && assetUrl"
      class="wallpaper-media"
      :src="assetUrl"
      alt=""
      :style="mediaStyle"
      draggable="false"
    />
    <video
      v-else-if="config.type === 'video' && assetUrl"
      ref="video"
      class="wallpaper-media"
      :src="assetUrl"
      :style="mediaStyle"
      muted
      loop
      playsinline
      preload="metadata"
      @canplay="syncPlayback"
    />
    <div class="wallpaper-overlay" :style="overlayStyle" />
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from "vue";

const props = defineProps({
  config: { type: Object, required: true },
  assetUrl: { type: String, default: "" },
});
const video = ref(null);

const mediaStyle = computed(() => {
  const filter = props.config.filter || {};
  return {
    objectFit: props.config.fit || "cover",
    objectPosition: props.config.position || "center",
    filter: `blur(${filter.blur || 0}px) brightness(${filter.brightness ?? 80}%) contrast(${filter.contrast ?? 100}%) saturate(${filter.saturation ?? 100}%)`,
    transform: filter.blur > 0 ? `scale(${1 + Math.min(filter.blur, 40) / 500})` : "scale(1)",
  };
});
const overlayStyle = computed(() => {
  const overlay = props.config.overlay || {};
  const opacity = Math.max(0, Math.min(Number(overlay.opacity || 0), 90)) / 100;
  const vignette = Math.max(0, Math.min(Number(overlay.vignette || 0), 80)) / 100;
  return {
    background: `radial-gradient(circle at center, transparent ${Math.round((1 - vignette) * 70)}%, rgba(0,0,0,${vignette})), linear-gradient(${overlay.color || "#101814"}${Math.round(opacity * 255).toString(16).padStart(2, "0")}, ${overlay.color || "#101814"}${Math.round(opacity * 255).toString(16).padStart(2, "0")})`,
  };
});

function motionReduced() {
  return props.config.performance?.reducedMotion !== false
    && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
function syncPlayback() {
  if (!video.value) return;
  const shouldPause = motionReduced()
    || (props.config.performance?.pauseWhenHidden !== false && document.hidden);
  if (shouldPause) video.value.pause();
  else video.value.play().catch(() => {});
}

watch(() => [props.assetUrl, props.config.type, props.config.performance], () => setTimeout(syncPlayback, 0), { deep: true });
onMounted(() => document.addEventListener("visibilitychange", syncPlayback));
onUnmounted(() => document.removeEventListener("visibilitychange", syncPlayback));
</script>

<style scoped>
.wallpaper-layer { position: fixed; z-index: 0; inset: 0; overflow: hidden; pointer-events: none; background: #f3f3f1; }
.wallpaper-media { width: 100%; height: 100%; transition: filter .18s ease, transform .18s ease; user-select: none; }
.wallpaper-overlay { position: absolute; inset: 0; }
@media (prefers-reduced-motion: reduce) { .wallpaper-media { transition: none; } }
</style>
