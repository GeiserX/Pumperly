/**
 * PostCSS compatibility pass for older Android WebViews (Chrome 74–107) and
 * Safari 14–16.3.
 *
 * Tailwind CSS v4 targets Chrome 111+ / Safari 16.4+ and wraps its entire
 * output in `@layer`. Any Android WebView below Chrome 99 (stock WebView on
 * Android 8–12) treats `@layer` as an unknown at-rule and discards every
 * Tailwind rule, leaving an unstyled page. Older WebViews also drop `dvh`
 * units (<108), standalone `translate`/`scale`/`rotate` (<104), `:where()` /
 * `:is()` (<88), logical padding/margin/inset (<87), and Tailwind's
 * `@property` fallback (<85).
 *
 * This plugin runs right after `@tailwindcss/postcss` and lowers those
 * features while preserving modern behavior on current browsers.
 */
import postcss from "postcss";

const LAYER_ORDER_HINT = ["properties", "theme", "base", "components", "utilities"];
const MODERN_ONLY_PSEUDO = /:(?:popover-open|open)\b|::file-selector-button\b/;

/** Split a string by top-level commas (ignoring commas inside `()` or `[]`). */
function splitTopLevel(str, delimiter = ",") {
  const parts = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote = "";
  let start = 0;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === "\\" && i + 1 < str.length) {
        i++;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === "\\" && i + 1 < str.length) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      depthParen++;
    } else if (ch === ")") {
      depthParen = Math.max(0, depthParen - 1);
    } else if (ch === "[") {
      depthBracket++;
    } else if (ch === "]") {
      depthBracket = Math.max(0, depthBracket - 1);
    } else if (ch === delimiter && depthParen === 0 && depthBracket === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}

/** Find the index of the closing `)` matching the `(` at `openIdx`. */
function findMatchingParen(str, openIdx) {
  let depth = 0;
  let quote = "";
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === "\\" && i + 1 < str.length) i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "\\" && i + 1 < str.length) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Split a selector string right after its last top-level combinator
 * (` `, `>`, `+`, `~`), ignoring combinator characters inside `(...)`, `[...]`,
 * or quoted strings.
 */
function splitLastCombinator(str) {
  let depthParen = 0;
  let depthBracket = 0;
  let quote = "";
  let lastCombinatorEnd = -1;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === "\\" && i + 1 < str.length) i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "\\" && i + 1 < str.length) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depthParen++;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (depthParen === 0 && depthBracket === 0 && /[\s>+~]/.test(ch)) {
      lastCombinatorEnd = i + 1;
    }
  }

  if (lastCombinatorEnd === -1) return null;
  return {
    leading: str.slice(0, lastCombinatorEnd),
    compound: str.slice(lastCombinatorEnd),
  };
}

/**
 * Combine a compound prefix (e.g. `.inert\:invisible`) with one argument of
 * `:is(...)` / `:where(...)` (e.g. `[inert]`, `[inert] *`, `.dark`, `.dark *`).
 */
function combineWithArg(prefix, arg, suffix) {
  const trimmedArg = arg.trim();
  if (!trimmedArg) return `${prefix}${suffix}`;

  // Split `prefix` into leading ancestor part (ending in combinator/space) and
  // the compound selector immediately before `:is(` / `:where(`.
  const prefixSplit = splitLastCombinator(prefix);
  const leading = prefixSplit ? prefixSplit.leading : "";
  const compound = prefixSplit ? prefixSplit.compound : prefix;

  if (!compound) {
    return `${leading}${trimmedArg}${suffix}`;
  }

  // Does `trimmedArg` contain a top-level combinator (like `.dark *` or `[inert] *`)?
  const argSplit = splitLastCombinator(trimmedArg);
  if (argSplit && argSplit.compound) {
    const mergedSubject = argSplit.compound === "*" ? compound : `${argSplit.compound}${compound}`;
    return `${leading}${argSplit.leading}${mergedSubject}${suffix}`;
  }

  // Simple or compound argument without combinators:
  if (trimmedArg === "*") {
    return `${leading}${compound}${suffix}`;
  }
  // If arg starts with a type selector (letter), put it before class/attr compound.
  if (/^[a-zA-Z]/.test(trimmedArg) && !/^[a-zA-Z]/.test(compound)) {
    return `${leading}${trimmedArg}${compound}${suffix}`;
  }
  return `${leading}${compound}${trimmedArg}${suffix}`;
}

/** Expand all `:where(...)` and `:is(...)` inside a single complex selector. */
function expandSelector(selector) {
  const re = /:(?:where|is)\(/g;
  // Find the LAST (innermost) `:where(` or `:is(` so nested calls expand inside-out.
  let lastMatch = null;
  let m;
  while ((m = re.exec(selector)) !== null) {
    lastMatch = m;
  }
  if (!lastMatch) return [selector.trim()];

  const startIdx = lastMatch.index;
  const openIdx = startIdx + lastMatch[0].length - 1;
  const closeIdx = findMatchingParen(selector, openIdx);
  if (closeIdx === -1) return [selector.trim()];

  const prefix = selector.slice(0, startIdx);
  const inner = selector.slice(openIdx + 1, closeIdx);
  const suffix = selector.slice(closeIdx + 1);

  const args = splitTopLevel(inner, ",");
  const results = [];
  for (const arg of args) {
    const combined = combineWithArg(prefix, arg, suffix);
    results.push(...expandSelector(combined));
  }
  return results;
}

/** Expand `:where()` / `:is()` across a comma-separated selector list. */
function expandSelectorList(selectorList) {
  const expanded = [];
  for (const part of splitTopLevel(selectorList, ",")) {
    expanded.push(...expandSelector(part.trim()));
  }
  return [...new Set(expanded.filter(Boolean))];
}

/** Split CSS space-separated shorthand tokens (respecting `calc(...)` parens). */
function splitCssValues(value) {
  const tokens = [];
  let depth = 0;
  let start = 0;
  let inToken = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (inToken) {
        tokens.push(value.slice(start, i));
        inToken = false;
      }
    } else if (!inToken) {
      start = i;
      inToken = true;
    }
  }
  if (inToken) tokens.push(value.slice(start));
  return tokens;
}

/**
 * Expand symmetric CSS logical properties (`padding-inline`, `padding-block`,
 * `margin-inline`, `margin-block`, `inset`, `inset-inline`, `inset-block`)
 * into physical properties supported since Chrome 1.
 */
function expandLogicalDecl(decl) {
  const prop = decl.prop;
  const vals = splitCssValues(decl.value);
  if (vals.length === 0) return null;

  if (prop === "padding-inline" || prop === "margin-inline") {
    const base = prop.slice(0, -"-inline".length);
    const left = vals[0];
    const right = vals[1] ?? vals[0];
    return [
      { prop: `${base}-left`, value: left },
      { prop: `${base}-right`, value: right },
    ];
  }
  if (prop === "padding-block" || prop === "margin-block") {
    const base = prop.slice(0, -"-block".length);
    const top = vals[0];
    const bottom = vals[1] ?? vals[0];
    return [
      { prop: `${base}-top`, value: top },
      { prop: `${base}-bottom`, value: bottom },
    ];
  }
  if (prop === "inset-inline") {
    const left = vals[0];
    const right = vals[1] ?? vals[0];
    return [
      { prop: "left", value: left },
      { prop: "right", value: right },
    ];
  }
  if (prop === "inset-block") {
    const top = vals[0];
    const bottom = vals[1] ?? vals[0];
    return [
      { prop: "top", value: top },
      { prop: "bottom", value: bottom },
    ];
  }
  if (prop === "inset") {
    const [a, b, c, d] = vals;
    const top = a;
    const right = b ?? a;
    const bottom = c ?? a;
    const left = d ?? b ?? a;
    return [
      { prop: "top", value: top },
      { prop: "right", value: right },
      { prop: "bottom", value: bottom },
      { prop: "left", value: left },
    ];
  }
  if (prop === "padding-inline-start") return [{ prop: "padding-left", value: decl.value }];
  if (prop === "padding-inline-end") return [{ prop: "padding-right", value: decl.value }];
  if (prop === "padding-block-start") return [{ prop: "padding-top", value: decl.value }];
  if (prop === "padding-block-end") return [{ prop: "padding-bottom", value: decl.value }];
  if (prop === "margin-inline-start") return [{ prop: "margin-left", value: decl.value }];
  if (prop === "margin-inline-end") return [{ prop: "margin-right", value: decl.value }];
  if (prop === "margin-block-start") return [{ prop: "margin-top", value: decl.value }];
  if (prop === "margin-block-end") return [{ prop: "margin-bottom", value: decl.value }];
  if (prop === "inset-inline-start") return [{ prop: "left", value: decl.value }];
  if (prop === "inset-inline-end") return [{ prop: "right", value: decl.value }];
  if (prop === "inset-block-start") return [{ prop: "top", value: decl.value }];
  if (prop === "inset-block-end") return [{ prop: "bottom", value: decl.value }];
  return null;
}

/**
 * Build a `transform:` function call for standalone `translate`, `scale`,
 * or `rotate` properties (all three shipped together in Chrome 104 / Safari 14.1).
 */
function transformFallbackFor(prop, value) {
  const vals = splitCssValues(value);
  if (vals.length === 0 || vals[0] === "none") return null;
  if (prop === "translate") {
    if (vals.length === 1) return `translateX(${vals[0]})`;
    if (vals.length === 2) return `translate(${vals[0]}, ${vals[1]})`;
    return `translate3d(${vals[0]}, ${vals[1]}, ${vals[2]})`;
  }
  if (prop === "scale") {
    const norm = (v) => {
      const m = v.match(/^([+-]?\d*\.?\d+)%$/);
      return m ? String(Number.parseFloat(m[1]) / 100) : v;
    };
    const s = vals.map(norm);
    if (s.length === 1) return `scale(${s[0]})`;
    if (s.length === 2) return `scale(${s[0]}, ${s[1]})`;
    return `scale3d(${s[0]}, ${s[1]}, ${s[2]})`;
  }
  if (prop === "rotate") {
    if (vals.length === 1) return `rotate(${vals[0]})`;
    return null;
  }
  return null;
}

/** Unwrap any `@layer` blocks inside a non-root container (e.g. `@media`). */
function unwrapNestedLayers(container) {
  container.walkAtRules("layer", (atRule) => {
    if (!atRule.nodes || atRule.nodes.length === 0) {
      atRule.remove();
      return;
    }
    const children = atRule.nodes.slice();
    atRule.replaceWith(children);
  });
}

/**
 * Unwrap top-level `@layer` blocks in cascade order so browsers without CSS
 * Cascade Layers (Chrome/Android WebView < 99) apply every Tailwind rule in
 * the intended order (`properties < theme < base < components < utilities <
 * unlayered`).
 */
function unwrapTopLevelLayers(root) {
  const layerOrder = [];
  const layerBuckets = new Map();
  const prelude = []; // @charset, @import must stay at top
  const unlayered = [];

  const registerLayer = (name) => {
    if (!layerOrder.includes(name)) layerOrder.push(name);
    if (!layerBuckets.has(name)) layerBuckets.set(name, []);
  };

  for (const node of root.nodes.slice()) {
    node.remove();
    if (node.type === "atrule" && (node.name === "charset" || node.name === "import")) {
      prelude.push(node);
      continue;
    }
    if (node.type === "atrule" && node.name === "layer") {
      if (!node.nodes || node.nodes.length === 0) {
        // Statement form: `@layer theme, base, components, utilities;`
        for (const rawName of node.params.split(",")) {
          const name = rawName.trim();
          if (name) registerLayer(name);
        }
      } else {
        const name = node.params.trim() || "__anonymous__";
        registerLayer(name);
        unwrapNestedLayers(node);
        layerBuckets.get(name).push(...node.nodes.slice());
      }
      continue;
    }
    if (node.type === "atrule") {
      unwrapNestedLayers(node);
    }
    unlayered.push(node);
  }

  // Enforce canonical Tailwind layer order (`properties` MUST precede
  // `utilities` so `--tw-*: initial` defaults never override utility rules),
  // keeping any unknown layers afterward in first-seen order.
  const orderedNames = [
    ...LAYER_ORDER_HINT.filter((name) => layerBuckets.has(name)),
    ...layerOrder.filter((name) => !LAYER_ORDER_HINT.includes(name)),
  ];

  for (const node of prelude) root.append(node);
  for (const name of orderedNames) {
    for (const child of layerBuckets.get(name) ?? []) {
      root.append(child);
    }
  }
  for (const node of unlayered) root.append(node);
}

/**
 * Clone Tailwind v4's `@property` fallback block under a standalone
 * `@supports not (inset: 0)` guard so Chrome < 85 (which lacks `@property` and
 * doesn't match Safari's `-webkit-hyphens` or Firefox's `-moz-orient`) gets
 * `--tw-*` custom property defaults without depending on parsing newer CSS
 * Color 5 syntax inside Tailwind's combined `@supports` prelude.
 */
function patchPropertyFallbackSupports(root) {
  let hasStandaloneGuard = false;
  root.walkAtRules("supports", (atRule) => {
    if (atRule.params.replace(/\s+/g, "") === "not(inset:0)") {
      hasStandaloneGuard = true;
    }
  });
  if (hasStandaloneGuard) return;

  const targets = [];
  root.walkAtRules("supports", (atRule) => {
    if (atRule.params.includes("-webkit-hyphens") && atRule.params.includes("-moz-orient")) {
      targets.push(atRule);
    }
  });
  for (const atRule of targets) {
    const cloned = atRule.clone({ params: "not (inset: 0)" });
    atRule.after(cloned);
  }
}

/**
 * PostCSS plugin entry point.
 */
export default function postcssLegacyCompat() {
  return {
    postcssPlugin: "postcss-legacy-compat",
    OnceExit(root) {
      unwrapTopLevelLayers(root);
      patchPropertyFallbackSupports(root);

      const pendingInserts = [];

      root.walkRules((rule) => {
        // 1. Process declarations first so any cloned selector-split rules
        // below automatically inherit every declaration transform.
        const inKeyframes = rule.parent?.type === "atrule" && rule.parent.name.endsWith("keyframes");
        const transformParts = { translate: null, rotate: null, scale: null };
        let hasTransformImportant = false;
        let existingTransform = null;

        rule.walkDecls((decl) => {
          // 1a. Add `vh` fallback before any `dvh`/`svh`/`lvh` unit (Chrome < 108).
          if (/(?<![a-zA-Z0-9_.-])(\d*\.?\d+)[dsl]vh\b/i.test(decl.value)) {
            const fallbackVal = decl.value.replace(/(?<![a-zA-Z0-9_.-])(\d*\.?\d+)[dsl]vh\b/gi, "$1vh");
            if (fallbackVal !== decl.value) {
              const prev = decl.prev();
              if (!(prev && prev.type === "decl" && prev.prop === decl.prop && prev.value === fallbackVal)) {
                decl.cloneBefore({ value: fallbackVal });
              }
            }
          }

          // 1b. Expand CSS logical properties to physical equivalents (Chrome < 87).
          const physical = expandLogicalDecl(decl);
          if (physical) {
            for (const { prop, value } of physical) {
              decl.cloneBefore({ prop, value });
            }
            decl.remove();
            return;
          }

          // 1c. Record standalone `translate`/`rotate`/`scale` fallbacks (Chrome < 104).
          if (decl.prop === "transform") {
            existingTransform = decl.value.trim();
            if (decl.important) hasTransformImportant = true;
          } else if (decl.prop === "translate" || decl.prop === "scale" || decl.prop === "rotate") {
            const fb = transformFallbackFor(decl.prop, decl.value);
            if (fb) {
              transformParts[decl.prop] = fb;
              if (decl.important) hasTransformImportant = true;
            }
          }
        });

        // 2. Expand `:where()` / `:is()` (Chrome < 88) and isolate modern-only
        // selectors (`:popover-open`, `:open`, `::file-selector-button`) into
        // separate rules so older WebViews keep the compatible selectors.
        const splitModernSelectors = [];
        if (
          rule.selector.includes(":where(") ||
          rule.selector.includes(":is(") ||
          MODERN_ONLY_PSEUDO.test(rule.selector)
        ) {
          const expanded = expandSelectorList(rule.selector);
          const modernOnly = expanded.filter((s) => MODERN_ONLY_PSEUDO.test(s));
          const compatible = expanded.filter((s) => !MODERN_ONLY_PSEUDO.test(s));

          if (compatible.length > 0 && modernOnly.length > 0) {
            rule.selector = compatible.join(", ");
            for (const modernSel of modernOnly) {
              const cloned = rule.clone({ selector: modernSel });
              pendingInserts.push({ after: rule, node: cloned });
              splitModernSelectors.push(modernSel);
            }
          } else if (expanded.length > 0) {
            rule.selector = expanded.join(", ");
          }
        }

        // 3. Emit one combined `@supports not (translate: 0)` fallback right
        // after the rule in CSS Transforms Level 2 spec order (translate ->
        // rotate -> scale -> transform). All three individual properties
        // shipped together in Chrome 104 / Safari 14.1, so modern browsers
        // ignore this block (avoiding double transforms). Emit a separate
        // fallback rule for each isolated modern-only selector so older
        // browsers don't invalidate the compatible fallback.
        const orderedTransform = [transformParts.translate, transformParts.rotate, transformParts.scale].filter(Boolean);
        if (!inKeyframes && orderedTransform.length > 0) {
          const composedTransform =
            existingTransform && existingTransform !== "none"
              ? `${orderedTransform.join(" ")} ${existingTransform}`
              : orderedTransform.join(" ");
          for (const sel of [rule.selector, ...splitModernSelectors]) {
            const supportsRule = postcss.atRule({
              name: "supports",
              params: "not (translate: 0)",
            });
            const fallbackRule = postcss.rule({ selector: sel });
            fallbackRule.append(
              postcss.decl({
                prop: "transform",
                value: composedTransform,
                important: hasTransformImportant,
              }),
            );
            supportsRule.append(fallbackRule);
            pendingInserts.push({ after: rule, node: supportsRule });
          }
        }
      });

      // Preserve insertion order when multiple nodes are appended after the same rule.
      const lastInsertedAfter = new Map();
      for (const { after, node } of pendingInserts) {
        const anchor = lastInsertedAfter.get(after) ?? after;
        anchor.after(node);
        lastInsertedAfter.set(after, node);
      }
    },
  };
}

postcssLegacyCompat.postcss = true;
