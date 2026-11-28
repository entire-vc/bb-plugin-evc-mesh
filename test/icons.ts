// Checks the plugin's own icon vocabulary (`bb.branding.experimental_icons`)
// against the rules BB applies at load (bb-guide quickstart.md, bb 0.50.1),
// plus our stricter house rules: 24×24 glyph grid, monochrome currentColor,
// no `style` attribute. Every `"evc-mesh/<name>"` written in src/ must be a
// declared entry whose file exists and passes these checks.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

export const PLUGIN_ID = "evc-mesh";
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_ENTRIES = 64;
const MAX_BYTES = 32 * 1024;
const FORBIDDEN_ELEMENTS = ["script", "handler", "listener", "iframe", "foreignObject", "image", "video", "audio", "a", "style"];

/** Every `name=value` attribute in the SVG, single- or double-quoted. */
function attributes(svg: string): { name: string; value: string }[] {
  return [...svg.matchAll(/\s([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => ({ name: m[1], value: m[2] ?? m[3] }));
}

/** Problems in one SVG body; empty when it is a clean monochrome shape. */
export function svgViolations(svg: string, opts: { viewBox?: string } = {}): string[] {
  const errors: string[] = [];
  const attrs = attributes(svg);
  if (!/^<svg\s[^>]*xmlns\s*=\s*(["'])http:\/\/www\.w3\.org\/2000\/svg\1/.test(svg)) errors.push("root is not an <svg> in the SVG namespace");
  if (opts.viewBox && !attrs.some((a) => a.name === "viewBox" && a.value === opts.viewBox)) errors.push(`viewBox is not "${opts.viewBox}"`);
  if (/<!DOCTYPE|<\?/i.test(svg)) errors.push("doctype or processing instruction");
  for (const el of FORBIDDEN_ELEMENTS) if (new RegExp(`<${el}[\\s>/]`, "i").test(svg)) errors.push(`<${el}> element`);
  if (/<[A-Za-z_][\w.-]*:[\w.-]+/.test(svg)) errors.push("element outside the SVG namespace");
  if (/\son[a-z]+\s*=/i.test(svg)) errors.push("on* handler attribute");
  if (/\sstyle\s*=/i.test(svg)) errors.push("style attribute");
  if (/\sxml:base\s*=/i.test(svg)) errors.push("xml:base");
  const paints: string[] = [];
  for (const { name, value } of attrs) {
    const key = name.toLowerCase();
    if ((key === "href" || key === "xlink:href") && !value.startsWith("#")) errors.push(`external href ${value}`);
    if (value.includes("\\")) errors.push("backslash in an attribute value");
    for (const f of value.matchAll(/(url|src|image|image-set)\(\s*['"]?([^)'"]*)/gi)) if (!(f[1].toLowerCase() === "url" && f[2].startsWith("#"))) errors.push(`${f[1]}() in an attribute value`);
    if (key === "fill" || key === "stroke") paints.push(value);
  }
  if (paints.length === 0) errors.push("no fill/stroke paint declared");
  const colored = paints.filter((p) => p !== "currentColor" && p !== "none");
  if (colored.length > 0) errors.push(`not monochrome: ${[...new Set(colored)].join(", ")}`);
  return errors;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(p);
  }
  return out;
}

/** Every `"<pluginId>/<name>"` glyph written in the plugin's src/, with its file. */
export function iconReferences(root: string, pluginId = PLUGIN_ID): { name: string; file: string }[] {
  const re = new RegExp(`["'\`]${pluginId}/([^"'\`\\s]+)["'\`]`, "g");
  const refs: { name: string; file: string }[] = [];
  for (const file of walk(join(root, "src"))) {
    for (const m of readFileSync(file, "utf8").matchAll(re)) refs.push({ name: m[1], file: relative(root, file) });
  }
  return refs;
}

/** All problems with the declared icons and the references to them; empty when clean. */
export function checkPluginIcons(root: string, pluginId = PLUGIN_ID): string[] {
  const errors: string[] = [];
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { bb?: { branding?: { experimental_icons?: Record<string, string> } } };
  const icons = manifest.bb?.branding?.experimental_icons ?? {};
  const names = Object.keys(icons);
  if (names.length > MAX_ENTRIES) errors.push(`experimental_icons: ${names.length} entries > ${MAX_ENTRIES}`);
  for (const name of names) {
    const where = `experimental_icons.${name}`;
    if (!NAME_RE.test(name)) errors.push(`${where}: name must match ${NAME_RE}`);
    const rel = icons[name];
    if (typeof rel !== "string" || !rel.startsWith("./") || !rel.endsWith(".svg")) {
      errors.push(`${where}: path must be a plugin-relative ./….svg`);
      continue;
    }
    const abs = resolve(root, rel);
    if (!abs.startsWith(resolve(root) + sep)) {
      errors.push(`${where}: ${rel} escapes the plugin directory`);
      continue;
    }
    if (!existsSync(abs)) {
      errors.push(`${where}: ${rel} does not exist`);
      continue;
    }
    const size = statSync(abs).size;
    if (size > MAX_BYTES) errors.push(`${where}: ${rel} is ${size} bytes > ${MAX_BYTES}`);
    for (const v of svgViolations(readFileSync(abs, "utf8"), { viewBox: "0 0 24 24" })) errors.push(`${where}: ${rel}: ${v}`);
  }
  for (const ref of iconReferences(root, pluginId)) {
    if (!Object.hasOwn(icons, ref.name)) errors.push(`${ref.file}: "${pluginId}/${ref.name}" is not declared in bb.branding.experimental_icons`);
  }
  return errors;
}
