import { afterEach, before, describe, it } from 'mocha'
import { strict as assert } from 'node:assert'
import ShareDB from 'sharedb'
import { getRootSignal, sub, unsub } from '../src/index.ts'
import connect from '../src/connect/test.js'
import { getConnection } from '../src/orm/connection.ts'
import { docSubscriptions } from '../src/orm/Doc.js'
import { assertDocSubscriptionsConsistent } from './_subscriptionAssertions.js'

before(connect)

// An OT type whose apply() returns a new snapshot rather than changing the one
// it is given, as rich-text's deltas do. ShareDB then sets doc.data to a new
// object on every op of that type, not only on a whole-doc replace, and the
// data tree must follow each one, on the connection that holds the doc and in
// every root that reads it, or the signals keep the value from before the op.
const appendType = {
  name: 'teamplay-test-append',
  uri: 'http://teamplay.test/types/append',
  create: data => ({ text: '', ...data }),
  apply: (snapshot, op) => ({ ...snapshot, text: snapshot.text + op.insert }),
  transform: op => op,
  compose: (a, b) => ({ insert: a.insert + b.insert })
}
ShareDB.types.register(appendType)

const call = fn => new Promise((resolve, reject) => fn(error => error ? reject(error) : resolve()))

describe('a doc of a type whose ops return new data', () => {
  const collection = 'docReplacingTypeTexts'
  const owned = []
  const roots = []
  let writer

  before(() => {
    writer = getConnection().agent.backend.connect()
  })

  afterEach(async () => {
    for (const $signal of owned.splice(0).reverse()) await unsub($signal)
    for (const $root of roots.splice(0)) await $root.close()
    await docSubscriptions.flushPendingDestroys()
    assertDocSubscriptionsConsistent(docSubscriptions)
  })

  // the next op the connection's doc applies
  const nextOp = id => new Promise(resolve => getConnection().get(collection, id).once('op', resolve))
  const root = rootId => {
    const $root = getRootSignal({ rootId })
    roots.push($root)
    return $root
  }

  it('a subscribed doc shows another connection\'s op, and so does another root', async () => {
    const id = 'held'
    await call(cb => writer.get(collection, id).create({ text: 'a' }, appendType.uri, cb))
    const $doc = await sub(root('replacing-held')[collection][id])
    owned.push($doc)
    assert.equal($doc.text.get(), 'a')
    const arrived = nextOp(id)
    const editor = writer.get(collection, id)
    await call(cb => editor.fetch(cb))
    await call(cb => editor.submitOp({ insert: 'b' }, cb))
    await arrived
    assert.equal($doc.text.get(), 'ab')
    const $other = await sub(root('replacing-held-other')[collection][id])
    owned.push($other)
    assert.equal($other.text.get(), 'ab')
  })

  it('a fetched doc shows an op its own connection submits', async () => {
    const id = 'fetched'
    await call(cb => writer.get(collection, id).create({ text: 'a' }, appendType.uri, cb))
    const $doc = await sub(root('replacing-fetched')[collection][id], { mode: 'fetch' })
    owned.push($doc)
    assert.equal($doc.text.get(), 'a')
    const applied = nextOp(id)
    await call(cb => getConnection().get(collection, id).submitOp({ insert: 'c' }, cb))
    await applied
    assert.equal($doc.text.get(), 'ac')
  })
})
