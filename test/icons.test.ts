// Icon contract: every "evc-mesh/<name>" in src/ is declared in
// bb.branding.experimental_icons, its file exists, is monochrome and has no
// element or attribute BB's icon validator refuses.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkPluginIcons, iconReferences, svgViolations } from "./icons";

const root = resolve(__dirname, "..");

const GLYPH = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 12h16"/></svg>\n';

function fixture(icons: Record<string, string>, files: Record<string, string>, src: string): string {
  const dir = mkdtempSync(join(tmpdir(), "evc-mesh-icons-"));
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "icons"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fx", bb: { branding: { icon: "Zap", experimental_icons: icons } } }));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "icons", name), body);
  writeFileSync(join(dir, "src", "app.tsx"), src);
  return dir;
}

describe("plugin icons", () => {
  it("every evc-mesh/<name> in src/ is declared, exists and passes the validator", () => {
    const refs = iconReferences(root);
    // the Entire VC mark on the nav panel, the thread tab, the compose tab and Fleet Pulse
    expect(refs.map((r) => r.name)).toEqual(["evc", "evc", "evc", "evc"]);
    expect(checkPluginIcons(root)).toEqual([]);
  });

  it("message actions keep BB's own glyphs, not a plugin icon", () => {
    const app = readFileSync(join(root, "src", "app.tsx"), "utf8");
    const icons = [...app.matchAll(/messageAction\(\{[^}]*?\bicon: "([^"]+)"/g)].map((m) => m[1]);
    // names from bb 0.50.1's built-in icon set; an unknown name would be drawn as the branding icon
    expect(icons).toEqual(["ListTodo", "MessageSquarePlus", "FileText"]);
    for (const icon of icons) expect(icon).not.toContain("/");
  });

  it("a clean fixture passes (positive control)", () => {
    const dir = fixture({ ok: "./icons/ok.svg" }, { "ok.svg": GLYPH }, 'export const i = "evc-mesh/ok";\n');
    expect(checkPluginIcons(dir)).toEqual([]);
  });

  it("flags an undeclared name, a missing file, colour, style/script, oversize and a bad name (red fixture)", () => {
    const dir = fixture(
      {
        missing: "./icons/missing.svg",
        colored: "./icons/colored.svg",
        styled: "./icons/styled.svg",
        scripted: "./icons/scripted.svg",
        big: "./icons/big.svg",
        "Bad_Name": "./icons/ok.svg",
        escape: "./icons/../../outside.svg",
      },
      {
        "ok.svg": GLYPH,
        "colored.svg": GLYPH.replace('stroke="currentColor"', 'stroke="#ff0000"'),
        "styled.svg": GLYPH.replace("<path", '<style>path{fill:red}</style><path style="opacity:1"'),
        "scripted.svg": GLYPH.replace("<path", '<script>alert(1)</script><path onclick="x()"'),
        "big.svg": GLYPH.replace("<path", `<!-- ${"x".repeat(33 * 1024)} --><path`),
      },
      'export const a = "evc-mesh/missing";\nexport const b = "evc-mesh/undeclared";\n',
    );
    const errors = checkPluginIcons(dir).join("\n");
    expect(errors).toMatch(/src\/app\.tsx: "evc-mesh\/undeclared" is not declared/);
    expect(errors).toMatch(/experimental_icons\.missing: .*does not exist/);
    expect(errors).toMatch(/experimental_icons\.colored: .*not monochrome: #ff0000/);
    expect(errors).toMatch(/experimental_icons\.styled: .*<style> element/);
    expect(errors).toMatch(/experimental_icons\.styled: .*style attribute/);
    expect(errors).toMatch(/experimental_icons\.scripted: .*<script> element/);
    expect(errors).toMatch(/experimental_icons\.scripted: .*on\* handler attribute/);
    expect(errors).toMatch(/experimental_icons\.big: .*bytes > 32768/);
    expect(errors).toMatch(/experimental_icons\.Bad_Name: name must match/);
    expect(errors).toMatch(/experimental_icons\.escape: .*escapes the plugin directory/);
  });

  it("svgViolations flags external refs, url() and a wrong grid", () => {
    expect(svgViolations(GLYPH.replace("<path", '<use href="https://x.test/a.svg#p"/><path'))).toContain("external href https://x.test/a.svg#p");
    expect(svgViolations(GLYPH.replace('fill="none"', 'fill="url(https://x.test/p)"')).join()).toMatch(/url\(\) in an attribute value/);
    expect(svgViolations(GLYPH.replace('fill="none"', 'fill="url(#g)"')).join()).not.toMatch(/url\(\)/);
    expect(svgViolations(GLYPH, { viewBox: "0 0 16 16" })).toContain('viewBox is not "0 0 16 16"');
  });

  it("svgViolations reads single-quoted attributes too", () => {
    const single = GLYPH.replace(/="([^"]*)"/g, "='$1'");
    expect(svgViolations(single, { viewBox: "0 0 24 24" })).toEqual([]);
    expect(svgViolations(single.replace("<path", "<use href = 'https://x.test/a.svg#p'/><path"))).toContain("external href https://x.test/a.svg#p");
    expect(svgViolations(single.replace("<path", "<use xlink:href='//x.test/a.svg#p'/><path"))).toContain("external href //x.test/a.svg#p");
    expect(svgViolations(single.replace("stroke='currentColor'", "stroke='#ff0000'")).join()).toMatch(/not monochrome: #ff0000/);
    expect(svgViolations(single.replace("fill='none'", "fill='url(https://x.test/p)'")).join()).toMatch(/url\(\) in an attribute value/);
  });
});
