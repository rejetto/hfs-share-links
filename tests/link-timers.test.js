const assert = require('node:assert/strict')
const test = require('node:test')
const linkTimers = require('../dist/linkTimers')

test('expiry waits for the last previously admitted transfer, even if it aborts', async () => {
    let idle = false
    const link = { uri: '/file', deleteFileOnExpiration: true }
    const timers = linkTimers(() => {}, () => {})
    let finish, abort
    const a = new Promise(resolve => { finish = resolve })
    const b = new Promise((resolve, reject) => { abort = reject })
    for (const completed of [a, b])
        timers.trackDownload(link, { method: 'GET', res: {}, state: { completed } })
    const ready = timers.waitForDownloads(link.uri).then(() => { idle = true })
    finish()
    await a
    assert.equal(idle, false)
    abort(Error('closed'))
    await ready
    assert.ok(idle)
})

test('folder timers observe the actual operation and ignore permission probes and ZIP traversal', async () => {
    const { EventEmitter } = require('node:events')
    const link = { daysStartOnAccess: true, downloadMustFinish: true, days: 1 }
    const candidate = { link, normalizedUri: '/shared/', perms: new Set(['can_upload', 'can_delete', 'can_read', 'can_archive']) }
    let starts = 0
    const timers = linkTimers(() => { starts++ }, () => {})
    const ctx = { query: {}, path: '/shared/', status: 200, res: { writableFinished: true }, state: {} }
    for (const [method, extra, status, expected] of [
        ['GET', { serveApp: true }, 200, 0],
        ['GET', {}, 200, 0],
        ['POST', { browsing: '/other/' }, 200, 0],
        ['POST', { browsing: '/shared/' }, 200, 0],
        ['POST', { browsing: '/shared/' }, 403, 0],
        ['DELETE', {}, 403, 0],
        ['DELETE', {}, 200, 1],
    ]) {
        Object.assign(ctx, { method, state: extra, status })
        folderRequest()()
        assert.equal(starts, expected)
    }

    Object.assign(ctx, { method: 'POST', state: {}, status: 200 })
    folderRequest()
    const vetoed = { ctx }
    timers.uploadStarted(vetoed)
    await Promise.resolve()
    assert.equal(starts, 1)
    const accepted = { ctx }
    timers.uploadStarted(accepted)
    accepted.fileStream = new EventEmitter()
    await Promise.resolve()
    accepted.fileStream.emit('open')
    assert.equal(starts, 2)

    for (const state of [{ archive: 'zip' }, { fileSource: '/disk/f', vfsNode: { source: '/disk/f' } }]) {
        let finish
        Object.assign(ctx, { method: 'GET', state, body: { readableEnded: true } })
        ctx.state.completed = new Promise(resolve => { finish = resolve })
        ctx.state.includesLastByte = true
        const before = starts
        folderRequest()()
        assert.equal(starts, before)
        finish()
        await Promise.resolve()
        assert.equal(starts, before + 1)
    }

    function folderRequest() {
        return timers.folderRequest(ctx, ['share'], () => candidate, String)
    }
})

test('a WebDAV listing starts the folder timer, but inspecting the folder itself does not', () => {
    const link = { daysStartOnAccess: true, days: 1 }
    const candidate = { link, normalizedUri: '/shared/', perms: new Set(['can_list']) }
    let starts = 0
    const timers = linkTimers(() => { starts++ }, () => {})
    for (const [depth, expected, path = '/shared/'] of [['0', 0], ['1', 1], ['infinity', 2], ['1', 3, '//shared/']]) {
        const ctx = { method: 'PROPFIND', query: {}, path, status: 207, res: {}, state: {}, get: () => depth }
        timers.folderRequest(ctx, ['share'], () => candidate, String)()
        assert.equal(starts, expected)
    }
})

test('a WebDAV listing with repeated leading slashes starts the timer of the link that authorized it', () => {
    const started = []
    const timers = linkTimers(link => started.push(link.token), () => {})
    const [outer, inner] = [['outer', '/'], ['inner', '/shared/']].map(([token, normalizedUri]) =>
        ({ link: { token, daysStartOnAccess: true, days: 1 }, normalizedUri, perms: new Set(['can_list']) }))
    const accesses = { outer, inner }
    const ctx = { method: 'PROPFIND', query: {}, path: '//shared/', status: 207, res: {}, state: {}, get: () => '1' }
    const finish = timers.folderRequest(ctx, ['outer', 'inner'], token => accesses[token], String)
    ctx[timers.recordFolderGrant]('/shared/', 'can_list', inner)
    finish()
    assert.deepEqual(started, ['inner'])
})
