// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Previous permission keys, shared by Agent bindings and distributed exposure. */
export const mergedFileMethods = {
  inspect: ["path_exists", "get_file_info", "list_directory"],
  write: ["write_file", "append_file"],
  transfer: ["copy_file", "move_file"],
};
