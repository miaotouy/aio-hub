// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { ref, reactive, shallowRef, watch, type Ref } from "vue";
import * as d3Force from "d3-force";
import { stratify, tree, type HierarchyNode } from "d3-hierarchy";
import type { ChatSessionDetail } from "../../../../../../shared/chat/session";
import {
  graphTopology,
  buildGraphNodeDepthMap,
  type GraphTopologyNode,
} from "./graphPresentation";
import { resolveGraphNodeWidth } from "./graphNodeMetrics";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("llm-chat/composables/useGraphD3Simulation");

/**
 * D3 力导向节点类型
 */
export interface D3Node extends d3Force.SimulationNodeDatum {
  id: string;
  depth: number;
  width: number;
  height: number;
  isActiveLeaf: boolean;
  isEnabled: boolean;
}

/**
 * D3 力导向边类型
 */
export interface D3Link extends d3Force.SimulationLinkDatum<D3Node> {
  source: string | D3Node;
  target: string | D3Node;
  _debug?: {
    strength: number;
    distance: number;
  };
}

/**
 * 布局模式类型
 */
export type LayoutMode = "tree" | "physics" | "static";

/**
 * 自定义 D3 力：模拟持续的重力加速度
 */
function gravityForce(strength: number) {
  let nodes: D3Node[];

  function force(alpha: number) {
    for (const node of nodes) {
      if (node.fy == null) {
        node.vy = (node.vy || 0) + strength * alpha;
      }
    }
  }

  force.initialize = (_: D3Node[]) => {
    nodes = _;
  };

  force.strength = (_?: number) => {
    if (_ === undefined) return strength;
    strength = +_;
    return force;
  };

  return force;
}

/**
 * 计算每个节点的直接子节点数
 */
/**
 * D3 仿真与布局 Composable
 */
export function useGraphD3Simulation(
  sessionRef: () => ChatSessionDetail | null,
  layoutMode: Ref<LayoutMode>,
  debugMode: Ref<boolean>,
  nodes: Ref<any[]>,
  edges: Ref<any[]>,
  isActive: Readonly<Ref<boolean>> = ref(true),
  density: () => "comfortable" | "compact" = () => "comfortable"
) {
  // D3 力模拟实例
  const simulation = shallowRef<d3Force.Simulation<D3Node, D3Link> | null>(
    null
  );
  const d3Nodes = shallowRef<D3Node[]>([]);
  const d3Links = shallowRef<D3Link[]>([]);

  // 节点真实尺寸缓存
  const measuredDimensions = reactive(
    new Map<string, { width: number; height: number }>()
  );
  // 是否正在等待节点尺寸更新
  const isWaitingForDimensions = ref(false);
  // 等待尺寸更新的节点 ID 集合
  const pendingNodeIds = ref(new Set<string>());
  // 布局超时定时器
  let layoutTimeoutId: any = null;
  let resetPositionsOnLayout = false;
  let pendingLayout = false;
  let lastVueNodesArray: any[] | null = null;
  let vueNodeById = new Map<string, any>();
  let d3NodeById = new Map<string, D3Node>();

  function getVueNodeById(): Map<string, any> {
    if (lastVueNodesArray !== nodes.value) {
      lastVueNodesArray = nodes.value;
      vueNodeById = new Map(nodes.value.map((node) => [node.id, node]));
    }
    return vueNodeById;
  }

  /**
   * 初始化 D3 力导向模拟
   */
  function initD3Simulation(resetPositions = false): void {
    if (!isActive.value) {
      pendingLayout = true;
      resetPositionsOnLayout ||= resetPositions;
      return;
    }
    pendingLayout = false;
    const session = sessionRef();
    if (!session || nodes.value.length === 0) return;

    const compact = density() === "compact";
    const levelGap = compact ? 180 : 280;
    const baseHeight = compact ? 72 : 140;
    const defaultWidth = resolveGraphNodeWidth(undefined, compact);
    const topology = graphTopology(nodes.value, edges.value);
    const depths = buildGraphNodeDepthMap(topology);
    const existingD3NodeMap = new Map(
      simulation.value?.nodes().map((node) => [node.id, node]) ?? []
    );

    // 准备 D3 数据
    d3Nodes.value = nodes.value.map((n) => {
      const existingD3Node = resetPositions
        ? undefined
        : existingD3NodeMap.get(n.id);
      const measured = measuredDimensions.get(n.id);

      const attachmentHeight = (n.data.attachments?.length || 0) * 160;
      const estimatedHeight = baseHeight + attachmentHeight;

      const finalWidth = measured?.width || existingD3Node?.width || defaultWidth;
      const finalHeight =
        measured?.height || existingD3Node?.height || estimatedHeight;

      const dx = (finalWidth - (existingD3Node?.width ?? finalWidth)) / 2;
      const dy = (finalHeight - (existingD3Node?.height ?? finalHeight)) / 2;
      return {
        ...existingD3Node,
        id: n.id,
        depth: depths.get(n.id) ?? 0, // 假设在 updateChart 中计算并注入了深度
        width: finalWidth,
        height: finalHeight,
        isActiveLeaf: n.data.isActiveLeaf,
        isEnabled: n.data.isEnabled,
        x: existingD3Node
          ? (existingD3Node.x ?? 0) + dx
          : n.position.x + finalWidth / 2,
        y: existingD3Node
          ? (existingD3Node.y ?? 0) + dy
          : n.position.y + finalHeight / 2,
        fx: existingD3Node?.fx != null ? existingD3Node.fx + dx : null,
        fy: existingD3Node?.fy != null ? existingD3Node.fy + dy : null,
        ...(!existingD3Node &&
          !n.position.x &&
          !n.position.y && { y: (depths.get(n.id) ?? 0) * levelGap }),
      };
    });

    if (simulation.value) {
      simulation.value.stop();
    }

    // --- 1. 确定性布局计算 ---
    // 卡片宽度随正文浮动，兄弟列按实际最宽卡片展开，避免相邻分支压叠。
    const nodeWidth = d3Nodes.value.reduce(
      (max, node) => Math.max(max, node.width),
      defaultWidth
    );
    const nodeHorizontalPadding = compact ? 72 : 120;

    const forest = topology.filter((node) => !node.parentId).length > 1;
    let virtualId = "_graph_virtual_root_";
    while (topology.some((node) => node.id === virtualId)) virtualId += "_";
    const hierarchyInput = forest
      ? [
          ...topology.map((node) => ({
            ...node,
            parentId: node.parentId ?? virtualId,
          })),
          { id: virtualId, parentId: null },
        ]
      : topology;
    const rootHierarchy = stratify<GraphTopologyNode>()
      .id((d) => d.id)
      .parentId((d) => d.parentId)(hierarchyInput);

    const treeLayout = tree<GraphTopologyNode>().nodeSize([
      nodeWidth + nodeHorizontalPadding,
      levelGap,
    ]);
    treeLayout(rootHierarchy);

    const calculatedPositions = new Map<string, { x: number; y: number }>();
    rootHierarchy.each((d: HierarchyNode<GraphTopologyNode>) => {
      if (d.id !== virtualId)
        calculatedPositions.set(d.id!, {
          x: d.x ?? 0,
          y: (d.y ?? 0) - (forest ? levelGap : 0),
        });
    });

    // --- 2. 动态链接配置 ---
    const childrenCount = new Map<string, number>();
    for (const edge of edges.value)
      childrenCount.set(edge.source, (childrenCount.get(edge.source) ?? 0) + 1);
    d3Links.value = edges.value.map((e) => {
      const sourceNodeId = e.source;
      const weight = childrenCount.get(sourceNodeId) || 0;
      const isPhysics = layoutMode.value === "physics";
      const baseDistance = isPhysics ? 180 : 80;
      const extraDistancePerNode = 30;
      const maxExtraDistance = 420;
      const distance =
        baseDistance +
        Math.min(weight * extraDistancePerNode, maxExtraDistance);

      return {
        source: e.source,
        target: e.target,
        _debug: {
          strength: isPhysics ? 0.4 : 0.2,
          distance: Math.round(distance),
        },
      };
    });

    // --- 3. 创建或更新模拟 ---
    if (!simulation.value) {
      simulation.value = d3Force.forceSimulation<D3Node, D3Link>();
      logger.info("首次创建 D3 力模拟实例");
    }
    const sim = simulation.value;
    sim.nodes(d3Nodes.value);
    d3NodeById = new Map(sim.nodes().map((node) => [node.id, node]));

    // --- 4. 配置力 ---
    sim.force(
      "collide",
      d3Force
        .forceCollide<D3Node>(
          (d) => Math.max(d.width, d.height) / 2 + (compact ? 22 : 40)
        )
        .strength(1)
    );
    sim.force(
      "link",
      d3Force
        .forceLink<D3Node, D3Link>(d3Links.value)
        .id((d) => d.id)
        .distance((link) => link._debug?.distance ?? 150)
        .strength((link) => link._debug?.strength ?? 0.4)
    );

    if (layoutMode.value === "static") {
      // 静态模式：水平位置使用 tree() 计算结果，垂直位置根据实际节点高度按层级累加
      // 这样有图片附件等大内容的节点能正确撑开层级间距

      // 1. 按深度分组节点，收集每层的最大高度
      const depthGroups = new Map<number, D3Node[]>();
      for (const d3Node of d3Nodes.value) {
        const group = depthGroups.get(d3Node.depth) || [];
        group.push(d3Node);
        depthGroups.set(d3Node.depth, group);
      }

      // 2. 计算每层的最大节点高度
      const maxDepth = Math.max(...Array.from(depthGroups.keys()), 0);
      const layerMaxHeights = new Map<number, number>();
      for (let depth = 0; depth <= maxDepth; depth++) {
        const group = depthGroups.get(depth) || [];
        const maxHeight = group.reduce(
          (max, node) => Math.max(max, node.height),
          baseHeight
        );
        layerMaxHeights.set(depth, maxHeight);
      }

      // 3. 累加计算每层的 y 中心坐标
      const verticalGap = compact ? 32 : 60; // 层级之间的固定间距
      const layerCenterY = new Map<number, number>();
      let currentY = 0;
      for (let depth = 0; depth <= maxDepth; depth++) {
        const layerHeight = layerMaxHeights.get(depth) || baseHeight;
        // 当前层的中心 y = 累加偏移 + 当前层高度的一半
        layerCenterY.set(depth, currentY + layerHeight / 2);
        // 下一层的起始 y = 当前层底部 + 间距
        currentY += layerHeight + verticalGap;
      }

      // 4. 应用位置：x 来自 tree() 计算，y 来自层级累加
      const nodeById = getVueNodeById();
      for (const d3Node of d3Nodes.value) {
        const vueNode = nodeById.get(d3Node.id);
        const treePos = calculatedPositions.get(d3Node.id);
        const centerY = layerCenterY.get(d3Node.depth) ?? 0;
        if (vueNode && treePos) {
          vueNode.position.x = treePos.x - d3Node.width / 2;
          vueNode.position.y = centerY - d3Node.height / 2;
          d3Node.x = treePos.x;
          d3Node.y = centerY;
        }
      }
      sim.stop();
      logger.info("静态布局已应用（自适应节点高度）");
      return;
    }

    if (layoutMode.value === "tree") {
      sim
        .alpha(1)
        .restart()
        .alphaDecay(0.04)
        .velocityDecay(0.5)
        .force("charge", null)
        .force(
          "x",
          d3Force
            .forceX<D3Node>((d) => calculatedPositions.get(d.id)?.x ?? d.x ?? 0)
            .strength(0.15)
        )
        .force(
          "y",
          d3Force
            .forceY<D3Node>((d) => calculatedPositions.get(d.id)?.y ?? d.y ?? 0)
            .strength(0.25)
        );

      sim.nodes().forEach((n) => {
        n.fx = null;
        n.fy = null;
      });
    } else {
      sim
        .alpha(1)
        .restart()
        .alphaDecay(0.0228)
        .velocityDecay(0.4)
        .force("charge", d3Force.forceManyBody().strength(-400))
        .force("y", null)
        .force("x", d3Force.forceX(0).strength(0.005))
        .force("gravity", gravityForce(6));

      sim.nodes().forEach((n) => {
        if (n.id !== session.rootNodeId) {
          n.fx = null;
          n.fy = null;
        }
      });
      const d3NodeById = new Map(sim.nodes().map((node) => [node.id, node]));
      const rootNode = session.rootNodeId
        ? d3NodeById.get(session.rootNodeId)
        : null;
      const rootPos = session.rootNodeId
        ? calculatedPositions.get(session.rootNodeId)
        : null;
      if (rootNode && rootPos) {
        rootNode.fx = rootNode.x ?? rootPos.x;
        rootNode.fy = rootNode.y ?? rootPos.y;
      }
    }

    sim.on("tick", () => {
      if (!isActive.value) return;
      if (debugMode.value) {
        d3Nodes.value = [...sim.nodes()];
      }
      const nodeById = getVueNodeById();
      for (const d3Node of sim.nodes()) {
        const vueNode = nodeById.get(d3Node.id);
        if (vueNode) {
          vueNode.position.x = (d3Node.x || 0) - d3Node.width / 2;
          vueNode.position.y = (d3Node.y || 0) - d3Node.height / 2;
        }
      }
    });

    sim.on("end", () => {
      logger.info("D3 力模拟结束");
    });
  }

  /**
   * 更新节点尺寸
   */
  function updateNodeDimensions(
    dimensions: Map<string, { width: number; height: number }>
  ) {
    if (!isActive.value) return;
    for (const [id, dim] of dimensions) {
      measuredDimensions.set(id, dim);
    }

    if (isWaitingForDimensions.value) {
      for (const id of dimensions.keys()) {
        pendingNodeIds.value.delete(id);
      }

      if (pendingNodeIds.value.size === 0) {
        logger.info("所有节点尺寸已就位，开始初始布局");
        isWaitingForDimensions.value = false;
        if (layoutTimeoutId) {
          clearTimeout(layoutTimeoutId);
          layoutTimeoutId = null;
        }
        initD3Simulation(resetPositionsOnLayout);
      }
      return;
    }

    if (!simulation.value) return;

    let needsRestart = false;
    for (const [id, dim] of dimensions) {
      const d3Node = d3NodeById.get(id);
      if (!d3Node) continue;
      if (d3Node.width === dim.width && d3Node.height === dim.height) continue;

      // D3 保存中心坐标，尺寸变化时同步中心，保持画布上的左上角位置。
      const dx = (dim.width - d3Node.width) / 2;
      const dy = (dim.height - d3Node.height) / 2;
      d3Node.x = (d3Node.x ?? 0) + dx;
      d3Node.y = (d3Node.y ?? 0) + dy;
      if (d3Node.fx != null) d3Node.fx += dx;
      if (d3Node.fy != null) d3Node.fy += dy;
      d3Node.width = dim.width;
      d3Node.height = dim.height;
      needsRestart = true;
    }

    if (needsRestart) {
      if (layoutMode.value === "static") {
        // 静态模式下，尺寸变化只需重新应用静态布局逻辑，无需启动物理仿真
        initD3Simulation();
      } else {
        // 刷新碰撞半径缓存；物理模式沿用当前温度，内容更新只同步尺寸。
        const collide =
          simulation.value.force<d3Force.ForceCollide<D3Node>>("collide");
        if (collide) collide.radius(collide.radius());
        if (layoutMode.value === "tree") {
          simulation.value.alpha(0.3).restart();
        }
      }
    }
  }

  function startWaitingForDimensions(flowNodes: any[], resetPositions = false) {
    if (!isActive.value) {
      pendingLayout = true;
      resetPositionsOnLayout ||= resetPositions;
      return;
    }
    resetPositionsOnLayout = resetPositions;
    if (layoutTimeoutId) {
      clearTimeout(layoutTimeoutId);
      layoutTimeoutId = null;
    }

    const pendingIds = flowNodes
      .map((n) => n.id)
      .filter((id) => !measuredDimensions.has(id));

    if (pendingIds.length === 0) {
      isWaitingForDimensions.value = false;
      pendingNodeIds.value.clear();
      initD3Simulation(resetPositionsOnLayout);
      return;
    }

    isWaitingForDimensions.value = true;
    pendingNodeIds.value = new Set(pendingIds);

    layoutTimeoutId = setTimeout(() => {
      if (isWaitingForDimensions.value) {
        logger.warn("等待节点尺寸超时，强制开始布局");
        isWaitingForDimensions.value = false;
        pendingNodeIds.value.clear();
        initD3Simulation(resetPositionsOnLayout);
      }
    }, 300);
  }

  watch(density, () => initD3Simulation());

  watch(
    isActive,
    (active) => {
      if (!active) {
        simulation.value?.stop();
        if (layoutTimeoutId) clearTimeout(layoutTimeoutId);
        layoutTimeoutId = null;
        pendingLayout ||= isWaitingForDimensions.value;
        isWaitingForDimensions.value = false;
        pendingNodeIds.value.clear();
      } else if (pendingLayout) {
        initD3Simulation(resetPositionsOnLayout);
      } else if (
        layoutMode.value !== "static" &&
        simulation.value &&
        simulation.value.alpha() > simulation.value.alphaMin()
      ) {
        simulation.value.restart();
      }
    },
    { flush: "sync" }
  );

  return {
    simulation,
    d3Nodes,
    d3Links,
    measuredDimensions,
    isWaitingForDimensions,
    initD3Simulation,
    updateNodeDimensions,
    startWaitingForDimensions,
  };
}
