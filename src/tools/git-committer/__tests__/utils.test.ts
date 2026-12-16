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
import { describe, expect, it } from "vitest";

import {
  buildCommitFileDiff,
  buildCommitPromptMessages,
  buildTabKey,
  COMMIT_LANGUAGE_MACRO,
  COMMIT_VIEW_TAB_PATH,
  isCommitTab,
  isCommitViewTab,
  isFileViewTab,
  joinRepoPath,
  normalizeGeneratedCommitMessage,
  parseRemoteInfo,
  renderCommitPromptMacros,
  REPO_PROMPT_TAB_PATH,
  resolvePersistedPrompt,
  resolveSystemPrompt,
  searchContentMatches,
  highlightLineMatch,
  highlightTextParts,
} from "../utils";

describe("git-committer system prompt inheritance", () => {
  it("prefers a non-empty repository prompt", () => {
    expect(resolveSystemPrompt("Use English commit messages.", "global")).toBe(
      "Use English commit messages."
    );
  });

  it("falls back to the global prompt when the repository prompt is empty", () => {
    expect(resolveSystemPrompt(undefined, "global")).toBe("global");
    expect(resolveSystemPrompt("  \n", "global")).toBe("global");
  });
});

describe("git-committer prompt construction", () => {
  it("sends changed hunks instead of complete file snapshots", () => {
    const original = Array.from(
      { length: 200 },
      (_, index) => `line-${index}`
    ).join("\n");
    const modified = original.replace("line-100", "line-100 changed");
    const fileDiff = buildCommitFileDiff(
      "src/example.ts",
      "M",
      original,
      modified
    );

    expect(fileDiff).toContain("line-100 changed");
    expect(fileDiff).not.toContain("line-199");
    expect(fileDiff).not.toContain("--- original ---");
    expect(fileDiff).not.toContain("--- modified ---");
  });

  it("caps a large changed file while keeping the truncation marker", () => {
    const original = "a\n".repeat(200);
    const modified = "b\n".repeat(200);
    const fileDiff = buildCommitFileDiff(
      "large.txt",
      "M",
      original,
      modified,
      120
    );

    expect(fileDiff.length).toBeLessThanOrEqual(120);
    expect(fileDiff).toContain("该文件差异已截断");
  });

  it("separates instructions, repository context, diff data, and final task", () => {
    const messages = buildCommitPromptMessages({
      systemPrompt: `  Write an unprefixed title in ${COMMIT_LANGUAGE_MACRO}  `,
      language: "English",
      branch: "main",
      files: [
        { path: "src/app.ts", status: "M" },
        { path: "README.md", status: "A" },
      ],
      isStaged: true,
      diff: "+const enabled = true;",
    });

    expect(messages).toHaveLength(4);
    expect(messages[0]).toEqual({
      role: "system",
      content: "Write an unprefixed title in English",
    });
    expect(messages[1].content).toContain("当前分支：main");
    expect(messages[1].content).toContain("变更来源：暂存区");
    expect(messages[1].content).toContain("- [M] src/app.ts");
    expect(messages[1].content).not.toContain("+const enabled = true;");
    expect(messages[2].content).toContain("<git_diff>");
    expect(messages[2].content).toContain("+const enabled = true;");
    expect(messages[3].content).not.toContain("Conventional Commit");
  });

  it("labels unstaged changes explicitly", () => {
    const messages = buildCommitPromptMessages({
      systemPrompt: "rules",
      language: "简体中文",
      branch: "",
      files: [{ path: "src/app.ts", status: "M" }],
      isStaged: false,
      diff: "diff",
    });

    expect(messages[1].content).toContain("当前分支：未知");
    expect(messages[1].content).toContain("工作区（未暂存）");
  });
});

describe("git-committer generated message normalization", () => {
  it("removes leading whitespace before the first real character", () => {
    expect(
      normalizeGeneratedCommitMessage("\n\n  fix(ui): 修复按钮显示\n\n正文")
    ).toBe("fix(ui): 修复按钮显示\n\n正文");
  });

  it("does not alter an already clean message", () => {
    expect(normalizeGeneratedCommitMessage("feat: 添加功能")).toBe(
      "feat: 添加功能"
    );
  });

  it("strips an outer fenced block including its language tag", () => {
    expect(
      normalizeGeneratedCommitMessage(
        "```text\nfeat(ui): 添加按钮\n\n补充说明\n```"
      )
    ).toBe("feat(ui): 添加按钮\n\n补充说明");
  });

  it("strips an outer fenced block without a language tag", () => {
    expect(normalizeGeneratedCommitMessage("```\nfix: 修复问题\n```")).toBe(
      "fix: 修复问题"
    );
  });

  it("strips an outer fenced block with surrounding whitespace", () => {
    expect(
      normalizeGeneratedCommitMessage("\n  ```gitcommit\nfeat: 新功能\n```\n\n")
    ).toBe("feat: 新功能");
  });

  it("keeps fenced code blocks that live inside the commit body", () => {
    expect(
      normalizeGeneratedCommitMessage(
        "```text\nfeat: 添加示例\n\n```ts\nconst a = 1;\n```\n```"
      )
    ).toBe("feat: 添加示例\n\n```ts\nconst a = 1;\n```");
  });

  it("only strips a complete outer fence, leaving unbalanced fences intact", () => {
    expect(normalizeGeneratedCommitMessage("```text\nfeat: 未闭合")).toBe(
      "```text\nfeat: 未闭合"
    );
  });
});

describe("git-committer language macro", () => {
  it("replaces every language macro and falls back for blank settings", () => {
    expect(
      renderCommitPromptMacros(
        `${COMMIT_LANGUAGE_MACRO}/${COMMIT_LANGUAGE_MACRO}`,
        "日本語"
      )
    ).toBe("日本語/日本語");
    expect(renderCommitPromptMacros(COMMIT_LANGUAGE_MACRO, "  ")).toBe(
      "简体中文"
    );
  });
});

describe("git-committer persisted prompt migration", () => {
  const newDefault = "new default";
  const legacyDefault = "legacy default";

  it("upgrades empty and legacy built-in prompts", () => {
    expect(resolvePersistedPrompt(undefined, newDefault, [legacyDefault])).toBe(
      newDefault
    );
    expect(
      resolvePersistedPrompt(`  ${legacyDefault}  `, newDefault, [
        legacyDefault,
      ])
    ).toBe(newDefault);
  });

  it("preserves a user-customized prompt", () => {
    expect(
      resolvePersistedPrompt("  use English  ", newDefault, [legacyDefault])
    ).toBe("use English");
  });
});

describe("git-committer remote platform detection", () => {
  it("detects GitHub from both scp and https remotes", () => {
    expect(
      parseRemoteInfo("git@github.com:miaotouy/aiohub.git")?.buildCommitUrl(
        "abc123"
      )
    ).toBe("https://github.com/miaotouy/aiohub/commit/abc123");
    expect(
      parseRemoteInfo("https://github.com/miaotouy/aiohub.git")?.name
    ).toBe("GitHub");
  });

  it("uses the gitlab subgroup commit path", () => {
    expect(
      parseRemoteInfo("https://gitlab.com/group/sub/repo.git")?.buildCommitUrl(
        "abc123"
      )
    ).toBe("https://gitlab.com/group/sub/repo/-/commit/abc123");
  });

  it("detects other known hosts", () => {
    expect(parseRemoteInfo("git@bitbucket.org:team/repo.git")?.name).toBe(
      "Bitbucket"
    );
    expect(parseRemoteInfo("https://gitee.com/team/repo.git")?.name).toBe(
      "Gitee"
    );
  });

  it("returns null for unknown hosts, missing repo path, or empty remotes", () => {
    expect(parseRemoteInfo("git@git.internal.corp:team/repo.git")).toBeNull();
    expect(parseRemoteInfo("https://github.com")).toBeNull();
    expect(parseRemoteInfo("")).toBeNull();
  });
});

describe("git-committer tab keys", () => {
  it("keeps staged and unstaged keys distinct", () => {
    expect(buildTabKey({ path: "src/app.ts", isStaged: true })).toBe(
      "S:src/app.ts"
    );
    expect(buildTabKey({ path: "src/app.ts", isStaged: false })).toBe(
      "W:src/app.ts"
    );
  });

  it("keys commit file tabs by hash and path", () => {
    const key = buildTabKey({
      path: "src/app.ts",
      isStaged: false,
      commitHash: "abc123",
    });
    expect(key).toBe("C:abc123:src/app.ts");
    expect(key).not.toBe(buildTabKey({ path: "src/app.ts", isStaged: false }));
  });

  it("keys the commit overview tab independently from its files", () => {
    const overview = {
      path: COMMIT_VIEW_TAB_PATH,
      isStaged: false,
      commitHash: "abc123",
    };
    expect(buildTabKey(overview)).toBe("CV:abc123");
    expect(buildTabKey(overview)).not.toBe(
      buildTabKey({ path: "src/app.ts", isStaged: false, commitHash: "abc123" })
    );
  });

  it("classifies commit tabs and the overview tab", () => {
    expect(isCommitTab({ path: "a.ts", isStaged: false })).toBe(false);
    expect(
      isCommitTab({ path: "a.ts", isStaged: false, commitHash: "abc123" })
    ).toBe(true);
    expect(
      isCommitViewTab({
        path: COMMIT_VIEW_TAB_PATH,
        isStaged: false,
        commitHash: "abc123",
      })
    ).toBe(true);
    expect(
      isCommitViewTab({ path: "a.ts", isStaged: false, commitHash: "abc123" })
    ).toBe(false);
    expect(isCommitViewTab(null)).toBe(false);
  });

  it("keeps the AI prompt tab key stable", () => {
    expect(buildTabKey({ path: REPO_PROMPT_TAB_PATH, isStaged: false })).toBe(
      `W:${REPO_PROMPT_TAB_PATH}`
    );
  });

  it("keys file content tabs apart from diff tabs and merges by workspace side", () => {
    const fileKey = buildTabKey({
      path: "src/app.ts",
      isStaged: false,
      viewMode: "file",
    });
    expect(fileKey).toBe("F:W:src/app.ts");
    expect(fileKey).not.toBe(
      buildTabKey({ path: "src/app.ts", isStaged: false })
    );
    // 文件视图始终查看工作区当前内容，暂存/工作区来源共享同一个标签页
    expect(
      buildTabKey({ path: "src/app.ts", isStaged: true, viewMode: "file" })
    ).toBe("F:S:src/app.ts");
    expect(fileKey).not.toBe(
      buildTabKey({ path: "src/app.ts", isStaged: true, viewMode: "file" })
    );
  });

  it("classifies file content tabs", () => {
    expect(
      isFileViewTab({ path: "a.ts", isStaged: false, viewMode: "file" })
    ).toBe(true);
    expect(isFileViewTab({ path: "a.ts", isStaged: false })).toBe(false);
    expect(
      isFileViewTab({ path: "a.ts", isStaged: false, commitHash: "abc123" })
    ).toBe(false);
    expect(isFileViewTab(null)).toBe(false);
  });
});

describe("git-committer joinRepoPath", () => {
  it("joins windows-style repo paths with backslash separator", () => {
    expect(joinRepoPath("C:\\work\\demo", "src/a.ts")).toBe(
      "C:\\work\\demo\\src\\a.ts"
    );
    expect(joinRepoPath("C:\\work\\demo\\", "docs/design/plan.md")).toBe(
      "C:\\work\\demo\\docs\\design\\plan.md"
    );
    expect(joinRepoPath("C:\\", "src/a.ts")).toBe("C:\\src\\a.ts");
  });

  it("joins posix-style repo paths with slash separator", () => {
    expect(joinRepoPath("/home/user/demo", "src/a.ts")).toBe(
      "/home/user/demo/src/a.ts"
    );
    expect(joinRepoPath("/home/user/demo/", "src/a.ts")).toBe(
      "/home/user/demo/src/a.ts"
    );
  });

  it("handles empty relative paths and root-level files", () => {
    expect(joinRepoPath("C:\\work\\demo", "")).toBe("C:\\work\\demo");
    expect(joinRepoPath("C:\\work\\demo", "a.ts")).toBe("C:\\work\\demo\\a.ts");
  });
});

describe("git-committer search utilities", () => {
  it("searches content and returns up to 3 matches with remaining count", () => {
    const text = [
      "const foo = 1;",
      "const bar = 2;",
      "const foo2 = 3;",
      "console.log(foo);",
      "const fooFinal = 5;",
    ].join("\n");

    const result = searchContentMatches(text, "foo", 3);
    expect(result.totalMatches).toBe(4);
    expect(result.matches).toHaveLength(3);
    expect(result.remainingCount).toBe(1);

    expect(result.matches[0].lineNumber).toBe(1);
    expect(result.matches[1].lineNumber).toBe(3);
    expect(result.matches[2].lineNumber).toBe(4);
  });

  it("treats multiple occurrences in a single line as one match", () => {
    const text = "foo and foo and foo in one line";
    const result = searchContentMatches(text, "foo", 3);
    expect(result.totalMatches).toBe(1);
    expect(result.matches).toHaveLength(1);
    expect(result.remainingCount).toBe(0);
    // 检查高亮结果包含首处匹配
    expect(
      result.matches[0].parts.some((p) => p.isMatch && p.text === "foo")
    ).toBe(true);
  });

  it("highlights keywords in text parts", () => {
    const parts = highlightTextParts("src/views/MyComponent.vue", "Component");
    expect(parts).toHaveLength(3);
    expect(parts[0]).toEqual({ text: "src/views/My", isMatch: false });
    expect(parts[1]).toEqual({ text: "Component", isMatch: true });
    expect(parts[2]).toEqual({ text: ".vue", isMatch: false });
  });

  it("safely handles empty content or empty keyword", () => {
    expect(searchContentMatches("", "foo").matches).toEqual([]);
    expect(searchContentMatches("abc", "").matches).toEqual([]);
    expect(highlightLineMatch("abc", "")).toEqual([
      { text: "abc", isMatch: false },
    ]);
  });
});
