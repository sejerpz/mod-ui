// SPDX-FileCopyrightText: 2012-2026 MOD Audio UG
// SPDX-License-Identifier: AGPL-3.0-or-later

// Modern Bindings Manager Workbench:
// Draft-based editor with Undo/Redo, drag-and-drop move/swap of bindings,
// page & subpage swapping/reordering (with automatic HMI display widget co-movement),
// searchable parameter palette, click-to-assign empty slots, and atomic Apply.

function BindingsManager(options) {
    var self = this

    options = $.extend({
        window: $('#bindings-manager-window'),
        hardwareManager: function () { return null },
        getPlugins: function () { return {} },
        getTransportControls: function () { return null },
        isApp: function () { return false },
        modified: function () {},
    }, options)

    var Draft = BindingsDraft
    var win = options.window

    var activeTab = 'device'       // 'device' | 'midi' | 'cc' | 'cv'
    var history = null             // Draft.createHistory(...)
    var selectedKey = null         // selected HMI binding key
    var selectedDisplay = null     // { page, subpage, displayId? } when editing a display screen in Inspector
    var selectedExtKey = null      // selected MIDI/CC/CV binding key
    var searchQuery = ''
    var unboundOnly = false
    var showEmptyPages = false
    var expandedPlugins = {}
    var dragPayload = null         // { kind: 'binding'|'param'|'page'|'subpage', ... }
    var activePopover = null
    var activeMenu = null
    var peekOverlay = null
    var applying = false
    var widgetInfo = { areas: [], available: [], displays: [] }
    var layoutsByInstance = {}

    var EYE_SVG = '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M1.5 10s3.2-5.5 8.5-5.5S18.5 10 18.5 10s-3.2 5.5-8.5 5.5S1.5 10 1.5 10z"/>' +
        '<circle cx="10" cy="10" r="2.5"/></svg>'

    var AUTO_SVG = '<svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M11 2L4.5 11h5l-1 7L15.5 9h-5l.5-7z"/></svg>'

    var SCREEN_SVG = '<svg viewBox="0 0 20 20" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
        '<rect x="2" y="3.5" width="16" height="10.5" rx="1.8"/><path d="M6.5 17h7M10 14v3"/></svg>'

    // Cached catalog of pedalboard parameters: { groups: [...], byKey: { key: param } }
    var catalog = { groups: [], byKey: {} }

    function hm() {
        return options.hardwareManager()
    }

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
    }

    function shortActuatorChip(act) {
        if (!act) return ''
        var uri = act.uri || ''
        if (act.actuator_group) {
            return act.gname || act.name || 'GRP'
        }
        var mKnob = uri.match(/\/hmi\/knob(\d+)/)
        if (mKnob) return 'K' + mKnob[1]
        var mPot = uri.match(/\/hmi\/potentiometer(\d+)/)
        if (mPot) return 'P' + mPot[1]
        var mFsw = uri.match(/\/hmi\/footswitch(\d+)/)
        if (mFsw) return act.gname || act.name || ('FS' + mFsw[1])
        var mBtn = uri.match(/\/hmi\/button(\d+)/)
        if (mBtn) return 'B' + mBtn[1]
        return act.gname || act.name || uri
    }

    function shortKind(port) {
        if (!port) return ''
        if (port.symbol === ':bypass') return 'on/off'
        if (port.symbol === ':presets') return 'presets'
        var props = port.properties || []
        if (props.indexOf('trigger') >= 0) return 'trig'
        if (props.indexOf('toggled') >= 0) return 'toggle'
        if (props.indexOf('enumeration') >= 0) return 'list'
        if (props.indexOf('integer') >= 0) return 'int'
        return 'knob'
    }

    function shortLocation(state, binding) {
        if (!binding) return ''
        var act = state.actuatorsByUri[binding.uri]
        var chip = shortActuatorChip(act)
        if (!state.pages) {
            return chip
        }
        var parts = ['P' + (binding.page + 1)]
        if (state.hasSubpages && Draft.actuatorHasSubpages(act) && binding.subpage != null) {
            var romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
            parts.push(romans[binding.subpage] || (binding.subpage + 1))
        }
        parts.push(chip)
        return parts.join('·')
    }

    function externalBindingKind(key) {
        var manager = hm()
        if (!manager) return null
        var uri = manager.addressingsByPortSymbol[key]
        if (!uri || uri === kNullAddressURI || startsWith(uri, deviceOption)) {
            return null
        }
        if (uri === kMidiLearnURI || startsWith(uri, kMidiCustomPrefixURI)) return 'MIDI'
        if (isCvUri(uri)) return 'CV'
        if (uri === kBpmURI) return 'BPM'
        return 'CC'
    }

    // Build parameter catalog from all plugins currently on the pedalboard + Transport
    function buildCatalog() {
        var groups = []
        var byKey = {}
        var plugins = options.getPlugins() || {}
        var pluginIds = Object.keys(plugins)

        var pluginEntries = []
        for (var i = 0; i < pluginIds.length; i++) {
            var instance = pluginIds[i]
            var el = plugins[instance]
            var gui = el && el.data ? el.data('gui') : null
            if (!gui || !gui.effect) continue
            var label = (gui.label && gui.label.length > 0) ? gui.label : gui.effect.label
            pluginEntries.push({ instance: instance, gui: gui, label: label || instance })
        }

        pluginEntries.sort(function (a, b) {
            return a.label.localeCompare(b.label)
        })

        for (var p = 0; p < pluginEntries.length; p++) {
            var entry = pluginEntries[p]
            var gui = entry.gui
            var controls = gui.controls || {}
            var params = []

            // 1. Bypass (if bypassable)
            if (gui.effect.bypassable !== false && controls[':bypass']) {
                var bp = {
                    key: entry.instance + '/:bypass',
                    instance: entry.instance,
                    symbol: ':bypass',
                    name: 'On / Off',
                    pluginLabel: entry.label,
                    port: controls[':bypass'],
                }
                params.push(bp)
                byKey[bp.key] = bp
            }

            // 2. Presets (if plugin has any)
            if (gui.effect.presets && gui.effect.presets.length > 0 && controls[':presets']) {
                var pr = {
                    key: entry.instance + '/:presets',
                    instance: entry.instance,
                    symbol: ':presets',
                    name: 'Presets',
                    pluginLabel: entry.label,
                    port: controls[':presets'],
                }
                params.push(pr)
                byKey[pr.key] = pr
            }

            // 3. Plugin control input ports
            var inputs = (gui.effect.ports && gui.effect.ports.control && gui.effect.ports.control.input) || []
            for (var c = 0; c < inputs.length; c++) {
                var rawPort = inputs[c]
                if (typeof shouldSkipPort === 'function' && shouldSkipPort(rawPort)) {
                    continue
                }
                var livePort = controls[rawPort.symbol] || rawPort
                var item = {
                    key: entry.instance + '/' + rawPort.symbol,
                    instance: entry.instance,
                    symbol: rawPort.symbol,
                    name: livePort.name || livePort.shortName || rawPort.symbol,
                    pluginLabel: entry.label,
                    port: livePort,
                }
                params.push(item)
                byKey[item.key] = item
            }

            if (params.length > 0) {
                groups.push({
                    id: entry.instance,
                    label: entry.label,
                    params: params,
                })
            }
        }

        // 4. Transport & Pedalboard global controls
        var tc = options.getTransportControls ? options.getTransportControls() : null
        var transportParams = []
        if (tc) {
            if (tc.beatsPerMinutePort) {
                var bpmItem = {
                    key: '/pedalboard/:bpm',
                    instance: '/pedalboard',
                    symbol: ':bpm',
                    name: 'Tempo (BPM)',
                    pluginLabel: 'Transport',
                    port: tc.beatsPerMinutePort,
                }
                transportParams.push(bpmItem)
                byKey[bpmItem.key] = bpmItem
            }
            if (tc.beatsPerBarPort) {
                var bpbItem = {
                    key: '/pedalboard/:bpb',
                    instance: '/pedalboard',
                    symbol: ':bpb',
                    name: 'Beats Per Bar',
                    pluginLabel: 'Transport',
                    port: tc.beatsPerBarPort,
                }
                transportParams.push(bpbItem)
                byKey[bpbItem.key] = bpbItem
            }
            if (tc.rollingPort) {
                var rollItem = {
                    key: '/pedalboard/:rolling',
                    instance: '/pedalboard',
                    symbol: ':rolling',
                    name: 'Play / Stop',
                    pluginLabel: 'Transport',
                    port: tc.rollingPort,
                }
                transportParams.push(rollItem)
                byKey[rollItem.key] = rollItem
            }
        }
        // Include /pedalboard/:presets if already bound (snapshots)
        var manager = hm()
        if (manager && manager.addressingsData['/pedalboard/:presets']) {
            var snapItem = {
                key: '/pedalboard/:presets',
                instance: '/pedalboard',
                symbol: ':presets',
                name: 'Snapshots',
                pluginLabel: 'Pedalboard',
                port: {
                    symbol: ':presets',
                    name: 'Snapshots',
                    shortName: 'Snapshots',
                    properties: ['enumeration', 'integer'],
                    ranges: { minimum: 0, maximum: 1, default: 0 },
                    scalePoints: [],
                    units: {},
                    value: 0,
                },
            }
            transportParams.push(snapItem)
            byKey[snapItem.key] = snapItem
        }
        if (transportParams.length > 0) {
            groups.push({
                id: '/pedalboard',
                label: 'Transport & Pedalboard',
                params: transportParams,
            })
        }

        catalog = { groups: groups, byKey: byKey }
    }

    function portLookup(instance, symbol) {
        var p = catalog.byKey[instance + '/' + symbol]
        return p ? p.port : null
    }

    function paramLabelInfo(binding) {
        var p = catalog.byKey[binding.key]
        if (p) {
            return { plugin: p.pluginLabel, param: p.name }
        }
        return {
            plugin: binding.instance === '/pedalboard' ? 'Transport' : binding.instance.replace(/^\/graph\//, ''),
            param: binding.symbol,
        }
    }

    function readCurrentHmiBindings() {
        var manager = hm()
        var list = []
        if (!manager) return list
        for (var key in manager.addressingsData) {
            var data = manager.addressingsData[key]
            if (!data || !data.uri || !startsWith(data.uri, deviceOption)) {
                continue
            }
            var parts = key.split('/')
            var symbol = parts[parts.length - 1]
            var instance = parts.slice(0, -1).join('/')
            list.push({
                key: key,
                instance: instance,
                symbol: symbol,
                uri: data.uri,
                page: data.page,
                subpage: data.subpage,
                label: data.label,
                minimum: data.minimum,
                maximum: data.maximum,
                steps: data.steps,
                tempo: data.tempo,
                dividers: data.dividers,
                feedback: data.feedback,
                coloured: data.coloured,
                momentary: data.momentary,
                group: data.group,
            })
        }
        return list
    }

    function countExternalBindings() {
        var manager = hm()
        var counts = { midi: 0, cc: 0, cv: 0 }
        if (!manager) return counts
        for (var key in manager.addressingsData) {
            var data = manager.addressingsData[key]
            if (!data || !data.uri) continue
            if (data.uri === kMidiLearnURI || startsWith(data.uri, kMidiCustomPrefixURI)) counts.midi++
            else if (isCvUri(data.uri)) counts.cv++
            else if (is_control_chain_uri(data.uri) && data.uri !== kBpmURI) counts.cc++
        }
        return counts
    }

    function closeFloating() {
        if (activePopover) {
            activePopover.remove()
            activePopover = null
        }
        if (activeMenu) {
            activeMenu.remove()
            activeMenu = null
        }
    }

    function endPeek() {
        if (!peekOverlay) return
        peekOverlay.remove()
        peekOverlay = null
        $(document).off('keydown.bm-peek')
        win.removeClass('mod-hidden')
        if (activePopover) {
            activePopover.show()
        }
    }

    // Temporarily hide the Bindings Manager and spotlight a plugin on the pedalboard
    // so duplicate plugin instances can be told apart without losing draft state.
    function peekPlugin(instance, label) {
        if (!instance || instance === '/pedalboard') return
        if (activeMenu) {
            activeMenu.remove()
            activeMenu = null
        }

        var plugins = options.getPlugins() || {}
        var el = plugins[instance]
        var dom = el && el[0] ? el[0] : null
        if (!dom || !dom.getBoundingClientRect) {
            new Notification('info', 'Could not locate plugin on the pedalboard', 2500)
            return
        }

        win.addClass('mod-hidden')
        if (activePopover) {
            activePopover.hide()
        }
        var rect = dom.getBoundingClientRect()
        var vw = window.innerWidth
        var vh = window.innerHeight
        var offscreen = rect.right < 0 || rect.left > vw || rect.bottom < 0 || rect.top > vh

        var overlay = $('<div id="bm-peek-overlay"></div>')
        var banner = $('<div class="bm-peek-banner"></div>')
            .append($('<span>Locating: <strong></strong></span>'))
            .append($('<span class="bm-peek-banner-hint"></span>').text(
                offscreen
                    ? 'Currently scrolled off-screen · Click anywhere or press Esc to return'
                    : 'Click anywhere or press Esc to return'
            ))
        banner.find('strong').text(label || instance)
        overlay.append(banner)

        if (!offscreen) {
            var pad = 8
            var ring = $('<div class="bm-peek-ring"></div>').css({
                left: Math.max(2, rect.left - pad) + 'px',
                top: Math.max(2, rect.top - pad) + 'px',
                width: Math.max(24, rect.width + pad * 2) + 'px',
                height: Math.max(24, rect.height + pad * 2) + 'px',
            })
            ring.append($('<div class="bm-peek-tag"></div>').text(label || instance))
            overlay.append(ring)
        } else {
            overlay.css('background', 'rgba(10, 12, 18, 0.45)')
        }

        overlay.on('mousedown click', function (e) {
            e.preventDefault()
            e.stopPropagation()
            endPeek()
        })

        $('body').append(overlay)
        peekOverlay = overlay

        $(document).off('keydown.bm-peek').on('keydown.bm-peek', function (e) {
            if (e.key === 'Escape' || e.keyCode === 27 || e.key === ' ' || e.key === 'Enter') {
                e.preventDefault()
                e.stopPropagation()
                endPeek()
            }
        })
    }

    function commitDraft(nextState, label) {
        history.push(nextState, label)
        render()
    }

    function hasUnsavedChanges() {
        if (!history) return false
        return Draft.computeDiff(history.initial(), history.current()).totalChanges > 0
    }

    function requestClose() {
        endPeek()
        closeFloating()
        if (hasUnsavedChanges()) {
            if (!confirm('Discard unsaved binding changes?')) {
                return
            }
        }
        win.addClass('mod-hidden')
        $(document).off('keydown.bm mousedown.bm')
    }

    // -------------------------------------------------------------------------
    // Rendering
    // -------------------------------------------------------------------------

    function render() {
        if (!history) return
        closeFloating()

        var state = history.current()
        var diff = Draft.computeDiff(history.initial(), state)
        var ext = countExternalBindings()

        // Tabs & counts
        win.find('.bm-tab[data-tab="device"] .bm-tab-count').text(state.bindings.length)
        win.find('.bm-tab[data-tab="midi"] .bm-tab-count').text(ext.midi)
        win.find('.bm-tab[data-tab="cc"] .bm-tab-count').text(ext.cc)
        win.find('.bm-tab[data-tab="cv"] .bm-tab-count').text(ext.cv)
        win.find('.bm-tab').each(function () {
            $(this).toggleClass('active', $(this).attr('data-tab') === activeTab)
        })

        // Undo / Redo buttons
        var undoBtn = win.find('.js-bm-undo')
        var redoBtn = win.find('.js-bm-redo')
        undoBtn.prop('disabled', !history.canUndo())
               .attr('title', history.canUndo() ? ('Undo: ' + history.lastLabel() + ' (Ctrl+Z)') : 'Nothing to undo')
        redoBtn.prop('disabled', !history.canRedo())
               .attr('title', history.canRedo() ? ('Redo: ' + history.nextLabel() + ' (Ctrl+Y)') : 'Nothing to redo')

        win.find('.js-bm-device-tools').toggle(activeTab === 'device')
        win.find('.js-bm-show-empty').prop('checked', showEmptyPages).closest('label').toggle(state.pages > 0)

        // Body
        var body = win.find('.js-bm-body').empty()
        if (activeTab === 'device') {
            if (options.isApp() && !hasHardwareActuators()) {
                body.html('<div class="bm-empty-state" style="margin:auto;">Connect MOD hardware or the MOD hardware emulator to manage device bindings.</div>')
            } else {
                renderDeviceWorkbench(body, state)
            }
        } else {
            renderExternalTab(body, activeTab)
        }

        // Footer status & actions
        renderFooter(diff)
    }

    function renderFooter(diff) {
        var statusEl = win.find('.js-bm-status').empty()
        var applyBtn = win.find('.js-bm-apply')
        var revertBtn = win.find('.js-bm-revert')

        if (activeTab !== 'device') {
            statusEl.text('MIDI, Control Chain, and CV changes are saved immediately when edited or deleted.')
            applyBtn.hide()
            revertBtn.hide()
            win.find('.js-bm-cancel').text('Close')
            return
        }

        applyBtn.show()
        win.find('.js-bm-cancel').text('Cancel')

        if (diff.totalChanges === 0) {
            statusEl.text('No pending changes')
            applyBtn.prop('disabled', true).text('Apply Changes')
            revertBtn.hide()
        } else {
            var parts = []
            if (diff.added.length) parts.push(diff.added.length + ' added')
            if (diff.moved.length) parts.push(diff.moved.length + ' moved/swapped')
            if (diff.edited.length) parts.push(diff.edited.length + ' edited')
            if (diff.removed.length) parts.push(diff.removed.length + ' removed')
            if (diff.orderChanged) parts.push('order updated')
            if (diff.widgetsChanged) parts.push('display widgets moved')
            statusEl.append($('<span class="bm-dirty-pill"></span>').text(parts.join(' · ')))
            applyBtn.prop('disabled', applying).text(applying ? 'Applying...' : 'Apply Changes')
            revertBtn.show().prop('disabled', applying)
        }
    }

    function renderDeviceWorkbench(body, state) {
        // 1. Left Palette
        var palette = $('<div class="bm-palette"></div>')
        var paletteInner = $('<div class="bm-palette-inner"></div>')
        var pHead = $('<div class="bm-palette-head"></div>')
        var searchInput = $('<input type="search" class="bm-search" placeholder="Search plugins or parameters..." autocomplete="off">').val(searchQuery)
        var filterRow = $('<div class="bm-palette-filters"></div>')
        var unboundChk = $('<label class="bm-toggle-label"><input type="checkbox"> Unbound only</label>')
        unboundChk.find('input').prop('checked', unboundOnly)
        var countSpan = $('<span></span>')
        filterRow.append(unboundChk, countSpan)
        pHead.append(searchInput, filterRow)

        var pList = $('<div class="bm-palette-list"></div>')
        paletteInner.append(pHead, pList)
        palette.append(paletteInner)

        function populatePalette() {
            pList.empty()
            var q = (searchQuery || '').trim().toLowerCase()
            var shownCount = 0

            for (var g = 0; g < catalog.groups.length; g++) {
                var grp = catalog.groups[g]
                var pluginMatch = q && grp.label.toLowerCase().indexOf(q) >= 0
                var matching = []

                for (var i = 0; i < grp.params.length; i++) {
                    var prm = grp.params[i]
                    var hmiBinding = Draft.findByKey(state, prm.key)
                    var extKind = externalBindingKind(prm.key)
                    if (unboundOnly && (hmiBinding || extKind)) {
                        continue
                    }
                    if (q && !pluginMatch && prm.name.toLowerCase().indexOf(q) < 0 && prm.symbol.toLowerCase().indexOf(q) < 0) {
                        continue
                    }
                    matching.push({ param: prm, binding: hmiBinding, extKind: extKind })
                }

                if (matching.length === 0) continue
                shownCount += matching.length

                var grpEl = $('<div class="bm-plugin-group"></div>')
                var collapsed = !q && !expandedPlugins[grp.id]
                var boundInGroup = 0
                for (var bIdx = 0; bIdx < matching.length; bIdx++) {
                    if (matching[bIdx].binding || matching[bIdx].extKind) boundInGroup++
                }
                var metaText = boundInGroup > 0 ? (boundInGroup + ' / ' + matching.length) : String(matching.length)
                var hdrRight = $('<div class="bm-plugin-header-right"></div>')
                if (grp.id !== '/pedalboard') {
                    ;(function (groupObj) {
                        var pluginLayouts = layoutsByInstance[groupObj.id] || []
                        var autoBtn = $('<button type="button" class="bm-auto-btn"></button>')
                            .toggleClass('has-layouts', pluginLayouts.length > 0)
                            .attr('title', pluginLayouts.length > 0
                                ? ('Auto-assign (' + pluginLayouts.length + ' plugin layout' + (pluginLayouts.length > 1 ? 's' : '') + ' available)')
                                : 'Auto-assign plugin bindings & display widgets')
                            .html(AUTO_SVG)
                            .click(function (e) {
                                e.stopPropagation()
                                openAutoAssignPopover(e.currentTarget, state, groupObj)
                            })
                        var eyeBtn = $('<button type="button" class="bm-peek-btn" title="Locate plugin on pedalboard"></button>')
                            .html(EYE_SVG)
                            .click(function (e) {
                                e.stopPropagation()
                                peekPlugin(groupObj.id, groupObj.label)
                            })
                        hdrRight.append(autoBtn, eyeBtn)
                    })(grp)
                }
                hdrRight.append($('<span class="bm-plugin-header-meta"></span>').text(metaText).attr('title', boundInGroup + ' bound of ' + matching.length + ' parameters'))
                var hdr = $('<div class="bm-plugin-header"></div>')
                    .append($('<span class="bm-plugin-header-name"></span>').text((collapsed ? '▸ ' : '▾ ') + grp.label))
                    .append(hdrRight)
                ;(function (gid) {
                    hdr.click(function () {
                        expandedPlugins[gid] = !expandedPlugins[gid]
                        populatePalette()
                    })
                })(grp.id)
                grpEl.append(hdr)

                if (!collapsed) {
                    // Show this plugin's HMI Display Widgets in their own clearly separated subsection
                    var pluginDecls = (widgetInfo.available || []).filter(function (w) { return w.instance === grp.id })
                    var visibleDecls = []
                    for (var wdIdx = 0; wdIdx < pluginDecls.length; wdIdx++) {
                        var wd = pluginDecls[wdIdx]
                        var pListW = (state.widgets || []).filter(function (pw) {
                            return pw.instance === wd.instance && pw.symbol === wd.symbol
                        })
                        if (unboundOnly && pListW.length > 0) continue
                        if (q && !pluginMatch && (wd.name || wd.symbol).toLowerCase().indexOf(q) < 0) continue
                        visibleDecls.push({ decl: wd, placedList: pListW })
                    }

                    if (visibleDecls.length > 0) {
                        grpEl.append($('<div class="bm-palette-subhead widgets"></div>')
                            .html(SCREEN_SVG + '<span>Display Widgets</span>'))

                        for (var vwIdx = 0; vwIdx < visibleDecls.length; vwIdx++) {
                            ;(function (itemW) {
                                var wDecl = itemW.decl
                                var placedList = itemW.placedList
                                var wRow = $('<div class="bm-param-row bm-widget-row" draggable="true"></div>')
                                wRow.append('<span class="bm-grip">⋮⋮</span>')
                                wRow.append($('<span class="bm-widget-row-icon"></span>').html(SCREEN_SVG))
                                wRow.append($('<span class="bm-param-name"></span>').text(wDecl.name || wDecl.symbol)
                                    .attr('title', 'Drag onto any subpage to place display widget on the OLED screen'))

                                if (placedList.length > 0) {
                                    var firstP = placedList[0]
                                    var romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
                                    var locTxt = 'P' + (firstP.page + 1) + (firstP.subpage != null ? ('·' + (romans[firstP.subpage] || (firstP.subpage + 1))) : '')
                                    wRow.append($('<span class="bm-param-loc"></span>').text(locTxt)
                                        .attr('title', 'Click to edit this display screen')
                                        .click(function (e) {
                                            e.stopPropagation()
                                            selectedKey = null
                                            selectedDisplay = { page: firstP.page, subpage: firstP.subpage != null ? firstP.subpage : 0 }
                                            render()
                                        }))
                                }

                                wRow[0].addEventListener('dragstart', function (e) {
                                    closeFloating()
                                    dragPayload = { kind: 'widget-decl', widget: wDecl }
                                    e.dataTransfer.effectAllowed = 'move'
                                    try { e.dataTransfer.setData('text/plain', 'widget:' + wDecl.instance + ':' + wDecl.symbol) } catch (err) {}
                                })
                                wRow[0].addEventListener('dragend', clearDragHighlights)

                                wRow.click(function () {
                                    selectedKey = null
                                    if (placedList.length > 0) {
                                        selectedDisplay = { page: placedList[0].page, subpage: placedList[0].subpage != null ? placedList[0].subpage : 0 }
                                    } else {
                                        selectedDisplay = { page: 0, subpage: 0 }
                                    }
                                    render()
                                })

                                grpEl.append(wRow)
                            })(visibleDecls[vwIdx])
                        }

                        if (matching.length > 0) {
                            grpEl.append('<div class="bm-palette-subhead"><span>Parameters</span></div>')
                        }
                    }

                    for (var m = 0; m < matching.length; m++) {
                        (function (entry) {
                            var prm = entry.param
                            var row = $('<div class="bm-param-row"></div>')
                            if (selectedKey === prm.key) row.addClass('bm-param-selected')
                            if (entry.extKind) row.addClass('bm-param-external')

                            row.append('<span class="bm-grip">⋮⋮</span>')
                            row.append($('<span class="bm-param-name"></span>').text(prm.name).attr('title', grp.label + ' — ' + prm.name))
                            row.append($('<span class="bm-param-kind"></span>').text(shortKind(prm.port)))

                            if (entry.binding) {
                                var loc = $('<span class="bm-param-loc"></span>')
                                    .text(shortLocation(state, entry.binding))
                                    .attr('title', 'Click to jump to binding')
                                    .click(function (e) {
                                        e.stopPropagation()
                                        selectedKey = prm.key
                                        render()
                                        scrollToTile(prm.key)
                                    })
                                row.append(loc)
                            } else if (entry.extKind) {
                                row.append($('<span class="bm-param-loc external"></span>').text(entry.extKind)
                                    .attr('title', 'Bound via ' + entry.extKind + ' — switch to ' + entry.extKind + ' tab to edit or remove'))
                            }

                            if (!entry.extKind) {
                                row.attr('draggable', 'true')
                                row[0].addEventListener('dragstart', function (e) {
                                    closeFloating()
                                    dragPayload = entry.binding
                                        ? { kind: 'binding', key: entry.binding.key }
                                        : { kind: 'param', key: prm.key, param: prm }
                                    e.dataTransfer.effectAllowed = 'move'
                                    try { e.dataTransfer.setData('text/plain', prm.key) } catch (err) {}
                                    highlightDropTargets(state)
                                })
                                row[0].addEventListener('dragend', clearDragHighlights)
                            }

                            row.click(function () {
                                if (entry.binding) {
                                    selectedKey = entry.binding.key
                                    render()
                                    scrollToTile(entry.binding.key)
                                }
                            })

                            grpEl.append(row)
                        })(matching[m])
                    }
                }
                pList.append(grpEl)
            }

            if (shownCount === 0) {
                pList.append('<div class="bm-empty-state" style="padding:24px 12px;font-size:12px;">No matching parameters</div>')
            }
            countSpan.text(shownCount + ' params')
        }

        searchInput.on('input', function () {
            searchQuery = $(this).val()
            populatePalette()
        })
        unboundChk.find('input').change(function () {
            unboundOnly = $(this).prop('checked')
            populatePalette()
        })
        populatePalette()

        // 2. Center Stage
        var stage = $('<div class="bm-stage"></div>')
        var hint = $('<div class="bm-stage-hint"></div>')
            .append('<span>Drag tiles to <b>move</b> or drop on another tile to <b>swap</b> · Drag page or subpage headers to reorder/swap · Click any empty slot to assign</span>')
        if (state.widgets && state.widgets.length > 0) {
            hint.append('<span class="bm-widget-badge" title="Display widgets automatically move when you swap or reorder pages and subpages">Display widgets move with pages</span>')
        }
        stage.append(hint)

        var board = $('<div class="bm-pages-board"></div>')
        if (state.pages > 0) {
            renderPagedBoard(board, state)
        } else {
            renderNonPagedBoard(board, state)
        }
        stage.append(board)

        // 3. Right Inspector
        var inspector = $('<div class="bm-inspector"></div>')
        var inspectorInner = $('<div class="bm-inspector-inner"></div>')
        renderInspector(inspectorInner, state)
        inspector.append(inspectorInner)

        body.append(palette, stage, inspector)
    }

    function visiblePages(state) {
        if (showEmptyPages) {
            var all = []
            for (var p = 0; p < state.pages; p++) all.push(p)
            return all
        }
        var highestUsed = 0
        for (var i = 0; i < state.bindings.length; i++) {
            if (state.bindings[i].page > highestUsed) highestUsed = state.bindings[i].page
        }
        if (state.widgets) {
            for (var w = 0; w < state.widgets.length; w++) {
                if (state.widgets[w].page > highestUsed) highestUsed = state.widgets[w].page
            }
        }
        // Always show up to highestUsed + 1 (at least 2 pages) so there is an empty page ready to drag to
        var limit = Math.min(state.pages, Math.max(2, highestUsed + 2))
        var list = []
        for (var k = 0; k < limit; k++) list.push(k)
        return list
    }

    function renderPagedBoard(board, state) {
        var pagesToShow = visiblePages(state)
        var subActs = []
        var staticActs = []
        for (var a = 0; a < state.actuators.length; a++) {
            if (Draft.actuatorHasSubpages(state.actuators[a])) {
                subActs.push(state.actuators[a])
            } else {
                staticActs.push(state.actuators[a])
            }
        }

        for (var idx = 0; idx < pagesToShow.length; idx++) {
            (function (pageIdx) {
                var pageBindings = state.bindings.filter(function (b) { return b.page === pageIdx })
                var pageWidgets = state.widgets ? state.widgets.filter(function (w) { return w.page === pageIdx }) : []
                var isEmpty = pageBindings.length === 0 && pageWidgets.length === 0

                var card = $('<div class="bm-page-card"></div>').attr('data-page', pageIdx)
                if (isEmpty) card.addClass('bm-page-empty')

                card.append($('<div class="bm-page-accent"></div>').addClass('bm-page-accent-' + (pageIdx % 8)))

                // Draggable Page Header
                var header = $('<div class="bm-page-header" draggable="true"></div>')
                    .attr('title', 'Drag onto another page to swap pages')
                header.append('<span class="bm-grip">⋮⋮</span>')
                header.append($('<span class="bm-page-title"></span>').text('Page ' + (pageIdx + 1)))

                var badges = $('<div class="bm-page-badges"></div>')
                badges.append($('<span class="bm-page-count"></span>').text(pageBindings.length))
                if (pageWidgets.length > 0) {
                    var isPageDispSel = selectedDisplay && selectedDisplay.page === pageIdx
                    badges.append($('<button type="button" class="bm-widget-badge"></button>')
                        .toggleClass('active', !!isPageDispSel)
                        .html(SCREEN_SVG + '<span>' + pageWidgets.length + '</span>')
                        .attr('title', 'Click to edit display screen · ' + describeWidgetsList(pageWidgets))
                        .click(function (e) {
                            e.stopPropagation()
                            selectedKey = null
                            var firstSub = pageWidgets[0].subpage != null ? pageWidgets[0].subpage : 0
                            selectedDisplay = { page: pageIdx, subpage: firstSub }
                            render()
                        }))
                } else if (!state.hasSubpages && widgetInfo.areas && widgetInfo.areas.length > 0) {
                    // Duo X (paged, no subpages): expose display screen button on page header
                    var isEmptyDispSel = selectedDisplay && selectedDisplay.page === pageIdx
                    badges.append($('<button type="button" class="bm-subpage-screen-btn" title="Open display screen editor for this page"></button>')
                        .toggleClass('active', !!isEmptyDispSel)
                        .html(SCREEN_SVG)
                        .click(function (e) {
                            e.stopPropagation()
                            selectedKey = null
                            selectedDisplay = { page: pageIdx, subpage: 0 }
                            render()
                        }))
                }
                header.append(badges)

                var actions = $('<div class="bm-page-actions"></div>')
                var leftBtn = $('<button type="button" class="bm-icon-btn" title="Move page left">◀</button>')
                    .prop('disabled', pageIdx === 0)
                    .click(function (e) {
                        e.stopPropagation()
                        var res = Draft.movePage(state, pageIdx, pageIdx - 1, true)
                        if (res.ok) commitDraft(res.state, 'Move Page ' + (pageIdx + 1) + ' left')
                    })
                var rightBtn = $('<button type="button" class="bm-icon-btn" title="Move page right">▶</button>')
                    .prop('disabled', pageIdx >= state.pages - 1)
                    .click(function (e) {
                        e.stopPropagation()
                        var res = Draft.movePage(state, pageIdx, pageIdx + 1, true)
                        if (res.ok) commitDraft(res.state, 'Move Page ' + (pageIdx + 1) + ' right')
                    })
                var menuBtn = $('<button type="button" class="bm-icon-btn" title="Page actions">⋯</button>')
                    .click(function (e) {
                        e.stopPropagation()
                        openPageMenu(e.currentTarget, state, pageIdx, !isEmpty)
                    })
                actions.append(leftBtn, rightBtn, menuBtn)
                header.append(actions)

                // Page header drag-to-swap
                header[0].addEventListener('dragstart', function (e) {
                    closeFloating()
                    dragPayload = { kind: 'page', page: pageIdx }
                    card.addClass('bm-dragging')
                    e.dataTransfer.effectAllowed = 'move'
                    try { e.dataTransfer.setData('text/plain', 'page:' + pageIdx) } catch (err) {}
                })
                header[0].addEventListener('dragend', function () {
                    card.removeClass('bm-dragging')
                    clearDragHighlights()
                })

                card[0].addEventListener('dragover', function (e) {
                    if (!dragPayload) return
                    if (dragPayload.kind === 'page' && dragPayload.page !== pageIdx) {
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        card.addClass('bm-page-drag-over')
                    } else if (!state.hasSubpages && (dragPayload.kind === 'widget-decl' || dragPayload.kind === 'widget-placed') &&
                               widgetInfo.areas && widgetInfo.areas.length > 0) {
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        card.addClass('bm-page-drag-over')
                    }
                })
                card[0].addEventListener('dragleave', function (e) {
                    if (!card[0].contains(e.relatedTarget)) {
                        card.removeClass('bm-page-drag-over')
                    }
                })
                card[0].addEventListener('drop', function (e) {
                    if (!dragPayload) return
                    if (dragPayload.kind === 'page' && dragPayload.page !== pageIdx) {
                        e.preventDefault()
                        var fromP = dragPayload.page
                        clearDragHighlights()
                        var res = Draft.swapPages(state, fromP, pageIdx, true)
                        if (res.ok) {
                            commitDraft(res.state, 'Swap Page ' + (fromP + 1) + ' & Page ' + (pageIdx + 1))
                        }
                    } else if (!state.hasSubpages && dragPayload.kind === 'widget-decl' && widgetInfo.areas && widgetInfo.areas.length > 0) {
                        e.preventDefault()
                        var wDecl = dragPayload.widget
                        clearDragHighlights()
                        var area = bestFittingAreaForWidget(wDecl, widgetInfo.areas, state.widgets, pageIdx, 0)
                        if (!area) return
                        var pRes = Draft.placeWidget(state, {
                            page: pageIdx, subpage: 0, area: area.id, instance: wDecl.instance, symbol: wDecl.symbol
                        }, widgetInfo.areas, { dedupe: true })
                        if (pRes.ok) {
                            selectedKey = null
                            selectedDisplay = { page: pageIdx, subpage: 0 }
                            commitDraft(pRes.state, 'Place display widget ' + (wDecl.name || wDecl.symbol))
                        }
                    } else if (!state.hasSubpages && dragPayload.kind === 'widget-placed' && widgetInfo.areas && widgetInfo.areas.length > 0) {
                        e.preventDefault()
                        var mw = dragPayload.widget
                        clearDragHighlights()
                        if (mw.page === pageIdx) return
                        var mRes = Draft.moveWidgetToSubpage(state, mw, pageIdx, 0, widgetInfo.areas)
                        if (mRes.ok) {
                            selectedKey = null
                            selectedDisplay = { page: pageIdx, subpage: 0 }
                            commitDraft(mRes.state, 'Move display widget ' + widgetDisplayName(mw))
                        }
                    }
                })

                card.append(header)

                // Page Body: subpage sections + non-subpage actuators
                var pBody = $('<div class="bm-page-body"></div>')

                if (state.hasSubpages && subActs.length > 0) {
                    for (var s = 0; s < state.subpageCount; s++) {
                        pBody.append(renderSubpageSection(state, pageIdx, s, subActs))
                    }
                }

                if (staticActs.length > 0) {
                    var staticBox = $('<div class="bm-subpage-box"></div>')
                    if (state.hasSubpages) {
                        staticBox.append($('<div class="bm-subpage-header static"><span>Switches (All Subpages)</span></div>'))
                    }
                    var slotList = $('<div class="bm-slot-list"></div>')
                    for (var st = 0; st < staticActs.length; st++) {
                        slotList.append(renderActuatorSlot(state, staticActs[st], pageIdx, state.hasSubpages ? 0 : null))
                    }
                    staticBox.append(slotList)
                    pBody.append(staticBox)
                }

                card.append(pBody)
                board.append(card)
            })(pagesToShow[idx])
        }

        // "+ Show All Pages" card if some empty pages are hidden
        if (!showEmptyPages && pagesToShow.length < state.pages) {
            var moreBtn = $('<button type="button" class="bm-btn" style="align-self:stretch;min-height:90px;padding:12px 16px;border-style:dashed;color:#5b6472;flex:0 0 auto;">+ Show all ' + state.pages + ' pages</button>')
                .click(function () {
                    showEmptyPages = true
                    render()
                })
            board.append(moreBtn)
        }
    }

    function renderSubpageSection(state, pageIdx, subIdx, subActs) {
        var box = $('<div class="bm-subpage-box"></div>')
            .attr('data-page', pageIdx)
            .attr('data-subpage', subIdx)

        var subLabel = Draft.shortSubpageLabel(state.subpageNames[subIdx], subIdx)
        var subWidgets = state.widgets
            ? state.widgets.filter(function (w) { return w.page === pageIdx && w.subpage === subIdx })
            : []

        var subHasBindings = false
        for (var i = 0; i < subActs.length; i++) {
            if (Draft.findAtSlot(state, subActs[i].uri, pageIdx, subIdx)) {
                subHasBindings = true
                break
            }
        }

        var hdr = $('<div class="bm-subpage-header" draggable="true"></div>')
            .attr('title', 'Drag onto any subpage (same page or another page) to swap subpages')
        hdr.append('<span class="bm-grip">⋮⋮</span>')
        hdr.append($('<span></span>').text(subLabel))
        var isSubDispSel = !!(selectedDisplay && selectedDisplay.page === pageIdx && selectedDisplay.subpage === subIdx)
        if (subWidgets.length > 0) {
            var firstW = subWidgets[0]
            var wName = widgetDisplayName(firstW)
            var pillLabel = subWidgets.length > 1 ? (wName + ' +' + (subWidgets.length - 1)) : wName
            var wPill = $('<span class="bm-widget-badge" draggable="true" style="margin-left:3px;"></span>')
                .toggleClass('active', isSubDispSel)
                .html(SCREEN_SVG + '<span></span>')
                .attr('title', 'Click to edit display · Drag onto another subpage to move · ' + describeWidgetsList(subWidgets))
            wPill.find('span').text(pillLabel)
            var wRemove = $('<button type="button" class="bm-widget-badge-x" title="Remove display widget">&times;</button>')
                .click(function (e) {
                    e.stopPropagation()
                    var rRes = Draft.removeWidget(state, firstW)
                    if (rRes.ok) commitDraft(rRes.state, 'Remove display widget ' + wName)
                })
            wPill.append(wRemove)
            wPill.click(function (e) {
                e.stopPropagation()
                selectedKey = null
                selectedDisplay = { page: pageIdx, subpage: subIdx }
                render()
            })
            wPill[0].addEventListener('dragstart', function (e) {
                e.stopPropagation()
                closeFloating()
                dragPayload = { kind: 'widget-placed', widget: firstW }
                e.dataTransfer.effectAllowed = 'move'
                try { e.dataTransfer.setData('text/plain', 'widget-move:' + firstW.symbol) } catch (err) {}
            })
            wPill[0].addEventListener('dragend', clearDragHighlights)
            hdr.append(wPill)
        } else if (widgetInfo.areas && widgetInfo.areas.length > 0) {
            var scrBtn = $('<button type="button" class="bm-subpage-screen-btn" title="Open display screen editor for this subpage"></button>')
                .toggleClass('active', isSubDispSel)
                .html(SCREEN_SVG)
                .click(function (e) {
                    e.stopPropagation()
                    selectedKey = null
                    selectedDisplay = { page: pageIdx, subpage: subIdx }
                    render()
                })
            hdr.append(scrBtn)
        }

        var actions = $('<div class="bm-subpage-actions"></div>')
        var upBtn = $('<button type="button" class="bm-icon-btn" title="Move subpage up">▲</button>')
            .prop('disabled', subIdx === 0)
            .click(function (e) {
                e.stopPropagation()
                var res = Draft.moveSubpage(state, pageIdx, subIdx, subIdx - 1, true)
                if (res.ok) commitDraft(res.state, 'Move ' + subLabel + ' up on Page ' + (pageIdx + 1))
            })
        var downBtn = $('<button type="button" class="bm-icon-btn" title="Move subpage down">▼</button>')
            .prop('disabled', subIdx >= state.subpageCount - 1)
            .click(function (e) {
                e.stopPropagation()
                var res = Draft.moveSubpage(state, pageIdx, subIdx, subIdx + 1, true)
                if (res.ok) commitDraft(res.state, 'Move ' + subLabel + ' down on Page ' + (pageIdx + 1))
            })
        var clrBtn = $('<button type="button" class="bm-icon-btn danger" title="Clear bindings and display widgets in this subpage">&times;</button>')
            .prop('disabled', !subHasBindings && subWidgets.length === 0)
            .click(function (e) {
                e.stopPropagation()
                var res = Draft.clearSubpage(state, pageIdx, subIdx, true)
                if (res.ok) {
                    if (selectedKey && !Draft.findByKey(res.state, selectedKey)) selectedKey = null
                    commitDraft(res.state, 'Clear Page ' + (pageIdx + 1) + ' ' + subLabel)
                }
            })
        actions.append(upBtn, downBtn, clrBtn)
        hdr.append(actions)

        // Subpage drag-to-swap (within or across pages!)
        hdr[0].addEventListener('dragstart', function (e) {
            e.stopPropagation()
            closeFloating()
            dragPayload = { kind: 'subpage', page: pageIdx, subpage: subIdx }
            box.addClass('bm-dragging')
            e.dataTransfer.effectAllowed = 'move'
            try { e.dataTransfer.setData('text/plain', 'subpage:' + pageIdx + ':' + subIdx) } catch (err) {}
        })
        hdr[0].addEventListener('dragend', function () {
            box.removeClass('bm-dragging')
            clearDragHighlights()
        })

        box[0].addEventListener('dragover', function (e) {
            if (!dragPayload) return
            if (dragPayload.kind === 'subpage') {
                if (dragPayload.page === pageIdx && dragPayload.subpage === subIdx) return
                e.preventDefault()
                e.stopPropagation()
                e.dataTransfer.dropEffect = 'move'
                box.addClass('bm-subpage-drag-over')
            } else if (dragPayload.kind === 'widget-decl' || dragPayload.kind === 'widget-placed') {
                if (!widgetInfo.areas || !widgetInfo.areas.length) return
                e.preventDefault()
                e.stopPropagation()
                e.dataTransfer.dropEffect = 'move'
                box.addClass('bm-subpage-drag-over')
            }
        })
        box[0].addEventListener('dragleave', function (e) {
            if (!box[0].contains(e.relatedTarget)) {
                box.removeClass('bm-subpage-drag-over')
            }
        })
        box[0].addEventListener('drop', function (e) {
            if (!dragPayload) return
            if (dragPayload.kind === 'subpage') {
                if (dragPayload.page === pageIdx && dragPayload.subpage === subIdx) return
                e.preventDefault()
                e.stopPropagation()
                var fromP = dragPayload.page
                var fromS = dragPayload.subpage
                clearDragHighlights()
                var res = Draft.swapSubpages(state, fromP, fromS, pageIdx, subIdx, true)
                if (res.ok) {
                    commitDraft(res.state, 'Swap P' + (fromP + 1) + ' subpage ' + (fromS + 1) + ' & P' + (pageIdx + 1) + ' subpage ' + (subIdx + 1))
                } else if (res.reason) {
                    new Notification('warn', res.reason, 4000)
                }
            } else if (dragPayload.kind === 'widget-decl') {
                e.preventDefault()
                e.stopPropagation()
                var wDecl = dragPayload.widget
                clearDragHighlights()
                var area = bestFittingAreaForWidget(wDecl, widgetInfo.areas, state.widgets, pageIdx, subIdx)
                if (!area) {
                    new Notification('warn', 'No compatible display area for ' + (wDecl.name || wDecl.symbol), 3500)
                    return
                }
                var pRes = Draft.placeWidget(state, {
                    page: pageIdx,
                    subpage: subIdx,
                    area: area.id,
                    instance: wDecl.instance,
                    symbol: wDecl.symbol,
                }, widgetInfo.areas, { dedupe: true })
                if (pRes.ok) {
                    selectedKey = null
                    selectedDisplay = { page: pageIdx, subpage: subIdx }
                    commitDraft(pRes.state, 'Place display widget ' + (wDecl.name || wDecl.symbol))
                }
            } else if (dragPayload.kind === 'widget-placed') {
                e.preventDefault()
                e.stopPropagation()
                var movedW = dragPayload.widget
                clearDragHighlights()
                if (movedW.page === pageIdx && movedW.subpage === subIdx) return
                var mRes = Draft.moveWidgetToSubpage(state, movedW, pageIdx, subIdx, widgetInfo.areas)
                if (mRes.ok) {
                    selectedKey = null
                    selectedDisplay = { page: pageIdx, subpage: subIdx }
                    commitDraft(mRes.state, 'Move display widget ' + widgetDisplayName(movedW))
                }
            }
        })

        box.append(hdr)

        var slotList = $('<div class="bm-slot-list"></div>')
        for (var a = 0; a < subActs.length; a++) {
            slotList.append(renderActuatorSlot(state, subActs[a], pageIdx, subIdx))
        }
        box.append(slotList)
        return box
    }

    function renderActuatorSlot(state, act, pageIdx, subIdx) {
        var binding = Draft.findAtSlot(state, act.uri, pageIdx, subIdx)
        var chip = shortActuatorChip(act)
        var targetSlot = { uri: act.uri, page: pageIdx, subpage: subIdx }

        var slot = $('<div class="bm-slot"></div>')
            .attr('data-uri', act.uri)
            .attr('data-page', pageIdx == null ? '' : pageIdx)
            .attr('data-subpage', subIdx == null ? '' : subIdx)

        var dropBadge = $('<span class="bm-drop-badge"></span>')

        if (binding) {
            var info = paramLabelInfo(binding)
            slot.addClass('bm-slot-occupied').attr('data-key', binding.key).attr('draggable', 'true')
            if (selectedKey === binding.key) slot.addClass('selected')

            var top = $('<div class="bm-slot-top"></div>')
                .append($('<span class="bm-act-chip"></span>').text(chip))
                .append($('<span class="bm-tile-label"></span>').text(binding.label || info.param))
            var sub = $('<div class="bm-tile-sub"></div>')
                .text(info.plugin + ' : ' + info.param)
                .attr('title', info.plugin + ' : ' + info.param)

            var bottom = $('<div class="bm-slot-bottom"></div>').append(sub)
            var flags = $('<div class="bm-tile-flags"></div>')
            if (binding.momentary === 1) flags.append('<span class="bm-flag momentary" title="Momentary On">MOM+</span>')
            else if (binding.momentary === 2) flags.append('<span class="bm-flag momentary" title="Momentary Off">MOM-</span>')
            if (binding.tempo) flags.append('<span class="bm-flag tempo" title="Tempo Sync">TMP</span>')
            if (binding.coloured) flags.append('<span class="bm-flag coloured" title="LED Colour Cycle">CLR</span>')
            if (act.actuator_group) flags.append('<span class="bm-flag group" title="Actuator Group">GRP</span>')
            if (flags.children().length > 0) bottom.append(flags)

            slot.append(top, bottom)

            var unbindBtn = $('<button type="button" class="bm-tile-unbind" title="Unbind">&times;</button>')
                .click(function (e) {
                    e.stopPropagation()
                    var res = Draft.unbind(state, binding.key)
                    if (res.ok) {
                        if (selectedKey === binding.key) selectedKey = null
                        commitDraft(res.state, 'Unbind ' + (binding.label || info.param))
                    }
                })
            slot.append(unbindBtn)

            slot.click(function (e) {
                e.stopPropagation()
                closeFloating()
                selectedDisplay = null
                selectedKey = binding.key
                render()
            })

            slot[0].addEventListener('dragstart', function (e) {
                e.stopPropagation()
                closeFloating()
                dragPayload = { kind: 'binding', key: binding.key }
                slot.addClass('bm-dragging')
                e.dataTransfer.effectAllowed = 'move'
                try { e.dataTransfer.setData('text/plain', binding.key) } catch (err) {}
                highlightDropTargets(state)
            })
            slot[0].addEventListener('dragend', function () {
                slot.removeClass('bm-dragging')
                clearDragHighlights()
            })
        } else {
            var conflicts = Draft.getGroupConflicts(state, act.uri, pageIdx, subIdx, [])
            if (conflicts.length > 0) {
                slot.addClass('bm-slot-blocked')
                var blocker = conflicts[0]
                var blockerAct = state.actuatorsByUri[blocker.uri]
                slot.append($('<div class="bm-slot-empty-row"></div>')
                    .append($('<span class="bm-act-chip"></span>').text(chip))
                    .append($('<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></span>')
                        .text('Used by ' + (blockerAct ? (blockerAct.gname || blockerAct.name) : blocker.uri))))
            } else {
                slot.addClass('bm-slot-empty')
                var emptyRow = $('<div class="bm-slot-empty-row"></div>')
                    .append($('<span class="bm-act-chip"></span>').text(chip))
                    .append($('<span></span>').text('+ Assign'))
                slot.append(emptyRow)

                var fb = Draft.findFallback(state, act.uri, pageIdx, subIdx)
                if (fb) {
                    var fbInfo = paramLabelInfo(fb)
                    slot.append($('<div class="bm-slot-fallback"></div>')
                        .text('↳ Subpage I: ' + (fb.label || fbInfo.param))
                        .attr('title', 'Inherits Subpage I binding (' + fbInfo.plugin + ' : ' + fbInfo.param + ') unless assigned here'))
                }

                slot.click(function (e) {
                    e.stopPropagation()
                    openQuickAssignPopover(e.currentTarget, state, targetSlot)
                })
            }
        }

        slot.append(dropBadge)

        // Drop handlers for binding move/swap and palette param assign/replace
        slot[0].addEventListener('dragover', function (e) {
            if (!dragPayload || (dragPayload.kind !== 'binding' && dragPayload.kind !== 'param')) return
            var chk = dragPayload.kind === 'binding'
                ? Draft.canDropBinding(state, dragPayload.key, targetSlot, portLookup)
                : Draft.canDropParam(state, dragPayload.param, targetSlot)
            if (!chk.ok) return
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = 'move'
            slot.addClass('bm-drop-hover')
        })
        slot[0].addEventListener('dragleave', function (e) {
            if (!slot[0].contains(e.relatedTarget)) {
                slot.removeClass('bm-drop-hover')
            }
        })
        slot[0].addEventListener('drop', function (e) {
            if (!dragPayload || (dragPayload.kind !== 'binding' && dragPayload.kind !== 'param')) return
            e.preventDefault()
            e.stopPropagation()
            var payload = dragPayload
            clearDragHighlights()

            if (payload.kind === 'binding') {
                var res = Draft.moveOrSwap(state, payload.key, targetSlot, portLookup)
                if (res.ok) {
                    selectedKey = payload.key
                    commitDraft(res.state, res.mode === 'swap' ? 'Swap bindings' : 'Move binding')
                } else if (res.reason) {
                    new Notification('warn', res.reason, 4000)
                }
            } else if (payload.kind === 'param') {
                var aRes = Draft.assign(state, payload.param, targetSlot, { replace: true })
                if (aRes.ok) {
                    selectedKey = payload.param.key
                    commitDraft(aRes.state, 'Assign ' + payload.param.name + ' to ' + (act.name || act.uri))
                } else if (aRes.reason) {
                    new Notification('warn', aRes.reason, 4000)
                }
            }
        })

        return slot
    }

    // Non-paged devices (e.g. MOD Duo): one column per physical actuator with stacked reorderable tiles
    function renderNonPagedBoard(board, state) {
        for (var a = 0; a < state.actuators.length; a++) {
            (function (act) {
                var bindings = Draft.findAllForActuator(state, act.uri)
                var card = $('<div class="bm-page-card"></div>')
                card.append('<div class="bm-page-accent"></div>')
                var hdr = $('<div class="bm-page-header" style="cursor:default;"></div>')
                    .append($('<span class="bm-page-title"></span>').text(act.name || act.uri))
                    .append($('<span class="bm-page-count"></span>').text(bindings.length + (act.max_assigns ? (' / ' + act.max_assigns) : '')))
                card.append(hdr)

                var body = $('<div class="bm-page-body"></div>')
                for (var i = 0; i < bindings.length; i++) {
                    (function (b) {
                        var info = paramLabelInfo(b)
                        var tile = $('<div class="bm-slot bm-slot-occupied" draggable="true"></div>')
                            .attr('data-key', b.key)
                            .toggleClass('selected', selectedKey === b.key)
                        tile.append($('<div class="bm-slot-top"></div>').append($('<span class="bm-tile-label"></span>').text(b.label || info.param)))
                        tile.append($('<div class="bm-tile-sub"></div>').text(info.plugin + ' : ' + info.param))
                        tile.append($('<button type="button" class="bm-tile-unbind" title="Unbind">&times;</button>').click(function (e) {
                            e.stopPropagation()
                            var res = Draft.unbind(state, b.key)
                            if (res.ok) {
                                if (selectedKey === b.key) selectedKey = null
                                commitDraft(res.state, 'Unbind ' + (b.label || info.param))
                            }
                        }))
                        tile.click(function () {
                            selectedKey = b.key
                            render()
                        })
                        tile[0].addEventListener('dragstart', function (e) {
                            dragPayload = { kind: 'binding', key: b.key }
                            tile.addClass('bm-dragging')
                            e.dataTransfer.effectAllowed = 'move'
                            try { e.dataTransfer.setData('text/plain', b.key) } catch (err) {}
                        })
                        tile[0].addEventListener('dragend', function () {
                            tile.removeClass('bm-dragging')
                            clearDragHighlights()
                        })
                        tile[0].addEventListener('dragover', function (e) {
                            if (!dragPayload || dragPayload.kind !== 'binding' || dragPayload.key === b.key) return
                            var src = Draft.findByKey(state, dragPayload.key)
                            if (src && src.uri === act.uri) {
                                e.preventDefault()
                                tile.addClass('bm-drop-hover bm-drop-swap')
                            }
                        })
                        tile[0].addEventListener('dragleave', function () { tile.removeClass('bm-drop-hover bm-drop-swap') })
                        tile[0].addEventListener('drop', function (e) {
                            if (!dragPayload || dragPayload.kind !== 'binding') return
                            var src = Draft.findByKey(state, dragPayload.key)
                            if (src && src.uri === act.uri) {
                                e.preventDefault()
                                e.stopPropagation()
                                var res = Draft.reorderActuatorBinding(state, act.uri, src.key, b.key)
                                clearDragHighlights()
                                if (res.ok) commitDraft(res.state, 'Reorder ' + (act.name || act.uri))
                            }
                        })
                        body.append(tile)
                    })(bindings[i])
                }

                // Add/drop slot at bottom if not full
                if (!act.max_assigns || bindings.length < act.max_assigns) {
                    var targetSlot = { uri: act.uri, page: null, subpage: null }
                    var emptySlot = $('<div class="bm-slot bm-slot-empty"></div>')
                        .attr('data-uri', act.uri)
                        .append('<div class="bm-slot-empty-row"><span>+ Assign parameter</span></div>')
                        .append('<span class="bm-drop-badge"></span>')
                    emptySlot.click(function (e) {
                        e.stopPropagation()
                        openQuickAssignPopover(e.currentTarget, state, targetSlot)
                    })
                    emptySlot[0].addEventListener('dragover', function (e) {
                        if (!dragPayload || (dragPayload.kind !== 'binding' && dragPayload.kind !== 'param')) return
                        var chk = dragPayload.kind === 'binding'
                            ? Draft.canDropBinding(state, dragPayload.key, targetSlot, portLookup)
                            : Draft.canDropParam(state, dragPayload.param, targetSlot)
                        if (!chk.ok) return
                        e.preventDefault()
                        emptySlot.addClass('bm-drop-hover bm-drop-move')
                    })
                    emptySlot[0].addEventListener('dragleave', function () { emptySlot.removeClass('bm-drop-hover bm-drop-move') })
                    emptySlot[0].addEventListener('drop', function (e) {
                        if (!dragPayload) return
                        e.preventDefault()
                        var payload = dragPayload
                        clearDragHighlights()
                        var res = payload.kind === 'binding'
                            ? Draft.moveOrSwap(state, payload.key, targetSlot, portLookup)
                            : Draft.assign(state, payload.param, targetSlot, { replace: true })
                        if (res.ok) {
                            selectedKey = payload.key
                            commitDraft(res.state, 'Assign to ' + (act.name || act.uri))
                        }
                    })
                    body.append(emptySlot)
                }

                card.append(body)
                board.append(card)
            })(state.actuators[a])
        }
    }

    function highlightDropTargets(state) {
        if (!dragPayload || (dragPayload.kind !== 'binding' && dragPayload.kind !== 'param')) return
        win.find('.bm-slot[data-uri]').each(function () {
            var $el = $(this)
            var uri = $el.attr('data-uri')
            var pageAttr = $el.attr('data-page')
            var subAttr = $el.attr('data-subpage')
            var targetSlot = {
                uri: uri,
                page: pageAttr === '' || pageAttr === undefined ? null : parseInt(pageAttr, 10),
                subpage: subAttr === '' || subAttr === undefined ? null : parseInt(subAttr, 10),
            }
            if (dragPayload.kind === 'binding' && $el.attr('data-key') === dragPayload.key) {
                return
            }
            var chk = dragPayload.kind === 'binding'
                ? Draft.canDropBinding(state, dragPayload.key, targetSlot, portLookup)
                : Draft.canDropParam(state, dragPayload.param, targetSlot)

            $el.removeClass('bm-drop-move bm-drop-swap bm-drop-replace bm-drop-invalid')
            var badge = $el.find('.bm-drop-badge')
            if (!chk.ok) {
                $el.addClass('bm-drop-invalid')
                badge.text('')
            } else if (chk.mode === 'swap') {
                $el.addClass('bm-drop-swap')
                badge.text('⇄ Swap')
            } else if (chk.mode === 'replace') {
                $el.addClass('bm-drop-replace')
                badge.text('Replace')
            } else {
                $el.addClass('bm-drop-move')
                badge.text(dragPayload.kind === 'param' ? 'Assign' : 'Move')
            }
        })
    }

    function clearDragHighlights() {
        dragPayload = null
        win.find('.bm-slot').removeClass('bm-drop-move bm-drop-swap bm-drop-replace bm-drop-invalid bm-drop-hover bm-dragging')
        win.find('.bm-page-card').removeClass('bm-page-drag-over bm-dragging')
        win.find('.bm-subpage-box').removeClass('bm-subpage-drag-over bm-dragging')
    }

    function scrollToTile(key) {
        var el = win.find('.bm-slot-occupied').filter(function () {
            return $(this).attr('data-key') === key
        })[0]
        if (el && el.scrollIntoView) {
            el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
        }
    }

    // -------------------------------------------------------------------------
    // Floating Popovers: Quick-Assign & Page Menu
    // -------------------------------------------------------------------------

    function positionFloating(el, anchor, preferredW, preferredH) {
        var rect = anchor.getBoundingClientRect()
        var vw = window.innerWidth
        var vh = window.innerHeight
        var left = rect.left
        var top = rect.bottom + 4
        if (left + preferredW > vw - 12) left = Math.max(12, vw - preferredW - 12)
        if (top + preferredH > vh - 12) top = Math.max(12, rect.top - preferredH - 4)
        el.css({ left: left + 'px', top: top + 'px' })
    }

    function openQuickAssignPopover(anchor, state, targetSlot) {
        closeFloating()
        var act = state.actuatorsByUri[targetSlot.uri]
        if (!act) return

        var pop = $('<div class="bm-popover"></div>')
        var head = $('<div class="bm-popover-head"></div>')
        var slotDesc = (state.pages ? ('Page ' + (targetSlot.page + 1) + ' · ') : '') +
                       (state.hasSubpages && Draft.actuatorHasSubpages(act) ? (Draft.shortSubpageLabel(state.subpageNames[targetSlot.subpage], targetSlot.subpage) + ' · ') : '') +
                       (act.name || act.uri)
        head.append($('<div class="bm-popover-title"></div>').text('Assign to ' + slotDesc))
        var input = $('<input type="search" class="bm-search" placeholder="Filter compatible parameters..." autocomplete="off">')
        head.append(input)
        var list = $('<div class="bm-popover-list"></div>')
        pop.append(head, list)

        function fill(query) {
            list.empty()
            var q = (query || '').trim().toLowerCase()
            var unbound = []
            var bound = []

            for (var g = 0; g < catalog.groups.length; g++) {
                var grp = catalog.groups[g]
                for (var i = 0; i < grp.params.length; i++) {
                    var prm = grp.params[i]
                    if (externalBindingKind(prm.key)) continue
                    if (!Draft.isCompatible(prm.port, act, false)) continue
                    if (q && grp.label.toLowerCase().indexOf(q) < 0 && prm.name.toLowerCase().indexOf(q) < 0) continue
                    var cur = Draft.findByKey(state, prm.key)
                    if (cur) bound.push({ param: prm, binding: cur })
                    else unbound.push({ param: prm, binding: null })
                }
            }

            var ordered = unbound.concat(bound)
            if (ordered.length === 0) {
                list.append('<div class="bm-empty-state" style="padding:16px;font-size:12px;">No compatible parameters found</div>')
                return
            }

            for (var k = 0; k < ordered.length; k++) {
                (function (item) {
                    var row = $('<div class="bm-popover-item" role="button" tabindex="0"></div>')
                    var left = $('<div class="bm-popover-item-left"></div>')
                        .append($('<span class="bm-popover-item-name"></span>').text(item.param.name))
                        .append($('<span class="bm-popover-item-sub"></span>').text(item.param.pluginLabel))
                    var right = $('<div class="bm-popover-item-right"></div>')
                    if (item.param.instance !== '/pedalboard') {
                        var eyeBtn = $('<button type="button" class="bm-peek-btn" title="Locate plugin on pedalboard"></button>')
                            .html(EYE_SVG)
                            .on('mousedown', function (e) { e.stopPropagation() })
                            .click(function (e) {
                                e.stopPropagation()
                                peekPlugin(item.param.instance, item.param.pluginLabel)
                            })
                        right.append(eyeBtn)
                    }
                    if (item.binding) {
                        right.append($('<span class="bm-param-loc"></span>').text('Move from ' + shortLocation(state, item.binding)))
                    } else {
                        right.append($('<span class="bm-param-kind"></span>').text(shortKind(item.param.port)))
                    }
                    row.append(left, right)
                    row.click(function (e) {
                        e.stopPropagation()
                        closeFloating()
                        var res = Draft.assign(state, item.param, targetSlot, { replace: true })
                        if (res.ok) {
                            selectedKey = item.param.key
                            commitDraft(res.state, 'Assign ' + item.param.name + ' to ' + (act.name || act.uri))
                        } else if (res.reason) {
                            new Notification('warn', res.reason, 4000)
                        }
                    })
                    list.append(row)
                })(ordered[k])
            }
        }

        input.on('input', function () { fill($(this).val()) })
        fill('')

        $('body').append(pop)
        positionFloating(pop, anchor, 280, 340)
        activePopover = pop
        input.focus()
    }

    function describeWidgetsList(widgets) {
        if (!widgets || !widgets.length) return ''
        var areaMap = {}
        for (var i = 0; i < (widgetInfo.areas || []).length; i++) {
            areaMap[widgetInfo.areas[i].id] = widgetInfo.areas[i].name
        }
        var declMap = {}
        for (var j = 0; j < (widgetInfo.available || []).length; j++) {
            var d = widgetInfo.available[j]
            declMap[d.instance + '|' + d.symbol] = (d.plugin ? (d.plugin + ': ') : '') + d.name
        }
        return widgets.map(function (w) {
            var label = declMap[w.instance + '|' + w.symbol] || w.symbol
            var area = areaMap[w.area] || w.area
            return label + ' (' + area + ')'
        }).join(', ')
    }

    function openAutoAssignPopover(anchor, state, pluginGroup) {
        closeFloating()
        if (typeof BindingsAutoAssign === 'undefined') return

        var pop = $('<div class="bm-popover bm-auto-popover"></div>')
        var head = $('<div class="bm-popover-head"></div>')
        head.append($('<div class="bm-popover-title"></div>').text('Auto-assign: ' + pluginGroup.label))

        var targetSelect = $('<select></select>')
        if (state.pages > 0) {
            var nextEmpty = BindingsAutoAssign.findNextEmptyPage(state, 1)
            if (nextEmpty >= 0) {
                targetSelect.append($('<option></option>').val('next_empty').text('Next empty page (Page ' + (nextEmpty + 1) + ')'))
            }
            for (var p = 0; p < state.pages; p++) {
                targetSelect.append($('<option></option>').val('fill:' + p).text('Fill free slots on Page ' + (p + 1)))
            }
            for (var rp = 0; rp < state.pages; rp++) {
                targetSelect.append($('<option></option>').val('replace:' + rp).text('Replace Page ' + (rp + 1)))
            }
            var targetRow = $('<div class="bm-auto-target"><label>Target</label></div>').append(targetSelect)
            head.append(targetRow)
        }
        pop.append(head)

        var list = $('<div class="bm-popover-list"></div>')
        var pluginWidgets = (widgetInfo.available || []).filter(function (w) { return w.instance === pluginGroup.id })
        var pluginLayouts = layoutsByInstance[pluginGroup.id] || []

        function readPlacementChoice() {
            if (state.pages <= 0) return { mode: 'fill', targetPage: null }
            var val = targetSelect.val() || 'next_empty'
            if (val === 'next_empty') return { mode: 'next_empty', targetPage: 0 }
            var parts = val.split(':')
            return { mode: parts[0], targetPage: parseInt(parts[1], 10) || 0 }
        }

        function collectExternalKeys() {
            var ext = {}
            for (var i = 0; i < pluginGroup.params.length; i++) {
                var k = pluginGroup.params[i].key
                var kind = externalBindingKind(k)
                if (kind) ext[k] = kind
            }
            return ext
        }

        function finishAutoAssign(res, actionLabel) {
            if (!res.ok) {
                new Notification('warn', res.reason || 'Nothing could be auto-assigned', 4500)
                return
            }
            closeFloating()
            if (res.placedBindings.length > 0) {
                selectedKey = res.placedBindings[0].key
            }
            commitDraft(res.state, actionLabel)

            // Scroll target page card into view
            if (res.targetPage != null) {
                var cardEl = win.find('.bm-page-card[data-page="' + res.targetPage + '"]')[0]
                if (cardEl && cardEl.scrollIntoView) {
                    cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
                }
            }

            var bits = []
            if (res.placedBindings.length) bits.push(res.placedBindings.length + ' binding' + (res.placedBindings.length === 1 ? '' : 's'))
            if (res.placedWidgets.length) bits.push(res.placedWidgets.length + ' display widget' + (res.placedWidgets.length === 1 ? '' : 's'))
            var pageMsg = res.targetPage != null ? (' on Page ' + (res.targetPage + 1)) : ''
            new Notification('info', 'Staged ' + actionLabel + pageMsg + ': ' + bits.join(', '), 4500)
        }

        // Plugin-defined layouts (prominent primary buttons when available!)
        var hasCustomLayouts = pluginLayouts.length > 0
        if (hasCustomLayouts) {
            list.append('<div class="bm-auto-section-title">Recommended Layout' + (pluginLayouts.length > 1 ? 's' : '') + '</div>')
            var layoutsWrap = $('<div class="bm-auto-layouts-list"></div>')
            for (var li = 0; li < pluginLayouts.length; li++) {
                ;(function (lay, idx) {
                    var item = $('<button type="button" class="bm-auto-layout-item"></button>')
                    if (idx === 0) item.addClass('primary')
                    var badgeText = lay.source === 'user'
                        ? 'User'
                        : (lay.exactDevice ? (lay.devices && lay.devices[0] ? lay.devices[0].toUpperCase() : 'Device') : 'Universal')
                    var top = $('<div class="bm-auto-layout-top"></div>')
                        .append($('<span class="bm-auto-layout-name"></span>').text(lay.name))
                        .append($('<span class="bm-auto-layout-badge"></span>').text(badgeText))
                    item.append(top)
                    if (lay.description) {
                        item.append($('<div class="bm-auto-layout-desc"></div>').text(lay.description))
                    }
                    item.click(function (e) {
                        e.stopPropagation()
                        var choice = readPlacementChoice()
                        var res = BindingsAutoAssign.applyLayout(state, {
                            instance: pluginGroup.id,
                            label: pluginGroup.label,
                            params: pluginGroup.params,
                        }, lay, widgetInfo, {
                            mode: choice.mode,
                            targetPage: choice.targetPage,
                            includeWidgets: true,
                            externalKeys: collectExternalKeys(),
                        })
                        finishAutoAssign(res, lay.name)
                    })
                    layoutsWrap.append(item)
                })(pluginLayouts[li], li)
            }
            list.append(layoutsWrap)
        }

        // Heuristic Auto-Assign section (collapsed disclosure when plugin defines layouts; primary when none)
        var fallbackWrap = $('<div></div>')
        if (hasCustomLayouts) {
            fallbackWrap.hide()
            var toggleBtn = $('<button type="button" class="bm-auto-fallback-toggle"><span>▸ Generic auto-assign (ignore layouts)</span></button>')
                .click(function (e) {
                    e.stopPropagation()
                    var open = fallbackWrap.is(':visible')
                    fallbackWrap.toggle(!open)
                    $(this).find('span').text((open ? '▸' : '▾') + ' Generic auto-assign (ignore layouts)')
                })
            list.append(toggleBtn)
        } else {
            fallbackWrap.append('<div class="bm-auto-section-title">Quick Auto-Assign</div>')
        }

        var hasBypass = pluginGroup.params.some(function (p) { return p.symbol === ':bypass' })
        var hasPresets = pluginGroup.params.some(function (p) { return p.symbol === ':presets' })

        var optBox = $('<div class="bm-auto-options"></div>')
        var bypassChk = $('<input type="checkbox" checked>')
        if (hasBypass) {
            optBox.append($('<label class="bm-toggle-label" style="margin:0;"></label>').append(bypassChk, ' On / Off'))
        }
        var presetsChk = $('<input type="checkbox">')
        if (hasPresets) {
            optBox.append($('<label class="bm-toggle-label" style="margin:0;"></label>').append(presetsChk, ' Presets'))
        }
        var widgetsChk = $('<input type="checkbox" checked>')
        if (pluginWidgets.length > 0) {
            optBox.append($('<label class="bm-toggle-label" style="margin:0;"></label>').append(widgetsChk, ' Displays (' + pluginWidgets.length + ')'))
        }
        if (optBox.children().length > 0) {
            fallbackWrap.append(optBox)
        }

        var cap = BindingsAutoAssign.countSinglePageCapacity(state)
        var knobCount = pluginGroup.params.filter(function (p) {
            return p.symbol !== ':bypass' && p.symbol !== ':presets' &&
                   !(p.port && p.port.properties && (p.port.properties.indexOf('trigger') >= 0 || p.port.properties.indexOf('toggled') >= 0))
        }).length

        var actions = $('<div class="bm-auto-actions"></div>')
        var singleBtn = $('<button type="button" class="bm-btn"></button>')
            .toggleClass('bm-btn-primary', !hasCustomLayouts)
            .append('<span>Auto-assign to 1 page</span>')
            .append($('<span style="font-size:11px;opacity:0.8;"></span>').text(
                pluginWidgets.length > 0 ? ('Controls + ' + pluginWidgets.length + ' display' + (pluginWidgets.length > 1 ? 's' : '')) : 'Knobs & switches'
            ))
            .click(function (e) {
                e.stopPropagation()
                var choice = readPlacementChoice()
                var res = BindingsAutoAssign.autoAssignHeuristic(state, {
                    instance: pluginGroup.id,
                    label: pluginGroup.label,
                    params: pluginGroup.params,
                }, widgetInfo, {
                    mode: choice.mode,
                    targetPage: choice.targetPage,
                    spanPages: false,
                    includeBypass: hasBypass && bypassChk.prop('checked'),
                    includePresets: hasPresets && presetsChk.prop('checked'),
                    includeWidgets: pluginWidgets.length > 0 && widgetsChk.prop('checked'),
                    externalKeys: collectExternalKeys(),
                })
                finishAutoAssign(res, 'Auto-assign ' + pluginGroup.label)
            })
        actions.append(singleBtn)

        if (state.pages > 1 && cap.knobsPerPage > 0 && knobCount > cap.knobsPerPage) {
            var multiBtn = $('<button type="button" class="bm-btn"></button>')
                .append('<span>Auto-assign all (multi-page)</span>')
                .append($('<span style="font-size:11px;color:#6b7280;"></span>').text(knobCount + ' params'))
                .click(function (e) {
                    e.stopPropagation()
                    var choice = readPlacementChoice()
                    var res = BindingsAutoAssign.autoAssignHeuristic(state, {
                        instance: pluginGroup.id,
                        label: pluginGroup.label,
                        params: pluginGroup.params,
                    }, widgetInfo, {
                        mode: choice.mode,
                        targetPage: choice.targetPage,
                        spanPages: true,
                        includeBypass: hasBypass && bypassChk.prop('checked'),
                        includePresets: hasPresets && presetsChk.prop('checked'),
                        includeWidgets: pluginWidgets.length > 0 && widgetsChk.prop('checked'),
                        externalKeys: collectExternalKeys(),
                    })
                    finishAutoAssign(res, 'Auto-assign all ' + pluginGroup.label)
                })
            actions.append(multiBtn)
        }

        fallbackWrap.append(actions)
        list.append(fallbackWrap)
        pop.append(list)

        $('body').append(pop)
        positionFloating(pop, anchor, 316, 400)
        activePopover = pop
    }

    function openPageMenu(anchor, state, pageIdx, hasBindings) {
        closeFloating()
        var menu = $('<div class="bm-menu"></div>')

        var insertBtn = $('<button type="button">Insert empty page before</button>')
            .prop('disabled', !Draft.pageIsEmpty(state, state.pages - 1, true))
            .click(function (e) {
                e.stopPropagation()
                closeFloating()
                var res = Draft.insertEmptyPage(state, pageIdx, true)
                if (res.ok) commitDraft(res.state, 'Insert empty page at Page ' + (pageIdx + 1))
                else if (res.reason) new Notification('warn', res.reason, 4000)
            })
        menu.append(insertBtn)

        menu.append('<div class="bm-menu-sep"></div>')

        for (var p = 0; p < state.pages; p++) {
            if (p === pageIdx) continue
            ;(function (targetP) {
                menu.append($('<button type="button"></button>')
                    .text('Swap with Page ' + (targetP + 1))
                    .click(function (e) {
                        e.stopPropagation()
                        closeFloating()
                        var res = Draft.swapPages(state, pageIdx, targetP, true)
                        if (res.ok) commitDraft(res.state, 'Swap Page ' + (pageIdx + 1) + ' & Page ' + (targetP + 1))
                    }))
            })(p)
        }

        menu.append('<div class="bm-menu-sep"></div>')

        var clearBtn = $('<button type="button" class="danger">Clear page (bindings &amp; displays)</button>')
            .prop('disabled', !hasBindings)
            .click(function (e) {
                e.stopPropagation()
                closeFloating()
                var res = Draft.clearPage(state, pageIdx, true)
                if (res.ok) {
                    if (selectedKey && !Draft.findByKey(res.state, selectedKey)) selectedKey = null
                    commitDraft(res.state, 'Clear Page ' + (pageIdx + 1))
                }
            })
        menu.append(clearBtn)

        var canDelete = false
        for (var dp = pageIdx; dp < state.pages; dp++) {
            if (!Draft.pageIsEmpty(state, dp, true)) {
                canDelete = true
                break
            }
        }
        var deleteBtn = $('<button type="button" class="danger">Delete page (shift left)</button>')
            .prop('disabled', !canDelete)
            .click(function (e) {
                e.stopPropagation()
                closeFloating()
                var res = Draft.deletePage(state, pageIdx, true)
                if (res.ok) {
                    if (selectedKey && !Draft.findByKey(res.state, selectedKey)) selectedKey = null
                    commitDraft(res.state, 'Delete Page ' + (pageIdx + 1))
                } else if (res.reason) {
                    new Notification('warn', res.reason, 4000)
                }
            })
        menu.append(deleteBtn)

        $('body').append(menu)
        positionFloating(menu, anchor, 195, 290)
        activeMenu = menu
    }

    // -------------------------------------------------------------------------
    // Right Inspector Panel
    // -------------------------------------------------------------------------

    function widgetDisplayName(w) {
        if (!w) return ''
        for (var i = 0; i < (widgetInfo.available || []).length; i++) {
            var d = widgetInfo.available[i]
            if (d.instance === w.instance && d.symbol === w.symbol) {
                return d.name || w.symbol
            }
        }
        return w.symbol
    }

    function widgetDeclFor(w) {
        if (!w) return null
        for (var i = 0; i < (widgetInfo.available || []).length; i++) {
            var d = widgetInfo.available[i]
            if (d.instance === w.instance && d.symbol === w.symbol) return d
        }
        return null
    }

    function widgetFitsArea(decl, area) {
        if (!decl || !area || !area.rect) return false
        var w = area.rect[2], h = area.rect[3]
        var minW = Math.max(1, decl.minWidth || 0)
        var minH = Math.max(1, decl.minHeight || 0)
        var fmts = decl.formats || 1
        return w >= minW && h >= minH && (fmts & (1 << (area.format || 0))) !== 0
    }

    function bestFittingAreaForWidget(decl, areas, existingWidgets, page, subpage) {
        var matching = (areas || []).filter(function (a) { return widgetFitsArea(decl, a) })
        if (!matching.length) return null
        var nw = decl.naturalWidth || decl.minWidth || 1
        var nh = decl.naturalHeight || decl.minHeight || 1
        matching.sort(function (a, b) {
            var da = Math.abs(a.rect[2] - nw) + Math.abs(a.rect[3] - nh)
            var db = Math.abs(b.rect[2] - nw) + Math.abs(b.rect[3] - nh)
            return da - db
        })
        return matching[0]
    }

    function renderDisplayInspector(inspector, state) {
        var page = selectedDisplay.page
        var subpage = selectedDisplay.subpage != null ? selectedDisplay.subpage : 0
        var areas = widgetInfo.areas || []
        var displays = (widgetInfo.displays && widgetInfo.displays.length)
            ? widgetInfo.displays
            : [{ id: 'display', name: 'Display', rect: [0, 0, 128, 64] }]
        var activeDisplay = displays[0]
        if (selectedDisplay.displayId) {
            for (var di = 0; di < displays.length; di++) {
                if (displays[di].id === selectedDisplay.displayId) {
                    activeDisplay = displays[di]
                    break
                }
            }
        }

        var romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
        var titleBox = $('<div class="bm-inspector-title"></div>')
            .append('<div class="bm-inspector-plugin"><span>Display Screen</span></div>')
            .append($('<div class="bm-inspector-param"></div>').text(
                'Page ' + (page + 1) + (state.hasSubpages ? (' · Subpage ' + (romans[subpage] || (subpage + 1))) : '')
            ))

        if (state.hasSubpages && state.subpageCount > 1) {
            var tabs = $('<div class="bm-oled-tabs"></div>')
            for (var s = 0; s < state.subpageCount; s++) {
                ;(function (sIdx) {
                    var cnt = (state.widgets || []).filter(function (w) { return w.page === page && w.subpage === sIdx }).length
                    tabs.append($('<button type="button" class="bm-oled-tab"></button>')
                        .toggleClass('active', sIdx === subpage)
                        .text((romans[sIdx] || (sIdx + 1)) + (cnt ? (' (' + cnt + ')') : ''))
                        .click(function () {
                            selectedDisplay = { page: page, subpage: sIdx, displayId: activeDisplay.id }
                            render()
                        }))
                })(s)
            }
            titleBox.append(tabs)
        }
        if (displays.length > 1) {
            var dTabs = $('<div class="bm-oled-tabs"></div>')
            for (var dIdx = 0; dIdx < displays.length; dIdx++) {
                ;(function (disp) {
                    dTabs.append($('<button type="button" class="bm-oled-tab"></button>')
                        .toggleClass('active', disp.id === activeDisplay.id)
                        .text(disp.name || disp.id)
                        .click(function () {
                            selectedDisplay = { page: page, subpage: subpage, displayId: disp.id }
                            render()
                        }))
                })(displays[dIdx])
            }
            titleBox.append(dTabs)
        }
        inspector.append(titleBox)

        // Interactive scaled 2x OLED preview (fits snugly inside 280px Inspector)
        var dispW = (activeDisplay.rect && activeDisplay.rect[2]) || 128
        var dispH = (activeDisplay.rect && activeDisplay.rect[3]) || 64
        var drawW = 244
        var scale = drawW / dispW
        var drawH = Math.round(dispH * scale)

        var frame = $('<div class="bm-oled-frame"></div>')
        var screen = $('<div class="bm-oled-screen"></div>').css({ width: drawW + 'px', height: drawH + 'px' })

        // Map single-cell areas to bound control labels for context!
        var cellActuatorHints = {
            c1: '/hmi/knob1', c2: '/hmi/knob2', c3: '/hmi/knob3',
            col1: '/hmi/knob1', col2: '/hmi/knob2', col3: '/hmi/knob3',
            footB: '/hmi/footswitch1', footC: '/hmi/footswitch2',
        }

        var dispAreas = areas.filter(function (a) { return !a.display || a.display === activeDisplay.id })
        var singleCellAreas = dispAreas.filter(function (a) { return a.cells && a.cells.length === 1 })
        for (var ci = 0; ci < singleCellAreas.length; ci++) {
            var cellArea = singleCellAreas[ci]
            var actUri = cellActuatorHints[cellArea.cells[0]] || cellActuatorHints[cellArea.id]
            var bound = actUri ? Draft.findAtSlot(state, actUri, page, cellArea.subpages ? subpage : 0) : null
            var labelTxt = bound ? bound.label : cellArea.name
            var cellEl = $('<div class="bm-oled-cell"></div>').css({
                left: Math.round(cellArea.rect[0] * scale) + 'px',
                top: Math.round(cellArea.rect[1] * scale) + 'px',
                width: Math.round(cellArea.rect[2] * scale) + 'px',
                height: Math.round(cellArea.rect[3] * scale) + 'px',
            }).attr('title', cellArea.name + (bound ? (' — ' + bound.label) : ''))
            cellEl.append($('<span class="bm-oled-cell-name"></span>').text(labelTxt))
            screen.append(cellEl)
        }

        // Render placed widgets visible on this (page, subpage)
        var activeWidgets = (state.widgets || []).filter(function (w) {
            if (w.page !== page) return false
            var a = null
            for (var ai = 0; ai < dispAreas.length; ai++) {
                if (dispAreas[ai].id === w.area) { a = dispAreas[ai]; break }
            }
            if (!a) return false
            return !a.subpages || w.subpage === subpage
        })

        for (var wi = 0; wi < activeWidgets.length; wi++) {
            var pw = activeWidgets[wi]
            var pArea = dispAreas.find(function (a) { return a.id === pw.area })
            if (!pArea) continue
            var wBox = $('<div class="bm-oled-placed"></div>').css({
                left: Math.round(pArea.rect[0] * scale) + 'px',
                top: Math.round(pArea.rect[1] * scale) + 'px',
                width: Math.round(pArea.rect[2] * scale) + 'px',
                height: Math.round(pArea.rect[3] * scale) + 'px',
            })
            wBox.append($('<span></span>').text(widgetDisplayName(pw)))
            wBox.append($('<span class="bm-oled-placed-sub"></span>').text(pArea.name))
            screen.append(wBox)
        }

        frame.append(screen)
        frame.append('<div class="bm-oled-legend">Live OLED preview · change area or add widgets below</div>')
        inspector.append(frame)

        // Placed widgets list with Area selector + Remove
        if (activeWidgets.length > 0) {
            var placedField = $('<div class="bm-field"><label>Widgets on this screen</label></div>')
            for (var pi = 0; pi < activeWidgets.length; pi++) {
                ;(function (placed) {
                    var decl = widgetDeclFor(placed)
                    var card = $('<div class="bm-oled-widget-card"></div>')
                    var top = $('<div class="bm-oled-widget-card-top"></div>')
                        .append($('<span class="bm-oled-widget-card-name"></span>').text((decl && decl.plugin ? (decl.plugin + ': ') : '') + widgetDisplayName(placed)))
                        .append($('<button type="button" class="bm-icon-btn danger" title="Remove widget">&times;</button>').click(function () {
                            var rRes = Draft.removeWidget(state, placed)
                            if (rRes.ok) commitDraft(rRes.state, 'Remove display widget ' + widgetDisplayName(placed))
                        }))
                    card.append(top)

                    var areaSel = $('<select title="Display area"></select>')
                    for (var ai = 0; ai < dispAreas.length; ai++) {
                        var candArea = dispAreas[ai]
                        if (!decl || widgetFitsArea(decl, candArea) || candArea.id === placed.area) {
                            areaSel.append($('<option></option>').val(candArea.id).text(candArea.name))
                        }
                    }
                    areaSel.val(placed.area)
                    areaSel.on('change', function () {
                        var newAreaId = $(this).val()
                        if (newAreaId === placed.area) return
                        var removed = Draft.removeWidget(state, placed)
                        var base = removed.ok ? removed.state : state
                        var placedRes = Draft.placeWidget(base, {
                            page: page,
                            subpage: subpage,
                            area: newAreaId,
                            instance: placed.instance,
                            symbol: placed.symbol,
                        }, areas, { dedupe: false })
                        if (placedRes.ok) commitDraft(placedRes.state, 'Resize display widget ' + widgetDisplayName(placed))
                    })
                    card.append(areaSel)
                    placedField.append(card)
                })(activeWidgets[pi])
            }
            inspector.append(placedField)
        }

        // Available display widgets to add onto this screen
        var available = widgetInfo.available || []
        if (available.length > 0) {
            var addField = $('<div class="bm-field"><label>Add widget to this screen</label></div>')
            var addList = $('<div class="bm-oled-add-list"></div>')
            for (var av = 0; av < available.length; av++) {
                ;(function (wDecl) {
                    var btn = $('<button type="button" class="bm-oled-add-btn"></button>')
                        .append($('<span></span>').text((wDecl.plugin ? (wDecl.plugin + ': ') : '') + (wDecl.name || wDecl.symbol)))
                        .append('<span style="font-size:10.5px;opacity:0.8;">+ Place</span>')
                        .click(function () {
                            var area = bestFittingAreaForWidget(wDecl, dispAreas, state.widgets, page, subpage)
                            if (!area) {
                                new Notification('warn', 'Widget does not fit on this display', 3000)
                                return
                            }
                            var pRes = Draft.placeWidget(state, {
                                page: page,
                                subpage: subpage,
                                area: area.id,
                                instance: wDecl.instance,
                                symbol: wDecl.symbol,
                            }, areas, { dedupe: false })
                            if (pRes.ok) commitDraft(pRes.state, 'Place display widget ' + (wDecl.name || wDecl.symbol))
                        })
                    addList.append(btn)
                })(available[av])
            }
            addField.append(addList)
            inspector.append(addField)
        } else {
            inspector.append('<div style="font-size:12px;color:#6b7280;">No plugins on this pedalboard declare HMI display widgets.</div>')
        }
    }

    function renderInspector(inspector, state) {
        if (selectedDisplay && widgetInfo.areas && widgetInfo.areas.length > 0) {
            renderDisplayInspector(inspector, state)
            return
        }
        var binding = selectedKey ? Draft.findByKey(state, selectedKey) : null
        if (!binding) {
            inspector.append(
                '<div class="bm-inspector-empty">' +
                '<strong>Inspector</strong>' +
                'Click any bound control to edit its label, range, sensitivity, momentary mode, or LED colour.<br><br>' +
                'Click any subpage <b>display icon</b> or widget pill to preview &amp; edit the OLED screen right here.' +
                '</div>'
            )
            return
        }

        var act = state.actuatorsByUri[binding.uri]
        var port = portLookup(binding.instance, binding.symbol)
        var info = paramLabelInfo(binding)

        var pluginLine = $('<div class="bm-inspector-plugin"></div>')
            .append($('<span></span>').text(info.plugin))
        if (binding.instance !== '/pedalboard') {
            pluginLine.append($('<button type="button" class="bm-peek-btn" title="Locate plugin on pedalboard"></button>')
                .html(EYE_SVG)
                .click(function (e) {
                    e.stopPropagation()
                    peekPlugin(binding.instance, info.plugin)
                }))
        }
        var titleBox = $('<div class="bm-inspector-title"></div>')
            .append(pluginLine)
            .append($('<div class="bm-inspector-param"></div>').text(info.param))
            .append($('<div class="bm-inspector-slot"></div>').text(
                (state.pages ? ('Page ' + (binding.page + 1) + ' · ') : '') +
                (state.hasSubpages && Draft.actuatorHasSubpages(act) ? (Draft.shortSubpageLabel(state.subpageNames[binding.subpage], binding.subpage) + ' · ') : '') +
                (act ? (act.name || act.uri) : binding.uri)
            ))
        inspector.append(titleBox)

        // Label (live preview on every keystroke; commits one Undo step on Enter/blur)
        var labelInput = $('<input type="text">').val(binding.label || '')
        labelInput.on('input', function () {
            var liveVal = $(this).val()
            var display = liveVal.trim() || info.param
            win.find('.bm-slot-occupied').filter(function () {
                return $(this).attr('data-key') === binding.key
            }).find('.bm-tile-label').text(display)
            if (display !== binding.label) {
                win.find('.js-bm-apply').prop('disabled', false)
            }
        })
        labelInput.on('keydown', function (e) {
            if (e.key === 'Enter' || e.keyCode === 13) {
                e.preventDefault()
                $(this).blur()
            }
        })
        labelInput.on('change', function () {
            var val = $(this).val().trim() || info.param
            if (val === binding.label) return
            var res = Draft.updateBinding(state, binding.key, { label: val })
            if (res.ok) commitDraft(res.state, 'Rename binding')
        })
        inspector.append($('<div class="bm-field"><label>Label</label></div>').append(labelInput))

        // Range (Min - Max) for numeric non-toggled/non-enum ports
        var props = (port && port.properties) || []
        var showRange = port &&
                        props.indexOf('toggled') < 0 &&
                        props.indexOf('trigger') < 0 &&
                        props.indexOf('enumeration') < 0 &&
                        binding.symbol !== ':bypass' &&
                        binding.symbol !== ':presets'

        if (showRange) {
            var stepAttr = props.indexOf('integer') >= 0 ? '1' : 'any'
            var minInput = $('<input type="number">').attr('step', stepAttr).val(binding.minimum)
            var maxInput = $('<input type="number">').attr('step', stepAttr).val(binding.maximum)
            if (port.ranges) {
                minInput.attr('min', port.ranges.minimum).attr('max', port.ranges.maximum)
                maxInput.attr('min', port.ranges.minimum).attr('max', port.ranges.maximum)
            }
            if (binding.tempo) {
                minInput.prop('disabled', true)
                maxInput.prop('disabled', true)
            }
            function commitRange() {
                var mn = parseFloat(minInput.val())
                var mx = parseFloat(maxInput.val())
                if (isNaN(mn) || isNaN(mx)) return
                if (mn >= mx) {
                    new Notification('warn', 'Minimum must be lower than maximum', 3500)
                    minInput.val(binding.minimum)
                    maxInput.val(binding.maximum)
                    return
                }
                if (mn === binding.minimum && mx === binding.maximum) return
                var res = Draft.updateBinding(state, binding.key, { minimum: mn, maximum: mx })
                if (res.ok) commitDraft(res.state, 'Change range')
            }
            minInput.on('change', commitRange)
            maxInput.on('change', commitRange)
            var rangeRow = $('<div class="bm-range-row"></div>').append(minInput, '<span>–</span>', maxInput)
            inspector.append($('<div class="bm-field"><label>Range</label></div>').append(rangeRow))
        }

        // Sensitivity (Steps)
        if (act && act.steps && act.steps.length > 0 && Draft.portSupportsSensitivity(port)) {
            var stepsSel = $('<select></select>')
            if (binding.tempo) stepsSel.prop('disabled', true)
            var manager = hm()
            if (manager) {
                manager.buildSensitivityOptions(stepsSel, port, act.steps, binding.steps)
            }
            if (stepsSel.children().length > 1) {
                stepsSel.on('change', function () {
                    var st = parseInt($(this).val(), 10)
                    if (isNaN(st) || st === binding.steps) return
                    var res = Draft.updateBinding(state, binding.key, { steps: st })
                    if (res.ok) commitDraft(res.state, 'Change sensitivity')
                })
                inspector.append($('<div class="bm-field"><label>Sensitivity</label></div>').append(stepsSel))
            }
        }

        // Momentary mode
        if (Draft.actuatorSupportsMomentary(act, port)) {
            var momSel = $('<select><option value="0">Latching</option><option value="1">Momentary On</option><option value="2">Momentary Off</option></select>')
                .val(String(binding.momentary || 0))
            momSel.on('change', function () {
                var mv = parseInt($(this).val(), 10)
                if (mv === (binding.momentary || 0)) return
                var res = Draft.updateBinding(state, binding.key, { momentary: mv })
                if (res.ok) commitDraft(res.state, 'Change switch mode')
            })
            inspector.append($('<div class="bm-field"><label>Switch Mode</label></div>').append(momSel))
        }

        // LED Colour
        if (Draft.actuatorSupportsColoured(act, port)) {
            var colSel = $('<select><option value="0">Static</option><option value="1">Cycle</option></select>')
                .val(binding.coloured ? '1' : '0')
            colSel.on('change', function () {
                var cv = $(this).val() === '1'
                if (cv === !!binding.coloured) return
                var res = Draft.updateBinding(state, binding.key, { coloured: cv })
                if (res.ok) commitDraft(res.state, 'Change LED colour mode')
            })
            inspector.append($('<div class="bm-field"><label>LED Colour</label></div>').append(colSel))
        }

        // Tempo sync (if supported by port)
        if (port && typeof hasTempoRelatedDynamicScalePoints === 'function' && hasTempoRelatedDynamicScalePoints(port)) {
            var tempoChk = $('<label class="bm-toggle-label" style="margin:0;"><input type="checkbox"> Translate value to musical tempo</label>')
            tempoChk.find('input').prop('checked', !!binding.tempo)
            var divSel = $('<select></select>')
            var manager = hm()
            if (manager) {
                manager.buildDividerOptions(divSel, port, binding.dividers)
            }
            divSel.toggle(!!binding.tempo)

            tempoChk.find('input').on('change', function () {
                var checked = $(this).prop('checked')
                var divVal = checked && divSel.val() ? parseFloat(divSel.val()) : null
                var res = Draft.updateBinding(state, binding.key, { tempo: checked, dividers: divVal })
                if (res.ok) commitDraft(res.state, checked ? 'Enable tempo sync' : 'Disable tempo sync')
            })
            divSel.on('change', function () {
                var divVal = $(this).val() ? parseFloat($(this).val()) : null
                var res = Draft.updateBinding(state, binding.key, { dividers: divVal })
                if (res.ok) commitDraft(res.state, 'Change tempo divider')
            })
            inspector.append($('<div class="bm-field"><label>Tempo</label></div>').append(tempoChk, divSel))
        }

        // Precision Move / Swap controls
        if (state.pages > 0) {
            var moveField = $('<div class="bm-field"><label>Position (Move or Swap)</label></div>')
            var grid = $('<div class="bm-move-grid"></div>')

            var pageSel = $('<select title="Page"></select>')
            for (var p = 0; p < state.pages; p++) {
                pageSel.append($('<option></option>').val(p).text('Page ' + (p + 1)))
            }
            pageSel.val(binding.page)

            var subSel = $('<select title="Subpage"></select>')
            if (state.hasSubpages && Draft.actuatorHasSubpages(act)) {
                for (var s = 0; s < state.subpageCount; s++) {
                    subSel.append($('<option></option>').val(s).text(Draft.shortSubpageLabel(state.subpageNames[s], s)))
                }
                subSel.val(binding.subpage)
            } else {
                subSel.append('<option value="0">—</option>').prop('disabled', true)
            }

            var actSel = $('<select class="full" title="Actuator"></select>')
            for (var a = 0; a < state.actuators.length; a++) {
                var cand = state.actuators[a]
                if (!port || Draft.isCompatible(port, cand, binding.tempo) || cand.uri === binding.uri) {
                    actSel.append($('<option></option>').val(cand.uri).text(cand.name || cand.uri))
                }
            }
            actSel.val(binding.uri)

            function applyMoveFromSelect() {
                var newUri = actSel.val()
                var newAct = state.actuatorsByUri[newUri]
                var newPage = parseInt(pageSel.val(), 10)
                var newSub = state.hasSubpages && Draft.actuatorHasSubpages(newAct)
                    ? parseInt(subSel.val(), 10)
                    : (state.hasSubpages ? 0 : null)
                var res = Draft.moveOrSwap(state, binding.key, { uri: newUri, page: newPage, subpage: newSub }, portLookup)
                if (res.ok) {
                    commitDraft(res.state, res.mode === 'swap' ? 'Swap bindings' : 'Move binding')
                } else if (res.reason && res.reason !== 'Same slot') {
                    new Notification('warn', res.reason, 4000)
                    render()
                }
            }
            pageSel.on('change', applyMoveFromSelect)
            subSel.on('change', applyMoveFromSelect)
            actSel.on('change', applyMoveFromSelect)

            grid.append(pageSel, subSel, actSel)
            moveField.append(grid)
            inspector.append(moveField)
        }

        // Actions
        var actions = $('<div class="bm-inspector-actions"></div>')
        var removeBtn = $('<button type="button" class="bm-btn bm-btn-danger" style="width:100%;justify-content:center;">Unbind Control</button>')
            .click(function () {
                var res = Draft.unbind(state, binding.key)
                if (res.ok) {
                    selectedKey = null
                    commitDraft(res.state, 'Unbind ' + (binding.label || info.param))
                }
            })
        actions.append(removeBtn)
        inspector.append(actions)
    }

    // -------------------------------------------------------------------------
    // External Tabs: MIDI / Control Chain / CV (live edit & delete parity)
    // -------------------------------------------------------------------------

    function renderExternalTab(body, tab) {
        var manager = hm()
        var rows = []
        if (manager) {
            for (var key in manager.addressingsData) {
                var data = manager.addressingsData[key]
                if (!data || !data.uri) continue
                var isMatch = (tab === 'midi' && (data.uri === kMidiLearnURI || startsWith(data.uri, kMidiCustomPrefixURI))) ||
                              (tab === 'cv' && isCvUri(data.uri)) ||
                              (tab === 'cc' && is_control_chain_uri(data.uri) && data.uri !== kBpmURI)
                if (!isMatch) continue

                var parts = key.split('/')
                var symbol = parts[parts.length - 1]
                var instance = parts.slice(0, -1).join('/')
                var info = paramLabelInfo({ key: key, instance: instance, symbol: symbol })
                var controllerName = data.uri
                if (tab === 'midi') {
                    controllerName = manager.getMidiDisplayLabel(data)
                } else if (tab === 'cv') {
                    var cv = manager.cvOutputPorts.find(function (p) { return p.uri === data.uri })
                    controllerName = cv ? cv.name : data.uri
                } else if (tab === 'cc') {
                    var cc = HARDWARE_PROFILE.find(function (a) { return a.uri === data.uri })
                    controllerName = cc ? cc.name : data.uri
                }
                rows.push({
                    key: key,
                    instance: instance,
                    symbol: symbol,
                    plugin: info.plugin,
                    param: info.param,
                    controller: controllerName,
                    data: data,
                })
            }
        }

        rows.sort(function (a, b) {
            return a.plugin.localeCompare(b.plugin) || a.param.localeCompare(b.param)
        })

        var wrap = $('<div class="bm-ext-view"></div>')
        var main = $('<div class="bm-ext-main"></div>')

        if (rows.length === 0) {
            var labelMap = { midi: 'MIDI', cc: 'Control Chain', cv: 'CV' }
            main.append('<div class="bm-empty-state">No ' + labelMap[tab] + ' bindings defined on this pedalboard.</div>')
        } else {
            var table = $('<table class="bm-ext-table"><thead><tr><th>Plugin</th><th>Parameter</th><th>Assigned To</th><th style="width:90px;">Action</th></tr></thead><tbody></tbody></table>')
            var tbody = table.find('tbody')
            for (var i = 0; i < rows.length; i++) {
                (function (r) {
                    var tr = $('<tr></tr>').toggleClass('selected', selectedExtKey === r.key)
                    tr.append($('<td></td>').text(r.plugin))
                    tr.append($('<td></td>').text(r.data.label || r.param))
                    tr.append($('<td></td>').text(r.controller))
                    var delBtn = $('<button type="button" class="bm-btn bm-btn-danger" style="padding:3px 8px;font-size:11.5px;">Remove</button>')
                        .click(function (e) {
                            e.stopPropagation()
                            removeExternalBinding(r)
                        })
                    tr.append($('<td></td>').append(delBtn))
                    tr.click(function () {
                        selectedExtKey = r.key
                        render()
                    })
                    tbody.append(tr)
                })(rows[i])
            }
            main.append(table)
        }

        wrap.append(main)
        body.append(wrap)
    }

    function removeExternalBinding(row) {
        var manager = hm()
        if (!manager) return
        var port = portLookup(row.instance, row.symbol) || {
            symbol: row.symbol,
            value: 0,
            ranges: { minimum: row.data.minimum || 0, maximum: row.data.maximum || 1 },
            properties: [],
            scalePoints: [],
        }
        manager.addressNow(
            row.instance,
            port,
            {},
            row.data.minimum || 0,
            row.data.maximum || 1,
            row.data.label || row.param,
            row.data.steps || 33,
            false,
            null,
            [],
            null,
            null,
            0,
            0,
            null,
            undefined,
            function (ok) {
                if (ok) {
                    if (selectedExtKey === row.key) selectedExtKey = null
                    new Notification('info', 'Removed ' + row.plugin + ' : ' + row.param + ' binding', 3500)
                    render()
                }
            }
        )
    }

    // -------------------------------------------------------------------------
    // Atomic Apply to Backend
    // -------------------------------------------------------------------------

    function applyChanges() {
        if (applying || !history) return
        // Flush any in-progress inspector text/number edit before collecting the draft
        win.find('.bm-inspector input:focus').trigger('change')
        var state = history.current()
        var diff = Draft.computeDiff(history.initial(), state)
        if (diff.totalChanges === 0) {
            win.addClass('mod-hidden')
            return
        }

        var manager = hm()
        var payloadBindings = []
        for (var i = 0; i < state.bindings.length; i++) {
            var b = state.bindings[i]
            var port = portLookup(b.instance, b.symbol)
            var val = port && port.value !== undefined && port.value !== null ? port.value : b.minimum

            if (b.tempo && b.dividers && port && port.units && port.units.symbol && manager && manager.beatsPerMinutePort) {
                var bpm = manager.beatsPerMinutePort.value
                if (bpm) {
                    if (port.units.symbol === 'BPM') {
                        val = getPortValue(bpm, b.dividers, port.units.symbol)
                    } else {
                        val = convertSecondsToPortValueEquivalent(
                            getPortValue(bpm, b.dividers, port.units.symbol),
                            port.units.symbol
                        )
                    }
                }
            }

            payloadBindings.push({
                instance: b.instance,
                port: b.symbol,
                uri: b.uri,
                label: b.label,
                minimum: b.minimum,
                maximum: b.maximum,
                value: val,
                steps: b.steps,
                tempo: !!b.tempo,
                dividers: b.dividers,
                page: b.page,
                subpage: b.subpage,
                coloured: b.coloured ? 1 : 0,
                momentary: b.momentary || 0,
            })
        }

        var body = {
            bindings: payloadBindings,
            widgets: diff.widgetsChanged ? state.widgets : null,
        }

        applying = true
        renderFooter(diff)

        $.ajax({
            url: '/pedalboard/bindings/apply',
            type: 'POST',
            data: JSON.stringify(body),
            contentType: 'application/json',
            dataType: 'json',
            cache: false,
            success: function (resp) {
                applying = false
                if (!resp || !resp.ok) {
                    new Notification('error', (resp && resp.error) || 'Could not apply bindings', 6000)
                    render()
                    return
                }
                if (manager && typeof manager.syncHmiMappings === 'function') {
                    manager.syncHmiMappings(state.bindings)
                }
                options.modified()
                history.reset(state)
                win.addClass('mod-hidden')
                $(document).off('keydown.bm mousedown.bm')
                new Notification('info', 'Bindings applied', 3000)
            },
            error: function () {
                applying = false
                new Notification('error', 'Server error while applying bindings', 6000)
                render()
            },
        })
    }

    // -------------------------------------------------------------------------
    // Wiring & Public API
    // -------------------------------------------------------------------------

    function bindStaticEvents() {
        win.find('.bm-tab').click(function () {
            activeTab = $(this).attr('data-tab')
            render()
        })
        win.find('.js-bm-undo').click(function () {
            if (!history || !history.canUndo()) return
            history.undo()
            if (selectedKey && !Draft.findByKey(history.current(), selectedKey)) selectedKey = null
            render()
        })
        win.find('.js-bm-redo').click(function () {
            if (!history || !history.canRedo()) return
            history.redo()
            if (selectedKey && !Draft.findByKey(history.current(), selectedKey)) selectedKey = null
            render()
        })
        win.find('.js-bm-show-empty').change(function () {
            showEmptyPages = $(this).prop('checked')
            render()
        })
        win.find('.js-bm-revert').click(function () {
            if (!history || !hasUnsavedChanges()) return
            commitDraft(history.initial(), 'Revert all changes')
            selectedKey = null
        })
        win.find('.js-bm-cancel, .js-bm-close').click(function () {
            requestClose()
        })
        win.find('.js-bm-apply').click(function () {
            applyChanges()
        })
    }

    bindStaticEvents()

    this.open = function (initialTab) {
        activeTab = initialTab || 'device'
        selectedKey = null
        selectedDisplay = null
        selectedExtKey = null
        searchQuery = ''
        unboundOnly = false
        expandedPlugins = {}
        applying = false
        buildCatalog()

        var initWithWidgets = function (widgetsLayout) {
            var initial = Draft.create({
                actuators: typeof HARDWARE_PROFILE !== 'undefined' ? HARDWARE_PROFILE : [],
                pages: typeof ADDRESSING_PAGES !== 'undefined' ? ADDRESSING_PAGES : 0,
                bindings: readCurrentHmiBindings(),
                widgets: widgetsLayout,
            })
            history = Draft.createHistory(initial)
            win.removeClass('mod-hidden')
            render()

            $(document).off('keydown.bm mousedown.bm')
            $(document).on('mousedown.bm', function (e) {
                if (peekOverlay) return
                if (activePopover && !$(e.target).closest('.bm-popover').length) {
                    closeFloating()
                } else if (activeMenu && !$(e.target).closest('.bm-menu').length) {
                    closeFloating()
                }
            })
            $(document).on('keydown.bm', function (e) {
                if (win.hasClass('mod-hidden')) return
                var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : ''
                var inInput = tag === 'input' || tag === 'textarea' || tag === 'select'

                if (e.key === 'Escape' || e.keyCode === 27) {
                    if (activePopover || activeMenu) {
                        closeFloating()
                    } else {
                        requestClose()
                    }
                    e.preventDefault()
                    return
                }

                if (!inInput && activeTab === 'device' && history) {
                    var mod = e.ctrlKey || e.metaKey
                    if (mod && (e.key === 'z' || e.key === 'Z')) {
                        e.preventDefault()
                        if (e.shiftKey) {
                            if (history.canRedo()) { history.redo(); render() }
                        } else {
                            if (history.canUndo()) { history.undo(); render() }
                        }
                        return
                    }
                    if (mod && (e.key === 'y' || e.key === 'Y')) {
                        e.preventDefault()
                        if (history.canRedo()) { history.redo(); render() }
                        return
                    }
                    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedKey) {
                        e.preventDefault()
                        var res = Draft.unbind(history.current(), selectedKey)
                        if (res.ok) {
                            selectedKey = null
                            commitDraft(res.state, 'Unbind control')
                        }
                    }
                }
            })
        }

        // Fetch current display widgets and plugin-declared HMI layouts in parallel
        var pendingFetches = 2
        var widgetsLayout = null
        widgetInfo = { areas: [], available: [], displays: [] }
        layoutsByInstance = {}

        function onFetchDone() {
            pendingFetches--
            if (pendingFetches === 0) {
                initWithWidgets(widgetsLayout)
            }
        }

        $.ajax({
            url: '/pedalboard/hmi-widgets',
            type: 'GET',
            dataType: 'json',
            cache: false,
            success: function (data) {
                if (data) {
                    widgetInfo = {
                        areas: Array.isArray(data.areas) ? data.areas : [],
                        available: Array.isArray(data.available) ? data.available : [],
                        displays: Array.isArray(data.displays) ? data.displays : [],
                    }
                    widgetsLayout = Array.isArray(data.layout) ? data.layout : null
                }
                onFetchDone()
            },
            error: function () {
                onFetchDone()
            },
        })

        $.ajax({
            url: '/pedalboard/hmi-layouts',
            type: 'GET',
            dataType: 'json',
            cache: false,
            success: function (data) {
                if (data && data.layoutsByInstance) {
                    layoutsByInstance = data.layoutsByInstance
                }
                onFetchDone()
            },
            error: function () {
                onFetchDone()
            },
        })
    }
}
