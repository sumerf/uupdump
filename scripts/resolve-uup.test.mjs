import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";

const source = await readFile(new URL("./resolve-uup.mjs", import.meta.url), "utf8");
const getJsonSource = source.slice(source.indexOf("async function getJson("), source.indexOf("\nasync function findLatestBuild("));

function setup(results) {
  const waits = [];
  let calls = 0;
  const getJson = runInNewContext(`(${getJsonSource})`, {
    fetch: async () => {
      const result = results[calls++];
      if (result instanceof Error) throw result;
      return {
        ok: result === 200,
        status: result,
        body: { cancel: async () => {} },
        json: async () => ({ response: { success: true } })
      };
    },
    AbortSignal,
    console: { warn() {} },
    setTimeout: (callback, ms) => { waits.push(ms); callback(); }
  });
  return { getJson, waits, calls: () => calls };
}

test("retries 504 and 530 with backoff, then returns the API response", async () => {
  const mock = setup([504, 530, 200]);
  assert.equal((await mock.getJson("https://example.com")).success, true);
  assert.deepEqual(mock.waits, [5000, 10000]);
  assert.equal(mock.calls(), 3);
});

test("retries network failures and stops after five attempts", async () => {
  const mock = setup(Array.from({ length: 5 }, () => new Error("offline")));
  await assert.rejects(mock.getJson("https://example.com"), /after 5 attempts/);
  assert.equal(mock.calls(), 5);
  assert.deepEqual(mock.waits, [5000, 10000, 20000, 40000]);
});

test("does not retry non-transient HTTP failures", async () => {
  const mock = setup([400]);
  await assert.rejects(mock.getJson("https://example.com"), /failed 400/);
  assert.equal(mock.calls(), 1);
  assert.equal(mock.waits.length, 0);
});
