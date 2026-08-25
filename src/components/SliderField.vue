<template>
  <div class="slider-field">
    <label><span>{{ label }}</span><b>{{ value }}{{ suffix }}</b></label>
    <el-slider :model-value="value" :min="min" :max="max" :step="step" @input="$emit('change', $event)" />
  </div>
</template>
<script setup>
defineProps({ label: { type: String, required: true }, value: { type: Number, required: true }, min: { type: Number, default: 0 }, max: { type: Number, default: 100 }, step: { type: Number, default: 1 }, suffix: { type: String, default: '' } });
defineEmits(['change']);
</script>
<style scoped>
.slider-field { min-width: 0; margin-bottom: 8px; }.slider-field label { display: flex; justify-content: space-between; color: #666; font-size: 11px; }.slider-field b { color: #475a4f; font-weight: 500; }
</style>
