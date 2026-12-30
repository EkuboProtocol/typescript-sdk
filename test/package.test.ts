import { expect, test } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as sdk from "../src";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function run(command: string[], cwd: string) {
  const result = Bun.spawn(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    result.exited,
    new Response(result.stdout).text(),
    new Response(result.stderr).text(),
  ]);
  expect(code, `${command.join(" ")}\n${out}${err}`).toBe(0);
}

test("packed ESM package resolves declarations and preserves runtime exports", async () => {
  const consumer = mkdtempSync(join(tmpdir(), "ekubo-sdk-consumer-"));
  try {
    await run(["bun", "run", "build"], root);
    await run(
      ["npm", "pack", "--ignore-scripts", "--pack-destination", consumer],
      root,
    );
    // npm 11 and 12 report pack results in different JSON shapes. Check
    // the actual artifact in this test's empty destination directory.
    const packed = readdirSync(consumer).filter((file) =>
      file.endsWith(".tgz"),
    );
    expect(packed).toHaveLength(1);
    const installed = join(consumer, "node_modules", "@ekubo", "sdk");
    mkdirSync(installed, { recursive: true });
    await run(
      [
        "tar",
        "-xzf",
        join(consumer, packed[0]),
        "--strip-components=1",
        "-C",
        installed,
      ],
      consumer,
    );
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    writeFileSync(
      join(consumer, "consumer.ts"),
      'import { toSqrtRatio, EVM_MAX_TICK } from "@ekubo/sdk";\nconst ratio: bigint = toSqrtRatio(0, "starknet");\nconst tick: number = EVM_MAX_TICK;\n',
    );
    // All six consumers use --noEmit and read the same unpacked files.
    const checks: Promise<void>[] = [];
    for (const mode of ["node16", "nodenext", "bundler"]) {
      for (const skipLibCheck of [false, true]) {
        checks.push(
          run(
            [
              join(root, "node_modules", ".bin", "tsc"),
              "--noEmit",
              "--strict",
              "--target",
              "es2020",
              "--module",
              mode === "bundler" ? "esnext" : mode,
              "--moduleResolution",
              mode,
              "--skipLibCheck",
              String(skipLibCheck),
              "consumer.ts",
            ],
            consumer,
          ),
        );
      }
    }
    // Let every compiler finish before finally removes the shared files.
    for (const check of await Promise.allSettled(checks)) {
      if (check.status === "rejected") throw check.reason;
    }
    writeFileSync(
      join(consumer, "runtime.mjs"),
      `
import assert from "node:assert/strict";
import * as sdk from "@ekubo/sdk";
assert.deepEqual(Object.keys(sdk).sort(), ${JSON.stringify(Object.keys(sdk).sort())});
assert.equal(sdk.toSqrtRatio(0, "starknet"), 1n << 128n);
assert.equal(sdk.EVM_MAX_TICK, 88722835);
`,
    );
    await run(["node", "runtime.mjs"], consumer);
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
}, 120_000);
