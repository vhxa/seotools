import { Parser, type Handler } from 'htmlparser2'

/** Parse document content, omitting HTML template fragments. The snapshot marks live shadow roots
 * separately so the serialization's template wrappers do not hide observed content. */
export function parseActiveHtml(
  html: string,
  handler: Partial<Handler>,
  options: {
    shadowTemplateOffsets?: readonly number[]
    includeTemplateElements?: boolean
  } = {},
) {
  const { shadowTemplateOffsets, includeTemplateElements } = options
  const shadowOffsets = shadowTemplateOffsets && new Set(shadowTemplateOffsets)
  const templates: boolean[] = []
  const inertScopes: Map<string, number>[] = []
  // htmlparser2 can unwind its stack all the way to a matching ancestor. Within an inert fragment
  // that would close the template and wrongly make the rest of its content live.
  const parser = new (class extends Parser {
    override onclosetag(start: number, endIndex: number) {
      const scope = inertScopes.at(-1)
      if (scope) {
        const name = html.slice(start, endIndex).toLowerCase()
        if (name !== 'template' && !scope.has(name)) {
          this.startIndex = endIndex + 1
          return
        }
      }
      super.onclosetag(start, endIndex)
    }
  })({
    onopentag(name, attributes, implied) {
      const scope = inertScopes.at(-1)
      if (name === 'template') {
        // CSS selectors still see the template element and its place among siblings.
        if (includeTemplateElements && !scope) handler.onopentag?.(name, attributes, implied)
        const inert = !!scope || !shadowOffsets?.has(parser.startIndex)
        templates.push(inert)
        if (inert) inertScopes.push(new Map())
      } else if (scope) {
        const tag = name.toLowerCase()
        scope.set(tag, (scope.get(tag) ?? 0) + 1)
      } else {
        handler.onopentag?.(name, attributes, implied)
      }
    },
    onclosetag(name, implied) {
      const scope = inertScopes.at(-1)
      if (name === 'template') {
        if (templates.pop()) inertScopes.pop()
        if (includeTemplateElements && inertScopes.length === 0) handler.onclosetag?.(name, implied)
      } else if (scope) {
        const tag = name.toLowerCase()
        const count = scope.get(tag) ?? 0
        if (count <= 1) scope.delete(tag)
        else scope.set(tag, count - 1)
      } else {
        handler.onclosetag?.(name, implied)
      }
    },
    ontext(text) {
      if (inertScopes.length === 0) handler.ontext?.(text)
    },
    onend() {
      handler.onend?.()
    },
  })
  parser.end(html)
}
