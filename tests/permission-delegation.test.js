const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')

const plugin = require('../dist/plugin.js')

test('folder links cannot grant permissions the creator does not have', async () => {
    const { customRest, visit } = makePlugin(['can_read', 'can_list', 'can_see'])
    await assert.rejects(
        customRest.link({ uri: '/Movies/', isFolder: false, perms: ['list', 'delete'] }, await visit()),
        /missing permission/)
})

test('only independent permissions count when creating a link', async () => {
    const cases = [
        { uri: '/Movies/', direct: [], perms: ['read'], borrowed: 'can_read' },
        { uri: '/Movies/', direct: ['can_read'], username: 'member', perms: ['list'], borrowed: 'can_list' },
        { uri: '/Movies/clip.txt', direct: [], borrowed: 'can_read' },
        { uri: '/Movies/clip.txt', direct: ['can_read'], deleteFileOnExpiration: true, borrowed: 'can_delete' },
    ]
    for (const { uri, direct, username, borrowed, ...options } of cases) {
        const { visit, customRest, hasPermission, nodes, savedLinks } = makePlugin(direct)
        const ctx = await visit(username)
        assert.equal(hasPermission(nodes[uri], borrowed, ctx), true)
        await assert.rejects(customRest.link({ uri, ...options }, ctx), /missing permission/)
        assert.equal(savedLinks.length, 0)
    }
})

test('a creator who can download but not zip can still share a folder for download', async () => {
    const { visit, customRest, savedLinks } = makePlugin(['can_read'])
    await customRest.link({ uri: '/Movies/', perms: ['read'] }, await visit())
    assert.deepEqual(savedLinks.at(-1).perms, ['read'])
})

test('a share-link cookie does not prevent independently authorized sharing', async () => {
    const { visit, customRest, savedLinks } = makePlugin(['can_read', 'can_list', 'can_see'])
    await customRest.link({ uri: '/Movies/', perms: ['list'] }, await visit())
    assert.equal(savedLinks.at(-1).by, 'member')
})

test('another loaded copy cannot supply permissions for link creation', async () => {
    const listeners = []
    const recipient = makePlugin([], listeners)
    const issuer = makePlugin([], listeners)
    const ctx = await recipient.visit()
    issuer.accounts.set('member', ctx.state.account)
    await issuer.middleware(ctx)
    await assert.rejects(issuer.customRest.link({ uri: '/Movies/' }, ctx), /missing permission/)
})

test('folder links follow the live issuer permissions on each target', async () => {
    const link = { token: 'folder', by: 'member', uri: '/Movies/', isFolder: true, perms: ['read', 'list'] }
    const { visit, nodes, hasPermission, accounts, customRest } = makePlugin([], [], [link])
    const ctx = await visit()
    const child = nodes['/Movies/clip.txt']
    const issuer = accounts.get('member')
    child.can_read = ['member']
    child.can_see = false
    assert.ok(hasPermission(child, 'can_read', ctx))
    assert.equal(hasPermission(child, 'can_see', ctx), false)
    child.can_read = ['finance']
    assert.equal(hasPermission(child, 'can_read', ctx), false)
    child.can_read = ['member']
    issuer.disabled = true
    assert.equal(hasPermission(child, 'can_read', ctx), false)
    accounts.delete('member')
    assert.equal(hasPermission(child, 'can_read', ctx), false)
    issuer.disabled = false
    accounts.set('member', issuer)
    assert.ok(hasPermission(child, 'can_read', ctx))
    issuer.disabled = true
    assert.equal(await customRest.get_sharelink_access({ uri: '/Movies/' }, ctx), false)
})

test('a permission listener that requires a live issuer cannot grant access', async () => {
    const listeners = [({ ctx }) => { if (!ctx.username && ctx.state?.account) throw Error("No live client") }]
    const link = { token: 'folder', by: 'member', uri: '/Movies/', isFolder: true, perms: ['read'] }
    const { visit, nodes, hasPermission } = makePlugin([], listeners, [link])
    assert.equal(hasPermission(nodes['/Movies/clip.txt'], 'can_read', await visit()), false)
})

test('admin and unattributed legacy folder links retain recorded permissions', async () => {
    for (const by of [null, '', undefined]) {
        const link = { token: 'folder', by, uri: '/Movies/', isFolder: true, perms: ['upload'] }
        const { visit, nodes, hasPermission, customRest } = makePlugin([], [], [link])
        const ctx = await visit()
        const folder = nodes['/Movies/']
        folder.can_upload = false
        assert.ok(hasPermission(folder, 'can_upload', ctx))
        assert.equal(await customRest.get_sharelink_access({ uri: '/Movies/' }, ctx), true)
        assert.equal(hasPermission(folder, 'can_read', ctx), false)
    }
})

test('an upload-only folder can be shared by someone with only upload permission', async () => {
    const { customRest, savedLinks, visit } = makePlugin(['can_upload'])
    await customRest.link({ uri: '/Movies/', perms: ['upload'] }, await visit())
    assert.deepEqual(savedLinks.at(-1).perms, ['upload'])
})

test('delete-only links can share deletable children of a protected VFS folder', async () => {
    const { customRest, nodes, savedLinks, visit } = makePlugin(['can_delete'])
    nodes['/Movies/'].original = {}
    await customRest.link({ uri: '/Movies/', perms: ['delete'] }, await visit())
    assert.deepEqual(savedLinks.at(-1).perms, ['delete'])
})

test('folder names containing percent escapes and reserved characters stay distinct', async () => {
    const links = [{ token: 'hash', uri: '/%23/', isFolder: true, perms: ['read'] }]
    const { visit, nodes, hasPermission } = makePlugin([], [], links)
    const folder = nodes['/Movies/']
    const ctx = await visit()
    assert.ok(hasPermission({ ...folder, name: '#' }, 'can_read', ctx))
    assert.equal(hasPermission({ ...folder, name: '%23' }, 'can_read', ctx), false)
})

test('a nested folder starts the timer of the grant that authorized the operation', async () => {
    const links = [
        { token: 'outer', uri: '/', by: 'other' },
        { token: 'inner', uri: '/Movies/', by: 'member' },
    ].map(link => ({ ...link, isFolder: true, perms: ['list'], daysStartOnAccess: true, days: 1 }))
    const { middleware, nodes, hasPermission, accounts, savedLinks } = makePlugin([], [], links)
    accounts.set('other', { username: 'other' })
    nodes['/Movies/'].can_list = ['member']
    const ctx = {
        path: '/~/api/get_file_list', method: 'POST', query: {}, status: 200, res: {},
        state: { params: { uri: '/Movies/' } }, cookies: { get: () => 'outer~inner', set() {} },
    }
    const after = await middleware(ctx)
    assert.ok(hasPermission(nodes['/Movies/'], 'can_list', ctx))
    ctx.state.browsing = '/Movies/'
    after()
    assert.equal(savedLinks.at(-1).token, 'inner')
    assert.ok(savedLinks.at(-1).expiration > Date.now())
})

test('the most recently opened link determines permissions for the same folder', async () => {
    const links = [['list'], ['read']].map(perms => ({ token: perms[0], perms, uri: '/Movies/', isFolder: true }))
    const { visit, nodes, hasPermission, customRest } = makePlugin([], [], links)
    const ctx = await visit()
    const node = nodes['/Movies/']
    assert.equal(hasPermission(node, 'can_read', ctx), false)
    assert.ok(hasPermission(node, 'can_list', ctx))
    assert.equal(hasPermission(node, 'can_delete', ctx), false)
    assert.equal(await customRest.get_sharelink_access({ uri: '/Movies/' }, ctx), true)
})

test('overlapping links refresh the cookie once, and never after a streamed listing has started', async () => {
    const links = [['list', '/Movies/'], ['read', '/']].map(([perm, uri]) => ({ token: perm, perms: [perm], uri, isFolder: true }))
    const { visit, nodes, hasPermission } = makePlugin([], [], links)
    const ctx = await visit()
    let writes = 0
    ctx.cookies.set = () => { writes++ }
    for (const perm of ['can_list', 'can_read', 'can_list', 'can_read'])
        assert.ok(hasPermission(nodes['/Movies/clip.txt'], perm, ctx))
    assert.equal(writes, 1)

    const streaming = Object.assign(await visit(), { headerSent: true })
    streaming.cookies.set = () => { throw Error('ERR_HTTP_HEADERS_SENT') }
    assert.ok(hasPermission(nodes['/Movies/clip.txt'], 'can_read', streaming))
})

test('a search from a parent folder still applies a link on a nested folder', async () => {
    const link = { token: 'nested', uri: '/Movies/Sub/', isFolder: true, perms: ['list'] }
    const { visit, nodes, hasPermission } = makePlugin([], [], [link])
    // HFS names the nodes of a recursive listing with their path from the searched folder
    const found = { name: 'Movies/Sub', vfsPath: '/Movies/Sub', parent: nodes['/Movies/'] }
    assert.ok(hasPermission(found, 'can_list', await visit()))
})

test('the last-opened folder link also wins across two active plugin copies', async () => {
    const listeners = []
    const make = perm => makePlugin([], listeners, [{ token: perm, perms: [perm], uri: '/Movies/', isFolder: true }])
    const first = make('read')
    const second = make('list')
    const cookie = encodeURIComponent(JSON.stringify(['list', 'read']))
    const ctx = { query: {}, cookies: { get: () => cookie, set() {} } }
    await first.middleware(ctx)
    await second.middleware(ctx)
    assert.equal(first.hasPermission(first.nodes['/Movies/'], 'can_read', ctx), false)
    assert.equal(second.hasPermission(second.nodes['/Movies/'], 'can_list', ctx), true)
})

test('one nested folder link across active copies receives the listing or upload timer', async () => {
    for (const [cookie, allowedIssuers, outerTimed, expected] of [
        [['outer', 'inner'], ['outer', 'inner'], true, 'outer'],
        [['inner', 'outer'], ['outer', 'inner'], true, 'inner'],
        [['outer', 'inner'], ['inner'], true, 'inner'],
        [['outer', 'inner'], ['outer', 'inner'], false, undefined],
        [['outer', 'inner'], [], true, 'outer'],
        [['shared'], ['outer'], true, 'outer'],
    ]) {
        const uri = '/Movies/'
        for (const perm of ['can_list', 'can_upload']) {
            const listeners = []
            const outer = copy(listeners, 'outer', '/', outerTimed)
            const inner = copy(listeners, 'inner', uri, true)
            const uploading = perm === 'can_upload'
            const node = inner.nodes[uri]
            node[perm] = allowedIssuers
            const ctx = { path: uploading ? uri + 'clip.txt' : '/~/api/get_file_list', method: uploading ? 'PUT' : 'POST',
                query: {}, status: 200, res: {}, state: { params: { uri } },
                cookies: { get: () => encodeURIComponent(JSON.stringify(cookie)), set() {} } }
            const callbacks = await Promise.all([inner.middleware(ctx), outer.middleware(ctx)])
            assert.ok(inner.hasPermission(node, perm, ctx))
            if (uploading) {
                const event = { ctx }
                for (const handler of listeners.uploadStart) handler(event)
                event.fileStream = new EventEmitter()
                await Promise.resolve()
                event.fileStream.emit('open')
            }
            else ctx.state.browsing = uri
            for (const after of callbacks) after?.()
            const started = [...inner.savedLinks, ...outer.savedLinks].map(link => link.by)
            assert.deepEqual(started, expected ? [expected] : [])
        }

        function copy(listeners, by, uri, timed) {
            const token = cookie.length === 1 ? cookie[0] : by
            const result = makePlugin(['can_list', 'can_upload'], listeners, [{ token, uri, by, isFolder: true,
                perms: ['list', 'upload'], daysStartOnAccess: timed, days: 1 }])
            result.accounts.set(by, { username: by })
            return result
        }
    }
})

function makePlugin(directPermissions, listeners = [], links) {
    const folder = { name: 'Movies', parent: { name: '' } }
    const nodes = { '/Movies/': folder, '/Movies/clip.txt': { name: 'clip.txt', parent: folder } }
    const shared = { token: 'folder', uri: '/Movies/', isFolder: true, perms: ['read', 'list', 'delete'] }
    links ??= [shared]
    const savedLinks = []
    const accounts = new Map([['member', { username: 'member' }]])
    const { customRest, middleware } = plugin.init({
        _: {
            isEqual: require('node:util').isDeepStrictEqual,
            find: (arr, pred) => arr.find(x => Object.entries(pred).every(([k, v]) => x[k] === v)),
            pick: (obj, keys) => Object.fromEntries(keys.filter(k => k in obj).map(k => [k, obj[k]])),
        },
        require(id) {
            if (id === './listen') return { getBaseUrlOrDefault: async () => 'http://localhost' }
            if (id === './perm') return {
                accountCanLogin: account => !account.disabled,
            }
            if (id === './roots') return { roots: { compiled: () => () => undefined } }
            if (id === './vfs') return {
                urlToNode: async uri => nodes[uri],
                hasPermission,
                applyParentToChild: async (child, parent) => ({ ...child, parent }),
                getNodeName: node => node.name,
                normalizeFilename: String,
                nodeIsFolder: node => node === folder,
            }
            if (id === './serveFile') return { serveFileNode() {} }
            if (id === 'fs/promises') return require('node:fs/promises')
            throw Error(id)
        },
        subscribeConfig(_name, cb) { cb(links) },
        setInterval() {},
        events: {
            on(name, cb) {
                if (name === 'checkVfsPermission') listeners.push(cb)
                else (listeners[name] ||= []).push(cb)
            },
            emit(name, ...args) { return listeners[name]?.map(cb => cb(...args)).filter(x => x !== undefined) },
        },
        getConfig: name => name === 'creatorAccess' ? 'all' : undefined,
        getAccount: name => accounts.get(name),
        getCurrentUsername: ctx => ctx.username || '',
        setConfig(name, links) { if (name === 'links') savedLinks.push(links.at(-1)) },
        misc: { randomId: () => 'token' },
        log() {},
    })

    return { customRest, middleware, hasPermission, nodes, savedLinks, accounts, visit }

    function hasPermission(node, perm, ctx) {
        if (perm === 'can_delete' && node.original) return false
        const who = node[perm] ?? true
        const statuses = listeners.map(check => check({ node, perm, who, ctx })).filter(code => code !== undefined)
        if (statuses.length) return Math.max(...statuses) === 0
        if (!ctx.username && ctx.state?.account) return who === true || Array.isArray(who) && who.includes(ctx.state.account.username)
        return directPermissions.includes(perm)
    }

    async function visit(username = 'member') {
        const cookie = encodeURIComponent(JSON.stringify(links.map(link => link.token)))
        const ctx = { username, state: { account: accounts.get(username) }, session: {}, query: {}, cookies: { get: () => cookie, set() {} } }
        await middleware(ctx)
        return ctx
    }
}
