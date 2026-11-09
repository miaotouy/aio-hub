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

/**
 * 环节：去噪 (Denoiser)
 * 职责：依据规则和启发式算法移除干扰元素
 */

import type { ExtractionLogger } from "../ports";

export class Denoiser {
  constructor(private logger: ExtractionLogger) {}

  /**
   * 去除噪声元素
   */
  public process(
    doc: Document,
    excludeSelectors: string[] = [],
    protectedSelectors: string[] = []
  ): void {
    // 0. 标记受保护的元素
    if (protectedSelectors.length > 0) {
      protectedSelectors.forEach((selector) => {
        try {
          doc.querySelectorAll(selector).forEach((el) => {
            (el as HTMLElement).dataset.distilleryProtected = "true";
          });
        } catch (e) {
          this.logger.warn(`Invalid protected selector: ${selector}`, e);
        }
      });
    }

    // 辅助函数：安全移除元素
    const safeRemove = (el: Element) => {
      if ((el as HTMLElement).dataset?.distilleryProtected === "true") return;
      el.remove();
    };

    // 1. 移除指定的选择器
    if (excludeSelectors.length > 0) {
      excludeSelectors.forEach((selector) => {
        try {
          doc.querySelectorAll(selector).forEach(safeRemove);
        } catch (e) {
          this.logger.warn(`Invalid exclude selector: ${selector}`, e);
        }
      });
    }

    // 2. 移除常见的干扰语义标签（合并选择器以提升性能）
    // 不再默认移除 header 和 nav，因为它们可能包含核心导航
    const noisyTags = "aside, footer, form, button, select, textarea, ins";
    doc.querySelectorAll(noisyTags).forEach(safeRemove);

    // 2.5 移除广告和无障碍隐藏元素
    const adAndHiddenSelectors = [
      '[class*="ads"]',
      '[id*="ads"]',
      ".advertisement",
      '[class*="advertisement"]',
      '[id*="advertisement"]',
      ".popup",
      '[class*="popup"]',
      '[id*="popup"]',
    ].join(", ");
    doc.querySelectorAll(adAndHiddenSelectors).forEach(safeRemove);

    // aria-hidden 元素：只移除文本内容为空的（避免误删装饰性但有意义的 SVG 图标）
    doc.querySelectorAll('[aria-hidden="true"]').forEach((el) => {
      const textLen = el.textContent?.trim().length || 0;
      if (textLen === 0) {
        safeRemove(el);
      }
    });

    // 3. 基于 ID 和 Class 模式移除
    // 性能优化：预先编译正则表达式，避免循环内多次创建和 toLowerCase
    // 移除了 related 和 share，因为它们在视频站点中往往包含核心推荐内容
    const noisyRegex =
      /(sidebar|nav|menu|ad-|ad_|banner|comment|social|widget|popup|modal|breadcrumb|pagination)/i;

    // 性能优化：不再遍历 span，主要噪声集中在块级容器中
    const elements = doc.querySelectorAll("div, section, aside, ul, ol");
    this.logger.info(`Checking ${elements.length} elements for noise patterns`);
    let removedCount = 0;

    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      // 性能优化：先检查 id，再检查 className
      const id = el.id;
      const className = typeof el.className === "string" ? el.className : "";

      if (noisyRegex.test(id) || noisyRegex.test(className)) {
        // 如果文本密度很低，则确认为噪声
        // 性能优化：textContent 会触发重排，尽量减少调用
        const textLen = el.textContent?.trim().length || 0;
        // 噪声容器通常包含很多链接但正文字数较少
        if (textLen < 200) {
          // 特殊处理：如果是 B 站这种带图的列表，即使文字少也可能是核心内容
          // 检查是否包含图片、SVG 图标或视频/Canvas 等多媒体内容
          const hasVisualContent = el.querySelector(
            "img, svg, picture, video, canvas, iframe"
          );
          if (!hasVisualContent) {
            safeRemove(el);
            removedCount++;
          }
        }
      }
    }

    this.logger.info(
      `Removed ${removedCount} noisy elements based on patterns`
    );

    // 4. 移除隐藏元素 - 性能优化：只检查特定的容器
    const hiddenSelectors =
      '[style*="display: none"], [style*="visibility: hidden"], [hidden]';
    const hiddenElements = doc.querySelectorAll(hiddenSelectors);
    this.logger.info(`Removing ${hiddenElements.length} hidden elements`);
    hiddenElements.forEach(safeRemove);
  }
}
