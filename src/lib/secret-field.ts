// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

/* @invariant A FIELD THAT LOOKS SECRET NEVER PRINTS ITS VALUE (ledger 2145).
 * type="password" alone missed a revealed password, a one-time code, a card
 * number and a field masked with CSS. When the check itself throws, the
 * value is hidden.
 */
export const SECRET_FIELD_SOURCE = `function secretField(el) {
  try {
    var raw = function (name) { var v = el.getAttribute ? el.getAttribute(name) : null; return v == null ? "" : String(v); };
    var get = function (name) { return raw(name).toLowerCase(); };
    var type = (get("type") || String(el.type || "")).toLowerCase();
    if (type === "password") return true;
    if (/(^|\\s)(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year)(\\s|$)/.test(get("autocomplete"))) return true;
    if (el.maxLength === 1 || get("maxlength") === "1") return true;
    var view = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window !== "undefined" ? window : null);
    var style = view && view.getComputedStyle ? view.getComputedStyle(el) : null;
    var masked = style ? style.webkitTextSecurity || (style.getPropertyValue ? style.getPropertyValue("-webkit-text-security") : "") : "";
    if (masked && masked !== "none") return true;
    var words = [raw("name"), raw("id"), raw("placeholder"), raw("aria-label")];
    var labels = el.labels ? Array.prototype.slice.call(el.labels) : [];
    for (var i = 0; i < labels.length; i++) words.push(String(labels[i].textContent || ""));
    var said = words.join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    return /pass(word|wd|code|phrase)|secret|token|one[-_ ]?time|card|(^|[^a-z])(key|otp|pin|cvv|cvc|ssn)([^a-z]|$)/.test(said);
  } catch (e) {
    return true;
  }
}`;
