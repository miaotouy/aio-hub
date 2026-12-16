import { customMessage } from "@/utils/customMessage";
import type { Asset } from "@/types/asset-management";
import { useMediaGenStore } from "../stores/mediaGenStore";

export type ReferenceImageAddResult = "added" | "duplicate" | "full";

export function useMediaGenReferenceInput() {
  const store = useMediaGenStore();

  const addImage = (asset: Asset): ReferenceImageAddResult => {
    if (store.attachments.some((attachment) => attachment.id === asset.id)) {
      return "duplicate";
    }
    if (store.isAttachmentsFull) return "full";
    return store.addAsset(asset) ? "added" : "full";
  };

  function addImageWithFeedback(asset: Asset) {
    const result = addImage(asset);
    if (result === "full") {
      customMessage.warning(
        `参考图最多添加 ${store.maxAttachmentCount} 张，请先移除后再添加`
      );
    } else if (result === "duplicate") {
      customMessage.info("这张图片已在参考图输入中");
    } else {
      customMessage.success("已添加到参考图输入");
    }
    return result;
  }

  return { addImage, addImageWithFeedback };
}
