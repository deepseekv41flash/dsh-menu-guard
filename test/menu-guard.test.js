import { strict as assert } from 'node:assert'
import test from 'node:test'

import { guardMenuBundle } from '../lib/index.js'

/** The shape shipped by 0.2.3-alpha.4 (and upstream master at the time of writing). */
const BUNDLE = 'const anchorName=`--dsh-menu-trigger-x`;'
  + 'const[externalAnchor,setExternalAnchor]=(0,react.useState)(null);'
  + 'const positioned=!portal||anchorRef===void 0||externalAnchor!==null;'
  + '(0,react.useEffect)(()=>{if(!open||!portal||anchorRef===void 0){setExternalAnchor(null);return}'
  + 'const element=anchorRef.current;setExternalAnchor(element);if(element===null)return;'
  + 'const previous=element.style.getPropertyValue(`anchor-name`);});'

test('guards both unguarded setters of the anchor effect', () => {
  const result = guardMenuBundle(BUNDLE)
  assert.equal(result.patched, true)
  assert.equal(result.reason, 'clear+publish')
  assert.ok(result.text.includes('{if(externalAnchor!==null)setExternalAnchor(null);return}'))
  assert.ok(result.text.includes('if(element!==externalAnchor)setExternalAnchor(element);'))
})

test('leaves the rest of the bundle byte-identical', () => {
  const result = guardMenuBundle(BUNDLE)
  const strip = (text) => text
    .split('{if(externalAnchor!==null)setExternalAnchor(null);return}').join('{setExternalAnchor(null);return}')
    .split('if(element!==externalAnchor)setExternalAnchor(element);').join('setExternalAnchor(element);')
  assert.equal(strip(result.text), BUNDLE)
})

test('is idempotent and reports the already-guarded bundle', () => {
  const once = guardMenuBundle(BUNDLE).text
  const twice = guardMenuBundle(once)
  assert.equal(twice.patched, false)
  assert.equal(twice.reason, 'already-guarded')
  assert.equal(twice.text, once)
})

test('passes bundles that do not carry the portal Menu through untouched', () => {
  const other = 'console.log("some other client module")'
  const result = guardMenuBundle(other)
  assert.equal(result.patched, false)
  assert.equal(result.reason, 'no-menu')
  assert.equal(result.text, other)
})

test('degrades to a pass-through when the effect shape moves', () => {
  const moved = 'const[externalAnchor,setExternalAnchor]=(0,react.useState)(null);'
    + 'const anchorName="x";(0,react.useEffect)(()=>{if(!open){return setExternalAnchor(null)}})'
  const result = guardMenuBundle(moved)
  assert.equal(result.patched, false)
  assert.equal(result.reason, 'pattern-moved')
  assert.equal(result.text, moved)
})

test('handles empty and non-string input', () => {
  assert.deepEqual(guardMenuBundle(''), { patched: false, reason: 'empty', text: '' })
  assert.deepEqual(guardMenuBundle(undefined), { patched: false, reason: 'empty', text: undefined })
})
