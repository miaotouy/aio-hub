// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export class RepositoryOwnerError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "RepositoryOwnerError";
  }
}
/** An owner keeps its accepted resources until physical completion and freezes new activity through restore. */
export class RepositoryOwnerScope {
  private restoring = false;
  constructor(
    private hasWork: () => boolean,
    private code: string,
    private message: string
  ) {}
  assertAvailable() {
    if (this.restoring)
      throw new RepositoryOwnerError(
        "REPOSITORY_RESTORING",
        "配置归档正在恢复，请等待完成后重试"
      );
  }
  async restore<T>(action: () => Promise<T>): Promise<T> {
    this.assertAvailable();
    if (this.hasWork()) throw new RepositoryOwnerError(this.code, this.message);
    this.restoring = true;
    try {
      return await action();
    } finally {
      this.restoring = false;
    }
  }
}
