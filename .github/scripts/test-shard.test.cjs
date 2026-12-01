const assert = require("node:assert/strict");
const test = require("node:test");

const { readWorkspace } = require("./ci-changes.cjs");
const { shardPackages } = require("./test-shard.cjs");

test("two shards run every package of the Test job once", () => {
  const first = shardPackages(1, 2, []);
  const second = shardPackages(2, 2, []);
  const expected = readWorkspace()
    .filter((pkg) => pkg.hasTest && !["t3", "@t3tools/web", "@t3tools/monorepo"].includes(pkg.name))
    .map((pkg) => pkg.name);
  assert.deepEqual([...first, ...second].sort(), expected.sort());
  assert.ok(first.length > 0 && second.length > 0);
});

test("shards split only the packages a change names, and may get none", () => {
  assert.deepEqual(
    [
      ...shardPackages(1, 2, ["@t3tools/shared", "@t3tools/contracts"]),
      ...shardPackages(2, 2, ["@t3tools/shared", "@t3tools/contracts"]),
    ].sort(),
    ["@t3tools/contracts", "@t3tools/shared"],
  );
  assert.equal(
    shardPackages(1, 2, ["@t3tools/shared"]).length +
      shardPackages(2, 2, ["@t3tools/shared"]).length,
    1,
  );
});
