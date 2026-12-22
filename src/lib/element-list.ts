// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { ELEMENT_REFS_SOURCE } from "./element-refs";
import { SECRET_FIELD_SOURCE } from "./secret-field";

export const SURFACE_CONTEXTS = ["popup", "options", "side-panel", "devtools", "newtab", "history", "bookmarks"];

export const ELEMENT_LIST_CAP = 200;
export const ELEMENT_NAME_MAX = 80;
export const ELEMENT_VALUE_MAX = 40;
export const OBSERVE_TEXT_MAX = 300;
export const SETTLE_WAIT_MS = 1_500;
export const SETTLE_WAIT_CEILING_MS = 5_000;

export interface ListedElement {
  role: string;
  name: string;
  selector: string;
  ref?: string;
  host?: string;
  disabled?: true;
  readOnly?: true;
  checked?: boolean;
  selected?: boolean;
  expanded?: boolean;
  value?: string;
  options?: number;
  level?: number;
  open?: boolean;
  count?: number;
}

export interface OmittedElements {
  count: number;
  interactive: number;
  containers: Array<{ ref: string; role: string; omitted: number }>;
}

export interface ElementList {
  elements: ListedElement[];
  elementCount: number;
  elementsTruncated: boolean;
  omitted?: OmittedElements;
  rootMissing?: string;
}

export interface Observation extends ElementList {
  settled: boolean;
  url: string;
  title: string;
  scope: "interactive";
  text: string;
  textTruncated?: true;
}

export const ELEMENT_LIST_FUNCTION = `function (cap, rootRef) {
  var ACTIONABLE = "button,a[href],input,select,textarea,summary,dialog,h1,h2,h3,h4,h5,h6,[role],[contenteditable=''],[contenteditable='true'],[tabindex]";
  var ROLES = { button: 1, link: 1, tab: 1, checkbox: 1, radio: 1, switch: 1, menuitem: 1, menuitemcheckbox: 1, menuitemradio: 1, option: 1, textbox: 1, searchbox: 1, combobox: 1, listbox: 1, slider: 1, spinbutton: 1, dialog: 1, alertdialog: 1, heading: 1 };
  var NAME_MAX = ${ELEMENT_NAME_MAX}, VALUE_MAX = ${ELEMENT_VALUE_MAX};
  ${SECRET_FIELD_SOURCE}
  ${ELEMENT_REFS_SOURCE}
  function text(node) { return String((node && node.textContent) || "").replace(/\\s+/g, " ").trim(); }
  function clip(s, n) { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n - 3) + "..." : s; }
  function attr(el, name) { var v = el.getAttribute(name); return v == null ? null : String(v); }
  function visible(el) {
    if (el.hidden === true || attr(el, "aria-hidden") === "true") return false;
    var tag = el.tagName.toLowerCase();
    if (tag === "input" && (attr(el, "type") || "").toLowerCase() === "hidden") return false;
    if (tag === "dialog" && !el.open) return false;
    var view = el.ownerDocument.defaultView;
    var style = view && view.getComputedStyle ? view.getComputedStyle(el) : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) return false;
    return true;
  }
  function implicitRole(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "dialog") return "dialog";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "select") return el.multiple || el.size > 1 ? "listbox" : "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      var type = (attr(el, "type") || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "range") return "slider";
      if (type === "number") return "spinbutton";
      if (type === "search") return "searchbox";
      if (type === "button" || type === "submit" || type === "reset" || type === "image") return "button";
      return "textbox";
    }
    if (el.isContentEditable === true) return "textbox";
    return null;
  }
  function role(el) {
    var explicit = (attr(el, "role") || "").trim().split(/\\s+/)[0];
    if (explicit) {
      if (!ROLES[explicit]) return null;
      if (explicit === "option" && el.closest && el.closest("[role='listbox'],select")) return null;
      return explicit;
    }
    var implicit = implicitRole(el);
    if (implicit) return implicit;
    var tabindex = attr(el, "tabindex");
    return tabindex !== null && Number(tabindex) >= 0 ? "focusable" : null;
  }
  function byIds(el, ids) {
    var root = el.getRootNode ? el.getRootNode() : el.ownerDocument;
    var parts = [], list = ids.split(/\\s+/);
    for (var i = 0; i < list.length; i++) {
      var ref = root && root.getElementById ? root.getElementById(list[i]) : null;
      if (ref) parts.push(text(ref));
    }
    return parts.join(" ").trim();
  }
  function labelText(el) {
    var labelled = attr(el, "aria-labelledby");
    if (labelled) { var joined = byIds(el, labelled); if (joined) return joined; }
    var aria = attr(el, "aria-label");
    if (aria && aria.trim()) return aria.trim();
    if (el.labels && el.labels.length) {
      var names = [];
      for (var i = 0; i < el.labels.length; i++) names.push(text(el.labels[i]));
      var named = names.join(" ").trim();
      if (named) return named;
    }
    var tag = el.tagName.toLowerCase();
    if (tag === "input") {
      var type = (attr(el, "type") || "text").toLowerCase();
      if (type === "submit" || type === "button" || type === "reset") return el.value || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
      if (type === "image") return attr(el, "alt") || "";
    }
    if (tag === "input" || tag === "select" || tag === "textarea") return attr(el, "placeholder") || attr(el, "title") || attr(el, "name") || "";
    var own = text(el);
    if (own) return own;
    var inner = el.querySelector ? el.querySelector("img[alt],svg title,[aria-label]") : null;
    if (inner) {
      var innerTag = inner.tagName.toLowerCase();
      return innerTag === "img" ? attr(inner, "alt") || "" : innerTag === "title" ? text(inner) : attr(inner, "aria-label") || "";
    }
    return attr(el, "title") || "";
  }
  function cssEscape(s) {
    var css = typeof CSS !== "undefined" ? CSS : null;
    return css && css.escape ? css.escape(s) : String(s).replace(/([^\\w-])/g, "\\\\$1");
  }
  function unique(root, selector, el) {
    try { var found = root.querySelectorAll(selector); return found.length === 1 && found[0] === el; } catch (e) { return false; }
  }
  function selectorFor(el, root) {
    var tag = el.tagName.toLowerCase();
    if (el.id && unique(root, "#" + cssEscape(el.id), el)) return "#" + cssEscape(el.id);
    var attrs = ["data-testid", "data-test-id", "data-test", "name", "aria-label"];
    for (var i = 0; i < attrs.length; i++) {
      var v = attr(el, attrs[i]);
      if (v) { var s = tag + "[" + attrs[i] + "=" + JSON.stringify(v) + "]"; if (unique(root, s, el)) return s; }
    }
    var parts = [], node = el;
    while (node && node.nodeType === 1) {
      var part = node.tagName.toLowerCase();
      if (node.id && unique(root, "#" + cssEscape(node.id), node)) { parts.unshift("#" + cssEscape(node.id)); break; }
      var parent = node.parentNode;
      if (parent) {
        var index = 0, same = 0, children = parent.children || [];
        for (var c = 0; c < children.length; c++) {
          if (children[c].tagName === node.tagName) { same++; if (children[c] === node) index = same; }
        }
        if (same > 1) part += ":nth-of-type(" + index + ")";
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  }
  function entry(el, root, host) {
    var r = role(el);
    if (!r || !visible(el)) return null;
    var e = { role: r, name: clip(labelText(el), NAME_MAX), selector: selectorFor(el, root) };
    if (host) e.host = host;
    if (el.disabled === true || attr(el, "aria-disabled") === "true") e.disabled = true;
    if (el.readOnly === true || attr(el, "aria-readonly") === "true") e.readOnly = true;
    if (r === "checkbox" || r === "radio" || r === "switch" || r === "menuitemcheckbox" || r === "menuitemradio") {
      e.checked = typeof el.checked === "boolean" ? el.checked : attr(el, "aria-checked") === "true";
    }
    if (r === "tab" || r === "option") { var sel = attr(el, "aria-selected"); if (sel !== null) e.selected = sel === "true"; }
    if (r === "combobox" || r === "listbox") {
      if (el.tagName.toLowerCase() === "select") {
        e.options = el.options ? el.options.length : 0;
        var picked = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
        if (picked) e.value = clip(text(picked), VALUE_MAX);
      } else {
        var expanded = attr(el, "aria-expanded");
        if (expanded !== null) e.expanded = expanded === "true";
        if (r === "listbox" && el.querySelectorAll) e.options = el.querySelectorAll("[role='option']").length;
        if (typeof el.value === "string") e.value = clip(el.value, VALUE_MAX);
      }
    } else if (r === "textbox" || r === "searchbox" || r === "spinbutton" || r === "slider") {
      if (typeof el.value === "string") e.value = secretField(el) ? (el.value ? "(hidden)" : "") : clip(el.value, VALUE_MAX);
      else if (el.isContentEditable === true) e.value = secretField(el) ? "(hidden)" : clip(text(el), VALUE_MAX);
    }
    if (r === "heading") {
      var level = attr(el, "aria-level");
      e.level = level ? Number(level) : /^h[1-6]$/i.test(el.tagName) ? Number(el.tagName.charAt(1)) : 2;
    }
    if (r === "dialog" || r === "alertdialog") e.open = el.tagName.toLowerCase() === "dialog" ? el.open === true : true;
    return e;
  }
  function same(a, b) {
    return a.role === b.role && a.name === b.name && a.host === b.host && a.disabled === b.disabled && a.readOnly === b.readOnly &&
      a.checked === b.checked && a.selected === b.selected && a.value === b.value && a.level === b.level;
  }
  var LANDMARKS = "nav,header,footer,aside,[role='navigation'],[role='banner'],[role='contentinfo'],[role='complementary']";
  var BOXES = "nav,ul,ol,menu,table,form,aside,section,main,[role='list'],[role='navigation'],[role='menu'],[role='listbox'],[role='grid'],[role='tablist']";
  function near(el, selector) { try { return el.closest ? el.closest(selector) : null; } catch (e) { return null; } }
  function rank(el, e) {
    var r = 3;
    if (e.role === "dialog" || e.role === "alertdialog" || near(el, "dialog[open],[role='dialog'],[role='alertdialog'],[role='alert']")) r = 0;
    else if (near(el, "main,[role='main']")) r = 1;
    else if (near(el, "form,[role='search'],[role='form']")) r = 2;
    else if (near(el, LANDMARKS)) r = 4;
    if (el.ownerDocument && el.ownerDocument.activeElement === el) r -= 0.5;
    if (e.checked === true || e.selected === true || attr(el, "aria-invalid") === "true") r -= 0.25;
    return r;
  }
  var cand = [], total = 0;
  function walk(scope, selRoot, host) {
    var all = scope.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (typeof el.matches === "function" && el.matches(ACTIONABLE)) {
        var e = entry(el, selRoot, host);
        if (e) {
          total++;
          var last = cand[cand.length - 1];
          if (last && same(last.e, e)) last.e.count = (last.e.count || 1) + 1;
          else cand.push({ e: e, el: el, i: cand.length, rank: rank(el, e) });
        }
      }
      if (el.shadowRoot) walk(el.shadowRoot, el.shadowRoot, (host ? host + " >>> " : "") + selectorFor(el, selRoot));
    }
  }
  var start = document;
  if (rootRef) {
    start = /^@e\\d+$/.test(rootRef) ? nodeForRef(rootRef) : (function () { try { return document.querySelectorAll(rootRef)[0] || null; } catch (e) { return null; } })();
    if (!start) return { elements: [], elementCount: 0, elementsTruncated: false, rootMissing: String(rootRef) };
  }
  walk(start, document, "");
  var byRank = function (a, b) { return a.rank - b.rank || a.i - b.i; };
  if (cand.length > cap) {
    var heads = cand.filter(function (c) { return c.e.role === "heading"; }).sort(byRank).slice(0, Math.floor(cap / 4));
    for (var h = 0; h < heads.length; h++) heads[h].keep = true;
    var rest = cand.filter(function (c) { return !c.keep; }).sort(byRank);
    for (var k = 0; k < rest.length && k < cap - heads.length; k++) rest[k].keep = true;
  } else {
    for (var a = 0; a < cand.length; a++) cand[a].keep = true;
  }
  var out = [], left = [];
  for (var c = 0; c < cand.length; c++) {
    if (cand[c].keep) { cand[c].e.ref = refFor(cand[c].el); out.push(cand[c].e); } else left.push(cand[c]);
  }
  var list = { elements: out, elementCount: total, elementsTruncated: left.length > 0 };
  if (left.length) {
    var boxes = [], counts = [], count = 0, interactive = 0;
    for (var d = 0; d < left.length; d++) {
      var n = left[d].e.count || 1;
      count += n;
      if (left[d].e.role !== "heading") interactive += n;
      var box = near(left[d].el, BOXES);
      if (!box) continue;
      var at = boxes.indexOf(box);
      if (at < 0) { boxes.push(box); counts.push(n); } else counts[at] += n;
    }
    var ranked = boxes.map(function (b, x) { return { ref: refFor(b), role: attr(b, "role") || b.tagName.toLowerCase(), omitted: counts[x] }; })
      .sort(function (p, q) { return q.omitted - p.omitted; }).slice(0, 3);
    list.omitted = { count: count, interactive: interactive, containers: ranked };
  }
  return list;
}`;

export function elementListExpression(cap: number = ELEMENT_LIST_CAP, root?: string): string {
  return `(${ELEMENT_LIST_FUNCTION})(${Math.max(1, Math.floor(cap))}, ${JSON.stringify(root ?? "")})`;
}

export function settleWaitWithin(timeoutMs: number | undefined): number {
  const wait = typeof timeoutMs === "number" && timeoutMs > 0 ? Math.min(SETTLE_WAIT_MS, Math.floor(timeoutMs / 2)) : SETTLE_WAIT_MS;

  return Math.max(50, Math.min(wait, SETTLE_WAIT_CEILING_MS));
}

export function observeExpression(waitMs: number = SETTLE_WAIT_MS, cap: number = ELEMENT_LIST_CAP): string {
  return `(function () {
  var list = ${ELEMENT_LIST_FUNCTION};
  var waitMs = ${Math.max(0, Math.floor(waitMs))}, started = Date.now();
  function left() { return Math.max(0, waitMs - (Date.now() - started)); }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function loaded() {
    if (document.readyState === "complete") return Promise.resolve(true);
    return new Promise(function (resolve) {
      var done = false;
      function finish(value) { if (!done) { done = true; resolve(value); } }
      window.addEventListener("load", function () { finish(true); }, { once: true });
      setTimeout(function () { finish(document.readyState === "complete"); }, left());
    });
  }
  function finiteAnimations() {
    if (typeof document.getAnimations !== "function") return [];
    var running = [];
    var all = document.getAnimations();
    for (var i = 0; i < all.length; i++) {
      var a = all[i];
      if (a.playState !== "running" && a.playState !== "pending") continue;
      var timing = a.effect && typeof a.effect.getComputedTiming === "function" ? a.effect.getComputedTiming() : null;
      if (!timing || timing.iterations === Infinity || !isFinite(Number(timing.endTime))) continue;
      running.push(a);
    }
    return running;
  }
  function settle() {
    var pending = finiteAnimations();
    if (pending.length === 0) return Promise.resolve(true);
    var budget = left();
    if (budget <= 0) return Promise.resolve(false);
    var finished = Promise.all(pending.map(function (a) { return a.finished.catch(function () {}); }));
    return Promise.race([finished.then(function () { return true; }), wait(budget).then(function () { return false; })])
      .then(function (ended) { return ended ? settle() : false; });
  }
  return loaded().then(function (isLoaded) {
    return settle().then(function (quiet) {
      return wait(0).then(function () {
        var snap = list(${Math.max(1, Math.floor(cap))});
        snap.settled = isLoaded && quiet;
        snap.url = String(location.href);
        snap.title = String(document.title || "");
        var root = document.body || document.documentElement;
        var raw = root ? String((typeof root.innerText === "string" ? root.innerText : root.textContent) || "").replace(/\\s+/g, " ").trim() : "";
        snap.text = raw.slice(0, ${OBSERVE_TEXT_MAX});
        if (raw.length > ${OBSERVE_TEXT_MAX}) snap.textTruncated = true;
        return snap;
      });
    });
  });
})()`;
}

function isListedElement(item: unknown): item is ListedElement {
  return (
    item !== null &&
    typeof item === "object" &&
    typeof (item as ListedElement).role === "string" &&
    typeof (item as ListedElement).name === "string" &&
    typeof (item as ListedElement).selector === "string"
  );
}

export function readElementList(value: unknown): ElementList | null {
  if (!value || typeof value !== "object") return null;

  const { elements, elementCount, elementsTruncated, omitted, rootMissing } = value as Record<string, unknown>;
  if (!Array.isArray(elements) || !elements.every(isListedElement)) return null;

  return {
    elements,
    elementCount: typeof elementCount === "number" ? elementCount : elements.length,
    elementsTruncated: elementsTruncated === true,
    ...(omitted && typeof omitted === "object" ? { omitted: omitted as OmittedElements } : {}),
    ...(typeof rootMissing === "string" ? { rootMissing } : {}),
  };
}

export function readObservation(value: unknown): Observation | null {
  const list = readElementList(value);
  if (!list) return null;

  const { settled, url, title, text, textTruncated } = value as Record<string, unknown>;

  return {
    settled: settled === true,
    url: typeof url === "string" ? url : "",
    title: typeof title === "string" ? title : "",
    scope: "interactive",
    ...list,
    text: typeof text === "string" ? text : "",
    ...(textTruncated === true ? { textTruncated: true as const } : {}),
  };
}

export const ELEMENTS_INCLUDE_NOTE =
  "elements lists the visible interactive elements (buttons, links, inputs, selects, tabs, dialogs, headings) with role, accessible name, a selector that matches exactly one element in its document (host names the shadow host when the element sits in an open shadow root) and its disabled, readOnly, checked, value and open state; runs of identical elements collapse into one entry with count, a select is one entry with its options count, each entry has a ref such as @e7 that extension_element_read and extension_element_act take in place of selector while the node lives. Past 200 entries the list keeps an open dialog, then main, then forms, with a quarter for headings, printed in page order, and omitted names what was left out, its biggest containers by ref, for a call with within: that ref.";
