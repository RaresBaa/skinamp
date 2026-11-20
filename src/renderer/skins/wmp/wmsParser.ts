// Tolerant parser for .wms skin definitions.
// Real-world .wms files are "XML-ish": often UTF-16, case-insensitive, with stray
// ampersands, unquoted attributes and unclosed tags, so DOMParser is not usable.

export interface WmsNode {
  /** Upper-cased tag name, e.g. "BUTTONGROUP". */
  tag: string;
  /** Attribute names are lower-cased; values are entity-decoded. */
  attrs: Record<string, string>;
  /** Original attribute name spelling (lower -> original), for diagnostics. */
  attrNames: Record<string, string>;
  children: WmsNode[];
  parent?: WmsNode;
}

export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  // BOM-less UTF-16: lots of zero bytes in odd/even positions.
  if (bytes.length >= 4) {
    let evenZeros = 0;
    let oddZeros = 0;
    const n = Math.min(bytes.length, 400);
    for (let i = 0; i < n; i++) if (bytes[i] === 0) (i % 2 ? oddZeros++ : evenZeros++);
    if (oddZeros > n / 4 && evenZeros < n / 20) return new TextDecoder('utf-16le').decode(bytes);
    if (evenZeros > n / 4 && oddZeros < n / 20) return new TextDecoder('utf-16be').decode(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Elements that never have children. Treating them as closed right away keeps
 * siblings from being swallowed when a skin forgets the closing tag.
 */
const LEAF_TAG = /(BUTTON|ELEMENT|SLIDER|TEXT|VIDEO|EFFECTS|PLAYLIST|SETTINGS|PLAYER|PROGRESSBAR)$/;

/** Parses the whole document and returns a synthetic root whose children are the top-level elements. */
/**
 * Parses loose XML. `leaf` names tags that never have children even when not self-closed
 * (WMP skins write <BUTTON …> without closing it); other dialects pass their own.
 */
export function parseWms(text: string, leaf: RegExp = LEAF_TAG): WmsNode {
  const root: WmsNode = { tag: '#ROOT', attrs: {}, attrNames: {}, children: [] };
  let cur = root;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    i = lt;

    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (text[i + 1] === '?' || text[i + 1] === '!') {
      const end = text.indexOf('>', i);
      i = end < 0 ? len : end + 1;
      continue;
    }

    if (text[i + 1] === '/') {
      // Closing tag: pop to the nearest matching open element (ignores strays).
      const end = text.indexOf('>', i);
      const name = text.slice(i + 2, end < 0 ? len : end).trim().toUpperCase();
      i = end < 0 ? len : end + 1;
      for (let n: WmsNode | undefined = cur; n && n !== root; n = n.parent) {
        if (n.tag === name) {
          cur = n.parent ?? root;
          break;
        }
      }
      continue;
    }

    // Opening tag.
    i++;
    const nameMatch = /^[A-Za-z_][\w:.-]*/.exec(text.slice(i, i + 64));
    if (!nameMatch) continue; // a stray '<' in text
    const node: WmsNode = { tag: nameMatch[0].toUpperCase(), attrs: {}, attrNames: {}, children: [], parent: cur };
    i += nameMatch[0].length;

    let selfClosing = false;
    while (i < len) {
      while (i < len && /\s/.test(text[i])) i++;
      if (text[i] === '>') {
        i++;
        break;
      }
      if (text[i] === '/' && text[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }
      const an = /^[^\s=/>]+/.exec(text.slice(i, i + 128));
      if (!an) {
        i++;
        continue;
      }
      const attrName = an[0];
      i += attrName.length;
      while (i < len && /\s/.test(text[i])) i++;
      let value = 'true';
      if (text[i] === '=') {
        i++;
        while (i < len && /\s/.test(text[i])) i++;
        const q = text[i];
        if (q === '"' || q === "'") {
          const end = text.indexOf(q, i + 1);
          value = text.slice(i + 1, end < 0 ? len : end);
          i = end < 0 ? len : end + 1;
        } else {
          const m = /^[^\s>]*/.exec(text.slice(i))!;
          value = m[0].endsWith('/') && text[i + m[0].length] === '>' ? m[0].slice(0, -1) : m[0];
          i += value.length;
        }
      }
      const key = attrName.toLowerCase();
      node.attrs[key] = decodeEntities(value);
      node.attrNames[key] = attrName;
    }

    cur.children.push(node);
    if (!selfClosing && !leaf.test(node.tag)) cur = node;
  }
  return root;
}

export function findFirst(node: WmsNode, tag: string): WmsNode | undefined {
  for (const c of node.children) {
    if (c.tag === tag) return c;
    const f = findFirst(c, tag);
    if (f) return f;
  }
  return undefined;
}

export function findAll(node: WmsNode, tag: string, out: WmsNode[] = []): WmsNode[] {
  for (const c of node.children) {
    if (c.tag === tag) out.push(c);
    findAll(c, tag, out);
  }
  return out;
}

/**
 * WMP also runs the script named like the skin definition (Kids.wms → Kids.js) in views that
 * name no scriptFile; several skins, Microsoft's samples among them, rely on it. The loaders
 * record that file on the THEME node under this attribute, so imported packages keep it too.
 */
export const IMPLICIT_SCRIPT_ATTR = 'skinamp:implicitscript';

/** The implicit script's name for a .wms path, if `exists` finds it. */
export function implicitScriptFor(wmsPath: string, exists: (name: string) => boolean): string | undefined {
  const js = (wmsPath.split(/[\/]/).pop() ?? '').replace(/\.wms$/i, '.js');
  return js !== '.js' && exists(js) ? js : undefined;
}
