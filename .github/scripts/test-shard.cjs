// Prints the packages one shard of the Test job runs: `node test-shard.cjs <shard> <total>
// [package...]`. No packages means every package the Test job covers. Packages are spread by
// their number of test files, heaviest first, onto the lightest shard.
const fs = require("node:fs");
const path = require("node:path");
const { readWorkspace } = require("./ci-changes.cjs");

const OWN_TEST_JOB = new Set(["t3", "@t3tools/web", "@t3tools/monorepo"]);
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

function countTestFiles(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countTestFiles(full);
    else if (TEST_FILE.test(entry.name)) count += 1;
  }
  return count;
}

function shardPackages(shard, total, requested) {
  const wanted = requested.length > 0 ? new Set(requested) : null;
  const packages = readWorkspace()
    .filter((pkg) => (wanted ? wanted.has(pkg.name) : pkg.hasTest && !OWN_TEST_JOB.has(pkg.name)))
    .map((pkg) => ({ name: pkg.name, weight: countTestFiles(pkg.dir) }))
    .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  const shards = Array.from({ length: total }, () => ({ weight: 0, names: [] }));
  for (const pkg of packages) {
    const lightest = shards.reduce((min, each) => (each.weight < min.weight ? each : min));
    lightest.weight += pkg.weight;
    lightest.names.push(pkg.name);
  }
  return shards[shard - 1].names;
}

if (require.main === module) {
  const [shard, total, ...requested] = process.argv.slice(2);
  console.log(shardPackages(Number(shard), Number(total), requested).join(" "));
}

module.exports = { shardPackages };
