import Markdoc, { Tag, type RenderableTreeNode } from "@markdoc/markdoc";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Rendered } from "../load";
import type { Show } from "../options";
import { GLOSSARY, paliKeys, subset, type Glossary } from "../dpd";
import { cls, languages, tags } from "./walk";

const ASSETS = join(import.meta.dir, "..", "..", "assets");
const CSS = ["style.css", "web.css"].map((f) => readFileSync(join(ASSETS, f), "utf8")).join("\n");
const DPD_JS = readFileSync(join(ASSETS, "dpd.js"), "utf8");
const DPD: Glossary | undefined = existsSync(GLOSSARY) ? JSON.parse(readFileSync(GLOSSARY, "utf8")) : undefined;

/** Hover or tap a Pāli word for its DPD entry (assets/dpd.js), with this build's words only. */
function dictionary(chapters: Rendered[]) {
  if (!DPD) return "";
  const json = JSON.stringify(subset(DPD, paliKeys(chapters))).replace(/</g, "\\u003c");
  return `<div id="dpd-tip" role="tooltip" hidden></div>
<script type="application/json" id="dpd-data">${json}</script>
<script>
${DPD_JS}</script>`;
}

const LANG_TOGGLES = `<label><input type="checkbox" checked data-hide="pali"> Pāli</label>
  <label><input type="checkbox" checked data-hide="english"> English</label>`;

/** Top bar: Pāli/English toggles (bilingual builds) and the light/dark switch. */
const toggles = (both: boolean) => `<nav class="toggles">
  ${both ? LANG_TOGGLES : ""}
  <button type="button" id="theme" aria-label="Switch to dark" title="Switch to dark">
    <svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg>
    <svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>
  </button>
  <a class="study" href="https://study.jhana.info" aria-label="Sutta study site" title="Sutta study site">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5v13"/></svg>
  </a>
</nav>
<script>
document.querySelectorAll("nav.toggles input").forEach((box) =>
  box.addEventListener("change", () => document.body.classList.toggle("hide-" + box.dataset.hide, !box.checked)));
const root = document.documentElement, themeButton = document.getElementById("theme");
const dark = () => root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
// The icon follows the theme in CSS; only the words for screen readers and tooltips change here.
const label = () => {
  const to = dark() ? "Switch to light" : "Switch to dark";
  themeButton.setAttribute("aria-label", to);
  themeButton.title = to;
};
themeButton.addEventListener("click", () => {
  root.dataset.theme = dark() ? "light" : "dark";
  try { localStorage.setItem("theme", root.dataset.theme); } catch {}
  label();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", label);
label();
</script>`;

/** Applies a saved light/dark choice before the page paints. */
const THEME_HEAD = `<script>try { const t = localStorage.getItem("theme"); if (t) document.documentElement.dataset.theme = t; } catch {}</script>`;

const RUN_ON = new Set(["parajika", "sanghadisesa", "aniyata", "nissaggiya", "pacittiya", "patidesaniya", "sekhiya", "adhikarana-samatha", "conclusion"]);

export function chapterSections(chapters: Rendered[]) {
  return chapters.map(({ chapter, tree }) => {
    const cls = RUN_ON.has(chapter.slug) ? "chapter continue" : "chapter";
    return `<section class="${cls}" id="${chapter.slug}" data-title="${chapter.title}">\n${Markdoc.renderers.html(tree.children.map(defined))}\n</section>`;
  });
}

export function toHtml(chapters: Rendered[], show: Show, opts: { title: string; standalone?: boolean; embedCss?: boolean }) {
  const standalone = opts.standalone !== false;
  const both = show.pali && show.english;
  const lang = show.pali && !show.english ? "pi" : "en";
  const body = chapterSections(chapters).join("\n");
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${opts.title}</title>
${opts.embedCss === false ? "" : `<style>\n${CSS}</style>`}
${standalone ? THEME_HEAD : ""}
</head>
<body class="${both ? "both" : ""}">
${standalone ? toggles(both) : ""}
${body}
${standalone && show.pali ? dictionary(chapters) : ""}
</body>
</html>
`;
}

export { CSS };

/**
 * Prepares the render tree for HTML:
 * - Markdoc's renderer prints unset attributes as "undefined", so they are dropped;
 * - a bilingual passage whose Pāli and English have the same number of paragraphs is split into
 *   rows (Pāli paragraph | its English), so each pair starts level in the two-column grid.
 */
function defined(n: RenderableTreeNode): RenderableTreeNode {
  if (!Tag.isTag(n)) return n;
  const attributes = Object.fromEntries(Object.entries(n.attributes).filter(([, v]) => v !== undefined && v !== null));
  const kids = n.children.map(defined);
  if (cls(n, "passage")) {
    const out = new Tag(n.name, attributes, kids);
    const { pali, english } = languages(out);
    const [ps, es] = [pali && tags(pali.children), english && tags(english.children)];
    if (ps && es && ps.length > 1 && ps.length === es.length && pali!.children.length === ps.length && english!.children.length === es.length) {
      const rows = ps.map((p, i) => new Tag("div", { class: "row" }, [
        new Tag("div", pali!.attributes, [p]),
        new Tag("div", english!.attributes, [es[i]!]),
      ]));
      return new Tag(n.name, attributes, kids.flatMap((k) => (k === pali ? rows : k === english ? [] : [k])));
    }
    return out;
  }
  return new Tag(n.name, attributes, kids);
}
