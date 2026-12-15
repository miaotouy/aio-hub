<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { AgentPreset, ChatAgent } from "@/shared/agents/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  createMacroContext,
  initializeMacroEngine,
  MacroProcessor,
  MacroRegistry,
} from "@/tools/llm-chat/macro-engine";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import { processMessageAssetsSync } from "../../utils/agentAssetUtils";

const props = defineProps<{ preset: AgentPreset }>();
const errorHandler = createModuleErrorHandler(
  "agent-manager/template-greetings"
);
const previews = ref<string[]>([]);

// The library remounts this preview on selection. Keep it separate from the active chat and its profile.
onMounted(async () => {
  if (!MacroRegistry.getInstance().getAllMacros().length)
    initializeMacroEngine();
  const agent: ChatAgent = {
    ...props.preset,
    profileId: "",
    modelId: "",
    createdAt: "",
  };
  const processor = new MacroProcessor();
  previews.value = await Promise.all(
    (agent.greetings ?? []).map(async (greeting) => {
      try {
        const context = createMacroContext({ agent, charName: agent.name });
        const { output } = await processor.process(greeting.content, context, {
          silent: true,
        });
        return processMessageAssetsSync(output, agent);
      } catch (error) {
        errorHandler.handle(error, {
          showToUser: false,
          userMessage: "开局预览失败",
        });
        return greeting.content;
      }
    })
  );
});
</script>

<template>
  <article v-for="(greeting, i) in preset.greetings" :key="greeting.id">
    <h4>
      {{ greeting.name || `开局 ${i + 1}`
      }}<small v-if="greeting.id === preset.defaultGreetingId">默认开局</small>
    </h4>
    <div v-if="previews[i]" inert>
      <RichTextRenderer
        :content="previews[i]"
        :enable-enter-animation="false"
        :default-code-block-expanded="true"
      />
    </div>
    <el-skeleton v-else :rows="2" />
  </article>
</template>

<style scoped>
article + article {
  margin-top: 20px;
  border-top: 1px solid var(--border-color);
  padding-top: 18px;
}
h4 {
  margin: 0 0 12px;
}
small {
  margin-left: 10px;
  color: var(--text-color-secondary);
  font-weight: normal;
}
</style>
