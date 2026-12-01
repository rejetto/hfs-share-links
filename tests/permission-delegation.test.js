const assert = require('node:assert/strict')
const test = require('node:test')

const plugin = require('../dist/plugin.js')

test('folder links cannot grant permissions the creator does not have', async () => {
    const { customRest } = makePlugin(['can_read', 'can_list', 'can_see'])
    await assert.rejects(
        customRest.link({ uri: '/Movies/', isFolder: false, perms: ['list', 'delete'] }, { username: 'member' }),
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
    await issuer.middleware(ctx)
    await assert.rejects(issuer.customRest.link({ uri: '/Movies/' }, ctx), /missing permission/)
})

test('folder names containing percent escapes and reserved characters stay distinct', async () => {
    const links = [{ token: 'hash', uri: '/%23/', isFolder: true, perms: ['read'] }]
    const { visit, nodes, hasPermission } = makePlugin([], [], links)
    const folder = nodes['/Movies/']
    const ctx = await visit()
    assert.ok(hasPermission({ ...folder, name: '#' }, 'can_read', ctx))
    assert.equal(hasPermission({ ...folder, name: '%23' }, 'can_read', ctx), false)
})

test('the most recently opened link determines permissions for the same folder', async () => {
    const links = [['list'], ['read']].map(perms => ({ token: perms[0], perms, uri: '/Movies/', isFolder: true }))
    const { visit, nodes, hasPermission, customRest } = makePlugin([], [], links)
    const ctx = await visit()
    const node = nodes['/Movies/']
    assert.equal(hasPermission(node, 'can_read', ctx), false)
    assert.ok(hasPermission(node, 'can_list', ctx))
    assert.equal(hasPermission(node, 'can_delete', ctx), false)
    assert.equal(customRest.get_sharelink_access({ uri: '/Movies/' }, ctx), true)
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

function makePlugin(directPermissions, listeners = [], links) {
    const folder = { name: 'Movies', parent: { name: '' } }
    const nodes = { '/Movies/': folder, '/Movies/clip.txt': { name: 'clip.txt', parent: folder } }
    const shared = { token: 'folder', uri: '/Movies/', isFolder: true, perms: ['read', 'list', 'delete'] }
    links ??= [shared]
    const savedLinks = []
    const { customRest, middleware } = plugin.init({
        _: {
            find: (arr, pred) => arr.find(x => Object.entries(pred).every(([k, v]) => x[k] === v)),
            pick: (obj, keys) => Object.fromEntries(keys.filter(k => k in obj).map(k => [k, obj[k]])),
        },
        require(id) {
            if (id === './listen') return { getBaseUrlOrDefault: async () => 'http://localhost' }
            if (id === './roots') return { roots: { compiled: () => () => undefined } }
            if (id === './vfs') return {
                urlToNode: async uri => nodes[uri],
                hasPermission,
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
        getConfig() {},
        getCurrentUsername: ctx => ctx.username || '',
        setConfig(_name, links) { savedLinks.push(links.at(-1)) },
        misc: { randomId: () => 'token' },
        log() {},
    })

    return { customRest, middleware, hasPermission, nodes, savedLinks, visit }

    function hasPermission(node, perm, ctx) {
        const statuses = listeners.map(check => check({ node, perm, ctx })).filter(code => code !== undefined)
        return statuses.length ? Math.max(...statuses) === 0 : directPermissions.includes(perm)
    }

    async function visit(username = 'member') {
        const cookie = encodeURIComponent(JSON.stringify(links.map(link => link.token)))
        const ctx = { username, session: {}, query: {}, cookies: { get: () => cookie, set() {} } }
        await middleware(ctx)
        return ctx
    }
}
