const assert = require('node:assert/strict')
const { test } = require('node:test')

const plugin = require('../dist/plugin.js')

test('folder links outside configured host root use the request host', async () => {
    const { customRest } = makePlugin({
        links: [
            { token: 'inside', by: 'u', uri: '/dist/folder/', isFolder: true, perms: ['list'], days: 1 },
            { token: 'outside', by: 'u', uri: '/Movies/', isFolder: true, perms: ['list'], days: 1 },
        ],
        baseUrl: 'http://public.test',
        roots: { 'public.test': '/dist/' },
    })
    const ctx = makeCtx({ url: 'http://request.test/~/api/plugins/share-links/get_links' })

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
    const ctx = makeCtx()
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
    assert.equal(defaults.days, 1)
    assert.deepEqual(plugin.config.links.defaultValue, [])
    for (const owner of [{}, { by: '' }, { by: 'u' }, { by: null }])
        assert.equal(fields(owner).by.defaultValue, undefined)
})

test('guests can redeem existing links but only signed-in creators manage links', async () => {
    const links = [{ token: 'legacy', by: '', uri: '/f' }, { token: 'old', uri: '/g' }]
    let downloads = 0
    const state = makePlugin({ links, serveFileNode() { downloads++ } })
    const ctx = { ...makeCtx(), username: '' }
    await assert.rejects(state.customRest.link({ uri: '/f' }, ctx), e => e === 401)
    assert.equal(await state.customRest.get_links({}, ctx), false)
    assert.throws(() => state.customRest.del_link({ token: 'legacy' }, ctx), e => e === 401)
    const entry = { n: 'f' }
    state.onDirEntry({ ctx, entry, node: { uri: '/f' } })
    assert.equal(entry.shareLinks, undefined)
    assert.deepEqual((await state.customRest.get_links({}, makeCtx())).list, [])
    for (const { token } of links)
        await state.middleware({ ...ctx, query: { sharelink: token } })
    assert.equal(downloads, 2)
})

test('files and folders can be shared permanently while zero-day links keep their timer', async () => {
    const state = makePlugin()
    for (const uri of ['/file.txt', '/Movies/']) {
        const link = await state.customRest.link({ uri, token: uri, daysStartOnAccess: false }, makeCtx())
        assert.equal(link.daysStartOnAccess, false)
        assert.equal(link.expiration, undefined)
    }
    const timed = await state.customRest.link({ uri: '/file.txt', days: 0 }, makeCtx())
    assert.equal(timed.daysStartOnAccess, true)
})

test('includePath is saved only for folder links', async () => {
    const state = makePlugin()
    const ctx = makeCtx()

    const folder = await state.customRest.link({ uri: '/Movies/', isFolder: true, perms: ['list'], includePath: false }, ctx)
    assert.equal(folder.includePath, false)

    const file = await state.customRest.link({ uri: '/file.txt', includePath: false }, ctx)
    assert.equal('includePath' in file, false)
    assert.equal(state.links.at(-1).includePath, undefined)
})

test('only the server assigns link ownership, creation time and source', async () => {
    const state = makePlugin()
    await state.customRest.link({ uri: '/file.txt', by: 'other', creation: 1, source: '/elsewhere', extra: true }, makeCtx())
    const link = state.links[0]
    assert.equal(link.by, 'u')
    assert.ok(link.creation instanceof Date)
    assert.equal(link.source, '/tmp/source')
    assert.equal('extra' in link, false)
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

test('existing folder links copy the saved short-url preference', async () => {
    let fileMenu
    let copied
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
                list: [{ token: 'short', includePath: false }],
            } : false,
            copyTextToClipboard(text) { copied = text },
            toast() {},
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

        copyButton.props.onClick()

        assert.equal(copied, 'http://localhost/?sharelink=short')
    }
    finally {
        restoreGlobals(oldGlobals)
    }
})

function makePlugin({ links = [], baseUrl = 'http://localhost', roots = {}, serveFileNode = () => {} } = {}) {
    const state = { links: links.slice() }
    let updateLinks
    const ret = plugin.init({
        _: makeLodash(),
        require(id) {
            if (id === './listen') return { getBaseUrlOrDefault: async () => baseUrl }
            if (id === './roots') return { roots: { compiled: () => host => roots[host] } }
            if (id === './vfs') return {
                urlToNode: async uri => ({ uri, source: '/tmp/source', isFolder: uri.endsWith('/') }),
                hasPermission: () => true,
                getNodeName: node => node.uri.split('/').filter(Boolean).at(-1) || '',
                nodeIsFolder: node => node.isFolder,
            }
            if (id === './serveFile') return { serveFileNode }
            if (id === 'fs/promises') return require('node:fs/promises')
            throw new Error(id)
        },
        subscribeConfig(name, cb) {
            updateLinks = cb
            cb(state.links)
        },
        setInterval() {},
        events: { on() {} },
        getConfig(name) {
            return name === 'onlyFor' ? ['u'] : undefined
        },
        ctxBelongsTo: () => true,
        getCurrentUsername: ctx => ctx.username ?? 'u',
        setConfig(name, value) {
            state.links = value
            updateLinks(value)
        },
        misc: { randomId: () => 'generated-token' },
        log: () => {},
    })
    return Object.assign(state, ret)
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
