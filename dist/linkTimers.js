module.exports = function linkTimers(start, deleteFile, log) {
    // keep the file on disk until even lazily opened streams from earlier requests have finished
    const active = new Map()
    return { trackDownload, download, deleteWhenIdle }

    function trackDownload(link, ctx) {
        if (!link.deleteFileOnExpiration || !isGet(ctx)) return
        const key = link.source || link.uri
        const group = active.get(key) || { count: 0, pending: [] }
        active.set(key, group)
        group.count++
        ctx.state.completed.then(release, release)

        function release() {
            if (--group.count) return
            active.delete(key)
            group.pending.forEach(deleteFile)
        }
    }

    function deleteWhenIdle(link) {
        if (!link.deleteFileOnExpiration) return
        const group = active.get(link.source || link.uri)
        if (group) group.pending.push(link)
        else deleteFile(link)
    }

    function download(link, ctx) {
        if (!link.daysStartOnAccess || link.expiration || !isGet(ctx)
            || ![200, 206].includes(ctx.status) || !ctx.body) return
        // older saved links started on acceptance and do not have a mode field
        if (link.startAtDownload !== false)
            return start(link)
        if (!ctx.state.includesLastByte) return
        const stream = ctx.body
        ctx.state.completed.then(() => {
            if (ctx.res.writableFinished && stream.readableEnded && [200, 206].includes(ctx.status))
                start(link)
        }).catch(e => log(String(e)))
    }

    function isGet(ctx) {
        // older HFS rewrites HEAD to GET after Node marks the response as bodyless
        return ctx.method === 'GET' && ctx.res._hasBody !== false
    }
}
