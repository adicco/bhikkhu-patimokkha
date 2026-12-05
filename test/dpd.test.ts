import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bookKeys, DPD_DB, GLOSSARY, key, Resolver, WORD, type Glossary } from "../src/dpd";
import { loadChapters, render } from "../src/load";
import { showFor } from "../src/options";
import { toHtml } from "../src/writers/html";

const chapters = loadChapters();
const glossary: Glossary = JSON.parse(readFileSync(GLOSSARY, "utf8"));
const script = readFileSync(join(import.meta.dir, "..", "assets", "dpd.js"), "utf8");

describe("DPD lookups", () => {
  test("data/dpd.json has every Pāli word in the book (else run `bun run dpd`)", () => {
    const stale = [...bookKeys(chapters)].filter((k) => !glossary.w[k]);
    expect(stale).toEqual([]);
  });

  test("every headword a word points to is in the file", () => {
    const ids = Object.values(glossary.w).flatMap(([own, parts]) => [...own, ...(parts ?? []).flatMap(([, p]) => p)]);
    expect(ids.filter((id) => !glossary.h[id])).toEqual([]);
  });

  test("the page script finds and keys words as the build does", () => {
    const [, source, flags] = /const WORD = \/(.*)\/(\w*);/.exec(script)!;
    const sample = "Parisuddh’etth’āyasmanto, tañ-ca pan'eva ‘ti’ — saṅgha-kammaṁ 12.";
    const words = (re: RegExp) => [...sample.matchAll(re)].map(([w]) => w);
    expect(words(new RegExp(source!, flags))).toEqual(words(WORD));
    expect(words(WORD)).toEqual(["Parisuddh’etth’āyasmanto", "tañ-ca", "pan'eva", "ti", "saṅgha-kammaṁ"]);
    expect(script).toContain(`const key = (s) => s.normalize("NFC").toLowerCase().replace(/’/g, "'").replace(/ṁ/g, "ṃ");`);
    expect(key("Pan’evaṁ")).toBe("pan'evaṃ");
  });

  test("breaks words at the book's hyphens and elisions", () => {
    const forms = (k: string) => glossary.w[k]![1]!.map(([f]) => f);
    expect(forms("sampajāna-musāvāde")).toEqual(["sampajāna", "musāvāde"]);
    expect(forms("pan'eva")).toEqual(["pana", "eva"]);
    expect(forms("parisuddh'etth'āyasmanto")).toEqual(["parisuddhā", "ettha", "āyasmanto"]);
  });

  test("the HTML carries this build's words; EPUB and English-only builds carry none", () => {
    const title = "t";
    const both = toHtml(render(chapters, showFor("both")), showFor("both"), { title });
    expect(both).toContain('<div id="dpd-tip"');
    const data: Glossary = JSON.parse(/<script type="application\/json" id="dpd-data">(.*?)<\/script>/s.exec(both)![1]!);
    expect(data.w["sampajāna-musāvāde"]).toBeDefined();
    expect(Object.keys(data.w).length).toBeLessThanOrEqual(Object.keys(glossary.w).length);
    expect(toHtml(render(chapters, showFor("english")), showFor("english"), { title })).not.toContain("dpd-data");
    expect(toHtml(render(chapters, showFor("both")), showFor("both"), { title, standalone: false })).not.toContain("dpd-data");
  });

  test.skipIf(!existsSync(DPD_DB))("data/dpd.json is what the DPD database gives (else run `bun run dpd`)", () => {
    const r = new Resolver();
    for (const k of ["sampajāna-musāvāde", "pan'eva", "pāṭimokkhaṃ"]) expect(glossary.w[k]![0]).toEqual(r.headwords(r.entry(k)[0]).slice(0, 8).map((h) => h.id));
    r.close();
  });
});
