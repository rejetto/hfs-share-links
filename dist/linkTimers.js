module.exports = function linkTimers(start, log) {
    // keep the file on disk until even lazily opened streams from earlier requests have finished
    const active = new Map()
    const uploadTimer = Symbol('shareLinkUploadTimer')
    const folderChoices = Symbol.for('rejetto/hfs-share-links:folderTimerChoices')
    const recordFolderGrant = Symbol.for('rejetto/hfs-share-links:recordFolderGrant')
    return { trackDownload, download, waitForDownloads, folderRequest, uploadStarted, recordFolderGrant }

    function trackDownload(link, ctx) {
        if (!link.deleteFileOnExpiration || !isGet(ctx)) return
        const key = link.uri
        const group = active.get(key) || { count: 0 }
        active.set(key, group)
        group.count++
        ctx.state.completed.then(release, release)

        function release() {
            if (--group.count) return
            active.delete(key)
            group.resolve?.()
        }
    }

    function waitForDownloads(uri) {
        const group = active.get(uri)
        if (group) return group.idle ||= new Promise(resolve => { group.resolve = resolve })
    }

    function download(link, ctx) {
        if (!link.daysStartOnAccess || link.expiration || !isGet(ctx)
            || ![200, 206].includes(ctx.status) || !ctx.body) return
        // older saved links started on acceptance and do not have a mode field
        if (!link.downloadMustFinish)
            return start(link)
        if (!ctx.state.includesLastByte) return
        const stream = ctx.body
        ctx.state.completed.then(() => {
            if (ctx.res.writableFinished && stream.readableEnded && [200, 206].includes(ctx.status))
                start(link)
        }).catch(e => log(String(e)))
    }

    function folderRequest(ctx, tokens, getFolderLinkAccess, normalizeUri) {
        const candidates = tokens.map(getFolderLinkAccess).filter(Boolean)
        if (!candidates.length) return
        // HFS calls every copy before serving the request; preserve the cookie order across their indexes
        const { choices, grants } = ctx[folderChoices] ||= { choices: [], grants: new Map() }
        choices.push(...candidates)
        if (choices.length > candidates.length)
            choices.sort((a, b) => tokens.indexOf(a.link.token) - tokens.indexOf(b.link.token))
        if (!candidates.some(({ link }) => link.daysStartOnAccess && !link.expiration)) return
        // like HFS, WebDAV ignores repeated leading slashes
        const targetUri = ctx.method === 'PROPFIND' ? ctx.path.replace(/^\/+/, '/') : ctx.path
        if (!ctx[recordFolderGrant]) {
            const target = normalizedPath(targetUri)
            const listUri = (ctx.state.params || ctx.query).uri
            const listing = typeof listUri === 'string' ? normalizedPath(listUri) : '/'
            const uploadParent = ctx.method === 'PUT' && normalizedPath(ctx.path.slice(0, ctx.path.lastIndexOf('/') + 1))
            // remember only operation targets, never every child inspected during a listing or ZIP
            ctx[recordFolderGrant] = (path, perm, access) => {
                if (perm === 'can_upload' && path === uploadParent) path = target
                if (path !== target && !(perm === 'can_list' && path === listing)) return
                const key = perm + path
                // permission listeners can run in a different order than the links were opened
                const previous = grants.get(key)
                const winner = choices.find(choice => choice === previous || choice.link === access.link)
                if (winner) grants.set(key, winner)
            }
        }
        if (ctx.method === 'PUT' || ctx.method === 'POST')
            ctx[uploadTimer] = () => action(ctx.path, 'can_upload')
        return () => {
            if (ctx.status < 200 || ctx.status >= 300 || ctx.state.serveApp) return
            if (ctx.method === 'DELETE') return action(ctx.path, 'can_delete')
            // a WebDAV listing never sets browsing; like HFS, depth 0 only inspects the folder itself
            if (ctx.method === 'PROPFIND') {
                if (Number(ctx.get('depth')) !== 0) action(targetUri, 'can_list')
                return
            }
            // HFS sets browsing after get_file_list has authorized the folder, including an empty one
            if (ctx.state.browsing && ctx.res._hasBody !== false) return action(ctx.state.browsing, 'can_list')
            if (!isGet(ctx)) return
            if (ctx.state.archive === 'zip') return action(ctx.path, 'can_archive', true)
            if (ctx.state.vfsNode && ctx.state.fileSource && ctx.state.fileSource === ctx.state.vfsNode.source)
                return action(ctx.path, 'can_read', true)
            // the text and basic folder listings return streams; the frontend shell does not list a folder
            if (ctx.path.endsWith('/') && ctx.body?.pipe && !ctx.state.fileSource
                && (ctx.query.get === 'list' || ctx.type === 'text/html' && (!ctx.query.get || ctx.query.get === 'basic')))
                action(ctx.path, 'can_list')
        }

        function action(uri, perm, isDownload = false) {
            const path = normalizedPath(uri)
            // an independently authorized action counts only if the link offers that operation
            const access = grants.get(perm + path) || choices.find(access =>
                access.perms.has(perm) && path.startsWith(access.normalizedUri))
            if (!access || !candidates.includes(access)) return
            if (isDownload) download(access.link, ctx)
            else start(access.link)
        }

        function normalizedPath(uri) {
            return normalizeUri(uri.endsWith('/') ? uri : uri + '/')
        }
    }

    function uploadStarted(event) {
        const accepted = event.ctx[uploadTimer]
        if (!accepted) return
        // HFS attaches its file stream only after all uploadStart listeners have accepted the upload
        queueMicrotask(() => event.fileStream?.once('open', accepted))
    }

    function isGet(ctx) {
        // older HFS rewrites HEAD to GET after Node marks the response as bodyless
        return ctx.method === 'GET' && ctx.res._hasBody !== false
    }
}
