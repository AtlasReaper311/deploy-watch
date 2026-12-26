import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.js";

// Pins the responses this Worker must keep producing from the shared
// worker-meta-kit modules. They held before the Worker moved onto the kit.

const ORIGIN = "https://status.atlas-systems.uk";
const call = (path, init, env = { CLOUDFLARE_API_TOKEN: "tok", DEPLOY_STATE: { get: async () => null } }) =>
  worker.fetch(new Request(`https://api.atlas-systems.uk${path}`, init), env, {});

test("an allowlisted origin gets the full CORS grant", async () => {
  const res = await call("/deploy-watch/health", { headers: { origin: ORIGIN } });
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(res.headers.get("access-control-allow-methods"), "GET, OPTIONS");
  assert.equal(res.headers.get("access-control-allow-headers"), "Accept, Content-Type");
  assert.equal(res.headers.get("access-control-max-age"), "86400");
  assert.equal(res.headers.get("vary"), "Origin");
});

test("unlisted and absent origins get Vary only", async () => {
  for (const origin of ["https://evil.example", "null", undefined]) {
    const res = await call("/deploy-watch/health", { headers: origin ? { origin } : {} });
    for (const h of ["access-control-allow-origin", "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age"]) {
      assert.equal(res.headers.get(h), null, `${origin}: ${h}`);
    }
    assert.equal(res.headers.get("vary"), "Origin");
  }
});

test("/deploy-watch/_meta response is unchanged", async () => {
  const res = await call("/deploy-watch/_meta");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  assert.equal((await res.json()).name, "deploy-watch");
});

test("/run keeps its 401 body and refuses anything but a Bearer token", async () => {
  const body = { ok: false, error: "missing or wrong Authorization: Bearer token" };
  for (const headers of [{}, { authorization: "Bearer wrong" }, { authorization: "tok" }, { authorization: "Basic tok" }]) {
    const res = await call("/deploy-watch/run", { headers });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), body);
  }
  const unset = await call("/deploy-watch/run", { headers: { authorization: "Bearer " } }, { DEPLOY_STATE: {} });
  assert.equal(unset.status, 401);
});
