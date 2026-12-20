<script setup lang="ts">
const props = defineProps<{
  calls: { id: string; name: string; arguments: string }[];
}>();
const selected = defineModel<string[]>({ required: true });
</script>

<template>
  <div class="native-reparse">
    <p>勾选要重新执行的调用。执行时使用当前工具权限，结果保存到新分支。</p>
    <el-checkbox
      v-if="props.calls.length > 1"
      :model-value="selected.length === props.calls.length"
      :indeterminate="
        selected.length > 0 && selected.length < props.calls.length
      "
      @change="selected = $event ? props.calls.map((call) => call.id) : []"
      >选择整批</el-checkbox
    >
    <el-checkbox-group v-model="selected" aria-label="选择要重新执行的工具">
      <div v-for="(call, index) in props.calls" :key="call.id">
        <el-checkbox :value="call.id"
          >{{ index + 1 }} · {{ call.name }}</el-checkbox
        >
        <pre>{{ call.arguments }}</pre>
      </div>
    </el-checkbox-group>
  </div>
</template>

<style scoped>
.native-reparse {
  max-height: 55vh;
  overflow: auto;
  overflow-wrap: anywhere;
}
p {
  margin: 0 0 6px;
}
pre {
  margin: 0 0 6px;
  padding: 6px 8px;
  border-radius: var(--el-border-radius-base);
  background: var(--input-bg);
  white-space: pre-wrap;
  font-size: 12px;
}
.el-checkbox {
  margin-right: 0;
  max-width: 100%;
  height: auto;
}
.el-checkbox :deep(.el-checkbox__label) {
  white-space: normal;
}
</style>
