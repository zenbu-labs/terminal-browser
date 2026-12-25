import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { browserDependencies, dependenciesFor, missingLibraries, packagesFor } from "../src/browser-dependencies.ts";

const dist = path.resolve(import.meta.dirname, "../electron/dist");

function docker(...args) {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

for (const [image, manifest] of browserDependencies) {
  console.log(`Checking ${image} on ${process.arch}`);
  const container = docker("run", "--rm", "-d", "-v", `${dist}:/browser:ro`, image, "sleep", "infinity");
  const run = (...args) => docker("exec", "-e", "LC_ALL=C", "-e", "DEBIAN_FRONTEND=noninteractive", container, ...args);
  try {
    const release = run("cat", "/etc/os-release");
    assert.equal(dependenciesFor(release), manifest, release);
    const missing = missingLibraries(run("ldd", "/browser/pixel"));
    const packages = packagesFor(missing, release);
    assert.ok(packages, `Check the manifest for ${image}: ${missing.join(", ")}`);
    run("apt-get", "update", "-qq");
    run("apt-get", "install", "-y", "--no-install-recommends", ...packages);
    const version = run("env", "ELECTRON_RUN_AS_NODE=1", "/browser/pixel", "-p", "process.versions.electron");
    assert.equal(version, run("cat", "/browser/version"));
    run("apt-get", "install", "-y", "--no-install-recommends", ...manifest.packages);
    const files = run("sh", "-c", "ls -1 /browser/pixel /browser/chrome_crashpad_handler /browser/*.so*");
    for (const file of files.split("\n")) {
      const output = run("ldd", file);
      assert.doesNotMatch(output, /not found/, file);
    }
  } finally {
    docker("rm", "-f", container);
  }
}
