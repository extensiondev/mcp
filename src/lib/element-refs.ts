// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

/* @invariant A SHORT REFERENCE NAMES ONE NODE FOR AS LONG AS IT LIVES (ledger 2144).
 * The page keeps the map under one non-enumerable Symbol.for key, so @e7
 * from a snapshot names the same node in the next element read or act, and a
 * node the page removed answers as gone instead of matching another.
 */
export const ELEMENT_REF_PATTERN = /^@e\d+$/;

export const ELEMENT_REFS_SOURCE = `function refRegistry() {
  var g = typeof window !== "undefined" ? window : globalThis;
  var key = Symbol.for("extension.dev/element-refs");
  var reg = g[key];
  if (!reg) {
    reg = { next: 1, byNode: new WeakMap(), byRef: {} };
    try { Object.defineProperty(g, key, { value: reg, enumerable: false, configurable: true }); } catch (e) { g[key] = reg; }
  }
  return reg;
}
function refFor(el) {
  var reg = refRegistry(), ref = reg.byNode.get(el);
  if (!ref) { ref = "@e" + reg.next++; reg.byNode.set(el, ref); reg.byRef[ref] = typeof WeakRef === "function" ? new WeakRef(el) : el; }
  return ref;
}
function nodeForRef(ref) {
  var held = refRegistry().byRef[ref];
  var el = held && typeof held.deref === "function" ? held.deref() : held;
  return el && el.isConnected !== false ? el : null;
}`;
