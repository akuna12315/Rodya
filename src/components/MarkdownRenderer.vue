<template><div class="markdown-body" v-html="rendered" /></template>

<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

const props = defineProps({ content: { type: String, default: '' } })
const rendered = ref('')
let frame = 0

function render() {
  frame = 0
  rendered.value = DOMPurify.sanitize(marked.parse(props.content || '', { breaks: true, gfm: true }))
}

watch(() => props.content, () => {
  if (frame) return
  frame = requestAnimationFrame(render)
}, { immediate: true })

onBeforeUnmount(() => { if (frame) cancelAnimationFrame(frame) })
</script>
