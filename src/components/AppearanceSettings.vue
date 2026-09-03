<template>
  <section class="appearance-settings">
    <div class="appearance-heading">
      <div><strong>壁纸与界面材质</strong><small>内置壁纸随罗佳安装，自定义壁纸只保存在本地。</small></div>
      <el-radio-group :model-value="scope" size="small" @change="$emit('update:scope', $event)">
        <el-radio-button value="global">全局</el-radio-button>
        <el-radio-button value="project" :disabled="!projectRootId">当前项目</el-radio-button>
      </el-radio-group>
    </div>

    <el-alert
      v-if="scope === 'project'"
      type="info"
      :closable="false"
      class="appearance-inherit"
    >
      <template #title>
        <el-checkbox :model-value="inheritGlobal" @change="$emit('update:inheritGlobal', $event)">继承全局外观</el-checkbox>
      </template>
    </el-alert>

    <template v-if="!inheritGlobal || scope === 'global'">
      <el-form-item label="壁纸类型" class="wallpaper-type-row">
        <el-radio-group :model-value="config.type" @change="patch('type', $event)">
          <el-radio-button value="image">静态图片</el-radio-button>
          <el-radio-button value="video">动态视频</el-radio-button>
        </el-radio-group>
        <el-button v-if="config.type !== 'default'" text type="danger" @click="clearWallpaper">关闭壁纸</el-button>
      </el-form-item>

      <template v-if="config.type === 'image' || config.type === 'video'">
        <div class="appearance-assets">
          <button
            v-for="asset in matchingAssets"
            :key="asset.id"
            type="button"
            :class="{ active: config.assetId === asset.id }"
            @click="selectAsset(asset)"
          >
            <img v-if="asset.type === 'image'" :src="asset.url" alt="" />
            <video v-else :src="asset.url" muted preload="metadata" />
            <span><strong>{{ asset.name }}</strong><small>{{ sizeLabel(asset.size) }}</small></span>
            <i v-if="!asset.builtIn" title="删除壁纸" @click.stop="$emit('delete', asset)">×</i>
          </button>
          <button class="appearance-upload" type="button" @click="fileInput?.click()">
            <b>＋</b><span>导入{{ config.type === 'video' ? '视频' : '图片' }}</span>
          </button>
        </div>
        <input ref="fileInput" hidden type="file" :accept="config.type === 'video' ? 'video/mp4,video/webm' : 'image/jpeg,image/png,image/webp,image/gif'" @change="chooseFile" />
        <div class="appearance-grid two">
          <el-form-item label="填充方式">
            <el-select :model-value="config.fit" @change="patch('fit', $event)">
              <el-option label="覆盖" value="cover" /><el-option label="完整显示" value="contain" />
              <el-option label="拉伸" value="fill" /><el-option label="原始尺寸" value="none" />
            </el-select>
          </el-form-item>
          <el-form-item label="壁纸位置">
            <el-select :model-value="config.position" @change="patch('position', $event)">
              <el-option label="居中" value="center" /><el-option label="顶部" value="top" />
              <el-option label="底部" value="bottom" /><el-option label="左侧" value="left" /><el-option label="右侧" value="right" />
            </el-select>
          </el-form-item>
        </div>
      </template>

      <el-divider content-position="left">壁纸滤镜</el-divider>
      <div class="appearance-grid two">
        <SliderField label="模糊" :value="config.filter.blur" :min="0" :max="40" suffix="px" @change="patch('filter.blur', $event)" />
        <SliderField label="亮度" :value="config.filter.brightness" :min="20" :max="150" suffix="%" @change="patch('filter.brightness', $event)" />
        <SliderField label="对比度" :value="config.filter.contrast" :min="50" :max="150" suffix="%" @change="patch('filter.contrast', $event)" />
        <SliderField label="饱和度" :value="config.filter.saturation" :min="0" :max="200" suffix="%" @change="patch('filter.saturation', $event)" />
        <SliderField label="深色遮罩" :value="config.overlay.opacity" :min="0" :max="90" suffix="%" @change="patch('overlay.opacity', $event)" />
        <SliderField label="边缘暗角" :value="config.overlay.vignette" :min="0" :max="80" suffix="%" @change="patch('overlay.vignette', $event)" />
      </div>
      <el-form-item label="遮罩颜色"><el-color-picker :model-value="config.overlay.color" @change="patch('overlay.color', $event)" /></el-form-item>

      <el-divider content-position="left">界面材质</el-divider>
      <div class="appearance-grid two">
        <SliderField label="侧栏不透明度" :value="config.surface.sidebarOpacity" :min="35" :max="100" suffix="%" @change="patch('surface.sidebarOpacity', $event)" />
        <SliderField label="对话区不透明度" :value="config.surface.chatOpacity" :min="35" :max="100" suffix="%" @change="patch('surface.chatOpacity', $event)" />
        <SliderField label="工作台不透明度" :value="config.surface.workbenchOpacity" :min="35" :max="100" suffix="%" @change="patch('surface.workbenchOpacity', $event)" />
        <SliderField label="玻璃模糊" :value="config.surface.glassBlur" :min="0" :max="30" suffix="px" @change="patch('surface.glassBlur', $event)" />
      </div>
      <el-divider content-position="left">动态壁纸性能</el-divider>
      <div class="appearance-switches">
        <el-checkbox :model-value="config.performance.pauseWhenHidden" @change="patch('performance.pauseWhenHidden', $event)">窗口不可见时暂停</el-checkbox>
        <el-checkbox :model-value="config.performance.reducedMotion" @change="patch('performance.reducedMotion', $event)">遵循系统“减少动态效果”</el-checkbox>
      </div>
      <el-button plain @click="$emit('reset')">恢复清晰壁纸参数</el-button>
    </template>
  </section>
</template>

<script setup>
import { computed, ref } from "vue";
import SliderField from "./SliderField.vue";

const props = defineProps({
  config: { type: Object, required: true },
  assets: { type: Array, default: () => [] },
  scope: { type: String, default: "global" },
  inheritGlobal: { type: Boolean, default: false },
  projectRootId: { type: String, default: "" },
});
const emit = defineEmits(["update:config", "update:scope", "update:inheritGlobal", "upload", "delete", "reset"]);
const fileInput = ref(null);
const matchingAssets = computed(() => props.assets.filter(asset => asset.type === props.config.type));

function patch(path, value) {
  const copy = JSON.parse(JSON.stringify(props.config));
  const parts = path.split(".");
  let target = copy;
  for (const part of parts.slice(0, -1)) target = target[part];
  target[parts[parts.length - 1]] = value;
  emit("update:config", copy);
}
function selectAsset(asset) {
  const copy = JSON.parse(JSON.stringify(props.config));
  copy.type = asset.type;
  copy.assetId = asset.id;
  emit("update:config", copy);
}
function clearWallpaper() {
  const copy = JSON.parse(JSON.stringify(props.config));
  copy.type = "default";
  copy.assetId = "";
  emit("update:config", copy);
}
function chooseFile(event) {
  const file = event.target.files?.[0];
  if (file) emit("upload", file);
  event.target.value = "";
}
function sizeLabel(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
</script>

<style scoped>
.appearance-settings { margin-top: 18px; }
.appearance-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
.appearance-heading strong,.appearance-heading small { display: block; }.appearance-heading small { margin-top: 3px; color: #8a8a86; font-size: 11px; }
.appearance-inherit { margin-bottom: 14px; }
.wallpaper-type-row :deep(.el-form-item__content) { display: flex; justify-content: space-between; }
.appearance-grid { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 8px 14px; }.appearance-grid.two { grid-template-columns: repeat(2,minmax(0,1fr)); }
.appearance-assets { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 8px; margin-bottom: 14px; }
.appearance-assets button { position: relative; min-width: 0; height: 96px; padding: 0; overflow: hidden; border: 1px solid #ddd; border-radius: 8px; background: #f3f3f1; cursor: pointer; text-align: left; }
.appearance-assets button.active { border: 2px solid #587565; box-shadow: 0 0 0 2px rgba(88,117,101,.14); }
.appearance-assets img,.appearance-assets video { width: 100%; height: 62px; object-fit: cover; background: #222; }
.appearance-assets span { display: block; padding: 4px 7px; }.appearance-assets strong,.appearance-assets small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 9px; }.appearance-assets small { color: #999; }
.appearance-assets i { position: absolute; top: 4px; right: 4px; display: grid; width: 18px; height: 18px; place-items: center; border-radius: 50%; background: rgba(0,0,0,.6); color: #fff; font-style: normal; }
.appearance-assets .appearance-upload { display: grid; place-items: center; align-content: center; color: #65776c; text-align: center; }.appearance-upload b { font-size: 24px; }.appearance-upload span { font-size: 10px; }
.appearance-switches { display: flex; gap: 20px; margin-bottom: 16px; }
@media(max-width:700px){.appearance-grid,.appearance-grid.two,.appearance-assets{grid-template-columns:1fr 1fr}}
</style>
