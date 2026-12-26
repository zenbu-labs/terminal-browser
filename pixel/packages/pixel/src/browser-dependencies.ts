function manifest(suffix: "" | "t64") {
  const libraries: Record<string, string> = {
    "libnspr4.so": "libnspr4", "libplds4.so": "libnspr4", "libplc4.so": "libnspr4",
    "libnss3.so": "libnss3", "libnssutil3.so": "libnss3", "libsmime3.so": "libnss3", "libssl3.so": "libnss3",
    "libasound.so.2": "libasound2" + suffix, "libgtk-3.so.0": "libgtk-3-0" + suffix,
    "libatk-1.0.so.0": "libatk1.0-0" + suffix, "libatk-bridge-2.0.so.0": "libatk-bridge2.0-0" + suffix,
    "libatspi.so.0": "libatspi2.0-0" + suffix, "libcups.so.2": "libcups2" + suffix,
    "libglib-2.0.so.0": "libglib2.0-0" + suffix, "libgobject-2.0.so.0": "libglib2.0-0" + suffix,
    "libgio-2.0.so.0": "libglib2.0-0" + suffix, "libdbus-1.so.3": "libdbus-1-3",
    "libgbm.so.1": "libgbm1", "libdrm.so.2": "libdrm2", "libX11.so.6": "libx11-6",
    "libXcomposite.so.1": "libxcomposite1", "libXdamage.so.1": "libxdamage1", "libXext.so.6": "libxext6",
    "libXfixes.so.3": "libxfixes3", "libXrandr.so.2": "libxrandr2", "libxcb.so.1": "libxcb1",
    "libxkbcommon.so.0": "libxkbcommon0", "libpango-1.0.so.0": "libpango-1.0-0", "libcairo.so.2": "libcairo2",
    "libatomic.so.1": "libatomic1", "libexpat.so.1": "libexpat1", "libudev.so.1": "libudev1",
    "libgdk-3.so.0": "libgtk-3-0" + suffix, "libgmodule-2.0.so.0": "libglib2.0-0" + suffix,
  };
  return { libraries, packages: [...new Set(Object.values(libraries))] };
}

const standard = manifest("");
const time64 = manifest("t64");

export const browserDependencies = new Map([
  ["ubuntu:22.04", standard],
  ["ubuntu:24.04", time64],
  ["ubuntu:26.04", time64],
  ["debian:12", standard],
  ["debian:13", time64],
]);

export function dependenciesFor(release: string) {
  const id = /^ID=["']?([\w-]+)["']?$/m.exec(release)?.[1];
  const version = /^VERSION_ID=["']?([\d.]+)["']?$/m.exec(release)?.[1];
  return browserDependencies.get(`${id}:${version}`);
}

export function packagesFor(libraries: string[], release: string): string[] | undefined {
  const manifest = dependenciesFor(release);
  if (!manifest || !libraries.length || libraries.some(lib => !Object.hasOwn(manifest.libraries, lib))) return;
  return [...new Set(libraries.map(lib => manifest.libraries[lib]))];
}

export function missingLibraries(output: string): string[] {
  return [...new Set(Array.from(output.matchAll(/^\s*(\S+) => not found/gm), match => match[1]))];
}
