const assert = require('node:assert/strict')
const { test } = require('node:test')

const plugin = require('../dist/plugin.js')

test('folder links outside configured host root use the request host', async () => {
    const { customRest, creatorCtx } = makePlugin({
        links: [
            { token: 'inside', by: 'u', uri: '/dist/folder/', isFolder: true, perms: ['list'], days: 1 },
            { token: 'outside', by: 'u', uri: '/Movies/', isFolder: true, perms: ['list'], days: 1 },
        ],
        baseUrl: 'http://public.test',
        roots: { 'public.test': '/dist/' },
    })
    const ctx = creatorCtx('u', { url: 'http://request.test/~/api/plugins/share-links/get_links' })

    const outside = await customRest.get_links({ uri: '/Movies/' }, ctx)
    assert.equal(outside.list[0].baseUrl, 'http://request.test')
    assert.equal('sharePath' in outside.list[0], false)

    const inside = await customRest.get_links({ uri: '/dist/folder/' }, ctx)
    assert.equal(inside.list[0].baseUrl, 'http://public.test')
    assert.equal(inside.list[0].sharePath, '/folder/')
})

test('listing and deleting links always enforce ownership', async () => {
    const state = makePlugin({ links: [
        { uri: '/f', token: 'mine', by: 'u' },
        { uri: '/f', token: 'theirs', by: 'v' },
    ] })
    const ctx = state.creatorCtx()
    await assert.rejects(state.customRest.get_links([], ctx), e => e === 400)
    assert.throws(() => state.customRest.del_link({}, ctx), e => e === 400)
    assert.deepEqual((await state.customRest.get_links({}, ctx)).list.map(x => x.token), ['mine'])
    state.customRest.del_link({ token: 'theirs' }, ctx)
    assert.equal(state.links.length, 2)
    state.customRest.del_link({ token: 'mine' }, ctx)
    assert.deepEqual(state.links.map(x => x.token), ['theirs'])
})

test('HFS 0.57.16 Admin seeds new links with their defaults and preserves unknown legacy owners', () => {
    const config = typeof plugin.config === 'function'
        ? (0, eval)('(' + String(plugin.config) + ')')({})
        : JSON.parse(JSON.stringify(plugin.config, (_key, value) => typeof value === 'function' ? String(value) : value))
    const { fields } = config.links
    // this Admin reads valuesForAdd before evaluating any nested field builder serialized as a string
    const initial = typeof fields === 'function' ? fields(false) : fields
    const defaults = Object.fromEntries(Object.entries(initial).map(([key, field]) => [key, field.defaultValue]))
    assert.equal(defaults.by, null)
    assert.equal(defaults.downloadMustFinish, true)
    assert.equal(defaults.days, 1)
    // the duration counts only from first access, so the form offers it only then
    assert.ok(!fields({}).days)
    assert.ok(fields({ daysStartOnAccess: true }).days)
    assert.deepEqual(plugin.config.links.defaultValue, [])
    for (const owner of [{}, { by: '' }, { by: 'u' }, { by: null }])
        assert.equal(fields(owner).by.defaultValue, undefined)
})

test('renaming an account preserves its links and optional cleanup revokes only matching links', () => {
    const links = [
        { token: 'file', uri: '/f', by: 'u', deleteFileOnExpiration: true },
        { token: 'folder', uri: '/Movies/', isFolder: true, by: 'u' },
        { token: 'other', by: 'v' }, { token: 'admin', by: null }, { token: 'unknown' },
    ]
    const state = makePlugin({ links })
    state.events.accountRenamed({ from: 'u', to: 'renamed' })
    assert.deepEqual(state.links.map(x => x.by), ['renamed', 'renamed', 'v', null, undefined])
    assert.equal(state.events.accountReferences({ usernames: ['u'], cleanup: true }), undefined)
    assert.equal(state.events.accountReferences({ usernames: ['renamed'], cleanup: false }), 'Share-links (2)')
    assert.equal(state.links.length, 5)
    state.events.accountReferences({ usernames: ['renamed'], cleanup: true })
    assert.deepEqual(state.links.map(x => x.token), ['other', 'admin', 'unknown'])
})

test('old creator lists keep their policy after migration, rename, cleanup and restart', async () => {
    for (const config of [{}, { onlyFor: [] }]) {
        makePlugin({ config })
        assert.equal(config.creatorAccess, 'all')
    }
    const config = { onlyFor: ['anna'] }
    const accounts = new Map(['anna', 'bruno'].map(username => [username, { username }]))
    const state = makePlugin({ config, accounts })
    const list = (instance, username) => instance.customRest.get_links({}, instance.creatorCtx(username))
    assert.equal(config.creatorAccess, 'selected')
    assert.ok(await list(state, 'anna'))
    assert.equal(await list(state, 'bruno'), false)
    const anna = accounts.get('anna')
    accounts.delete('anna')
    anna.username = 'anna.rossi'
    accounts.set(anna.username, anna)
    state.events.accountRenamed({ from: 'anna', to: anna.username })
    assert.equal(await list(state, 'anna'), false)
    assert.ok(await list(state, 'anna.rossi'))
    const change = { usernames: ['anna.rossi'], cleanup: false }
    assert.equal(state.events.accountReferences(change), 'Share-links creator list')
    assert.deepEqual(config.onlyFor, ['anna.rossi'])
    state.events.accountReferences({ ...change, cleanup: true })
    assert.deepEqual(config.onlyFor, [])
    const restarted = makePlugin({ config, accounts })
    assert.equal(config.creatorAccess, 'selected')
    assert.equal(await list(restarted, 'anna.rossi'), false)
    assert.equal(await list(restarted, 'bruno'), false)
    config.creatorAccess = 'all'
    assert.ok(await list(restarted, 'bruno'))
    assert.equal(await list(restarted, ''), false)
})

test('guests can redeem existing links but only signed-in creators manage links', async () => {
    const links = [{ token: 'legacy', by: '', uri: '/f' }, { token: 'old', uri: '/g' }]
    let downloads = 0
    const state = makePlugin({ links, serveFileNode() { downloads++ } })
    const ctx = makeCtx()
    await assert.rejects(state.customRest.link({ uri: '/f' }, ctx), e => e === 401)
    assert.equal(await state.customRest.get_links({}, ctx), false)
    assert.throws(() => state.customRest.del_link({ token: 'legacy' }, ctx), e => e === 401)
    const entry = { n: 'f' }
    state.onDirEntry({ ctx, entry, node: { uri: '/f' } })
    assert.equal(entry.shareLinks, undefined)
    assert.deepEqual((await state.customRest.get_links({}, state.creatorCtx())).list, [])
    for (const { token } of links)
        await state.middleware({ ...ctx, query: { sharelink: token } })
    assert.equal(downloads, 2)
})

test('files and folders can be shared permanently while zero-day links keep their timer', async () => {
    const state = makePlugin()
    for (const uri of ['/file.txt', '/Movies/']) {
        const link = await state.customRest.link({ uri, token: uri, daysStartOnAccess: false }, state.creatorCtx())
        assert.equal(link.daysStartOnAccess, false)
        assert.equal(link.expiration, undefined)
    }
    const timed = await state.customRest.link({ uri: '/file.txt', days: 0 }, state.creatorCtx())
    assert.equal(timed.daysStartOnAccess, true)
    // the server dates a duration that does not wait for the first access, whatever the creator's clock says
    const dated = await state.customRest.link({ uri: '/file.txt', expiresInDays: 2 }, state.creatorCtx())
    assert.ok(Math.abs(new Date(dated.expiration) - Date.now() - 2 * 86400_000) < 5000)
    assert.equal(dated.daysStartOnAccess, false)
    assert.equal(dated.days, 0)
    for (const expiresInDays of [0, 1e9, 'soon', true])
        await assert.rejects(state.customRest.link({ uri: '/file.txt', expiresInDays }, state.creatorCtx()), x => x === 400)
    // a duration next to a refused first access never dated anything
    const undated = await state.customRest.link({ uri: '/file.txt', days: 2, daysStartOnAccess: false }, state.creatorCtx())
    assert.equal(undated.expiration, undefined)
    // a link saved with a numeric token could be neither opened nor deleted
    await assert.rejects(state.customRest.link({ uri: '/file.txt', token: 5 }, state.creatorCtx()), x => x === 400)
})

test('includePath is saved only for folder links', async () => {
    const state = makePlugin()
    const ctx = state.creatorCtx()

    const folder = await state.customRest.link({ uri: '/Movies/', isFolder: true, perms: ['list'], includePath: false }, ctx)
    assert.equal(folder.includePath, false)

    const file = await state.customRest.link({ uri: '/file.txt', includePath: false }, ctx)
    assert.equal('includePath' in file, false)
    assert.equal(state.links.at(-1).includePath, undefined)
})

test('links created through the API store a URI matching the resolved VFS target', async () => {
    const state = makePlugin({ urlToNode: async uri => ({ uri, isFolder: !uri.includes('.txt') }) })
    for (const [uri, expected] of [['/Movies', '/Movies/'], ['/notes.txt/', '/notes.txt'], ['/', '/']]) {
        await state.customRest.link({ uri, token: uri, daysStartOnAccess: false }, state.creatorCtx())
        assert.equal(state.links.at(-1).uri, expected)
        for (const filter of [uri, expected]) {
            const { list } = await state.customRest.get_links({ uri: filter }, state.creatorCtx())
            assert.deepEqual(list.map(link => link.token), [uri])
        }
    }
})

test('only the server assigns ownership and creation time, and disk paths are never accepted', async () => {
    const state = makePlugin()
    await state.customRest.link({ uri: '/file.txt', by: 'other', creation: 1, source: '/elsewhere', extra: true }, state.creatorCtx())
    const link = state.links[0]
    assert.equal(link.by, 'u')
    assert.ok(link.creation instanceof Date)
    assert.equal('source' in link, false)
    assert.equal('extra' in link, false)
})

test('listing links keeps the owners selected before a username changes hands', async () => {
    const state = makePlugin({ links: [{ token: 'different-owner', uri: '/f', by: 'other' }] })
    const listing = state.customRest.get_links({}, state.creatorCtx())
    state.events.accountRenamed({ from: 'u', to: 'renamed' })
    state.events.accountRenamed({ from: 'other', to: 'u' })
    assert.deepEqual((await listing).list, [])
})

test('listing and deleting require the authenticated account and its current group membership', async () => {
    for (const change of ['replace', 'disable', 'remove group']) {
        const account = { username: 'u', belongs: ['creators'] }
        const state = makePlugin({ accounts: new Map([['u', account]]),
            config: { creatorAccess: 'selected', onlyFor: ['creators'] }, links: [{ token: 'file', uri: '/f', by: 'u' }] })
        const listing = state.creatorCtx(), deletion = state.creatorCtx()
        for (const ctx of [listing, deletion])
            assert.equal((await state.customRest.get_links({}, ctx)).list.length, 1)
        if (change === 'replace') state.accounts.set('u', { ...account })
        if (change === 'disable') account.disabled = true
        if (change === 'remove group') account.belongs = []
        assert.equal(await state.customRest.get_links({}, listing), false)
        assert.throws(() => state.customRest.del_link({ token: 'file' }, deletion), e => e === 401)
        assert.equal(state.links.length, 1)
    }
})

test('creating a link uses the current creator after a rename and rejects a replaced account', async () => {
    for (const change of ['rename', 'recreate', 'restrict']) {
        const config = { creatorAccess: 'all' }
        const state = makePlugin({ config, async urlToNode(uri) {
            const account = state.accounts.get('u')
            if (change === 'restrict') {
                config.creatorAccess = 'selected'
                config.onlyFor = []
            }
            else {
                state.accounts.delete('u')
                if (change === 'rename') {
                    account.username = 'renamed'
                    state.accounts.set(account.username, account)
                    state.events.accountRenamed({ from: 'u', to: account.username })
                }
                else {
                    state.events.accountReferences({ usernames: ['u'], cleanup: true })
                    state.accounts.set('u', { username: 'u' })
                }
            }
            return { uri, source: '/tmp/source' }
        } })
        const creation = state.customRest.link({ uri: '/f' }, state.creatorCtx())
        if (change === 'rename') {
            await creation
            assert.equal(state.links[0].by, 'renamed')
        }
        else {
            await assert.rejects(creation, err => err === 401)
            assert.deepEqual(state.links, [])
        }
    }
})

test('short folder links redirect to the stored folder path', async () => {
    const { middleware } = makePlugin({
        links: [
            { token: 'folder-token', by: 'u', uri: '/Movies/', isFolder: true, perms: ['list'], days: 1 },
        ],
    })
    const ctx = makeCtx({ path: '/', query: { sharelink: 'folder-token' } })

    await middleware(ctx)

    assert.deepEqual(ctx.redirects, ['/Movies/?sharelink=folder-token'])
})

test('folder links already on the target path do not redirect', async () => {
    const { middleware } = makePlugin({
        links: [
            { token: 'folder-token', by: 'u', uri: '/Movies/', isFolder: true, perms: ['list'], days: 1 },
        ],
    })
    const ctx = makeCtx({ path: '/Movies/', query: { sharelink: 'folder-token' } })

    await middleware(ctx)

    assert.deepEqual(ctx.redirects, [])
})

test('a zero-duration first-access folder cannot grant access, and stays editable in Admin', async () => {
    const links = [{ token: 'legacy', uri: '/f/', by: 'u', isFolder: true, perms: ['list'], daysStartOnAccess: true, days: 0 }]
    const state = makePlugin({ links })
    await assert.rejects(state.customRest.link({ uri: '/f/', days: 0 }, state.creatorCtx()), /positive duration/)
    const ctx = makeCtx({ path: '/f/', query: { sharelink: 'legacy' } })
    assert.equal(await state.customRest.get_sharelink_access({ uri: '/f/' }, ctx), false)
    assert.equal(state.links.length, 1)
    assert.equal(state.links[0].token, 'legacy')
})

test('Admin initializes the download choice and validates manually entered folder URIs', async () => {
    // Admin evaluates the exported field builder in the browser, then seeds Add from fields(false)
    const fields = (0, eval)('(' + plugin.config.links.fields.toString() + ')')
    assert.equal(fields(false).downloadMustFinish.defaultValue, true)
    assert.ok(!fields({ uri: '/f/', expiration: new Date() }).downloadMustFinish)
    const row = { uri: '/f/', token: 'admin', perms: ['list'], daysStartOnAccess: true, days: 0 }
    assert.equal(typeof fields(row).days.getError(0), 'string')
    assert.equal(fields(row).days.getError(1), false)
    assert.equal(fields({ ...row, uri: '/file.txt' }).days.getError(0), false)
    const folder = { ...row, isFolder: false }
    const file = { ...row, isFolder: true, uri: '/file.txt' }
    assert.ok(fields(folder).includePath)
    assert.ok(!fields(file).includePath)
    assert.match(fields(folder).days.getError(0), /positive duration/)
    assert.equal(fields(file).days.getError(0), false)
    const renderExpiration = fields(false).expiration.$render
    assert.match(renderExpiration({ row: folder }), /Disabled/)
    assert.doesNotMatch(renderExpiration({ row: file }), /Disabled/)
    for (const [target, days, available] of [[row, 1, true], [folder, 0, false], [folder, 1, true]]) {
        const state = makePlugin({ links: [{ ...target, days }] })
        const ctx = makeCtx({ path: '/f/', query: { sharelink: 'admin' } })
        assert.equal(await state.customRest.get_sharelink_access({ uri: '/f/' }, ctx), available)
    }
})

test('only folder links offering listing start their timer on an empty listing', async () => {
    for (const [perm, starts] of [['list', true], ['upload', false]]) {
        const state = makePlugin({ links: [
            { token: 'folder', uri: '/f/', by: 'u', isFolder: true, daysStartOnAccess: true, days: 1, perms: [perm] },
        ] })
        const ctx = makeCtx({ path: '/f/', query: { sharelink: 'folder' } })
        Object.assign(ctx, { status: 200, method: 'GET', res: {}, body: '<html></html>' })
        const after = await state.middleware(ctx)
        after()
        assert.equal(state.links[0].expiration, undefined)
        ctx.state.browsing = '/f/'
        after()
        assert.equal(state.links[0].expiration > Date.now(), starts)
    }
})

test('only a completed file download consumes a first-access link', async () => {
    for (const [method, status, finished, ended, lastByte, consumed] of [
        ['GET', 403, true, true, true, false],
        ['HEAD', 200, true, false, true, false],
        ['GET', 200, false, false, true, false],
        ['GET', 206, true, true, false, false],
        ['GET', 200, true, true, true, true],
        ['GET', 206, true, true, true, true],
    ]) {
        const { state, request } = makeFileDownload()
        const { ctx, finish } = request({ method, status, finished, ended, lastByte })
        await state.middleware(ctx)
        assert.equal(state.links.length, 1)
        await finish()
        assert.equal(state.links.length, consumed ? 0 : 1)
    }
})

test('a direct file share follows loss and restoration of issuer access', async () => {
    const { state, request } = makeFileDownload(1)
    state.accounts.get('u').disabled = true
    const denied = request()
    await state.middleware(denied.ctx)
    assert.equal(denied.ctx.status, 403)
    assert.equal(denied.ctx.state.fileSource, undefined)
    state.accounts.get('u').disabled = false
    const allowed = request()
    await state.middleware(allowed.ctx)
    assert.equal(allowed.ctx.state.fileSource, '/tmp/source')
    await allowed.finish()
})

test('renaming the creator during a download still consumes its original link', async () => {
    const { state, request } = makeFileDownload()
    const { ctx, finish } = request()
    await state.middleware(ctx)
    state.events.accountRenamed({ from: 'u', to: 'renamed' })
    assert.equal(state.links[0].by, 'renamed')
    await finish()
    assert.equal(state.links.length, 0)
})

test('a late download completion leaves a reissued token alone', async () => {
    const { state, request } = makeFileDownload()
    const { ctx, finish } = request()
    await state.middleware(ctx)
    state.customRest.del_link({ token: 'file' }, state.creatorCtx())
    await state.customRest.link({ uri: '/new', token: 'file', days: 1 }, state.creatorCtx())
    await finish()
    assert.equal(state.links[0].uri, '/new')
    assert.equal(state.links[0].expiration, undefined)
})

test('a zero-duration link accepts parallel downloads until the configured trigger', async () => {
    const { state, request } = makeFileDownload()
    const first = request()
    const second = request()
    await Promise.all([state.middleware(first.ctx), state.middleware(second.ctx)])
    assert.equal(first.ctx.state.fileSource, '/tmp/source')
    assert.equal(second.ctx.state.fileSource, '/tmp/source')
    await second.finish()
    assert.equal(state.links.length, 0)
    const late = request()
    await state.middleware(late.ctx)
    assert.equal(late.ctx.state.fileSource, undefined)
    await first.finish()
})

test('a concurrent expiration lets an admitted download finish preparing its response', async () => {
    const { request } = makeFileDownload()
    const first = request()
    const second = request()
    let admit, resume
    const admitted = new Promise(resolve => { admit = resolve })
    const pending = new Promise(resolve => { resume = resolve })
    const state = makePlugin({
        links: [{ token: 'file', uri: '/file.txt', by: 'u', daysStartOnAccess: true, downloadMustFinish: true, days: 0 }],
        async serveFileNode(ctx, node) {
            if (ctx === first.ctx) {
                admit()
                await pending
            }
            ctx.state.fileSource = node.source
        },
    })
    const preparing = state.middleware(first.ctx)
    await admitted
    await state.middleware(second.ctx)
    await second.finish()
    assert.equal(state.links.length, 0)
    resume()
    await preparing
    assert.equal(first.ctx.status, 200)
    await first.finish()
})

test('the first completed final range starts the timer despite an unrelated config edit', async () => {
    const { state, request } = makeFileDownload(1)
    const partial = request({ status: 206, lastByte: false })
    await state.middleware(partial.ctx)
    await partial.finish()
    assert.equal(state.links[0].expiration, undefined)
    const resumed = request({ status: 206, lastByte: true })
    await state.middleware(resumed.ctx)
    await state.customRest.link({ uri: '/other', token: 'other' }, state.creatorCtx())
    await resumed.finish()
    assert.ok(state.links[0].expiration > Date.now())
    assert.equal(state.links[1].token, 'other')
})

test('legacy links and explicit start-at-download links start on accepted GET, including partial reads', async () => {
    for (const options of [{}, { downloadMustFinish: false }]) {
        const { state, request } = makeFileDownload(1, options)
        const head = request({ method: 'HEAD' })
        await state.middleware(head.ctx)
        const rewrittenHead = request()
        rewrittenHead.ctx.res._hasBody = false
        await state.middleware(rewrittenHead.ctx)
        assert.equal(state.links[0].expiration, undefined)
        const accepted = request({ status: 206, lastByte: false, finished: false, ended: false })
        await state.middleware(accepted.ctx)
        assert.ok(state.links[0].expiration > Date.now())
        await accepted.finish()
    }
})

test('new first-access downloads default to completion', async () => {
    const state = makePlugin()
    await state.customRest.link({ uri: '/file.txt', days: 1 }, state.creatorCtx())
    assert.equal(state.links[0].downloadMustFinish, true)
})

test('a pending creation cannot replace saved links after the plugin stops', async () => {
    const state = makePlugin({
        links: [{ token: 'original', uri: '/original' }],
        async urlToNode(uri) {
            state.unload()
            return { uri }
        },
    })
    await assert.rejects(state.customRest.link({ uri: '/new' }, state.creatorCtx()), err => err === 503)
    assert.deepEqual(state.links.map(link => link.token), ['original'])
})

test('a stopped plugin cannot consume a link after a download finishes', async () => {
    const { state, request } = makeFileDownload()
    const { ctx, finish } = request()
    await state.middleware(ctx)
    state.unload()
    await finish()
    assert.equal(state.links.length, 1)
})

function makeFileDownload(days = 0, mode = { downloadMustFinish: true }, options = {}) {
    const state = makePlugin({
        links: [{ token: 'file', uri: '/file.txt', by: 'u', daysStartOnAccess: true, days, ...mode }],
        serveFileNode(ctx, node) { ctx.state.fileSource = node.source },
        ...options,
    })
    return { state, request }

    function request({ method = 'GET', status = 200, finished = true, ended = true, lastByte = true } = {}) {
        const ctx = makeCtx({ query: { sharelink: 'file' } })
        Object.assign(ctx, { method, status, res: { writableFinished: finished, destroy() { this.destroyed = true } },
            body: { readableEnded: ended } })
        let complete
        ctx.state.completed = new Promise(resolve => { complete = resolve })
        ctx.state.includesLastByte = lastByte
        return { ctx, async finish() { complete(); await new Promise(resolve => setImmediate(resolve)) } }
    }
}

test('outstanding file deletions follow account renames and optional reference cleanup', async () => {
    for (const cleanup of [false, true]) {
        const deleted = []
        const { state, request } = makeFileDownload(0, { deleteFileOnExpiration: true, downloadMustFinish: false }, {
            hasPermission: (_node, perm, ctx) => perm !== 'can_delete' || ctx.state.account.username === 'renamed',
            fs: { stat: async () => ({ isFile: () => true }), rm: async file => { deleted.push(file) } },
        })
        const { ctx, finish } = request()
        await state.middleware(ctx)
        assert.deepEqual(state.links, [])
        assert.equal(state.events.accountReferences({ usernames: ['u'], cleanup: false }), 'Share-links pending file deletions (1)')
        state.accounts.delete('u')
        state.accounts.set('renamed', { username: 'renamed' })
        state.events.accountRenamed({ from: 'u', to: 'renamed' })
        assert.equal(state.events.accountReferences({ usernames: ['u'], cleanup: false }), undefined)
        state.accounts.delete('renamed')
        assert.equal(state.events.accountReferences({ usernames: ['renamed'], cleanup }), 'Share-links pending file deletions (1)')
        state.accounts.set('renamed', { username: 'renamed' })
        await finish()
        assert.deepEqual(deleted, cleanup ? [] : ['/tmp/source'])
        assert.equal(state.events.accountReferences({ usernames: ['renamed'], cleanup: false }), undefined)
    }
})

test('reference cleanup or plugin unload cancels an expired deletion during filesystem lookup', async () => {
    for (const unload of [false, true]) {
        let inspecting, resume
        const inspection = new Promise(resolve => { inspecting = resolve })
        const metadata = new Promise(resolve => { resume = resolve })
        const deleted = []
        const state = makePlugin({
            links: [{ token: 'file', uri: '/file', by: 'u', expiration: new Date(1), deleteFileOnExpiration: true }],
            fs: { stat() { inspecting(); return metadata }, rm: async file => { deleted.push(file) } },
        })
        state.purge()
        await inspection
        state.accounts.delete('u')
        if (unload) state.unload()
        else assert.equal(state.events.accountReferences({ usernames: ['u'], cleanup: true }), 'Share-links pending file deletions (1)')
        state.accounts.set('u', { username: 'u' })
        resume({ isFile: () => true })
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(deleted, [])
    }
})

test('expiration deletes only the current VFS file with live issuer permission or explicit Admin authority', async () => {
    const links = [
        { by: 'u', uri: '/current.txt' }, { by: 'u', uri: '/denied.txt' }, { by: 'disabled', uri: '/disabled.txt' },
        { by: 'removed', uri: '/removed.txt' }, { by: null, uri: '/admin.txt', isFolder: true },
        { by: null, uri: '/edited-folder/', isFolder: false },
        { by: '', uri: '/guest.txt' }, { uri: '/legacy.txt' }, { by: 'u', uri: '/gone.txt' }, { by: null, uri: '/now-folder' },
    ].map(link => ({ ...link, token: link.uri, expiration: new Date(1), deleteFileOnExpiration: true, source: '/old/source' }))
    const removed = []
    const state = makePlugin({
        links,
        urlToNode: async uri => uri === '/gone.txt' ? undefined : { uri, source: '/current' + uri, isFolder: uri === '/now-folder' },
        hasPermission: (node, perm, ctx) => perm === 'can_delete' && ctx.state.account.username === 'u' && node.uri === '/current.txt',
        fs: { stat: async () => ({ isFile: () => true }), rm: async source => { removed.push(source) } },
    })
    state.accounts.set('disabled', { username: 'disabled', disabled: true })
    state.purge()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(removed.sort(), ['/current/admin.txt', '/current/current.txt'])
    assert.deepEqual(state.links, [])
})

test('existing folder links copy the saved short-url preference', async () => {
    let fileMenu
    let copied
    const toasts = []
    const oldGlobals = pickGlobals(['HFS', 'location', 'history', 'window', 'setInterval', 'clearInterval'])
    Object.assign(global, {
        location: { search: '', href: 'http://localhost/', pathname: '/' },
        history: { replaceState() {} },
        window: { addEventListener() {}, removeEventListener() {} },
        setInterval() { return 1 },
        clearInterval() {},
        HFS: {
            h,
            t: x => x,
            _: makeLodash(),
            getPluginPublic: () => '/',
            onEvent(name, cb) {
                if (name === 'fileMenu')
                    fileMenu = cb
            },
            hIcon: name => ({ icon: name }),
            iconBtn: (icon, onClick) => h('button', { onClick, icon }),
            React: { useState: initial => [initial, () => {}], useRef: () => ({ current: null }), useEffect() {} },
            dialogLib: { newDialog: async opts => ({ close() {}, opts }), alertDialog(e) { throw e } },
            customRestCall: async name => name === 'get_links' ? {
                baseUrl: 'http://localhost',
                list: [{ token: 'short', includePath: false, daysStartOnAccess: true, days: 0.1 / 24, unit: 'h' }],
            } : false,
            async copyTextToClipboard(text) {
                if (copied) throw Error('denied')
                copied = text
            },
            toast: (text, type) => toasts.push(type),
            misc: { formatTimestamp: x => String(x) },
            watchState() {},
            state: { uri: '/' },
        },
    })
    delete require.cache[require.resolve('../dist/public/main.js')]

    try {
        require('../dist/public/main.js')
        const menu = await fileMenu({ entry: { isFolder: true, uri: '/Movies/', canDelete: () => false } })
        let dialogOptions
        global.HFS.dialogLib.newDialog = async opts => {
            dialogOptions = opts
            return { close() {} }
        }

        await menu[0].onClick()
        const copyButton = findNode(dialogOptions.Content(), node =>
            node.tag === 'button' && flatten(node.children).some(x => typeof x === 'string' && x.includes('Copy link')))
        assert.ok(copyButton)
        // a duration shorter than one unit must not read as zero
        assert.ok(flatten(copyButton.children).includes(0.1))

        copyButton.props.onClick()

        assert.equal(copied, 'http://localhost/?sharelink=short')
        // the browser can refuse the clipboard, and then nothing was copied
        copyButton.props.onClick()
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(toasts, ['success', 'error'])

        // a script that failed to load is requested again at the next attempt
        const qrButton = findNode(dialogOptions.Content(), node => node.tag === 'button' && node.props.title === 'QR code')
        let loads = 0
        global.HFS.loadScript = async () => { throw ++loads }
        global.HFS.dialogLib.alertDialog = () => {}
        for (let i = 0; i < 2; i++) {
            qrButton.props.onClick()
            await new Promise(resolve => setImmediate(resolve))
        }
        assert.equal(loads, 2)
    }
    finally {
        restoreGlobals(oldGlobals)
    }
})

test('the file list marks shared entries whose names the frontend and the VFS encode differently', () => {
    // the frontend escapes the apostrophe and leaves the accent, encodeURIComponent does the opposite
    const { onDirEntry, creatorCtx } = makePlugin({ links: [
        { token: 'file', by: 'u', uri: "/it%27s%20è.txt" },
        { token: 'other', by: 'v', uri: "/it%27s%20è.txt" },
        { token: 'folder', by: 'u', uri: '/è/', isFolder: true },
    ] })
    const root = { uri: '/' }
    for (const n of ["it's è.txt", 'è/', 'plain.txt']) {
        const entry = { n }
        onDirEntry({ entry, node: { uri: '/' + n, parent: root }, ctx: creatorCtx() })
        assert.equal(entry.shareLinks, n === 'plain.txt' ? undefined : 1)
    }
})

test('the cookie notice appears once while browsing a shared folder', async () => {
    await withAccessChecks(async ({ navigate, answers, toasts }) => {
        for (const uri of ['/shared/', '/shared/sub/', '/shared/']) {
            navigate(uri)
            answers.pop()(true)
            await Promise.resolve()
        }
        assert.equal(toasts.length, 1)
    })
})

test('a late answer for a folder already left does not stop the cookie refresh', async () => {
    await withAccessChecks(async ({ navigate, answers, cleared }) => {
        navigate('/shared/')
        answers.pop()(true)
        await Promise.resolve()
        navigate('/elsewhere/')
        navigate('/shared/')
        const [elsewhere, shared] = answers
        shared(true)
        elsewhere(false)
        await Promise.resolve()
        assert.deepEqual(cleared, [])
    })
})

test('a late periodic check from a folder already left does not stop the cookie refresh', async () => {
    await withAccessChecks(async state => {
        const { navigate, answers, cleared } = state
        navigate('/shared/')
        answers.pop()(true)
        await Promise.resolve()
        navigate('/elsewhere/')
        answers.pop()(false)
        await Promise.resolve()
        state.refresh()
        const lateRefresh = answers.pop()
        navigate('/shared/')
        answers.pop()(true)
        await Promise.resolve()
        lateRefresh(false)
        await Promise.resolve()
        assert.equal(cleared.length, 1)
    })
})

function makePlugin({ links = [], config = {}, baseUrl = 'http://localhost', roots = {}, serveFileNode = () => {},
    urlToNode = async uri => ({ uri, parent: { uri: '/' }, source: '/tmp/source', isFolder: uri.endsWith('/') }), hasPermission = () => true,
    accounts = new Map([['u', { username: 'u' }]]), fs = require('node:fs/promises') } = {}) {
    const state = { links: links.slice(), events: {}, accounts }
    let updateLinks
    const ret = plugin.init({
        _: makeLodash(),
        require(id) {
            if (id === './listen') return { getBaseUrlOrDefault: async () => baseUrl }
            if (id === './perm') return { accountCanLogin: account => !account.disabled }
            if (id === './roots') return { roots: { compiled: () => host => roots[host] } }
            if (id === './vfs') return {
                urlToNode,
                hasPermission,
                getNodeName: node => node.uri.split('/').filter(Boolean).at(-1) || '',
                nodeIsFolder: node => node.isFolder,
            }
            if (id === './serveFile') return { serveFileNode }
            if (id === 'fs/promises') return fs
            throw new Error(id)
        },
        subscribeConfig(name, cb) {
            updateLinks = cb
            cb(state.links)
        },
        setInterval(cb) { state.purge = cb },
        events: { on(name, cb) { state.events[name] = cb } },
        getConfig: name => config[name],
        getAccount: name => state.accounts.get(name),
        ctxBelongsTo(ctx, names) {
            const account = ctx.state.account
            const usernames = ctx.state.usernames ||= new Set([account.username, ...(account.belongs || [])])
            return names.some(name => usernames.has(name))
        },
        getCurrentUsername: ctx => ctx.state.account?.username || '',
        setConfig(name, value) {
            if (name !== 'links') {
                config[name] = value
                return
            }
            state.links = value
            updateLinks(value)
        },
        misc: { randomId: () => 'generated-token' },
        log: () => {},
    })
    function creatorCtx(username = 'u', options) {
        const ctx = makeCtx(options)
        ctx.state.account = state.accounts.get(username)
        return ctx
    }
    return Object.assign(state, ret, { creatorCtx })
}

test('the cookie notice still appears after opening an expired link', async () => {
    await withAccessChecks(async ({ navigate, answers, toasts }) => {
        navigate('')
        assert.equal(answers.length, 0)
        navigate('/expired/')
        answers.pop()(false)
        await Promise.resolve()
        navigate('/shared/')
        answers.pop()(true)
        await Promise.resolve()
        assert.equal(toasts.length, 1)
    }, '?sharelink=expired')
})

async function withAccessChecks(run, search = '') {
    const state = { toasts: [], cleared: [], answers: [] }
    const oldGlobals = pickGlobals(['HFS', 'location', 'history', 'setInterval', 'clearInterval'])
    Object.assign(global, {
        location: { search, pathname: '/' },
        history: { replaceState() {} },
        setInterval(refresh) {
            state.refresh = refresh
            return 1
        },
        clearInterval: id => state.cleared.push(id),
        HFS: {
            h, t: x => x, _: makeLodash(), getPluginPublic: () => '/', onEvent() {},
            toast: text => state.toasts.push(text),
            customRestCall: () => new Promise(resolve => state.answers.push(resolve)),
            watchState(_key, cb) {
                state.navigate = uri => cb(HFS.state.uri = uri)
            },
            state: { uri: '/' },
        },
    })
    delete require.cache[require.resolve('../dist/public/main.js')]
    try {
        require('../dist/public/main.js')
        await run(state)
    }
    finally {
        restoreGlobals(oldGlobals)
    }
}

function makeCtx({ url = 'http://localhost/', path = '/', query = {}, root, revProxyPath = '' } = {}) {
    return {
        URL: new URL(url),
        path,
        query,
        state: { root, revProxyPath },
        redirects: [],
        cookies: { get: () => undefined, set() {} },
        redirect(url) {
            this.redirects.push(url)
        },
        stop() {},
        logExtra() {},
    }
}

function makeLodash() {
    return {
        isEqual: require('node:util').isDeepStrictEqual,
        isPlainObject: obj => Boolean(obj && Object.getPrototypeOf(obj) === Object.prototype),
        find: (arr, pred) => arr.find(matches(pred)),
        filter: (arr, pred) => arr.filter(matches(pred)),
        remove(arr, pred) {
            const match = matches(pred)
            const removed = []
            for (let i = arr.length - 1; i >= 0; i--)
                if (match(arr[i]))
                    removed.push(...arr.splice(i, 1))
            return removed.reverse()
        },
        without: (arr, item) => arr.filter(x => x !== item),
        pick(obj, keys) {
            const ret = {}
            for (const key of keys)
                if (key in obj)
                    ret[key] = obj[key]
            return ret
        },
    }
}

function matches(pred) {
    if (typeof pred === 'function') return pred
    return obj => Object.entries(pred).every(([k, v]) => obj[k] === v)
}

function h(tag, props, ...children) {
    return { tag, props: props || {}, children }
}

function findNode(node, pred) {
    if (Array.isArray(node)) {
        for (const child of node) {
            const ret = findNode(child, pred)
            if (ret) return ret
        }
        return
    }
    if (!node || typeof node !== 'object') return
    if (pred(node)) return node
    for (const child of node.children || []) {
        const ret = findNode(child, pred)
        if (ret) return ret
    }
}

function flatten(arr) {
    return arr.flatMap(x => Array.isArray(x) ? flatten(x) : [x])
}

function pickGlobals(keys) {
    const ret = {}
    for (const key of keys)
        ret[key] = key in global ? global[key] : undefined
    return ret
}

function restoreGlobals(values) {
    for (const [key, value] of Object.entries(values))
        if (value === undefined)
            delete global[key]
        else
            global[key] = value
}
