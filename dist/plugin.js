exports.description = "Create links to download a file, or access a folder, without login"
exports.version = 3.32
exports.apiRequired = 13.6 // HFS 3.4, the oldest supported version
exports.repo = "rejetto/hfs-share-links"
exports.frontend_js = "main.js"
exports.preview = ["https://github.com/user-attachments/assets/c4904e7a-c6e3-457c-bab7-3d4f8328b3c7", "https://github.com/user-attachments/assets/1a49e538-078c-406c-a38e-6df391c42813"]
exports.changelog = [
    { "version": 3.32, "message": "Expiration no longer depends on the clock of the device creating the link. Sharing a folder for download no longer requires permission to zip it. Fix: \"Share-link copied\" shown even when the copy failed, QR code unavailable until reload after a failed load, short first-access durations listed as 0, Admin offering \"Expire after\" where it is ignored" },
    { "version": 3.31, "message": "Fix: access could expire while browsing a shared folder, repeated cookie notice, missing link icon on names with accents or apostrophes, lost permissions with overlapping links, WebDAV listings not starting the first-access timer, links ignored on folders found by search" },
    { "version": 3.3, "message": "Create permanent file and folder links from the file menu. New first-access timers can start when a download finishes. Fixed folder expiration, link ownership and permission checks. Sign in to create or manage links." },
    { "version": 3.23, "message": "Fix: folder link recipients could extend their access" },
    { "version": 3.22, "message": "Workaround for crash on HFS 3.3.0-3.3.2" },
    { "version": 3.21, "message": "Security: prevent share-links from granting permissions the creator does not have" },
    { "version": 3.2, "message": "support folder links without path" },
    { "version": 3.12, "message": "fix: comply with configured roots (if any)" },
    { "version": 3.11, "message": "fix: access to folders with non-latin chars" },
    { "version": 3.1,  "message": "fix: access to folder not working + safer cookie storage + notify user of cookie usage" },
    { "version": 3.01, "message": "fix: faulty URLs when using host roots; improved security" },
    { "version": 3,    "message": "QR code" },
    { "version": 2.21, "message": "fix: improved security" },
    { "version": 2.2, "message": "option: delete file when link expires" },
    { "version": 2.13, "message": "fix: enforce expiration for folders immediately instead of in-a-minute" },
    { "version": 2.12, "message": "fix: links should not be case sensitive" },
    { "version": 2.11, "message": "compatibility with firefox 52" },
    { "version": 2.1, "message": "you can set hours or minutes instead of days" },
    { "version": 2.02, "message": "zip support" },
    { "version": 2.01, "message": "folders support" },
    { "version": 1.2, "message": "improved security and logs" },
    { "version": 1.21, "message": "preview of number of links on a file" },
    { "version": 1.22, "message": "force-download flag" },
    { "version": 1.3, "message": "customizable token" },
    { "version": 1.31, "message": "fix: bad link in case of spaces in the token" }
]
// older Admin versions read Add defaults before decoding a nested field builder sent as a string
exports.config = () => ({
    creatorAccess: {
        md: 6,
        type: 'select',
        label: "Who can create and manage links?",
        options: {
            "All signed-in accounts": 'all',
            "Selected accounts and groups": 'selected',
        },
    },
    onlyFor: {
        md: 6,
        type: 'username',
        multiple: true,
        label: "Accounts and groups",
        showIf: values => values.creatorAccess === 'selected',
        helperText: "If the list is empty, nobody can create or manage links.",
    },
    links: {
        type: 'array',
        defaultValue: [],
        form: { maxWidth: 'sm' },
        fields: values => ({
            uri: { $width: 1.5, label: "URI", type: 'vfs_path', $mergeRender: { expiration: {} } },
            token: { required: true, $hideUnder: true },
            expiration: { type: 'date_time', label: "Expiration date", $hideUnder: 'sm', $width: 1, sm: 6,
                $render: ({ value, row }) => value ? new Date(value).toLocaleString()
                    : row.daysStartOnAccess && row.uri?.endsWith('/') && !(row.days > 0) ? "Disabled: set a positive duration"
                    : row.daysStartOnAccess ? `Expires in ${row.days} day(s) after first access` : "No expiration"
            },
            daysStartOnAccess: !values.expiration && { $hideUnder: true, type: 'boolean', xs: 7, sm: 5 },
            // Admin calls fields(false) to seed new rows, before any first-access option is selected
            // without first access the duration is ignored, so showing it would promise an expiration that never comes
            days: (!values || values.daysStartOnAccess && !values.expiration) && { $hideUnder: true, type: 'number', label: "Expire after", unit: 'days', min: 0, step: .01, defaultValue: 1, xs: 5, sm: 2,
                getError: value => values.uri?.endsWith('/') && !(value > 0)
                    && "Folder links need a positive duration from first access",
            },
            downloadMustFinish: (!values || values.daysStartOnAccess && !values.expiration) && { type: 'boolean', label: "Start timer when the download finishes", defaultValue: true, $hideUnder: true, sm: 6 },
            deleteFileOnExpiration: { type: 'boolean', defaultValue: false, sm: 5 },
            includePath: Boolean(values.uri?.endsWith('/')) && { type: 'boolean', label: "Include path in link", defaultValue: true, sm: 4 },
            creation: { $hideUnder: 900, disabled: true, placeholder: "unknown", xs: 6, sm: 4, $mergeRender: { by: {} },
                type: (!values || values.creation) && 'date_time', }, // no type to show placeholder (values is false for table, not form)
            // HFS calls fields(false) for add defaults; editing a legacy row must preserve its unknown owner
            by: { $hideUnder: true, disabled: true, defaultValue: values === false ? null : undefined,
                placeholder: values.by === null ? "Admin" : "unknown", xs: 6, sm: 4,
                $render: ({ value }) => value === null ? "by Admin" : value && ("by " + value) },
            perms: { type: 'multiselect', options: ['list','read','upload','delete'], sm: 4 },
        })
    },
})
// HFS reads defaults on the server directly from the config's properties
Object.assign(exports.config, exports.config())
exports.configDialog = {
    maxWidth: 1000
}

exports.init = api => {
    const { getBaseUrlOrDefault } = api.require('./listen')
    const { roots } = api.require('./roots')
    const { urlToNode, hasPermission, getNodeName, normalizeFilename, nodeIsFolder, applyParentToChild } = api.require('./vfs')
    const { accountCanLogin } = api.require('./perm')
    const { serveFileNode } = api.require('./serveFile')
    const fs = api.require('fs/promises')
    const { _ } = api
    if (api.getConfig('creatorAccess') == null) {
        // earlier releases allowed every signed-in account when the list was empty
        api.setConfig('creatorAccess', api.getConfig('onlyFor')?.length ? 'selected' : 'all')
    }
    // keep in memory
    let active = true
    let links = []
    const renamedRows = new WeakMap()
    // an expired link still references its owner until its pending file deletion has been authorized
    const pendingDeletions = new Set()
    let folderLinksByToken = new Map()
    let linksByNormalizedUri = new Map()
    const timers = require('./linkTimers')(startTimer, api.log)
    api.events.on('uploadStart', timers.uploadStarted)
    const shareLinkCookieRefreshed = Symbol('shareLinkCookieRefreshed')
    // multiple installed copies must clear the same request tokens during link creation
    const shareLinkTokens = Symbol.for('rejetto/hfs-share-links:tokens')
    const shareLinkNodePaths = Symbol('shareLinkNodePaths')
    api.subscribeConfig('links', v => {
        const previous = new Map(links.map(link => [link.token, link]))
        links = v.map(x => {
            const link = normalizeLink({ ...x, expiration: x.expiration && new Date(x.expiration) })
            const old = previous.get(link.token)
            // only the account rename handler can carry an active transfer over to its renamed row
            if (old && renamedRows.get(x) === old) {
                renamedRows.delete(x)
                old.by = link.by
            }
            // a download may finish after an unrelated config edit or after its token was reissued
            return old && _.isEqual(old, link) ? old : link
        })
        // checkVfsPermission runs once per permission check, so keep stable matching data out of its hot path
        folderLinksByToken = new Map(links.filter(x => x.isFolder).map(link => [link.token, makeFolderLinkAccess(link)]))
        // the frontend and the VFS encode the same name differently, so file-list lookups need the normalized form
        linksByNormalizedUri = new Map()
        for (const link of links) {
            const key = normalizeUri(link.uri || '')
            const sameTarget = linksByNormalizedUri.get(key)
            if (sameTarget) sameTarget.push(link)
            else linksByNormalizedUri.set(key, [link])
        }
    })
    // purge
    api.setInterval(purgeExpiredLinks, 60_000)

    // installed copies share a browser cookie, but each owns its own folder index
    const folderScopeEvent = 'rejetto/hfs-share-links:folderForToken'
    api.events.on(folderScopeEvent, token => folderLinksByToken.get(token)?.normalizedUri)

    api.events.on('accountRenamed', ({ from, to }) => {
        for (const link of pendingDeletions)
            if (link.by === from) link.by = to
        const onlyFor = api.getConfig('onlyFor')
        if (onlyFor?.includes(from))
            api.setConfig('onlyFor', [...new Set(onlyFor.map(name => name === from ? to : name))])
        if (!links.some(link => link.by === from)) return
        api.setConfig('links', links.map(link => {
            if (link.by !== from) return link
            const row = { ...link, by: to }
            renamedRows.set(row, link)
            return row
        }))
    })

    api.events.on('accountReferences', ({ usernames, cleanup }) => {
        const owners = new Set(usernames)
        const remaining = links.filter(link => !owners.has(link.by))
        let pendingCount = 0
        for (const link of pendingDeletions) {
            if (!owners.has(link.by)) continue
            pendingCount++
            if (cleanup) pendingDeletions.delete(link)
        }
        const count = links.length - remaining.length
        const onlyFor = api.getConfig('onlyFor') || []
        const allowed = onlyFor.filter(name => !owners.has(name))
        const listChanged = allowed.length !== onlyFor.length
        if (cleanup && listChanged) api.setConfig('onlyFor', allowed)
        // removal by Admin revokes the links; only expiration can delete their files
        if (cleanup && count) api.setConfig('links', remaining)
        const references = []
        if (count) references.push(`(${count})`)
        if (pendingCount) references.push(`pending file deletions (${pendingCount})`)
        if (listChanged) references.push("creator list")
        if (references.length) return "Share-links " + references.join(' and ')
    })

    api.events.on('checkVfsPermission', ({ node, perm, ctx }) => {
        const access = getAccessForNode(ctx, node, perm)
        if (!access) return
        setShareLinkCookie(ctx, access.link.token)
        return 0
    })

    return {
        unload() {
            active = false
            // an old response can finish after a replacement plugin has loaded new configuration
            links = []
            pendingDeletions.clear()
        },
        onDirEntry({ entry, node, ctx }) {
            const by = allowedCreator(ctx)
            if (!by) return
            const sameTarget = linksByNormalizedUri.get(normalizeUri(nodeToLinkUri(node, entry))) || []
            const count = sameTarget.filter(link => link.by === by && !isExpired(link)).length
            if (count)
                entry.shareLinks = count
        },
        customRest: {
            async link(values, ctx) {
                if (!currentCreator(ctx)) throw 401
                // ownership and other server metadata must never come from the request
                values = _.pick(values, ['uri', 'token', 'perms', 'expiration', 'expiresInDays', 'days', 'daysStartOnAccess', 'downloadMustFinish', 'unit', 'dl', 'includePath', 'deleteFileOnExpiration'])
                if (!values.uri)
                    throw "missing uri"
                // a new link can outlive the current one, so only the creator's independent permissions count
                delete ctx[shareLinkTokens]
                const node = await urlToNode(values.uri, ctx)
                if (!node)
                    throw "bad uri"
                values.isFolder = nodeIsFolder(node)
                // the URI's trailing slash identifies folders in saved links and in the Admin picker
                values.uri = values.uri.replace(/\/+$/, '') + (values.isFolder ? '/' : '')
                const allowed = makeAllowedPerms(values.perms)
                if (!values.isFolder || !allowed.size) allowed.add('can_read')
                for (const perm of allowed) {
                    // zip is an extra of Download: recipients get it only while the creator has it, which is checked at each access
                    if (perm === 'can_archive') continue
                    if (hasPermission(node, perm, ctx)) continue
                    if (perm === 'can_delete' && values.isFolder
                        && hasPermission(await childForDeletePermission(node), perm, ctx)) continue
                    throw "missing permission"
                }
                // older clients omit this flag when requesting a first-access timer
                // a duration counted from now is dated here, because the expiration is judged by this clock and the creator's may differ
                if (values.expiresInDays !== undefined && !values.expiration) {
                    // the multiplication below would turn other types into a number
                    if (!Number.isFinite(values.expiresInDays)) throw 400
                    values.expiration = new Date(Date.now() + values.expiresInDays * 86400_000)
                    // false also for a date that is not valid, which would never expire
                    if (!(values.expiration > Date.now())) throw 400
                }
                delete values.expiresInDays
                values.daysStartOnAccess = !values.expiration && values.daysStartOnAccess !== false
                if (values.isFolder && values.daysStartOnAccess) {
                    values.days ??= 1
                    if (!Number.isFinite(values.days) || values.days <= 0)
                        throw "Folder links need a positive duration from first access"
                }
                if (values.daysStartOnAccess) values.downloadMustFinish = values.downloadMustFinish !== false
                values.deleteFileOnExpiration = !values.isFolder && Boolean(values.deleteFileOnExpiration)
                if (!values.isFolder)
                    delete values.includePath
                if (values.deleteFileOnExpiration && !hasPermission(node, 'can_delete', ctx))
                    throw "missing permission"
                // account cleanup or rename can run while HFS resolves the target and its permissions
                if (!active) throw 503
                const by = currentCreator(ctx)
                if (!by) throw 401
                let {token} = values
                // the token comes back as text in the link, so any other type could never be matched
                if (token && typeof token !== 'string') throw 400
                if (_.find(links, { token }))
                    throw "token already exists"
                token ||= api.misc.randomId(25) // 128 bits of randomness
                const rec = normalizeLink({ by, creation: new Date, days: 0, ...values, token })
                api.setConfig('links', [...links, rec])
                return { ...safeLink(rec), ...getPublicUrlParts(rec, ctx, await getBaseUrlOrDefault()) }
            },
            async get_links(filter = {}, ctx) {
                const by = currentCreator(ctx)
                if (!by) return false
                if (!_.isPlainObject(filter) || Object.entries(filter).some(([key, value]) =>
                    !['uri', 'token'].includes(key) || typeof value !== 'string'))
                    throw 400
                const includeSharePath = 'uri' in filter
                const path = filter.uri?.replace(/\/+$/, '')
                const owned = links.filter(link => link.by === by && (!includeSharePath || link.uri === path || link.uri === path + '/')
                    && (filter.token === undefined || link.token === filter.token))
                const baseUrl = await getBaseUrlOrDefault()
                return {
                    baseUrl,
                    list: owned.map(link => ({ ...safeLink(link), ...getPublicUrlParts(link, ctx, baseUrl, includeSharePath) })),
                }
            },
            del_link(filter, ctx) {
                const by = currentCreator(ctx)
                if (!by) throw 401
                if (!_.isPlainObject(filter) || typeof filter.token !== 'string' || !filter.token)
                    throw 400
                api.setConfig('links', links.filter(link => link.token !== filter.token || link.by !== by))
            },
            async get_sharelink_access({ uri }, ctx) {
                const tokens = getShareLinkTokens(ctx)
                if (!uri || !tokens.length) return false
                const node = await urlToNode(uri, ctx)
                if (!node) return false
                let access = getAccessForNode(ctx, node, undefined, tokens)
                if (!access && nodeIsFolder(node) && tokens.some(t => getFolderLinkAccess(t)?.perms.has('can_delete'))) {
                    const child = await childForDeletePermission(node)
                    access = getAccessForNode(ctx, child, 'can_delete', tokens)
                }
                if (!access) return false
                setShareLinkCookie(ctx, access.link.token)
                return true
            },
        },
        async middleware(ctx) {
            const tokens = getShareLinkTokens(ctx)
            if (tokens.length)
                ctx[shareLinkTokens] = tokens
            const trackFolder = timers.folderRequest(ctx, tokens, getFolderLinkAccess, normalizeUri)
            const queryToken = ctx.query.sharelink
            if (!queryToken) return trackFolder
            const link = _.find(links, { token: queryToken })
            if (!link) return
            if (isExpired(link))
                return void purgeExpiredLinks()
            if (link.isFolder) {
                const access = getFolderLinkAccess(queryToken)
                if (!access) return
                setShareLinkCookie(ctx, queryToken)
                if (!isLinkForNormalizedUri(access, normalizeUri(ctx.path))) {
                    const redirectPath = getRequestPathForUri(link.uri, ctx)
                    if (redirectPath)
                        return ctx.redirect(ctx.state.revProxyPath + redirectPath + '?sharelink=' + encodeURIComponent(queryToken))
                }
                return trackFolder
            }
            ctx.stop()
            timers.trackDownload(link, ctx)
            const node = await urlToNode(link.uri, ctx)
            if (!node || !link.days && !links.includes(link) || isExpired(link)) return
            if (nodeIsFolder(node) || !issuerHasPermission(link, node, 'can_read')) {
                ctx.status = 403
                return
            }
            await serveFileNode(ctx, node)
            ctx.logExtra(null, { URI: link.uri })
            if (ctx.state.fileSource === node.source) timers.download(link, ctx)
        },
    }

    function startTimer(link) {
        if (!link.daysStartOnAccess || link.expiration || !links.includes(link)) return
        if (link.days) {
            const expiration = new Date(Date.now() + link.days * 86400_000)
            api.setConfig('links', links.map(x => x === link ? { ...link, expiration } : x))
        }
        else {
            api.setConfig('links', links.filter(x => x !== link))
            deleteLinkedFileOnExpiration(link)
        }
    }

    function nodeToUrl(n) {
        let ret = ''
        while (n) {
            // a recursive listing prefixes each node's name with its search path, while vfsPath always ends with the node's own encoded name
            const name = n.vfsPath?.split('/').pop() ?? encodeURIComponent(getNodeName(n))
            ret = name + '/' + ret
            n = n.parent
        }
        return ret
    }

    function nodeToLinkUri(node, entry) {
        const uri = nodeToUrl(node)
        return entry.n.endsWith('/') ? uri : uri.slice(0, -1)
    }

    function currentCreator(ctx) {
        const { account } = ctx.state
        if (!account || api.getAccount(account.username) !== account || !accountCanLogin(account)) return
        // HFS can authenticate and cache group membership before the management request body arrives
        delete ctx.state.usernames
        return allowedCreator(ctx)
    }

    function allowedCreator(ctx) {
        const username = api.getCurrentUsername(ctx)
        if (!username) return
        if (api.getConfig('creatorAccess') === 'all') return username
        const allowed = api.getConfig('onlyFor') || []
        if (api.ctxBelongsTo(ctx, allowed)) return username
    }

    function isExpired(link) {
        return link.expiration && link.expiration < new Date
    }

    function normalizeLink(link) {
        // editing the URI in Admin leaves the previous target's isFolder value on the row
        link.isFolder = link.uri?.endsWith('/')
        if (link.expiration) return link
        if (link.unit === 'd' || link.unit === 'h' || link.unit === 'm') return link
        return { ...link, unit: 'd' }
    }

    function setShareLinkCookie(ctx, token) {
        // one write refreshes every token in the cookie, and a streamed listing keeps checking permissions after its headers are sent
        if (ctx[shareLinkCookieRefreshed] || ctx.headerSent) return
        ctx[shareLinkCookieRefreshed] = true
        // keep the cookie short-lived so folder access does not silently survive normal browsing
        ctx.cookies.set('sharelink', encodeURIComponent(JSON.stringify(getCookieShareLinkTokens(ctx, token).slice(0, 8))), { maxAge: 120_000, sameSite: 'strict', httpOnly: true })
    }

    function getFolderLinkAccess(token) {
        const access = folderLinksByToken.get(token)
        if (!access || isExpired(access.link)) return
        // old zero-duration folder timers never ran; retain the record for the administrator to repair
        if (!access.link.expiration && access.link.daysStartOnAccess && !(access.link.days > 0)) return
        return access
    }

    function getAccessForNode(ctx, node, perm, tokens = ctx[shareLinkTokens]) {
        if (!tokens?.length) return
        const normalizedUri = pathForNode(ctx, node)
        for (const token of tokens) {
            const access = getFolderLinkAccess(token)
            if (!access || !isLinkForNormalizedUri(access, normalizedUri)) continue
            if (perm) {
                if (access.perms.has(perm) && issuerHasPermission(access.link, node, perm)) {
                    ctx[timers.recordFolderGrant]?.(normalizedUri, perm, access)
                    return access
                }
            }
            // a heartbeat keeps upload-only and other non-listing links alive too
            else if ([...access.perms].some(p => issuerHasPermission(access.link, node, p))) return access
        }
    }

    function childForDeletePermission(folder) {
        // use the same disk-child probe as HFS's can_delete_children flag on folder listings
        return applyParentToChild({ source: 'dummy-file', original: undefined }, folder)
    }

    function issuerHasPermission(link, node, perm) {
        // Admin links and old links with no attributable issuer retain their recorded grants
        if (link.by == null || link.by === '') return true
        const issuer = getIssuerContext(link.by)
        if (!issuer) return false
        try { return hasPermission(node, perm, issuer) }
        catch (error) {
            // permission listeners that require a live client cannot authorize an offline issuer
            api.log("Cannot check share-link creator permission: " + error)
            return false
        }
    }

    function getIssuerContext(username) {
        const account = typeof username === 'string' && api.getAccount(username)
        if (!account || !accountCanLogin(account)) return
        // a recipient's tokens, session and localhost privileges cannot authorize the issuer
        return { state: { account }, ip: '', ips: [], query: {}, cookies: { get() {} }, get: () => '' }
    }

    function pathForNode(ctx, node) {
        // each permission may come from a different live link for the same node
        const paths = ctx[shareLinkNodePaths] ||= new WeakMap()
        if (!paths.has(node)) paths.set(node, normalizeUri(nodeToUrl(node)))
        return paths.get(node)
    }

    function makeFolderLinkAccess(link) {
        // share links can store mixed encoded paths while HFS compares decoded paths or fully encoded node URLs
        return { link, normalizedUri: enforceFinalSlash(normalizeUri(link.uri)), perms: makeAllowedPerms(link.perms) }
    }

    function makeAllowedPerms(perms = []) {
        // store HFS permission names so the permission hook only needs a Set lookup
        const ret = new Set()
        if (perms.includes('list')) {
            ret.add('can_list')
            ret.add('can_see')
        }
        if (perms.includes('read')) {
            ret.add('can_read')
            ret.add('can_archive')
        }
        if (perms.includes('upload')) ret.add('can_upload')
        if (perms.includes('delete')) ret.add('can_delete')
        return ret
    }

    function isLinkForNormalizedUri(access, uri) {
        return uri.startsWith(access.normalizedUri)
    }

    function normalizeUri(uri) {
        // decode and re-encode each filename so a literal percent escape stays distinct from the character it names
        return uri.split('/').map(part => {
            try { part = decodeURIComponent(part) } catch {}
            // HFS 0.57.16 used this comparison before exporting normalizeFilename
            const name = normalizeFilename ? normalizeFilename(part)
                : (process.platform === 'win32' || process.platform === 'darwin' ? part.toLocaleLowerCase() : part).normalize()
            return encodeURIComponent(name)
        }).join('/')
    }

    function getShareLinkTokens(ctx) {
        const token = ctx.query.sharelink
        if (token) return [token]
        return getCookieShareLinkTokens(ctx)
    }

    function getCookieShareLinkTokens(ctx, newest) {
        const tokens = parseShareLinkCookie(ctx.cookies.get('sharelink'))
        if (newest) tokens.unshift(newest)
        if (tokens.length < 2) return tokens
        // cookies from earlier versions can contain several grants for the same folder
        const seen = new Set()
        return tokens.filter(token => {
            const folder = folderLinksByToken.get(token)?.normalizedUri || api.events.emit(folderScopeEvent, token)?.[0]
            const key = folder ? 'folder:' + folder : 'token:' + token
            if (seen.has(key)) return false
            seen.add(key)
            return true
        })
    }

    function parseShareLinkCookie(value) {
        if (!value) return []
        try {
            const ret = JSON.parse(decodeURIComponent(value))
            if (Array.isArray(ret)) return ret.filter(x => typeof x === 'string')
        }
        catch {}
        if (value.includes('~')) return [value, ...value.split('~').filter(Boolean)].slice(0, 8)
        try { return [decodeURIComponent(value)] }
        catch { return [value] }
    }

    function enforceFinalSlash(uri) {
        return uri.endsWith('/') ? uri : uri + '/'
    }

    function safeLink(link) {
        const ret = _.pick(link, ['token', 'expiration', 'days', 'daysStartOnAccess', 'downloadMustFinish', 'unit', 'dl', 'includePath'])
        return ret
    }

    function getPublicUrlParts(link, ctx, baseUrl, includeSharePath = true) {
        const root = getRootForBaseUrl(baseUrl)
        const sharePath = root && getPathInRoot(link.uri, root)
        if (sharePath === false) {
            // configured base_url points to a host-rooted view that cannot address this VFS uri
            return { baseUrl: getRequestBaseUrl(ctx) }
        }
        return { baseUrl, ...(includeSharePath && sharePath && { sharePath }) }
    }

    function getRootForBaseUrl(baseUrl) {
        try {
            const root = roots.compiled()?.(new URL(baseUrl).host)
            return root && root !== '/' ? root : undefined
        }
        catch {}
    }

    function getPathInRoot(uri, root) {
        if (!root || root === '/') return uri
        if (uri === root.slice(0, -1)) return '/'
        if (!uri.startsWith(root)) return false
        // a host root is applied again by HFS, so public links must not include it
        return '/' + uri.slice(root.length)
    }

    function getRequestBaseUrl(ctx) {
        const { URL } = ctx
        return URL.protocol + '//' + URL.host + (ctx.state.revProxyPath || '')
    }

    function getRequestPathForUri(uri, ctx) {
        const root = ctx.state.root
        if (!root || root === '/') return uri
        if (uri === root.slice(0, -1)) return '/'
        if (!uri.startsWith(root)) return
        // host roots are already applied by HFS, so redirect paths must be visible from the browser
        return '/' + uri.slice(root.length)
    }

    function purgeExpiredLinks() {
        const active = []
        const expired = []
        for (const link of links)
            (isExpired(link) ? expired : active).push(link)
        if (!expired.length) return
        links = active
        api.setConfig('links', links)
        expired.forEach(deleteLinkedFileOnExpiration)
    }

    async function deleteLinkedFileOnExpiration(link) {
        if (!link.deleteFileOnExpiration || link.isFolder) return
        pendingDeletions.add(link)
        try {
            await timers.waitForDownloads(link.uri)
            if (!pendingDeletions.has(link)) return
            const issuer = getIssuerContext(link.by)
            // only an explicit Admin link can schedule deletion without an accountable issuer
            if (!issuer && link.by !== null) return
            const node = await urlToNode(link.uri, issuer)
            if (!node?.source || nodeIsFolder(node)) return
            const stats = await fs.stat(node.source).catch(() => null)
            if (!stats?.isFile() || !issuerHasPermission(link, node, 'can_delete')) return
            // Admin can cancel the deletion while the file is being resolved or inspected
            if (!pendingDeletions.delete(link)) return
            await fs.rm(node.source, { force: true })
        }
        catch (e) {
            api.log(String(e))
        }
        finally {
            pendingDeletions.delete(link)
        }
    }
}
