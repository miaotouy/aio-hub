// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DistilleryCookieCrypto } from "./cookie-crypto";
import {
  ProcessExecutionError,
  type CapturedProcess,
  type ProcessOptions,
  type ProcessOutput,
} from "../../background-runtime/host/process-runner";
const owners: DistilleryCookieCrypto[] = [];
const cleanup: Array<() => void> = [];
let tearingDown = false;
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const output = (values = ["enc:AA=="]): ProcessOutput => ({
  stdout: JSON.stringify({ ok: true, values }),
  stderr: "",
  exitCode: 0,
});
const make = (run: CapturedProcess) => {
  const owner = new DistilleryCookieCrypto("runtime", run, "host-resources");
  owners.push(owner);
  return owner;
};
function controlled() {
  const children: Array<{ options: ProcessOptions; finish(): void }> = [];
  const run = vi.fn<CapturedProcess>(
    (_exe, _args, options) =>
      new Promise((resolve) => {
        const finish = () => resolve(output());
        children.push({ options, finish });
        cleanup.push(finish);
        if (tearingDown) finish();
      })
  );
  return { owner: make(run), children, run };
}
afterEach(async () => {
  tearingDown = true;
  for (const finish of cleanup.splice(0)) finish();
  await Promise.all(owners.splice(0).map((owner) => owner.shutdown()));
  tearingDown = false;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
// The accepted operation is an immutable batch; credential envs and argv never carry its contents.
it("freezes accepted batches, serializes providers and limits outstanding operations", async () => {
  vi.stubEnv("AIO_COOKIE_TEST_SECRET", "fixture-env-value");
  const { owner, run, children } = controlled();
  const values = ["fixture-before"];
  const first = owner.encrypt(values);
  values[0] = "fixture-after";
  const rest = Array.from({ length: 7 }, () => owner.encrypt(["queued"]));
  await expect(owner.encrypt(["overflow"])).rejects.toMatchObject({
    code: "DISTILLERY_CRYPTO_BUSY",
  });
  await tick();
  expect(children).toHaveLength(1);
  const [exe, args, options] = run.mock.calls[0];
  expect(JSON.parse(options.input as string)).toEqual({
    action: "encrypt",
    values: ["fixture-before"],
  });
  expect(args).toEqual([
    path.join("runtime", "distillery-cookie-crypto-worker.cjs"),
    path.join("host-resources", "native-runtime/knowledge-addon.node"),
  ]);
  expect([exe, ...args].join(" ")).not.toContain("fixture-before");
  expect(options).toMatchObject({ inheritEnv: false, ownedProcessTree: true });
  expect(options.env).not.toHaveProperty("AIO_COOKIE_TEST_SECRET");
  expect(Object.keys(options.env!)).not.toContain("HTTP_PROXY");
  children[0].finish();
  expect(await first).toEqual(["enc:AA=="]);
  for (let i = 1; i <= rest.length; i++) {
    await tick();
    expect(children).toHaveLength(i + 1);
    children[i].finish();
    await rest[i - 1];
  }
});
// Never allow native fallback text, partial replies or native diagnostics to masquerade as accepted encryption.
it("rejects plaintext and malformed replies while preserving legitimate empty decryptions", async () => {
  const run = vi.fn<CapturedProcess>();
  const owner = make(run);
  for (const response of [
    output(["plain:fixture-secret"]),
    output([]),
    { ...output(), stdout: "fixture-secret" },
    { ...output(), exitCode: 1 },
    {
      ...output(),
      stdout: JSON.stringify({ ok: false, message: "fixture-secret" }),
    },
  ]) {
    run.mockResolvedValueOnce(response);
    const error = await owner.encrypt(["fixture-secret"]).catch((e) => e);
    expect(error).toMatchObject({ code: "DISTILLERY_CRYPTO_FAILED" });
    expect(error.message).not.toContain("fixture-secret");
  }
  run.mockRejectedValueOnce(
    new ProcessExecutionError("PROCESS_FAILED", "fixture-secret")
  );
  await expect(
    owner.encrypt(["fixture-secret"], undefined, true)
  ).rejects.toMatchObject({ code: "DISTILLERY_CRYPTO_FAILED" });
  expect(
    JSON.parse(run.mock.calls[run.mock.calls.length - 1]![2].input as string)
  ).toMatchObject({
    existingKey: true,
  });
  run.mockRejectedValueOnce(
    new ProcessExecutionError("PROCESS_FAILED", "fixture-secret")
  );
  await expect(owner.decrypt(["enc:AA=="])).rejects.toMatchObject({
    code: "DISTILLERY_CRYPTO_FAILED",
  });
  run.mockResolvedValueOnce(output(["", "legacy", "enc:literal"]));
  expect(
    await owner.decrypt(["plain:", "legacy", "plain:enc:literal"])
  ).toEqual(["", "legacy", "enc:literal"]);
  await expect(owner.encrypt(Array(20001).fill("value"))).rejects.toMatchObject(
    { code: "DISTILLERY_CRYPTO_INVALID" }
  );
});
// Aborting the logical operation must not release a provider slot before its process tree is physically gone.
it("waits for physical cleanup before settling a cancellation or starting the next provider", async () => {
  const { owner, children } = controlled();
  const controller = new AbortController();
  let settled = false;
  const first = owner
    .encrypt(["first"], controller.signal)
    .catch((error) => error)
    .finally(() => {
      settled = true;
    });
  const second = owner.encrypt(["second"]);
  await tick();
  controller.abort(Error("fixture-cancelled"));
  await tick();
  expect(children[0].options.signal!.aborted).toBe(true);
  expect(settled).toBe(false);
  expect(children).toHaveLength(1);
  children[0].finish();
  expect((await first).message).toBe("fixture-cancelled");
  await tick();
  expect(children).toHaveLength(2);
  children[1].finish();
  expect(await second).toEqual(["enc:AA=="]);
});
// Waiting consumes the original deadline; already-expired queued work must never create a provider process.
it("counts queue time in the deadline and can serve new work after a timed-out provider is reaped", async () => {
  vi.useFakeTimers();
  const { owner, children } = controlled();
  let settled = false;
  const first = owner
    .encrypt(["first"])
    .catch((e) => e)
    .finally(() => {
      settled = true;
    });
  const queued = owner.encrypt(["queued"]).catch((e) => e);
  await tick();
  await vi.advanceTimersByTimeAsync(30000);
  expect(children[0].options.signal!.aborted).toBe(true);
  expect(settled).toBe(false);
  expect(await queued).toMatchObject({ code: "DISTILLERY_CRYPTO_TIMEOUT" });
  expect(children).toHaveLength(1);
  children[0].finish();
  expect(await first).toMatchObject({ code: "DISTILLERY_CRYPTO_TIMEOUT" });
  expect(children).toHaveLength(1);
  const fresh = owner.encrypt(["fresh"]);
  await tick();
  children[1].finish();
  expect(await fresh).toEqual(["enc:AA=="]);
});
it("drains active native work during shutdown and revokes queued and future operations", async () => {
  const { owner, children } = controlled();
  const first = owner.decrypt(["enc:AA=="]).catch((e) => e);
  const queued = owner.encrypt(["queued"]).catch((e) => e);
  await tick();
  let closed = false;
  const shuttingDown = owner.shutdown().then(() => {
    closed = true;
  });
  await tick();
  expect(closed).toBe(false);
  expect(children[0].options.signal!.aborted).toBe(true);
  children[0].finish();
  await shuttingDown;
  expect(await first).toMatchObject({ code: "DISTILLERY_CRYPTO_CLOSED" });
  expect(await queued).toMatchObject({ code: "DISTILLERY_CRYPTO_CLOSED" });
  await expect(owner.encrypt([])).rejects.toMatchObject({
    code: "DISTILLERY_CRYPTO_CLOSED",
  });
  expect(children).toHaveLength(1);
});

// Cross-window invalidation fanout must share the credential process while returned arrays remain independent.
it("coalesces identical unscoped decryptions and keeps scoped cancellation independent", async () => {
  const { owner, run, children } = controlled();
  const shared = Array.from({ length: 12 }, () => owner.decrypt(["enc:AA=="]));
  const scoped = owner.decrypt(["enc:AA=="], new AbortController().signal);
  await tick();
  expect(run).toHaveBeenCalledTimes(1);
  children[0].finish();
  const results = await Promise.all(shared);
  results[0][0] = "changed by caller";
  expect(results[1]).toEqual(["enc:AA=="]);
  await tick();
  expect(run).toHaveBeenCalledTimes(2);
  children[1].finish();
  await scoped;
  const fresh = owner.decrypt(["enc:AA=="]);
  await tick();
  expect(run).toHaveBeenCalledTimes(3);
  children[2].finish();
  await fresh;
});

it("holds restore admission until a cancelled credential provider physically settles and freezes new batches", async () => {
  const { owner, children } = controlled(),
    controller = new AbortController();
  const pending = owner.encrypt(["fixture-secret"], controller.signal),
    checked = expect(pending).rejects.toThrow("cancelled");
  await tick();
  controller.abort(Error("cancelled"));
  await expect(
    owner.withRepositoryRestore(async () => {})
  ).rejects.toMatchObject({ code: "REPOSITORY_DISTILLERY_ACTIVE" });
  children[0].finish();
  await checked;
  await owner.withRepositoryRestore(async () => {
    await expect(owner.encrypt(["fixture-next"])).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    await expect(owner.decrypt(["enc:AA=="])).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
  });
});
