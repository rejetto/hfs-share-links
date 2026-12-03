'use strict';{
    const { h, t, _ } = HFS
    const NAME = 'sharelink'
    const pluginPublic = HFS.getPluginPublic()
    let qrPromise

    HFS.onEvent('additionalEntryDetails', ({ entry }) =>
        entry.shareLinks && HFS.hIcon('link', { title: t("Share-link") }))

    HFS.onEvent('fileMenu', async ({ entry }) => {
        const data = await getLinksFor(entry)
        if (!data) return
        const {isFolder} = entry
        const ofThisFile = data.list.map(withEntryUri)
        return !entry.url && [{ // no links
            id: 'share-links',
            icon: 'link',
            label: t("Share-links") + ' (' + ofThisFile.length + ')',
            async onClick() {
                const unitFactors = { m: 24*60, h: 24, d: 1 }
                const unitLabels = {
                    d: t("days"),
                    h: t("hours"),
                    m: t("minutes")
                }
                const { close } = await HFS.dialogLib.newDialog({
                    title: t("Share-links"),
                    Content() {
                        const [list, setList] = HFS.React.useState(ofThisFile)
                        const [unit, setUnit] = HFS.React.useState('d')
                        const [firstAccess, setFirstAccess] = HFS.React.useState(false)
                        return h('div', {},
                            h('form', {
                                style: { display: 'flex', flexDirection: 'column', gap: '1em' },
                                async onSubmit(ev) {
                                    ev.preventDefault()
                                    const data = new FormData(ev.target)
                                    const permanent = unit === 'never'
                                    const days = permanent ? 0 : Number(data.get('ttl')) / unitFactors[unit]
                                    const onAccess = data.get('daysStartOnAccess')
                                    if (isFolder && !permanent && onAccess && !(days > 0))
                                        return HFS.dialogLib.alertDialog(t("Folder links need a positive duration from first access"), 'warning')
                                    if (!permanent && !onAccess && !days)
                                        return HFS.dialogLib.alertDialog(t(`0 {unit} works only when you enable "Time starts from first access"`, { unit: unitLabels[unit] }), 'warning')
                                    const pars = { uri: entry.uri, token: data.get('token') }
                                    Object.assign(pars, isFolder
                                        ? { isFolder, perms: data.getAll('perms'), includePath: Boolean(data.get('includePath')) }
                                        : { dl: Boolean(data.get('forceDownload')), deleteFileOnExpiration: Boolean(data.get('deleteFileOnExpiration')) })
                                    if (permanent) pars.daysStartOnAccess = false
                                    // the server dates the expiration, as this device's clock may be wrong
                                    else Object.assign(pars, onAccess ? { days, unit, downloadMustFinish: Boolean(data.get('downloadMustFinish')) } : { expiresInDays: days })
                                    HFS.customRestCall('link', pars).then(res => {
                                        close()
                                        const rec = withEntryUri(res)
                                        copy(rec)
                                        showQr(rec).catch(HFS.dialogLib.alertDialog)
                                    }, HFS.dialogLib.alertDialog)
                                },
                            },
                                t("Link for "), entry.uri,
                                h('div', { className: 'field' },
                                    h('label', { style: { marginInlineEnd: '1em' } }, t("Time to live")),
                                    h('input', {
                                        type: 'number', name: 'ttl', hidden: unit === 'never', disabled: unit === 'never', min: 0, step: 0.1, defaultValue: 1,
                                        style: { width: '5em', textAlign: 'right' },
                                    }),
                                    h('select', {
                                        value: unit,
                                        onChange: ev => setUnit(ev.target.value),
                                        style: { width: 'auto' }
                                    }, Object.entries(unitLabels).map(([v,label]) => h('option', { key: v, value: v }, label)), h('option', { value: 'never' }, t("no expiration")))
                                ),
                                h('label', { className: 'field' },
                                    h('input', { type: 'checkbox', name: 'daysStartOnAccess', checked: firstAccess, onChange: ev => setFirstAccess(ev.target.checked), disabled: unit === 'never', value: 1 }),
                                    t("Time starts from first access"),
                                ),
                                firstAccess && unit !== 'never' && h('label', { className: 'field' },
                                    h('input', { type: 'checkbox', name: 'downloadMustFinish', defaultChecked: true, value: 1 }),
                                    t("Start timer when the download finishes"),
                                    h('small', {}, t(" An interrupted download does not start the timer when this is checked. A completed resume reaching the last byte counts.")),
                                ),
                                isFolder && h('fieldset', { style: { display: 'flex', flexWrap: 'wrap', gap: '1em', padding: '.8em' } },
                                    h('legend', {}, t("Permissions")),
                                    h('label', { className: 'field' },
                                        h('input', { type: 'checkbox', name: 'perms', value: 'list', defaultChecked: true }),
                                        t("List"),
                                    ),
                                    h('label', { className: 'field' },
                                        h('input', { type: 'checkbox', name: 'perms', value: 'read', defaultChecked: true }),
                                        t("Download"),
                                    ),
                                    h('label', { className: 'field' },
                                        h('input', { type: 'checkbox', name: 'perms', value: 'upload' }),
                                        t("Upload"),
                                    ),
                                    h('label', { className: 'field' },
                                        h('input', { type: 'checkbox', name: 'perms', value: 'delete' }),
                                        t("Delete"),
                                    ),
                                ),
                                isFolder && h('label', { className: 'field' },
                                    h('input', { type: 'checkbox', name: 'includePath', value: 1, defaultChecked: true }),
                                    t("Include path in link"),
                                ),
                                !isFolder && h('label', { className: 'field' },
                                    h('input', { type: 'checkbox', name: 'forceDownload', value: 1 }),
                                    t("Force download"),
                                ),
                                !isFolder && entry.canDelete() && h('label', { className: 'field' },
                                    h('input', { type: 'checkbox', name: 'deleteFileOnExpiration', disabled: unit === 'never', value: 1 }),
                                    t("Delete file on expiration"),
                                ),
                                h('div', { className: 'field' },
                                    h('label', {}, t("Token")),
                                    h('input', {
                                        name: 'token', placeholder: 'automatic',
                                        style: { width: '15em', marginLeft: '1em' },
                                    }),
                                ),
                                h('button', { type: 'submit' }, HFS.hIcon('copy'), ' ', t("Create share-link")),
                            ),
                            list.length > 0 && h('div', { style: { marginTop: '1em', paddingTop: '1em', borderTop: '1px solid', display: 'flex', flexDirection: 'column', gap: '.5em' } },
                                t("Existing links on this file"),
                                list.map((x, i) => h('div', {
                                    key: i,
                                    style: { display: 'flex', alignItems: 'center' }
                                },
                                    HFS.iconBtn('delete', async () => {
                                        await HFS.customRestCall('del_link', { token: x.token })
                                        setList(list.filter((_, j) => j !== i))
                                    }),
                                    h('button', {
                                        onClick () {
                                            close()
                                            copy(x)
                                        },
                                    },
                                        HFS.hIcon('copy'), ' ' + t("Copy link"),
                                        ' (',
                                        // drop only the conversion error, since rounding to a fixed step would show a short duration as 0
                                        ...x.expiration ? [t("Expires:"), ' ', HFS.misc.formatTimestamp(x.expiration)]
                                            : x.daysStartOnAccess ? [Number((x.days * unitFactors[x.unit]).toPrecision(12)), ' ', unitLabels[x.unit], ' ', t("from first access")]
                                            : [t("No expiration")],
                                        ')'
                                    ),
                                    h('button', {
                                        onClick() {
                                            showQr(x).catch(HFS.dialogLib.alertDialog)
                                        },
                                        title: t("QR code"),
                                        style: { marginLeft: '.5em' },
                                    }, 'QR'),
                                )),
                            ),
                        )
                    },
                })
            },
        }]

        function copy(rec) {
            HFS.copyTextToClipboard(getShareUrl(rec)).then(() => HFS.toast(t("Share-link copied"), 'success'),
                () => HFS.toast(t("Could not copy the share-link"), 'error'))
        }

        async function showQr(rec) {
            const url = getShareUrl(rec)
            const qr = await loadQr()
            await HFS.dialogLib.newDialog({
                title: t("Link"),
                Content() {
                    return h('div', { style: { display: 'grid', justifyItems: 'center', background: 'white'} },
                        h(QrCode, { url }),
                        h('textarea', {
                            value: url,
                            readOnly: true,
                            onFocus(ev) { ev.target.select() },
                            style: { width: '100%', height: '6em' },
                        }),
                    )
                },
            })

            function QrCode({ url }) {
                const ref = HFS.React.useRef()
                HFS.React.useEffect(() => {
                    const canvas = document.createElement('canvas')
                    qr.generate(url).toCanvas(canvas)
                    canvas.style.display = 'block'
                    canvas.style.imageRendering = 'pixelated'
                    canvas.style.width = '100%'
                    // replaceChildren is too new for the old browsers this plugin still supports
                    if (ref.current.replaceChildren)
                        ref.current.replaceChildren(canvas)
                    else {
                        ref.current.textContent = ''
                        ref.current.appendChild(canvas)
                    }
                }, [url])
                return h('div', { ref, style: { width: 'min(70vw, 20em)' } })
            }

        }

        function getShareUrl(rec) {
            // folder short links rely on the backend redirecting the token to the stored uri
            const uri = isFolder && rec.includePath === false ? '/' : rec.sharePath || rec.uri
            return `${rec.baseUrl || data.baseUrl}${uri.endsWith('/') ? uri : '/'}?${NAME}=${encodeURIComponent(rec.token)}${rec.dl ? '&dl' : ''}`
        }

        function withEntryUri(rec) {
            return { ...rec, uri: entry.uri }
        }

    })

    function getLinksFor(entry) {
        return HFS.customRestCall('get_links', { uri: entry.uri })
    }

    function loadQr() {
        // load only when requested so normal file lists do not pay the QR cost
        if (!qrPromise)
            qrPromise = HFS.loadScript(pluginPublic + 'lean-qr.js').then(() => window.LeanQR, err => {
                // a failed load must not be remembered, or the QR stays broken until the page is reloaded
                qrPromise = undefined
                throw err
            })
        return qrPromise
    }

    // use a cookie to make folder access work
    const tokenFromUrl = new URLSearchParams(location.search).get(NAME)
    if (tokenFromUrl)
        history.replaceState({}, '', location.pathname) // hide token
    let refreshTimer
    let skipNextAccessToast = Boolean(tokenFromUrl)
    HFS.watchState('uri', checkShareLinkAccess, true)

    function checkShareLinkAccess(uri) {
        // HFS has no current folder yet when the plugin loads
        if (!uri) return
        HFS.customRestCall('get_sharelink_access', { uri }).then(active => {
            // a late answer about a folder already left must not stop the refresh for the current one
            if (uri !== HFS.state.uri) return
            if (active) {
                // browsing inside the shared folder must not repeat the notice
                if (!refreshTimer && !skipNextAccessToast)
                    HFS.toast(t("Share-link access restored from this browser"), 'info')
                startRefresh()
            }
            else if (refreshTimer) {
                clearInterval(refreshTimer)
                refreshTimer = undefined
            }
            // only the answer about the link just opened goes without notice, even when that link has expired
            skipNextAccessToast = false
        })
    }

    function startRefresh() {
        if (refreshTimer) return
        // refresh through the backend so the share token can stay httpOnly
        refreshTimer = setInterval(() => checkShareLinkAccess(HFS.state.uri), 60_000)
    }

}
