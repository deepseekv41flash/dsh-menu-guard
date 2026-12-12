/**
 * dsh-menu-guard — runtime workaround for deepseek-harness discussion #14605.
 *
 * The portal `Menu` in `@deepseek-ai/dsh-client-ui-primitives` publishes its
 * anchor from a dependency-less `useEffect` and calls `setExternalAnchor`
 * unconditionally, so every streaming commit re-enqueues the same update and
 * React 19's nested-update counter finally throws error #185 inside the
 * session-controller subscriber. The turn row can then stay on "in progress"
 * until the page is reloaded.
 *
 * The component is not in the shell bundle (`/assets/*`, served from disk by
 * the desktop shell and therefore out of reach for any plugin); it lives in the
 * client-modules combo bundle, which the Host answers through its `/plugins`
 * PREFIX route. The webserver matches an EXACT route before a prefix route and
 * only rejects a duplicate of the same (kind, path), so this plugin registers
 * an exact `/plugins` route, reads the original bundle through
 * `clientModules.fetchBundle()` and serves the same bytes with the two setters
 * guarded. Nothing on disk changes, and the patch turns itself into a
 * pass-through when upstream ships the guard.
 */
// Combos resolve to `<origin>/plugins/??<ids>&rev=<rev>` — note the TRAILING
// slash before the query, so the exact pathname is `/plugins/`. `/plugins` is
// registered as well so a future bundle URL without the slash keeps working;
// every path is claimed independently, so a route already taken by another
// instance downgrades to a warning instead of failing the whole plugin.
const BUNDLE_ROUTES = ['/plugins/', '/plugins']
const STATUS_ROUTE = '/menu-guard/status'
const TARGET_ENTRY = 'dsh-client-ui-primitives'

/** Name fragment of the unguarded closed-menu branch. */
const ANCHOR_CLEAR = '{setExternalAnchor(null);return}'
const ANCHOR_CLEAR_GUARDED = '{if(externalAnchor!==null)setExternalAnchor(null);return}'
/** Name fragment of the unguarded anchor publish. */
const ANCHOR_PUBLISH = 'const element=anchorRef.current;setExternalAnchor(element);'
const ANCHOR_PUBLISH_GUARDED = 'const element=anchorRef.current;if(element!==externalAnchor)setExternalAnchor(element);'

export const name = 'menu-guard'
export const inject = ['webServer', 'clientModules']

/**
 * Guard the two unconditional setters of the portal Menu anchor effect.
 *
 * Returns the original string whenever nothing matched, so an upstream fix (or
 * a reshaped bundle) degrades to a pass-through instead of a broken UI.
 *
 * @param {string} source raw bundle text
 * @returns {{ patched: boolean, reason: string, text: string }}
 */
export function guardMenuBundle(source) {
  if (typeof source !== 'string' || source.length === 0) {
    return { patched: false, reason: 'empty', text: source }
  }
  if (!source.includes('setExternalAnchor') || !source.includes('anchorName')) {
    return { patched: false, reason: 'no-menu', text: source }
  }
  if (source.includes(ANCHOR_CLEAR_GUARDED) && source.includes(ANCHOR_PUBLISH_GUARDED)) {
    return { patched: false, reason: 'already-guarded', text: source }
  }
  let text = source
  const hits = []
  if (text.includes(ANCHOR_CLEAR)) {
    text = text.split(ANCHOR_CLEAR).join(ANCHOR_CLEAR_GUARDED)
    hits.push('clear')
  }
  if (text.includes(ANCHOR_PUBLISH)) {
    text = text.split(ANCHOR_PUBLISH).join(ANCHOR_PUBLISH_GUARDED)
    hits.push('publish')
  }
  if (hits.length === 0) return { patched: false, reason: 'pattern-moved', text: source }
  return { patched: true, reason: hits.join('+'), text }
}

/** Copy the bundle headers, dropping the ones a rewritten body invalidates. */
function bundleHeaders(original, rewritten) {
  const headers = new Headers(original.headers)
  headers.delete('content-length')
  headers.delete('etag')
  headers.delete('last-modified')
  headers.delete('content-encoding')
  // The original combo answers `immutable` for a year; a rewritten body must
  // not be cached under that URL, or a reload would keep the unpatched copy.
  if (rewritten) headers.set('cache-control', 'no-store')
  return headers
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export function apply(ctx, config = {}) {
  if (config.enabled === false) {
    ctx.logger?.info?.('menu-guard: disabled by config')
    return
  }
  const log = config.log !== false
  const state = { version: 1, requests: 0, target: 0, patched: 0, reason: 'idle', lastPatchedBytes: 0, warned: false }

  const serveBundle = async (request) => {
    state.requests += 1
    let url
    try {
      url = new URL(request.url)
    } catch {
      return ctx.clientModules.fetchBundle(request)
    }
    // Combos list every entry id in the query: only the one carrying the Menu
    // needs buffering, everything else streams through untouched.
    if (!url.search.includes(TARGET_ENTRY)) return ctx.clientModules.fetchBundle(request)
    state.target += 1

    let original
    try {
      original = await ctx.clientModules.fetchBundle(request)
    } catch (error) {
      state.reason = `fetch-failed:${messageOf(error)}`
      if (log) ctx.logger?.warn?.(`menu-guard: clientModules.fetchBundle failed: ${state.reason}`)
      return new Response(null, { status: 502 })
    }
    const contentType = (original.headers.get('content-type') ?? '').toLowerCase()
    if (original.status !== 200 || !contentType.includes('javascript')) return original

    const source = await original.text()
    const result = guardMenuBundle(source)
    state.reason = result.reason
    if (!result.patched) {
      if (result.reason === 'pattern-moved' && !state.warned) {
        state.warned = true
        if (log) ctx.logger?.warn?.('menu-guard: ui-primitives Menu effect not found (upstream may have fixed #14605); serving the bundle unchanged')
      }
      return new Response(source, { status: original.status, headers: bundleHeaders(original, false) })
    }
    state.patched += 1
    state.lastPatchedBytes = result.text.length
    if (state.patched === 1 && log) {
      ctx.logger?.info?.('menu-guard: serving a guarded ui-primitives Menu bundle (React #19/#185 workaround active)')
    }
    return new Response(result.text, { status: original.status, headers: bundleHeaders(original, true) })
  }

  const bound = []
  for (const path of BUNDLE_ROUTES) {
    let release
    try {
      release = ctx.webServer.register({
        kind: 'exact',
        path,
        auth: 'anonymous',
        resource: (request) => serveBundle(request),
      })
    } catch (error) {
      // A second live instance (or a future core route) may already own this
      // exact path; the other paths still bind, and a restart settles it.
      if (log) ctx.logger?.warn?.(`menu-guard: route ${path} unavailable (${messageOf(error)}); continuing without it`)
      continue
    }
    ctx.effect(() => release, `menu-guard: client bundle route ${path}`)
    bound.push(path)
  }
  if (bound.length === 0) {
    state.reason = 'no-route'
    if (log) ctx.logger?.warn?.('menu-guard: no client bundle route could be claimed; the React #185 workaround is inactive')
  }

  if (config.statusRoute !== false) {
    let releaseStatus
    try {
      releaseStatus = ctx.webServer.register({
        kind: 'exact',
        path: STATUS_ROUTE,
        auth: 'anonymous',
        resource: () => new Response(`${JSON.stringify(state, null, 2)}\n`, {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        }),
      })
      ctx.effect(() => releaseStatus, 'menu-guard: status route')
    } catch (error) {
      if (log) ctx.logger?.warn?.(`menu-guard: status route unavailable (${messageOf(error)})`)
    }
  }

  if (log && bound.length > 0) {
    ctx.logger?.info?.(`menu-guard: combo route ${bound.join(' + ')} claimed; status at ${STATUS_ROUTE}`)
  }
}
