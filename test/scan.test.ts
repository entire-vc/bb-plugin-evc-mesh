// AC5: `experimental_scanPublicSdkOnly` must report 0 errors for this package.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { experimental_scanPublicSdkOnly } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { svgViolations } from "./icons";

// Public npm packages the plugin and its UI kit import on purpose.
const PUBLIC_ALLOW = [
  /^react(\/.*)?$/,
  /^react-dom(\/.*)?$/,
  /^@radix-ui\/react-[a-z-]+$/,
  /^class-variance-authority$/,
  /^clsx$/,
  /^tailwind-merge$/,
  /^zod(\/.*)?$/,
  // test-only devDependency used by the UI harness tests in test/
  /^@testing-library\/react$/,
];

function scan(root: string): { files: string[]; errors: string[] } {
  const r = experimental_scanPublicSdkOnly(root, { allow: PUBLIC_ALLOW });
  return {
    files: r.files,
    errors: [
      ...r.violations.map((v) => `${v.file}: ${v.specifier} (${v.reason})`),
      ...r.privateDependencies.map((d) => `package.json: private dependency ${d}`),
    ],
  };
}

describe("public SDK only", () => {
  it("the plugin imports only the public SDK and allowed public packages", () => {
    const r = scan(resolve(__dirname, ".."));
    expect(r.files).toEqual(expect.arrayContaining(["src/server.ts", "src/client/mesh-api.ts", "src/app.tsx", "src/ui/panel.tsx", "src/ui/thread.tsx", "src/ui/compose.tsx", "src/ui/fleet.tsx"]));
    console.log(`public-sdk scan: ${r.files.length} files, ${r.errors.length} errors`);
    expect(r.errors).toEqual([]);
    // the test-only allowance never reaches shipped code
    const shipped = r.files.filter((f) => f.startsWith("src/") || f.startsWith("components/") || f.startsWith("lib/"));
    expect(shipped.length).toBeGreaterThan(0);
    for (const f of shipped) expect(readFileSync(join(resolve(__dirname, ".."), f), "utf8")).not.toMatch(/@testing-library\//);
  });

  it("flags a private @bb import, an unlisted package and a private dependency (red fixture)", () => {
    const dir = mkdtempSync(join(tmpdir(), "evc-mesh-scan-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "bad", dependencies: { "@bb/server": "1.0.0" } }));
    writeFileSync(join(dir, "src", "server.ts"), 'import { db } from "@bb/server";\nimport x from "left-pad";\nexport { db, x };\n');
    const r = scan(dir);
    expect(r.errors.some((e) => e.startsWith("src/server.ts: @bb/server"))).toBe(true);
    expect(r.errors.some((e) => e.startsWith("src/server.ts: left-pad"))).toBe(true);
    expect(r.errors).toContain("package.json: private dependency @bb/server");
  });
});

describe("marketplace branding", () => {
  const root = resolve(__dirname, "..");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { bb: { branding: { icon: string } } };

  it("bb.branding.icon is a plugin-owned monochrome SVG", () => {
    const icon = manifest.bb.branding.icon;
    expect(icon).toBe("./assets/icon.svg");
    const svg = readFileSync(join(root, icon), "utf8");
    expect(svg).toMatch(/^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toMatch(/viewBox="0 0 24 24"/);
    // monochrome: every paint is currentColor or none, no scripts, no external refs
    const paints = [...svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)].map((m) => m[1]);
    expect(paints.length).toBeGreaterThan(0);
    expect(paints.every((p) => p === "currentColor" || p === "none")).toBe(true);
    expect(svg).not.toMatch(/<script|on[a-z]+=|href=|<image|style=/i);
    // the same rules as the experimental_icons glyphs, either quote style
    expect(svgViolations(svg)).toEqual([]);
  });
});
