import { RENDER_LIMITS } from './limits'

/** Installed before page scripts, in the same isolated world that serializes the DOM. */
export const observeDocument = `(() => {
  let leaving;
  navigation.addEventListener('navigate', event => {
    if (event.isTrusted && (event.navigationType === 'reload' || !event.destination.sameDocument))
      leaving = event;
  });

  const scriptFailures = new Map();
  let overflow = false;
  const record = (url, code) => {
    if (url.length > ${RENDER_LIMITS.urlChars} ||
        (!scriptFailures.has(url) && scriptFailures.size >= ${RENDER_LIMITS.requests})) {
      overflow = true;
      return;
    }
    if (code === 'SCRIPT_BLOCKED_BY_CSP' || !scriptFailures.has(url)) scriptFailures.set(url, code);
  };
  addEventListener('error', event => {
    if (!event.isTrusted) return;
    // An inline module whose import the browser rejects has no src of its own: it still failed.
    if (event.target instanceof HTMLScriptElement)
      record(event.target.src || location.href, 'SCRIPT_LOAD_FAILED');
  }, true);
  addEventListener('securitypolicyviolation', event => {
    if (!event.isTrusted || event.disposition !== 'enforce' ||
        !/^script-src(?:-attr|-elem)?$/.test(event.effectiveDirective)) return;
    const url = /^(?:https?):/.test(event.blockedURI) ? event.blockedURI : location.href;
    record(url, 'SCRIPT_BLOCKED_BY_CSP');
  }, true);

  globalThis.seotoolsDocumentState = () => ({
    // A canceled navigation or a Navigation API interception retains the original document.
    leaving: leaving && !leaving.defaultPrevented && !leaving.signal.aborted && !navigation.transition
      ? leaving.destination.url : null,
    scriptFailures: [...scriptFailures].map(([url, code]) => ({ url, code })),
    overflow,
  });
})()`

export function serializeDocument(cutoffMs: number, shadowMarker: string): string {
  return `(async () => {
    const navigation = performance.getEntriesByType('navigation')[0];
    const parsedAt = navigation?.domContentLoadedEventEnd || null;
    const elapsed = () => parsedAt === null ? null : performance.now() - parsedAt;
    const cutoff = ${cutoffMs};
    let afterMs = elapsed();
    while (afterMs !== null && afterMs < cutoff) {
      await new Promise(resolve => setTimeout(resolve, cutoff - afterMs));
      afterMs = elapsed();
    }
    const url = location.href;
    const state = globalThis.seotoolsDocumentState();
    const root = document.documentElement;
    const elements = root.querySelectorAll('*');
    const hasShadow = Array.prototype.some.call(elements, element => element.shadowRoot);
    let markup = root;
    if (hasShadow) {
      // The browser serializes live shadow roots as templates. Give them a worker-owned marker
      // on a detached copy so they cannot be confused with a site's inert templates.
      const detached = document.implementation.createHTMLDocument();
      markup = detached.importNode(root, true);
      const copyRoots = [[markup, elements]];
      for (const [copy, descendants] of copyRoots) {
        const copies = copy.querySelectorAll('*');
        for (let i = 0; i < descendants.length; i++) {
          const shadow = descendants[i].shadowRoot;
          if (!shadow) continue;
          const template = detached.createElement('template');
          template.setAttribute('shadowrootmode', shadow.mode);
          template.setAttribute('data-seotools-shadow-root', ${JSON.stringify(shadowMarker)});
          for (const child of shadow.childNodes)
            template.content.appendChild(detached.importNode(child, true));
          copies[i].prepend(template);
          copyRoots.push([template.content, shadow.querySelectorAll('*')]);
        }
      }
    }
    let text = '<!DOCTYPE html>' + markup.outerHTML;
    const shadowTemplateOffsets = [];
    if (hasShadow) {
      // Replace the private marker before returning HTML. The trusted offsets distinguish the
      // generated wrappers, while the captured markup and offsets remain stable between renders.
      const opening = '<template shadowrootmode="open">';
      const marked = '<template shadowrootmode="open" data-seotools-shadow-root="' +
        ${JSON.stringify(shadowMarker)} + '">';
      const parts = text.split(marked);
      let offset = -opening.length;
      for (let i = 0; i < parts.length - 1; i++) {
        offset += opening.length + parts[i].length;
        shadowTemplateOffsets.push(offset);
      }
      text = parts.join(opening);
    }
    const bytes = new TextEncoder().encode(text);
    const html = new TextDecoder().decode(bytes.slice(0, ${RENDER_LIMITS.domBytes}), { stream: true });
    return { html, shadowTemplateOffsets: shadowTemplateOffsets.filter(offset => offset < html.length),
      truncated: bytes.length > ${RENDER_LIMITS.domBytes}, afterMs, url, ...state };
  })()`
}

export function isScriptFailure(value: unknown): value is { url: string; code: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'url' in value &&
    typeof value.url === 'string' &&
    'code' in value &&
    typeof value.code === 'string'
  )
}
