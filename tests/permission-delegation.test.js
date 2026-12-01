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

function makePlugin(directPermissions, listeners = []) {
    const folder = { name: 'Movies', parent: { name: '' } }
    const nodes = { '/Movies/': folder, '/Movies/clip.txt': { name: 'clip.txt', parent: folder } }
    const shared = { token: 'folder', uri: '/Movies/', isFolder: true, perms: ['read', 'list', 'delete'] }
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
        subscribeConfig(_name, cb) { cb([shared]) },
        setInterval() {},
        events: { on(name, cb) {
            assert.equal(name, 'checkVfsPermission')
            listeners.push(cb)
        } },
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
        const ctx = { username, session: {}, query: {}, cookies: { get: () => shared.token, set() {} } }
        await middleware(ctx)
        return ctx
    }
}
