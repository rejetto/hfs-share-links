const assert = require('node:assert/strict')
const test = require('node:test')
const linkTimers = require('../dist/linkTimers')

test('expiry waits for the last previously admitted transfer, even if it aborts', async () => {
    const deleted = []
    const link = { source: '/file', deleteFileOnExpiration: true }
    const timers = linkTimers(() => {}, item => deleted.push(item), () => {})
    let finish, abort
    const a = new Promise(resolve => { finish = resolve })
    const b = new Promise((resolve, reject) => { abort = reject })
    for (const completed of [a, b])
        timers.trackDownload(link, { method: 'GET', res: {}, state: { completed } })
    timers.deleteWhenIdle(link)
    finish()
    await a
    assert.deepEqual(deleted, [])
    abort(Error('closed'))
    await b.catch(() => {})
    assert.deepEqual(deleted, [link])
})
