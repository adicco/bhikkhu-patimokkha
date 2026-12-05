// Pāli word lookups for the HTML build: hover a Pāli word (or tap it) for its entry in the
// Digital Pāḷi Dictionary, with the word's breakdown into its parts. The entries are the build's
// own words, embedded as JSON by src/writers/html.ts (from data/dpd.json, see src/dpd.ts).
//
// No spans are added to the text: the word under the pointer is found with the caret-from-point
// APIs and marked with the CSS Custom Highlight API.
(() => {
  const data = JSON.parse(document.getElementById("dpd-data").textContent);
  const tip = document.getElementById("dpd-tip");
  // Must match WORD and key() in src/dpd.ts.
  const WORD = /[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu;
  const key = (s) => s.normalize("NFC").toLowerCase().replace(/’/g, "'").replace(/ṁ/g, "ṃ");
  const SKIP = "sup, .num, .noteref";
  const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const highlights = window.CSS?.highlights;

  function caret(x, y) {
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      return p && [p.offsetNode, p.offset];
    }
    const r = document.caretRangeFromPoint?.(x, y);
    return r && [r.startContainer, r.startOffset];
  }

  /** The Pāli word at a point, as a Range, or nothing. */
  function wordAt(x, y) {
    const c = caret(x, y);
    if (!c || c[0].nodeType !== Node.TEXT_NODE) return;
    const [node, offset] = c;
    const el = node.parentElement;
    if (el.closest("[lang]")?.lang !== "pi" || el.closest(SKIP) || tip.contains(el)) return;
    // The block's text, so that a word broken up by inline markup (small caps, slots) is whole.
    const block = el.closest("p, li, h1, h2, h3, h4, td, div") ?? el;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = "", at = -1;
    while (walker.nextNode()) {
      const n = walker.currentNode;
      const skip = n.parentElement.closest(SKIP) || n.parentElement.closest("[lang]") !== el.closest("[lang]");
      if (n === node) at = text.length + offset;
      nodes.push([n, text.length]);
      text += skip ? " ".repeat(n.data.length) : n.data;
    }
    for (const m of text.matchAll(WORD)) {
      const end = m.index + m[0].length;
      if (at < m.index || at > end) continue;
      const point = (i) => {
        for (let j = nodes.length - 1; j >= 0; j--) if (nodes[j][1] <= i) return [nodes[j][0], i - nodes[j][1]];
      };
      const range = document.createRange();
      range.setStart(...point(m.index));
      range.setEnd(...point(end));
      // The caret APIs snap to the nearest text, even from the margin: only a word under the pointer counts.
      if (![...range.getClientRects()].some((r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top && y <= r.bottom)) return;
      return { range, word: m[0], x, y };
    }
  }

  const senses = (ids) =>
    ids.map((id) => {
      const [lemma, pos, meaning, lit] = data.h[id];
      return `<p><b>${esc(lemma)}</b>${pos ? ` <i>${esc(pos)}</i>` : ""} ${esc(meaning)}${lit ? `; <span class="lit">lit. ${esc(lit)}</span>` : ""}</p>`;
    }).join("");

  function card(word) {
    const [own = [], parts] = data.w[key(word)] ?? [];
    let html = `<header lang="pi">${esc(word)}</header>`;
    html += own.length ? senses(own) : parts ? "" : `<p class="none">Not in the dictionary.</p>`;
    if (parts) {
      const list = parts.map(([form, ids]) =>
        `<li><span lang="pi">${esc(form)}</span>${ids.length ? senses(ids) : `<p class="none">Not in the dictionary.</p>`}</li>`).join("");
      // A word with no entry of its own is shown broken down straight away.
      html += `<details${own.length ? "" : " open"}><summary>Deconstruct: <span lang="pi">${parts.map(([f]) => esc(f)).join(" + ")}</span></summary><ol>${list}</ol></details>`;
    }
    const q = encodeURIComponent(key(word).replace(/['\-]/g, ""));
    return html + `<footer><a href="https://www.dpdict.net/?q=${q}" target="_blank" rel="noopener">${esc(data.source)}</a></footer>`;
  }

  let shown = null, pinned = false, showTimer, hideTimer;

  function place() {
    if (!shown) return;
    const rects = [...shown.range.getClientRects()];
    const r = rects.find((r) => shown.y >= r.top && shown.y <= r.bottom) ?? rects[0];
    const gap = 6, w = tip.offsetWidth, h = tip.offsetHeight;
    const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    const below = r.bottom + gap + h <= innerHeight || r.top - gap - h < 0;
    tip.style.left = `${left + scrollX}px`;
    tip.style.top = `${(below ? r.bottom + gap : r.top - gap - h) + scrollY}px`;
  }

  function show(hit, pin) {
    clearTimeout(hideTimer);
    pinned = pin;
    const same = shown && ["START_TO_START", "END_TO_END"].every((how) => shown.range.compareBoundaryPoints(Range[how], hit.range) === 0);
    if (same) return;
    shown = hit;
    tip.innerHTML = card(hit.word);
    tip.hidden = false;
    tip.scrollTop = 0;
    highlights?.set("dpd", new Highlight(hit.range));
    place();
  }

  function hide() {
    clearTimeout(showTimer);
    shown = null;
    pinned = false;
    tip.hidden = true;
    highlights?.delete("dpd");
  }

  // Hover: mouse and pen only; a finger taps.
  let frame = 0;
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch" || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (tip.contains(e.target)) return clearTimeout(hideTimer);
      const hit = wordAt(e.clientX, e.clientY);
      clearTimeout(showTimer);
      if (hit) {
        clearTimeout(hideTimer);
        showTimer = setTimeout(() => show(hit, pinned && shown?.word === hit.word), shown ? 60 : 200);
      } else if (shown && !pinned) {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hide, 300);
      }
    });
  });

  // Click or tap: keep the entry open until Esc or a click elsewhere.
  document.addEventListener("click", (e) => {
    if (tip.contains(e.target) || !getSelection().isCollapsed) return;
    const hit = wordAt(e.clientX, e.clientY);
    if (hit) show(hit, true);
    else if (shown) hide();
  });
  document.addEventListener("keydown", (e) => e.key === "Escape" && shown && hide());
  tip.addEventListener("toggle", place, true);
  addEventListener("resize", place);
})();
