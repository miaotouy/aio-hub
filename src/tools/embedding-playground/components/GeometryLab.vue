<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import EmbeddingModelPicker from "./EmbeddingModelPicker.vue";
import { useEmbeddingCache } from "../composables/useEmbeddingCache";
import { useEmbeddingModelOptions } from "../composables/useEmbeddingModelOptions";
import {
  fitGeometry,
  metric,
  prepareGeometry,
  removeDirection,
  travel,
  type Space,
} from "../composables/geometryLab";

const demo = {
  source: "离线示例 · 手工构造的三维坐标",
  labels: [
    "哈基米",
    "赛马娘",
    "Gemini",
    "蜂蜜饮料",
    "音 MAD",
    "语言模型",
    "多模态",
  ],
  rows: [
    [1, 0.8, 0.3],
    [1, 0, 0],
    [0, 1, 0.25],
    [0.85, 0.03, 0],
    [0.75, 0.1, 0.65],
    [0.02, 0.85, 0.15],
    [0.1, 0.95, 0.65],
  ],
};
const batch = shallowRef(demo);
const text = ref(demo.labels.join("\n"));
const combo = ref<string | string[]>("");
const busy = ref(false),
  message = ref("");
const { resolveModelCombo } = useEmbeddingModelOptions();
const { embedTexts } = useEmbeddingCache();
const mode = ref<"subtract" | "travel">("subtract"),
  space = ref<Space>("flat");
const a = ref(0),
  b = ref(1),
  percent = ref(0),
  centered = ref(false);
async function generate() {
  const target = resolveModelCombo(
    typeof combo.value === "string" ? combo.value : ""
  );
  const labels = [
    ...new Set(
      text.value
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
  if (!target || labels.length < 3) {
    message.value = "请选择模型，并填入至少三个不同样本。";
    return;
  }
  busy.value = true;
  message.value = "";
  try {
    const result = await embedTexts(target, labels);
    if (!result) throw new Error("生成失败，已保留当前实验。");
    prepareGeometry(result.embeddings, false);
    batch.value = {
      labels,
      rows: result.embeddings.map((v) => [...v]),
      source: `${target.label} · ${result.embeddings[0].length} 维 · 缓存命中 ${result.cacheHits}`,
    };
    a.value = 0;
    b.value = 1;
    percent.value = 0;
  } catch (e) {
    message.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
const prepared = computed(() =>
  prepareGeometry(batch.value.rows, centered.value)
);
const project = computed(() => fitGeometry(prepared.value, space.value));
const mapped = computed(() => prepared.value.map(project.value));
const result = computed(() => {
  try {
    const points = mapped.value,
      t = percent.value / 100;
    if (a.value === b.value) throw new Error("请选两个不同样本。");
    const start = points[a.value],
      end = points[b.value];
    let probe: number[];
    if (mode.value === "travel") probe = travel(start, end, t, space.value);
    else {
      const raw = prepared.value;
      const q = removeDirection(raw[a.value], raw[b.value], t);
      probe = project.value(q);
    }
    const rank = (q: number[]) =>
      points
        .map((p, i) => ({ i, d: metric(q, p, space.value) }))
        .filter(
          (x) => x.i !== a.value && (mode.value !== "travel" || x.i !== b.value)
        )
        .sort((x, y) => x.d - y.d || x.i - y.i);
    const baseline = new Map(rank(start).map((x, i) => [x.i, i]));
    return {
      rows: rank(probe).map((x, i) => ({
        ...x,
        delta: baseline.get(x.i)! - i,
      })),
      error: "",
    };
  } catch (e) {
    return { rows: [], error: e instanceof Error ? e.message : String(e) };
  }
});
</script>

<template>
  <section class="lab">
    <details>
      <summary>更换实验语料与模型</summary>
      <p>每行一个词或句子。仅点击生成时请求模型，成功后替换当前样本。</p>
      <EmbeddingModelPicker v-model="combo" :disabled="busy" />
      <textarea
        v-model="text"
        :disabled="busy"
        rows="6"
        aria-label="实验语料，每行一个样本"
      />
      <el-button :loading="busy" @click="generate">生成样本向量</el-button>
      <span role="status">{{ message }}</span>
    </details>
    <header>
      <strong>几何实验室</strong><small>{{ batch.source }}</small>
    </header>
    <div class="controls">
      <label
        >玩法<select v-model="mode">
          <option value="subtract">扣除语义方向</option>
          <option value="travel">测地线漫游</option>
        </select></label
      >
      <label
        >空间<select v-model="space">
          <option value="flat">欧氏</option>
          <option value="sphere">单位球面</option>
          <option value="hyperbolic">双曲面（曲率 −1）</option>
        </select></label
      >
      <label
        >起点<select v-model="a">
          <option v-for="(s, i) in batch.labels" :key="i" :value="i">
            {{ s }}
          </option>
        </select></label
      >
      <label
        >{{ mode === "travel" ? "终点" : "扣除方向"
        }}<select v-model="b">
          <option v-for="(s, i) in batch.labels" :key="i" :value="i">
            {{ s }}
          </option>
        </select></label
      >
      <label><input v-model="centered" type="checkbox" />减去语料均值</label>
    </div>
    <p>
      {{
        mode === "travel"
          ? "沿所选空间的最短路径移动，两端点从候选榜隐藏。"
          : "从起点向量中减去它在指定方向上的投影，再进入所选空间。"
      }}
    </p>
    <p v-if="space === 'hyperbolic'">
      沿原点切空间径向映射，以本批最长向量对应半径
      2。此处使用双曲面模型，距离单位为双曲弧长。
    </p>
    <label class="slider"
      >{{ mode === "travel" ? "旅程进度" : "扣除强度" }}
      <input v-model.number="percent" type="range" min="0" max="100" />
      {{ percent }}%</label
    >
    <p v-if="result.error" role="status">{{ result.error }}</p>
    <table v-else>
      <caption>
        近邻排行 · 名次变化相对当前空间的 0% 位置
      </caption>
      <thead>
        <tr>
          <th>名次</th>
          <th>样本</th>
          <th>距离 ↓</th>
          <th>变化</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(r, i) in result.rows" :key="r.i">
          <td>{{ i + 1 }}</td>
          <td>{{ batch.labels[r.i] }}</td>
          <td>{{ r.d.toFixed(4) }}</td>
          <td>
            {{
              r.delta > 0 ? `↑${r.delta}` : r.delta < 0 ? `↓${-r.delta}` : "—"
            }}
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
<style scoped>
.lab {
  overflow: auto;
  padding: clamp(12px, 3vw, 32px);
  color: var(--text-color);
  font-size: 14px;
}
header,
.controls,
.slider {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
header {
  margin: 20px 0;
  font-size: 20px;
}
small,
p,
caption {
  color: var(--text-color-secondary);
  font-size: 13px;
}
details,
.controls,
table {
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 12px;
}
summary {
  cursor: pointer;
}
.controls label {
  display: flex;
  align-items: center;
  gap: 6px;
}
select,
textarea {
  background: var(--bg-color);
  color: inherit;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  padding: 5px;
}
textarea {
  box-sizing: border-box;
  width: 100%;
  margin: 8px 0;
}
.slider input {
  flex: 1;
  accent-color: var(--primary-color);
}
table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
caption {
  text-align: left;
  padding: 16px 0 8px;
}
td,
th {
  text-align: left;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-color);
  overflow-wrap: anywhere;
}
.lab > header,
.lab > p,
.lab > details,
.lab > .controls,
.lab > table {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
</style>
