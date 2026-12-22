// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createCanvas, Image } from "@napi-rs/canvas";
import { mount, type VueWrapper } from "@vue/test-utils";
import Konva from "konva";
import { markRaw, nextTick } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import KonvaCanvas from "../components/KonvaCanvas.vue";
import LayerPanel from "../components/LayerPanel.vue";
import type { ImageObject, RectObject } from "../types";
import { createEditorSession, provideEditorSession } from "./useEditorSession";
import { useHistoryApplicator } from "./useHistoryApplicator";
import { exportStageToCanvas } from "../core/konva-export";
import { useLayerOperations } from "./useLayerOperations";

const assets = vi.hoisted(() => ({
  getAssetById: vi.fn(),
  getAssetUrl: vi.fn(),
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: assets,
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

let mounted: VueWrapper;
const originalBrowser = Konva.isBrowser;
const originalAutoDraw = Konva.autoDrawEnabled;

beforeEach(() => {
  // Run Konva's renderer on a real pixel buffer, without attaching its canvas to jsdom.
  Konva.isBrowser = false;
  Konva.autoDrawEnabled = false;
  const makeCanvas = () => {
    const canvas = createCanvas(1, 1);
    const ctx = markRaw(canvas.getContext("2d"));
    const getImageData = ctx.getImageData.bind(ctx);
    ctx.getImageData = (...args) => markRaw(getImageData(...args));
    return markRaw(Object.assign(canvas, { style: {} }));
  };
  vi.spyOn(Konva.Util, "createCanvasElement").mockImplementation(
    () => makeCanvas() as unknown as HTMLCanvasElement
  );
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag, options) =>
    tag === "canvas"
      ? (makeCanvas() as unknown as HTMLCanvasElement)
      : createElement(tag, options)
  );
  vi.stubGlobal(
    "Image",
    class extends Image {
      constructor() {
        super();
        markRaw(this);
      }
    }
  );
  assets.getAssetById.mockReset();
  assets.getAssetUrl.mockReset();
});

afterEach(() => {
  mounted?.unmount();
  Konva.isBrowser = originalBrowser;
  Konva.autoDrawEnabled = originalAutoDraw;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const session = createEditorSession();
  session.state.project.value = {
    id: "sketch",
    name: "Sketch",
    width: 32,
    height: 24,
    createdAt: "2026-12-22",
    updatedAt: "2026-12-22",
  };
  const lower = session.actions.addLayer("raster", "Raster");
  const upper = session.actions.addLayer("object", "Objects");
  const layerOps = useLayerOperations(session);
  session.runtime.registerHistoryApplicator(
    useHistoryApplicator(session).applyHistoryEntry
  );
  mounted = mount(
    {
      components: { KonvaCanvas, LayerPanel },
      setup() {
        provideEditorSession(session);
      },
      template: "<KonvaCanvas /><LayerPanel />",
    },
    {
      global: {
        provide: { sketchPadContext: { layerOps } },
        stubs: { "el-tooltip": { template: "<span><slot /></span>" } },
      },
    }
  );
  const stage = session.runtime.capabilities.getStage()!;
  const canvas = (id: string) =>
    session.runtime.capabilities.getCanvases().get(id)!;
  return { session, lower, upper, layerOps, stage, canvas };
}

function pixel(canvas: HTMLCanvasElement, x: number, y: number) {
  return [...canvas.getContext("2d")!.getImageData(x, y, 1, 1).data];
}

const rect: RectObject = {
  id: "red",
  type: "rect",
  x: 20,
  y: 14,
  width: 5,
  height: 5,
  rotation: 0,
  opacity: 1,
  locked: false,
  fill: "#ff0000",
  stroke: "#ff0000",
  strokeWidth: 0,
  cornerRadius: 0,
  dash: null,
};
const red = [255, 0, 0, 255];
const transparent = [0, 0, 0, 0];

it.each(["mergeDown", "rasterizeLayer"] as const)(
  "%s preserves document pixels under a panned and zoomed view",
  async (operation) => {
    const snapshots = [];
    for (const scale of [1, 0.5]) {
      const { session, upper, lower, layerOps, stage, canvas } = setup();
      session.runtime.capabilities.addObjectNode(
        rect,
        stage.findOne<Konva.Layer>(`#${upper.id}`)!
      );
      stage.position(scale === 1 ? { x: 0, y: 0 } : { x: 80, y: 40 });
      stage.scale({ x: scale, y: scale });
      const position = stage.position();

      await layerOps[operation](upper.id);
      const rasterId =
        operation === "mergeDown" ? lower.id : session.state.layers.value[0].id;
      const raster = canvas(rasterId);
      expect([raster.width, raster.height]).toEqual([32, 24]);
      expect(pixel(raster, 21, 15)).toEqual(red);
      expect(pixel(raster, 19, 15)).toEqual(transparent);
      expect(pixel(raster, 25, 15)).toEqual(transparent);
      snapshots.push(raster.getContext("2d")!.getImageData(0, 0, 32, 24).data);
      expect(stage.position()).toEqual(position);
      expect(stage.scale()).toEqual({ x: scale, y: scale });

      if (operation === "rasterizeLayer") {
        session.actions.undo();
        expect(stage.findOne("#red")).toBeDefined();
        session.actions.redo();
        expect(pixel(canvas(rasterId), 21, 15)).toEqual(red);
      }
      mounted.unmount();
    }
    expect(snapshots[1]).toEqual(snapshots[0]);
  }
);

it("undoes and redoes panel add, reorder and deletion, restoring painted pixels immediately", async () => {
  const { session, lower, upper, stage, canvas } = setup();
  const order = () => session.state.layers.value.map((layer) => layer.id);
  const click = (selector: string) => mounted.get(selector).trigger("click");
  const ctx = canvas(lower.id).getContext("2d")!;
  ctx.fillStyle = "#ff0000";
  ctx.fillRect(21, 15, 1, 1);

  await click('[title="展开图层面板"]');
  await click('[title="新建位图图层"]');
  const added = session.state.activeLayerId.value;
  expect(order()).toEqual([added, upper.id, lower.id]);
  session.actions.undo();
  expect(order()).toEqual([upper.id, lower.id]);
  expect(session.state.activeLayerId.value).toBe(upper.id);
  session.actions.redo();
  expect(order()).toEqual([added, upper.id, lower.id]);

  await nextTick();
  await mounted.findAll(".layer-order")[2].get("button").trigger("click");
  expect(order()).toEqual([added, lower.id, upper.id]);
  session.actions.undo();
  expect(order()).toEqual([added, upper.id, lower.id]);
  session.actions.redo();
  expect(order()).toEqual([added, lower.id, upper.id]);

  await nextTick();
  await mounted.findAll(".layer-item")[1].trigger("click");
  await click(".footer-btn.danger");
  expect(order()).toEqual([added, upper.id]);
  expect(stage.findOne(`#${lower.id}`)).toBeUndefined();
  session.actions.undo();
  expect(order()).toEqual([added, lower.id, upper.id]);
  expect(session.state.activeLayerId.value).toBe(lower.id);
  expect(pixel(canvas(lower.id), 21, 15)).toEqual(red);
  expect(session.state.canRedo.value).toBe(true);
  session.actions.redo();
  expect(order()).toEqual([added, upper.id]);
  expect(session.state.canRedo.value).toBe(false);
});

it("keeps image identity during redo and discards loads for removed objects", async () => {
  const { session, upper, stage } = setup();
  const { actions, runtime } = session;
  const source = createCanvas(2, 2);
  const ctx = source.getContext("2d");
  ctx.fillStyle = "#0000ff";
  ctx.fillRect(0, 0, 2, 2);
  assets.getAssetById.mockResolvedValue({ id: "blue-asset" });
  assets.getAssetUrl.mockResolvedValue(source.toDataURL());
  const image: ImageObject = {
    id: "blue",
    type: "image",
    x: 4,
    y: 6,
    width: 8,
    height: 8,
    rotation: 0,
    opacity: 1,
    scaleX: 1.5,
    scaleY: 1,
    locked: false,
    assetId: "blue-asset",
    cachedRelativePath: "images/blue.png",
    naturalWidth: 2,
    naturalHeight: 2,
  };
  await runtime.capabilities.addImageToActiveLayer(image);
  actions.undo();
  expect(stage.findOne("#blue")).toBeUndefined();

  let completeRemovedLoad!: (asset: { id: string }) => void;
  assets.getAssetById.mockReturnValueOnce(
    new Promise((resolve) => {
      completeRemovedLoad = resolve;
    })
  );
  actions.redo();
  const objects = () =>
    runtime.capabilities.collectObjectLayerData().get(upper.id);
  expect(objects()).toEqual([image]);
  const operations = useLayerOperations(session);
  await operations.rasterizeLayer(upper.id);
  await operations.mergeDown(upper.id);
  expect(objects()).toEqual([image]);
  actions.undo();
  completeRemovedLoad({ id: image.assetId });
  await new Promise((resolve) => setImmediate(resolve));
  expect(objects()).toEqual([]);

  actions.redo();
  // A loaded, restored object renders the source image at its document position.
  stage.position({ x: 0, y: 0 });
  stage.scale({ x: 1, y: 1 });
  await vi.waitFor(() => {
    const render = stage.findOne<Konva.Layer>(`#${upper.id}`)!.toCanvas({
      x: 0,
      y: 0,
      width: 32,
      height: 24,
    });
    expect(pixel(render, 5, 7)).toEqual([0, 0, 255, 255]);
  });
  expect(objects()).toEqual([image]);
  expect(session.state.undoStack.value).toHaveLength(1);
});

it("whole stage export includes the drawn rectangle and preserves transparent background", () => {
  const { session, upper, stage } = setup();
  session.runtime.capabilities.addObjectNode(
    rect,
    stage.findOne<Konva.Layer>(`#${upper.id}`)!
  );
  stage.position({ x: 80, y: 40 });
  stage.scale({ x: 0.5, y: 0.5 });
  stage.findOne("#border-layer")?.hide();
  stage.findOne(".overlay")?.hide();
  const canvas = exportStageToCanvas(stage, {
    width: 32,
    height: 24,
    pixelRatio: 2,
  });
  expect([canvas.width, canvas.height]).toEqual([64, 48]);
  expect(pixel(canvas, 42, 30)).toEqual(red);
  expect(pixel(canvas, 38, 30)).toEqual(transparent);
});

it("restores merged pixels when undo and redo cross an older brush stroke", async () => {
  const { session, lower, upper, layerOps, stage, canvas } = setup();
  const { actions, runtime, state } = session;
  runtime.capabilities.addObjectNode(
    rect,
    stage.findOne<Konva.Layer>(`#${upper.id}`)!
  );
  const ctx = canvas(lower.id).getContext("2d")!;
  const before = ctx.getImageData(0, 0, 32, 24);
  ctx.fillStyle = "blue";
  ctx.fillRect(1, 1, 1, 1);
  actions.pushHistory({
    type: "raster-pixels",
    layerId: lower.id,
    rect: { x: 0, y: 0, width: 32, height: 24 },
    before,
    after: ctx.getImageData(0, 0, 32, 24),
  });
  await layerOps.mergeDown(upper.id);
  expect(pixel(canvas(lower.id), 21, 15)).toEqual(red);
  actions.undo();
  expect(state.activeLayerId.value).toBe(upper.id);
  expect(stage.findOne("#red")).toBeDefined();
  expect(pixel(canvas(lower.id), 21, 15)).toEqual(transparent);
  expect(pixel(canvas(lower.id), 1, 1)).toEqual([0, 0, 255, 255]);
  actions.undo();
  expect(pixel(canvas(lower.id), 1, 1)).toEqual(transparent);
  actions.redo();
  actions.redo();
  expect(state.layers.value.map((l) => l.id)).toEqual([lower.id]);
  expect(pixel(canvas(lower.id), 21, 15)).toEqual(red);
  expect(pixel(canvas(lower.id), 1, 1)).toEqual([0, 0, 255, 255]);
});

it("keeps hidden layers intact and restores each raster's pixels after a merge", async () => {
  const { session, lower, upper, canvas, layerOps } = setup();
  const { actions, state } = session;
  actions.deleteLayer(upper.id);
  const top = actions.addLayer("raster", "Paint", { recordHistory: true });
  const ctx = canvas(top.id).getContext("2d")!;
  ctx.fillStyle = "red";
  ctx.fillRect(2, 2, 2, 2);
  actions.toggleVisible(top.id);
  await layerOps.mergeDown(top.id);
  expect(state.layers.value).toHaveLength(2);
  expect(pixel(canvas(lower.id), 2, 2)).toEqual(transparent);
  actions.toggleVisible(top.id);
  await layerOps.mergeDown(top.id);
  expect(pixel(canvas(lower.id), 2, 2)).toEqual(red);
  actions.undo();
  expect(pixel(canvas(top.id), 2, 2)).toEqual(red);
  expect(pixel(canvas(lower.id), 2, 2)).toEqual(transparent);
  actions.redo();
  expect(pixel(canvas(lower.id), 2, 2)).toEqual(red);
});

it("splits merged object layers on undo and keeps the chosen stacking order on redo", async () => {
  const { session, upper, stage, layerOps } = setup();
  const { actions, runtime } = session;
  const add = (layerId: string, id: string) => {
    const object = { ...rect, id };
    runtime.capabilities.addObjectNode(
      object,
      stage.findOne<Konva.Layer>(`#${layerId}`)!
    );
    actions.pushHistory({ type: "object-add", layerId, object });
  };
  add(upper.id, "base");
  const top = actions.addLayer("object", "Top", { recordHistory: true });
  add(top.id, "one");
  add(top.id, "two");
  const order = (id: string) =>
    runtime.capabilities
      .collectObjectLayerData()
      .get(id)
      ?.map((obj) => obj.id);
  await mounted.get(".panel-toggle").trigger("click");
  await mounted.get(".expand-btn").trigger("click");
  await mounted.get(".object-item").findAll("button")[1].trigger("click");
  expect(order(top.id)).toEqual(["two", "one"]);
  await layerOps.mergeDown(top.id);
  expect(order(upper.id)).toEqual(["base", "two", "one"]);
  actions.undo();
  expect(order(upper.id)).toEqual(["base"]);
  expect(order(top.id)).toEqual(["two", "one"]);
  actions.redo();
  expect(order(upper.id)).toEqual(["base", "two", "one"]);
});

it("preserves object locks through tool changes, serialization and history", async () => {
  const { session, upper, stage } = setup();
  const { actions, runtime } = session;
  const caps = runtime.capabilities;
  const node = caps.addObjectNode(
    rect,
    stage.findOne<Konva.Layer>(`#${upper.id}`)!
  )!;
  const saved = () => caps.collectObjectLayerData().get(upper.id)![0];
  caps.selectObjectById(rect.id);
  caps.updateSelectionProp("locked", true);
  caps.syncLayers();
  expect(saved().locked).toBe(true);
  expect(node.draggable()).toBe(false);
  actions.selectTool("hand");
  await nextTick();
  actions.undo();
  expect(node.draggable()).toBe(false);
  expect(saved().locked).toBe(false);
  actions.selectTool("select");
  await nextTick();
  expect(node.draggable()).toBe(true);
  actions.redo();
  expect(node.draggable()).toBe(false);
  expect(saved().locked).toBe(true);
});
