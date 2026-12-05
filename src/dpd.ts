#!/usr/bin/env bun
/**
 * The Digital Pāḷi Dictionary (DPD) for the HTML build's word lookups.
 *
 *   bun run dpd              # data/dpd.json from DPD_DB (default ~/Downloads/dpd.db)
 *
 * The build reads data/dpd.json, not the database, so it needs no DPD at hand (the Docker image
 * has none) and the HTML stays reproducible. Run it again after a content change;
 * `bun test` fails while a Pāli word in the text has no entry in the file.
 *
 * `Resolver` is also what `bun run check` uses to decide whether a word is in DPD, so the report
 * and the lookups agree.
 */
import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Tag, type RenderableTreeNode } from "@markdoc/markdoc";
import { loadChapters, render, type Chapter, type Rendered } from "./load";

export const DPD_DB = process.env.DPD_DB ?? join(homedir(), "Downloads", "dpd.db");
export const GLOSSARY = join(import.meta.dir, "..", "data", "dpd.json");

/** A Pāli word as the reader sees it: letters, joined by the book's hyphens and elision marks. */
export const WORD = /[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu;

/** The glossary key of a word: lower case, ASCII apostrophe, DPD's niggahīta. Shared with the
 *  page script (see assets/dpd.js), which must normalise the same way. */
export const key = (s: string) => s.normalize("NFC").toLowerCase().replace(/’/g, "'").replace(/ṁ/g, "ṃ");

/** headword id → [lemma, part of speech, meaning, literal meaning] */
export type Headwords = Record<string, [string, string, string, string]>;
/** word → [its own headwords, its parts (form, headwords) when it breaks down] */
export type Words = Record<string, [number[], [string, number[]][]?]>;
export interface Glossary { source: string; h: Headwords; w: Words }

/** Every Pāli word (glossary key) in text marked `lang="pi"`, in any build: with and without the
 *  book's corrections, notes included. */
export function paliKeys(rendered: Rendered[]): Set<string> {
  const out = new Set<string>();
  const visit = (n: RenderableTreeNode, pali: boolean) => {
    if (typeof n === "string") {
      if (pali) for (const [w] of n.matchAll(WORD)) out.add(key(w));
    } else if (Tag.isTag(n)) {
      if (n.name === "sup" || n.attributes.class === "num") return;
      const lang = n.attributes.lang;
      n.children.forEach((c) => visit(c, lang ? lang === "pi" : pali));
    }
  };
  for (const { tree } of rendered) visit(tree, false);
  return out;
}

export function bookKeys(chapters: Chapter[] = loadChapters()): Set<string> {
  const show = { pali: true, english: false, instructions: false, notes: true };
  return new Set([true, false].flatMap((corrections) => [...paliKeys(render(chapters, { ...show, corrections }))]));
}

const short = (p: string) => p.replace(/ā$/, "a").replace(/ī$/, "i").replace(/ū$/, "u");
/** Elided forms before an apostrophe: the common full forms. */
const elided = (p: string) => [p, p + "a", p + "ā", p + "i", p + "e", p + "o", p + "u", p.replace(/m$/, "ṃ"), p.replace(/n$/, "ṃ"), p.replace(/ñ$/, "ṃ"), p.replace(/ṅ$/, "ṃ")];
/** Sandhi consonants before -ca/-pi/-eva etc. (tañ-ca → taṃ ca); a vowel lengthened before "ti". */
const unsandhi = (p: string) => [p, p.replace(/[mnñṅ]$/, "ṃ"), short(p)];

/** A lone consonant before an elision is a particle: c'eva, p'āyasmante. */
const CLITIC: Record<string, string[]> = { c: ["ca"], p: ["pi"], v: ["va"] };

interface Row { headwords: number[]; deconstructor: string[] }

export class Resolver {
  private db: Database;
  private q: ReturnType<Database["query"]>;
  private rows = new Map<string, Row | null>();

  constructor(path = DPD_DB) {
    this.db = new Database(path, { readonly: true });
    this.q = this.db.query("select headwords, deconstructor from lookup where lookup_key = ?");
  }

  close() { this.db.close(); }

  version(): string | undefined {
    return (this.db.query("select value from db_info where key = 'dpd_release_version'").get() as { value: string } | null)?.value;
  }

  row(k: string): Row | null {
    if (!this.rows.has(k)) {
      const r = this.q.get(k) as { headwords: string; deconstructor: string } | null;
      const list = (s: string) => { try { return JSON.parse(s || "[]"); } catch { return []; } };
      this.rows.set(k, r && { headwords: list(r.headwords), deconstructor: list(r.deconstructor) });
    }
    return this.rows.get(k)!;
  }

  known = (k: string) => !k || !!this.row(k);

  /** The parts of a (glossary-keyed) word that DPD can't explain; empty when it is resolved. */
  missing(w: string): string[] {
    const joined = w.replace(/['\-]/g, "");
    if ([w, joined, w.replace(/-/g, "")].some((k) => this.known(k) || this.known(short(k)))) return [];
    // Split on hyphens and apostrophes; every part must be explainable.
    const missing: string[] = [];
    for (const seg of w.split("-")) {
      const [head, ...tail] = seg.split("'");
      if (seg.includes("'")) {
        if (this.known(seg.replace(/'/g, ""))) continue;
        if (!elided(head!).some(this.known) && !unsandhi(head!).some(this.known)) missing.push(head + "'");
        for (const t of tail) if (!this.known(t) && !unsandhi(t).some(this.known)) missing.push("'" + t);
      } else if (!unsandhi(seg).some(this.known)) missing.push(seg);
    }
    return missing;
  }

  /** The headwords of the first candidate form that has any. */
  private first(forms: string[]): { form: string; row: Row } | undefined {
    for (const form of forms) {
      const row = this.row(form);
      if (row?.headwords.length) return { form, row };
    }
    for (const form of forms) {
      const row = this.row(form);
      if (row) return { form, row };
    }
  }

  /** DPD's best breakdown of a form, each part with its headwords. */
  private split(form: string): [string, number[]][] {
    const parts = this.row(form)?.deconstructor[0]?.split(/\s*\+\s*/) ?? [];
    return parts.length > 1 ? parts.map((p) => [p, this.row(p)?.headwords ?? []]) : [];
  }

  /** A part of a breakdown, under the first candidate form DPD knows: its headwords or, when it
   *  has none, its own breakdown. */
  private part(shown: string, forms: string[]): [string, number[]][] {
    const hit = this.first(forms);
    if (!hit) return [[shown, []]];
    if (hit.row.headwords.length) return [[hit.form, hit.row.headwords]];
    const parts = this.split(hit.form);
    return parts.length ? parts : [[shown, []]];
  }

  /** One hyphen-separated piece. Elisions (pan'eva) take DPD's breakdown of the joined form if
   *  it has one, else the common full forms of each side (pana, eva). */
  private segment(seg: string): [string, number[]][] {
    if (!seg.includes("'")) return this.part(seg, unsandhi(seg));
    const dpd = this.split(seg.replace(/'/g, ""));
    if (dpd.length) return dpd;
    const pieces = seg.split("'");
    return pieces.flatMap((p, i) => {
      const starts = i > 0 ? [p, ...["a", "ā", "i", "e", "u", "o"].map((v) => v + p)] : [p];
      const forms = starts.flatMap((s) => (i < pieces.length - 1 ? [...(CLITIC[s] ?? []), ...elided(s), ...unsandhi(s)] : unsandhi(s)));
      return this.part((i > 0 ? "'" : "") + p + (i < pieces.length - 1 ? "'" : ""), forms);
    });
  }

  /** A word's own headwords, and its breakdown: at the book's hyphens and elisions, else DPD's
   *  breakdown of the whole word. */
  entry(w: string): [number[], [string, number[]][]] {
    const joined = w.replace(/['\-]/g, "");
    const whole = this.first([w, joined, ...unsandhi(w), short(joined)]);
    let parts = w.split("-").flatMap((seg) => this.segment(seg));
    if (parts.length < 2 && whole) parts = this.split(whole.form);
    if (parts.length < 2 || parts.every(([, ids]) => !ids.length)) parts = [];
    return [whole?.row.headwords ?? [], parts];
  }

  /** Headwords by id: grammarians' senses (the letter c, the prefix pi) last, otherwise the
   *  most-cited in the early texts first. */
  headwords(ids: number[]) {
    if (!ids.length) return [];
    return this.db.query(`select id, lemma_1, pos, meaning_1, meaning_2, meaning_lit, ebt_count from dpd_headwords where id in (${ids.map(() => "?").join(",")}) order by (pos in ('letter', 'prefix', 'suffix', 'root') or meaning_1 like '(gram)%'), ebt_count desc, id`).all(...ids) as
      { id: number; lemma_1: string; pos: string; meaning_1: string; meaning_2: string; meaning_lit: string }[];
  }
}

/** At most this many senses for a word, and for each part of its breakdown. */
const MAX_SENSES = 8;
const MAX_PART_SENSES = 4;

export function glossary(keys: Iterable<string>, r = new Resolver()): Glossary {
  const version = r.version();
  const h: Headwords = {};
  const w: Words = {};
  const senses = (ids: number[], max = MAX_SENSES) => {
    const rows = r.headwords(ids).slice(0, max);
    for (const x of rows) h[x.id] = [x.lemma_1, x.pos, x.meaning_1 || x.meaning_2, x.meaning_lit];
    return rows.map((x) => x.id);
  };
  for (const k of [...keys].sort()) {
    const [own, parts] = r.entry(k);
    const ids = senses(own);
    const ps = parts.map(([form, pids]) => [form.replace(/ṃ/g, "ṁ"), senses(pids, MAX_PART_SENSES)] as [string, number[]]);
    // Every word gets a line, found or not, so that a stale file shows (see test/dpd.test.ts).
    w[k] = ps.length ? [ids, ps] : [ids];
  }
  for (const x of Object.values(h)) x[0] = x[0].replace(/ṃ/g, "ṁ");
  return { source: `Digital Pāḷi Dictionary${version ? ` ${version}` : ""}`, h, w };
}

/** The glossary cut down to the words of one build. */
export function subset(g: Glossary, keys: Set<string>): Glossary {
  const h: Headwords = {};
  const w: Words = {};
  for (const k of keys) {
    const e = g.w[k];
    if (!e) continue;
    w[k] = e;
    for (const id of [...e[0], ...(e[1] ?? []).flatMap(([, ids]) => ids)]) h[id] = g.h[id]!;
  }
  return { source: g.source, h, w };
}

if (import.meta.main) {
  const keys = bookKeys();
  const g = glossary(keys);
  // One word per line, so that a content change makes a readable diff.
  const lines = (o: object) => Object.entries(o).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n");
  writeFileSync(GLOSSARY, `{\n  "source": ${JSON.stringify(g.source)},\n  "h": {\n${lines(g.h)}\n  },\n  "w": {\n${lines(g.w)}\n  }\n}\n`);
  const missing = [...keys].filter((k) => !g.w[k]![0].length && !g.w[k]![1]);
  console.log(`${GLOSSARY}: ${Object.keys(g.w).length} of ${keys.size} words, ${Object.keys(g.h).length} headwords`);
  if (missing.length) console.log(`no entry: ${missing.join(", ")}`);
}
