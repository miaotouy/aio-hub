// Copyright 2025-2026 miaotouy(Github@miaotouy)
import { effectScope, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSessionDetail } from "../../../../../../shared/chat/session";
import { useGraphD3Simulation } from "./useGraphD3Simulation";

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn() }),
}));

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function createGraph(active = ref(true)) {
  const session = {
    id: "session",
    rootNodeId: "root",
    activeLeafId: "reply",
    nodes: {
      root: { id: "root", parentId: null },
      reply: { id: "reply", parentId: "root" },
    },
  } as unknown as ChatSessionDetail;
  const nodes = ref(
    ["root", "reply"].map((id, depth) => ({
      id,
      position: { x: 100, y: depth * 300 },
      data: { _nodeDepth: depth, isEnabled: true, isActiveLeaf: depth === 1 },
    }))
  );
  const graph = useGraphD3Simulation(
    () => session,
    ref("physics"),
    ref(false),
    nodes,
    ref([{ source: "root", target: "reply" }]),
    active
  );
  graph.updateNodeDimensions(
    new Map([
      ["root", { width: 220, height: 140 }],
      ["reply", { width: 220, height: 140 }],
    ])
  );
  graph.initD3Simulation();
  const sim = graph.simulation.value!;
  sim.stop();
  cleanups.push(() => sim.stop());
  return { graph, sim, nodes };
}

// 防护流式内容增高时布局反复升温与节点跳位，结构变化仍可启动布局。
describe("physics layout content updates", () => {
  it.each([0, 0.08])(
    "keeps layout temperature and positions when content resizes at alpha %s",
    (alpha) => {
      const { graph, sim, nodes } = createGraph();
      sim.alpha(alpha);
      const before = sim.nodes().map((node) => ({
        id: node.id,
        x: node.x! - node.width / 2,
        y: node.y! - node.height / 2,
        vx: node.vx,
        vy: node.vy,
      }));
      const rootBefore = sim.nodes().find((node) => node.id === "root")!;
      const fixedPosition = {
        x: rootBefore.fx! - rootBefore.width / 2,
        y: rootBefore.fy! - rootBefore.height / 2,
      };
      graph.updateNodeDimensions(
        new Map([
          ["root", { width: 260, height: 180 }],
          ["reply", { width: 220, height: 360 }],
        ])
      );
      expect(sim.alpha()).toBe(alpha);
      for (const expected of before) {
        const node = sim.nodes().find((node) => node.id === expected.id)!;
        expect({
          id: node.id,
          x: node.x! - node.width / 2,
          y: node.y! - node.height / 2,
          vx: node.vx,
          vy: node.vy,
        }).toEqual(expected);
        expect(
          nodes.value.find((item) => item.id === node.id)!.position
        ).toEqual({ x: expected.x, y: expected.y });
      }
      const root = sim.nodes().find((node) => node.id === "root")!;
      expect(root.fx! - root.width / 2).toBe(fixedPosition.x);
      expect(root.fy! - root.height / 2).toBe(fixedPosition.y);
      expect(sim.nodes().find((node) => node.id === "reply")!.height).toBe(360);
    }
  );

  it("continues from current simulation state when topology changes and honors an explicit reset", () => {
    const { graph, sim, nodes } = createGraph();
    const current = sim.nodes().find((node) => node.id === "reply")!;
    Object.assign(current, { x: 720, y: 840, vx: 2, vy: -3 });
    const rootNode = sim.nodes().find((node) => node.id === "root")!;
    Object.assign(rootNode, { x: 350, y: 400, fx: 350, fy: 400 });
    graph.startWaitingForDimensions(nodes.value);
    sim.stop();
    expect(sim.nodes().find((node) => node.id === "reply")).toMatchObject({
      x: 720,
      y: 840,
      vx: 2,
      vy: -3,
    });
    expect(sim.nodes().find((node) => node.id === "root")).toMatchObject({
      x: 350,
      y: 400,
      fx: 350,
      fy: 400,
    });
    graph.startWaitingForDimensions(nodes.value, true);
    sim.stop();
    expect(sim.nodes().find((node) => node.id === "reply")).toMatchObject({
      x: 210,
      y: 370,
      vx: 0,
      vy: 0,
    });
  });

  it("can start a new layout after the settled graph is explicitly rebuilt", () => {
    const { graph, sim, nodes } = createGraph();
    sim.alpha(0);
    graph.startWaitingForDimensions(nodes.value);
    sim.stop();
    expect(sim.alpha()).toBe(1);
  });
});

// 防护隐藏页面反复启动布局，恢复时继续原来的位置与温度。
it("pauses D3 while hidden, defers rebuilds and preserves settled layouts on return", () => {
  const active = ref(true);
  const { graph, sim, nodes } = createGraph(active);
  sim.alpha(0);
  const restart = vi.spyOn(sim, "restart");
  active.value = false;
  graph.updateNodeDimensions(new Map([["root", { width: 0, height: 0 }]]));
  expect(sim.nodes()[0].width).toBe(220);
  active.value = true;
  expect(restart).not.toHaveBeenCalled();
  active.value = false;
  graph.startWaitingForDimensions(nodes.value, true);
  expect(graph.simulation.value).toBe(sim);
  expect(sim.alpha()).toBe(0);
  active.value = true;
  graph.simulation.value?.stop();
  expect(graph.simulation.value?.alpha()).toBe(1);
});

// Visible topology controls spacing even when source messages span many hidden levels.
it("lays out grouped cards at visible depths and reapplies density with unchanged measured sizes", async () => {
  const scope = effectScope();
  const density = ref<"comfortable" | "compact">("comfortable");
  const nodes = ref(
    ["root", "group", "after"].map((id, i) => ({
      id,
      data: { _nodeDepth: i * 8 },
      position: { x: 0, y: 0 },
    }))
  );
  const session = {
    rootNodeId: "root",
    nodes: { root: { id: "root", parentId: null } },
  } as unknown as ChatSessionDetail;
  const graph = scope.run(() =>
    useGraphD3Simulation(
      () => session,
      ref("static"),
      ref(false),
      nodes,
      ref([
        { source: "root", target: "group" },
        { source: "group", target: "after" },
      ]),
      ref(true),
      () => density.value
    )
  )!;
  cleanups.push(() => {
    graph.simulation.value?.stop();
    scope.stop();
  });
  graph.updateNodeDimensions(
    new Map(nodes.value.map((n) => [n.id, { width: 220, height: 90 }]))
  );
  graph.initD3Simulation();
  expect(graph.d3Nodes.value.map((n) => n.depth)).toEqual([0, 1, 2]);
  const before = nodes.value[2].position.y - nodes.value[0].position.y;
  density.value = "compact";
  await nextTick();
  const after = nodes.value[2].position.y - nodes.value[0].position.y;
  expect(after).toBeLessThan(before);
  expect(
    nodes.value[1].position.y - nodes.value[0].position.y
  ).toBeGreaterThanOrEqual(90);
});

it("places independent visible roots at depth zero without exposing a virtual card", () => {
  const nodes = ref(
    ["one", "two"].map((id) => ({ id, data: {}, position: { x: 0, y: 0 } }))
  );
  const graph = useGraphD3Simulation(
    () => ({ rootNodeId: "one" }) as ChatSessionDetail,
    ref("static"),
    ref(false),
    nodes,
    ref([])
  );
  graph.initD3Simulation();
  cleanups.push(() => graph.simulation.value?.stop());
  expect(graph.d3Nodes.value.map((n) => [n.id, n.depth])).toEqual([
    ["one", 0],
    ["two", 0],
  ]);
  expect(nodes.value[0].position.y).toBe(nodes.value[1].position.y);
});
