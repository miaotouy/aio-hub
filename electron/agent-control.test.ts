import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { AgentControl } from "./agent-control";
import { discover, main, send } from "../scripts/agent-control/cli";
import type {
  ControlDelivery,
  ControlManifest,
  ControlReply,
} from "../src/services/agent-control/protocol";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture(
  devBuild = false,
  handle?: (window: string, request: ControlDelivery) => Promise<ControlReply>
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-control-test-"));
  cleanups.push(async () => {
    const target = path.resolve(root);
    if (
      !target.startsWith(path.resolve(os.tmpdir()) + path.sep) ||
      !path.basename(target).startsWith("aiohub-control-test-")
    )
      throw new Error("unexpected temporary cleanup path");
    await fs.rm(target, { recursive: true, force: true });
  });
  let control: AgentControl;
  const delivered: ControlDelivery[] = [];
  control = new AgentControl(
    root,
    {
      devBuild,
      windows: () => ["main", "tool"],
      status: () => {},
      deliver: (window, _event, payload) => {
        const request = payload as ControlDelivery;
        delivered.push(request);
        queueMicrotask(async () => {
          const reply = handle
            ? await handle(window, request)
            : { ok: true as const, result: { op: request.command.op, window } };
          control.reply(window, request.id, reply);
        });
        return true;
      },
    },
    path.join(root, "discovery")
  );
  cleanups.push(() => control.stop());
  const manifest = async () =>
    JSON.parse(
      await fs.readFile(path.join(root, "control.json"), "utf8")
    ) as ControlManifest;
  return { root, control, manifest, delivered };
}
function raw(
  endpoint: string,
  text: string
): Promise<{ ok: boolean; error: { code: string } }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error("timeout"));
    });
    let data = "";
    socket.on("connect", () => socket.write(text));
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      data += chunk;
      if (data.includes("\n")) {
        resolve(JSON.parse(data));
        socket.end();
      }
    });
  });
}
describe("production local control transport", () => {
  it("writes the selected window's paged PNG and preserves an existing output", async () => {
    const encoded =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXFEAAAAASUVORK5CYII=";
    const png = Buffer.from(encoded, "base64");
    const crop = { x: 10, y: 20, width: 1, height: 1 };
    const viewport = { width: 800, height: 600 };
    const handle = vi.fn(
      async (
        window: string,
        { id, command }: ControlDelivery
      ): Promise<ControlReply> => {
        if (command.op === "shot-page")
          return {
            ok: true,
            result: {
              id: command.ref,
              chunks: [encoded.slice(16)],
              next: null,
            },
          };
        const data = await fixtureControl.control.captureViewport(
          window,
          id,
          async () => encoded
        );
        return {
          ok: true,
          result: {
            id,
            chunks: [data.slice(0, 16)],
            next: 16,
            kind: "element",
            width: 1,
            height: 1,
            viewport,
            crop,
            pixelCrop: crop,
            scale: { x: 1, y: 1 },
          },
        };
      }
    );
    const fixtureControl = await fixture(true, handle);
    const { root, control } = fixtureControl;
    await control.initialize();
    control.ready("tool");
    const output = path.join(root, "element.png");
    const args = [
      "screenshot",
      "--data-dir",
      root,
      "--window",
      "tool",
      "--out",
      output,
      "--selector",
      ".panel",
      "--mask",
      ".sensitive, #private",
    ];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await main(args);
      expect(
        handle.mock.calls.map(([window, request]) => [window, request.command])
      ).toEqual([
        [
          "tool",
          {
            op: "screenshot",
            selector: ".panel",
            mask: ".sensitive, #private",
          },
        ],
        [
          "tool",
          { op: "shot-page", ref: handle.mock.calls[0][1].id, offset: 16 },
        ],
      ]);
      expect(await fs.readFile(output)).toEqual(png);
      expect(JSON.parse(log.mock.calls[0][0])).toEqual({
        saved: output,
        width: 1,
        height: 1,
        kind: "element",
        viewport,
        crop,
        pixelCrop: crop,
        scale: { x: 1, y: 1 },
        bytes: png.length,
      });
      await fs.writeFile(output, "preserve this file");
      await expect(main(args)).rejects.toThrow("输出已存在");
      expect(await fs.readFile(output, "utf8")).toBe("preserve this file");
    } finally {
      log.mockRestore();
    }
  });

  it("only lets the ready target window capture once for an active screenshot command", async () => {
    const received: ControlDelivery[] = [];
    let finish!: (reply: ControlReply) => void;
    const { control, manifest } = await fixture(true, (_window, request) => {
      received.push(request);
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    await control.initialize();
    control.ready("tool");
    control.ready("main");
    const target = await manifest();
    const capture = vi.fn(async () => "png");
    await expect(
      control.captureViewport("tool", "unknown", capture)
    ).rejects.toThrow();
    const state = send(target, { op: "state" }, "tool");
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await expect(
      control.captureViewport("tool", received[0].id, capture)
    ).rejects.toThrow();
    finish({ ok: true, result: null });
    await state;

    const screenshot = send(target, { op: "screenshot" }, "tool");
    await vi.waitFor(() => expect(received).toHaveLength(2));
    const { id } = received[1];
    await expect(
      control.captureViewport("main", id, capture)
    ).rejects.toThrow();
    await expect(control.captureViewport("tool", id, capture)).resolves.toBe(
      "png"
    );
    await expect(
      control.captureViewport("tool", id, capture)
    ).rejects.toThrow();
    finish({ ok: true, result: null });
    await screenshot;
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("forwards scoped observation pages and mouse commands from the CLI to the selected window", async () => {
    const { root, control, delivered } = await fixture(true);
    await control.initialize();
    control.ready("tool");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const op of ["observe", "hover", "contextmenu", "wait"]) {
        const options =
          op === "observe"
            ? ["--limit", "20", "--offset", "40"]
            : [
                "--css",
                "button",
                ...(op === "wait" ? ["--timeout", "800"] : []),
              ];
        await main([
          op,
          "--data-dir",
          root,
          "--window",
          "tool",
          "--scope",
          ".workspace",
          ...options,
        ]);
        expect(delivered.at(-1)?.command).toEqual({
          op,
          scope: ".workspace",
          ...(op === "observe"
            ? { limit: 20, offset: 40 }
            : { css: "button", ...(op === "wait" ? { timeoutMs: 800 } : {}) }),
        });
        expect(JSON.parse(log.mock.calls.at(-1)![0])).toMatchObject({
          ok: true,
          result: { op, window: "tool" },
        });
      }
    } finally {
      log.mockRestore();
    }
  });
  it("only reads the selected PID's discovery descriptor", async () => {
    const { control, root, manifest } = await fixture(true);
    await control.initialize();
    const directory = path.join(root, "discovery");
    const selected = await manifest();
    const unrelated = 1 === selected.pid ? 2 : 1;
    const descriptor = path.join(directory, `${unrelated}.json`);
    // An unrelated descriptor must never even be read for a targeted request.
    await fs.writeFile(
      descriptor,
      JSON.stringify({ ...selected, pid: unrelated })
    );
    const read = vi.spyOn(fs, "readFile");
    const probe = vi.spyOn(process, "kill");
    try {
      expect(await discover(directory, String(selected.pid))).toEqual([
        selected,
      ]);
      expect(read.mock.calls.map(([file]) => file)).toEqual([
        path.join(directory, `${selected.pid}.json`),
      ]);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      probe.mockRestore();
      read.mockRestore();
    }
  });
  it("keeps development control available without changing the saved preference", async () => {
    const { control, root, manifest } = await fixture(true);
    const settings = path.join(root, "control-settings.json");
    await fs.writeFile(settings, JSON.stringify({ enabled: false }));
    await control.initialize();
    const first = await manifest();
    expect(await control.configure(false)).toMatchObject({
      enabled: true,
      devBuild: true,
    });
    expect(await manifest()).toEqual(first);
    expect(JSON.parse(await fs.readFile(settings, "utf8")).enabled).toBe(false);
  });
  it("starts disabled, routes to ready windows and rotates connection identity on re-enable", async () => {
    const { control, manifest } = await fixture();
    await control.initialize();
    expect(control.status().enabled).toBe(false);
    await control.configure(true);
    const first = await manifest();
    expect(await send(first, { op: "state" })).toMatchObject({
      ok: false,
      error: { code: "WINDOW_NOT_READY" },
    });
    control.ready("tool");
    expect(await send(first, { op: "state" }, "tool")).toEqual({
      ok: true,
      result: { op: "state", window: "tool" },
    });
    const forged = await raw(
      first.endpoint,
      JSON.stringify({ token: "wrong", command: { op: "windows" } }) + "\n"
    );
    expect(forged.error.code).toBe("CONTROL_UNAVAILABLE");
    await control.configure(false);
    await expect(send(first, { op: "state" })).rejects.toThrow(/连接/);
    await control.configure(true);
    const second = await manifest();
    expect(second.token).not.toBe(first.token);
    expect(second.endpoint).not.toBe(first.endpoint);
  });
  it("rejects oversized frames before waiting for a newline and reports malformed requests", async () => {
    const { control, manifest } = await fixture();
    await control.configure(true);
    const m = await manifest();
    expect((await raw(m.endpoint, "{bad-json}\n")).error.code).toBe(
      "INVALID_REQUEST"
    );
    expect((await raw(m.endpoint, "x".repeat(256 * 1024 + 1))).error.code).toBe(
      "REQUEST_TOO_LARGE"
    );
  });
  it("restores the opt-in setting with a new session after restarting the host", async () => {
    const { control, root, manifest } = await fixture();
    await control.configure(true);
    const first = await manifest();
    await control.stop();
    await control.initialize();
    expect(control.status().enabled).toBe(true);
    expect((await manifest()).token).not.toBe(first.token);
    expect(
      JSON.parse(
        await fs.readFile(path.join(root, "control-settings.json"), "utf8")
      ).enabled
    ).toBe(true);
  });
});
