import { Parser, type Handler } from 'htmlparser2'

/** Parse document content, omitting HTML template fragments. The snapshot marks live shadow roots
 * separately so the serialization's template wrappers do not hide observed content. */
export function parseActiveHtml(html: string, handler: Partial<Handler>, shadowMarker?: string) {
  const templates: boolean[] = []
  let inertDepth = 0
  const parser = new Parser({
    onopentag(name, attributes, implied) {
      if (name === 'template') {
        const inert =
          inertDepth > 0 ||
          !shadowMarker ||
          attributes['data-seotools-shadow-root'] !== shadowMarker
        templates.push(inert)
        if (inert) inertDepth++
        return
      }
      if (inertDepth === 0) handler.onopentag?.(name, attributes, implied)
    },
    onclosetag(name, implied) {
      if (name === 'template') {
        if (templates.pop()) inertDepth--
        return
      }
      if (inertDepth === 0) handler.onclosetag?.(name, implied)
    },
    ontext(text) {
      if (inertDepth === 0) handler.ontext?.(text)
    },
    onend() {
      handler.onend?.()
    },
  })
  parser.end(html)
}
