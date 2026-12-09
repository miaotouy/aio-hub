import { afterEach, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import RequestMediaPreview from "../RequestMediaPreview.vue";
import {
  decodePreviewMedia,
  requestMediaPreviews,
} from "../request-media-preview";

const { show } = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => ({ show }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
const mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount());
  vi.clearAllMocks();
});

it("opens the final ordered image group and selected slice, then replaces it when the preview changes", async () => {
  const wrapper = mount(RequestMediaPreview, {
    props: {
      content: [
        { type: "text", text: "[图片]" },
        { type: "image", imageBase64: "/9j/AQ==" },
        { type: "image", imageBase64: "/9j/Ag==" },
      ],
      sources: [{ id: "long", name: "long.png", contentIndices: [1, 2] }],
    },
    global: { stubs: { BaseDialog: true } },
  });
  mounted.push(wrapper);
  expect(
    wrapper.findAll("img").map((image) => image.attributes("src"))
  ).toEqual([
    "data:image/jpeg;base64,/9j/AQ==",
    "data:image/jpeg;base64,/9j/Ag==",
  ]);
  await wrapper.findAll("button")[1].trigger("click");
  expect(show).toHaveBeenCalledWith(
    ["data:image/jpeg;base64,/9j/AQ==", "data:image/jpeg;base64,/9j/Ag=="],
    1
  );
  await wrapper.setProps({
    content: [{ type: "image", imageBase64: "iVBORw==" }],
    sources: [],
  });
  await wrapper.find("button").trigger("click");
  expect(show).toHaveBeenLastCalledWith(["data:image/png;base64,iVBORw=="], 0);
});

it("keeps PDF page order, document bytes, media MIME types and file references from the final content", () => {
  const data = new Uint8Array([0, 1, 2, 3]).subarray(1, 3);
  const preview = requestMediaPreviews(
    [
      { type: "image", imageBase64: "data:image/webp;base64,UklGRg==" },
      { type: "image", imageBase64: "iVBORw==" },
      {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data },
      },
      {
        type: "audio",
        source: { type: "base64", media_type: "audio/wav", data: "AQI=" },
      },
      {
        type: "video",
        source: {
          type: "file_uri",
          mime_type: "video/mp4",
          file_uri: "files/clip",
        },
      },
    ],
    [{ id: "pdf", name: "pages.pdf", contentIndices: [0, 1] }]
  );
  expect(preview.map((item) => [item.title, item.mimeType, item.size])).toEqual(
    [
      ["pages.pdf · 1/2", "image/webp", 4],
      ["pages.pdf · 2/2", "image/png", 4],
      ["文档 3", "application/pdf", 2],
      ["音频 4", "audio/wav", 2],
      ["视频 5", "video/mp4", undefined],
    ]
  );
  expect(decodePreviewMedia(preview[2].data!)).toEqual(data);
  expect(preview[2].url).toBe("data:application/pdf;base64,AQI=");
  expect(preview[4].url).toBe("files/clip");
});
