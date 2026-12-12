# dsh-menu-guard

> Rewrites the two **unconditional `setState` calls** of the portal `Menu` inside `@deepseek-ai/dsh-client-ui-primitives` at the transport layer, so React 19's `#185` (Maximum update depth exceeded) render loop never starts.

DSH (DeepSeek Harness) plugin · **zero dependencies** · **host half only** · **no build step** · **never touches `app.asar`** · MIT

**This is a temporary workaround for an upstream defect.** Tracked as
`deepseek-harness` discussion
[#14605](https://github.com/deepseek-ai/deepseek-harness/discussions/14605); once the guard ships upstream this plugin degenerates into a pass-through, so keeping it installed is harmless.

中文: [README.md](README.md)

---

## What it fixes

On the 0.2.3 alpha line (verified on `0.2.3-alpha.4`, desktop `2.0.25-next`) every conversation row carries a **closed** portal `Menu`:

```js
const [externalAnchor, setExternalAnchor] = useState(null)

useEffect(() => {                       // ← no dependency array
  if (!open || !portal || anchorRef === undefined) {
    setExternalAnchor(null)             // ← writes state on every render
    return
  }
  const element = anchorRef.current
  setExternalAnchor(element)            // ← same
  ...
})
```

Every streaming commit re-runs those menus' passive effects; React 19's nested-update counter climbs past 50 and throws:

```
[session-controller] subscriber failed: Error: Minified React error #185
```

Consequences: log spam, and the subscriber update is dropped, so a turn row can stay on "Called tools and ran code / Stopped" until the page is reloaded — even though the host finished the turn normally.

**Signature**: only during streaming turns, exactly zero while idle:

```
04:41  2 | 04:47  5 | 04:51  5 | 04:53  6
04:42  1 | 04:48  7 | 04:52  7 | 04:54  4
04:43  4 | 04:50  3
04:44  3
———— 04:54 -> 05:10 idle 16 min: 0 ————
05:10  3 | 05:11  1     (next streaming turn starts, reproduces immediately)
```

## Why a plugin can fix it

`Menu` is **not in the shell bundle** (`/assets/index-*.js` is served from disk by the desktop shell, unreachable for plugins). It is a `dsh.client` module, bundled into the client-modules **combo** and served by the Host through the `/plugins` **prefix route**. Meanwhile:

1. The desktop `dsh-app://` protocol serves only `/`, `/index.html` and `/assets/*` from disk; **everything else is forwarded to the Host with auth**.
2. The Host webserver matches **exact routes before prefix routes**, and `register()` only rejects a duplicate of the same `kind` + `path` — core owns `prefix:"/plugins"`, this plugin owns `exact:"/plugins"`, so both can coexist and the exact one wins.
3. `clientModules.fetchBundle(request)` is a public service method, so the plugin can read the original bundle bytes without a loopback request.

The resource therefore: fetch the original combo → replace only those two setters → return the bytes unchanged otherwise (`cache-control: no-store`).

No disk writes, **no `app.asar` patching**, and a desktop update does not overwrite it. Combos without `Menu` (bootstrap and the other batches) stream straight through, unbuffered.

## Install

Wire it into a profile as a link dependency plus a bundle (example: `profiles/desktop`):

```json
{
  "dependencies": { "dsh-menu-guard": "link:C:/Users/Admin/dsh-menu-guard" },
  "dsh": { "profile": { "bundles": [ "dsh-menu-guard" ] } }
}
```

Point `node_modules/dsh-menu-guard` at that directory (junction/symlink) and restart (or hot-reload). Without a link, drop it in as a normal local package and insert it by hand into the profile's own `cordis.patch.yml`:

```yaml
- insert:
    - id: menu-guard
      name: dsh-menu-guard
```

You should see in the host log:

```
menu-guard: combo route /plugins claimed; status at /menu-guard/status
```

## ⚠️ One hard reload after installing

The original combo is served with `public, max-age=31536000, immutable`, so the browser very likely already cached the **unpatched** copy and a normal reload will not refetch it. Press **Ctrl+Shift+R** once (or enable "Disable cache" in DevTools and reload). Everything this plugin serves carries `no-store`, so it never happens again.

## Making it take effect in DSH NEXT: use "Hot Reload"

The desktop menu's **Hot Reload** item (`action("热重载", "reload")` in `app.asar/lib/main.js`) runs two phases, which is exactly what this plugin needs:

1. `runtime.hotReload()` — host-side reconcile (`[host] hot-reload.start` → `hot-reload.complete {applied,warnings,pendingCount}`);
2. `reloadMain()` — immediately after, a full renderer document reload (`[renderer] renderer.navigation {"cause":"reload"}` → `renderer.ready`).

Measured on 2026-12-12 with `2.0.25-next`: `applied:true`, `durationMs:455`, `pendingCount:0`; the only warning was a `read ECONNRESET` caused by the page reload dropping its SSE stream — normal noise. Because this plugin answers with `no-store`, that reload **refetches** the patched combo; confirm with `target` incrementing in `/menu-guard/status`.

> Note: that page reload is a **normal** reload and does not bypass the HTTP cache. Only the very first install needs a hard refresh; every "Hot Reload" afterwards picks up the current bytes.

If `#185` comes back after a Hot Reload, check `/menu-guard/status`: `target` not increasing means the page did not refetch the combo; `target` increasing while `patched` does not means the minified shape moved (`reason` becomes `pattern-moved` or `already-guarded`).

## Verify

```bash
curl -s http://127.0.0.1:57309/menu-guard/status
```

```json
{ "version": 1, "requests": 6, "target": 2, "patched": 2, "reason": "clear+publish", "lastPatchedBytes": 6698750 }
```

- `patched` increments once per request for a combo carrying `Menu`;
- after the patch, run one long streaming turn **with tool rows**: `React error #185` in the log should drop from "several per minute" to **0** (compare timestamps; historical lines do not count);
- `reason` is one of `clear+publish` (both setters guarded), `already-guarded` (upstream fixed), `pattern-moved` (shape changed → pass-through plus one warn), `no-menu` (this combo has no `Menu`).

## Configuration

```yaml
- insert:
    - id: menu-guard
      name: dsh-menu-guard
      config:
        enabled: true       # false = register nothing
        statusRoute: true   # turn /menu-guard/status off
        log: true           # one info line on the first patch, one warn when the shape moved
```

## Uninstall / rollback

- Remove the package from `dsh.profile.bundles` and `dependencies` (or set `enabled: false`) and reload — `/plugins` immediately falls back to core's prefix route;
- hard-reload once afterwards so the browser drops the patched copy.

## Limits and risks

| Item | Detail |
|---|---|
| Depends on minified string shape | Only two fragments are recognised; if the shape changes it **passes the bundle through** (`pattern-moved` + one warn) instead of emitting broken JS |
| Combo only | The exact route matches pathname `/plugins` (combos); `/plugins/<id>/client.js` chunks still go to core's prefix route |
| Future core conflict | If upstream moves `/plugins` to an exact route, this registration throws and the plugin fails loudly in the log — observable, not silent |
| Not a fix | Once upstream ships the guard this plugin becomes a no-op; keep it as insurance or uninstall it |

## Links

- Upstream discussion: <https://github.com/deepseek-ai/deepseek-harness/discussions/14605>
- More DSH plugins by the same author: <https://github.com/deepseekv41flash?tab=repositories>
