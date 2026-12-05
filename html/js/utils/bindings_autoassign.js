// SPDX-FileCopyrightText: 2012-2026 MOD Audio UG
// SPDX-License-Identifier: AGPL-3.0-or-later

// Pure auto-assignment and plugin HMI layout planner.
// Handles both plugin-declared layouts (device-specific `pages` or device-agnostic `knobs`/`switches`)
// and zero-config heuristic auto-assignment (bindings + HMI display widgets together).
// Zero DOM dependencies so Node.js tests can verify every rule.

var BindingsAutoAssign = (function (DraftRef) {

    function getDraft() {
        if (DraftRef) return DraftRef
        if (typeof BindingsDraft !== 'undefined') return BindingsDraft
        if (typeof require === 'function') return require('./bindings_draft.js')
        return null
    }

    function clone(obj) {
        return obj == null ? obj : JSON.parse(JSON.stringify(obj))
    }

    function resolveActuatorUri(state, slotName) {
        if (!slotName) return null
        var uri = String(slotName)
        if (uri.indexOf('/hmi/') !== 0) {
            uri = '/hmi/' + uri.replace(/^\/+/, '')
        }
        return state.actuatorsByUri[uri] ? uri : null
    }

    function classifyActuators(state) {
        var Draft = getDraft()
        var knobs = []
        var switches = []
        var groups = []
        for (var i = 0; i < state.actuators.length; i++) {
            var act = state.actuators[i]
            if (act.actuator_group) {
                groups.push(act)
            } else if ((act.modes || '').indexOf(':float:') >= 0 ||
                       act.uri.indexOf('knob') >= 0 ||
                       act.uri.indexOf('potentiometer') >= 0) {
                knobs.push(act)
            } else {
                switches.push(act)
            }
        }
        return {
            knobs: knobs,
            switches: switches,
            groups: groups,
            knobsSubpages: knobs.some(function (k) { return Draft.actuatorHasSubpages(k) }),
            switchesSubpages: switches.some(function (s) { return Draft.actuatorHasSubpages(s) }),
        }
    }

    function countSinglePageCapacity(state) {
        var Draft = getDraft()
        var cls = classifyActuators(state)
        var knobSlots = 0
        for (var i = 0; i < cls.knobs.length; i++) {
            knobSlots += Draft.actuatorHasSubpages(cls.knobs[i]) ? state.subpageCount : 1
        }
        var switchSlots = 0
        for (var j = 0; j < cls.switches.length; j++) {
            switchSlots += Draft.actuatorHasSubpages(cls.switches[j]) ? state.subpageCount : 1
        }
        return { knobsPerPage: knobSlots, switchesPerPage: switchSlots }
    }

    function findNextEmptyPage(state, spanCount) {
        var Draft = getDraft()
        if (!state.pages || state.pages <= 0) return null
        var need = Math.max(1, spanCount || 1)
        for (var p = 0; p <= state.pages - need; p++) {
            var ok = true
            for (var offset = 0; offset < need; offset++) {
                if (!Draft.pageIsEmpty(state, p + offset, true)) {
                    ok = false
                    break
                }
            }
            if (ok) return p
        }
        return -1
    }

    // --- Display Widget Placement Helpers (matches HMIWidgetsPlan rules) -------------------------

    function areaFitsWidget(widget, area) {
        if (!widget || !area || !area.rect) return false
        var w = area.rect[2]
        var h = area.rect[3]
        var minW = Math.max(1, widget.minWidth || 0)
        var minH = Math.max(1, widget.minHeight || 0)
        var formats = widget.formats || 1
        var fmtBit = 1 << (area.format || 0)
        return w >= minW && h >= minH && (formats & fmtBit) !== 0
    }

    function areaDistance(widget, area) {
        var nw = widget.naturalWidth || widget.minWidth || 1
        var nh = widget.naturalHeight || widget.minHeight || 1
        return Math.abs(area.rect[2] - nw) + Math.abs(area.rect[3] - nh)
    }

    function areaSharesCell(a, b) {
        if (!a || !b || !a.cells || !b.cells) return false
        for (var i = 0; i < a.cells.length; i++) {
            if (b.cells.indexOf(a.cells[i]) >= 0) return true
        }
        return false
    }

    function areaById(areas, id) {
        for (var i = 0; i < (areas || []).length; i++) {
            if (areas[i].id === id) return areas[i]
        }
        return null
    }

    function widgetOverlaps(widgets, areas, area, page, subpage) {
        var sub = area.subpages ? subpage : null
        for (var i = 0; i < (widgets || []).length; i++) {
            var entry = widgets[i]
            if (entry.page !== page) continue
            var other = areaById(areas, entry.area)
            if (!other || !areaSharesCell(area, other)) continue
            var otherSub = (entry.subpage === undefined || entry.subpage === null) ? null : entry.subpage
            if (sub === null || otherSub === null || sub === otherSub) {
                return true
            }
        }
        return false
    }

    function pickBestArea(widgets, areas, widgetDecl, page, subpage, preferredAreaId, preferMode) {
        if (!areas || !areas.length || !widgetDecl) return null
        if (preferredAreaId) {
            var explicit = areaById(areas, preferredAreaId)
            if (explicit && areaFitsWidget(widgetDecl, explicit) && !widgetOverlaps(widgets, areas, explicit, page, subpage)) {
                return explicit
            }
        }
        var candidates = []
        for (var i = 0; i < areas.length; i++) {
            var a = areas[i]
            if (!areaFitsWidget(widgetDecl, a)) continue
            if (widgetOverlaps(widgets, areas, a, page, subpage)) continue
            var score = preferMode === 'smallest'
                ? (a.rect[2] * a.rect[3])
                : areaDistance(widgetDecl, a)
            candidates.push({ area: a, index: i, score: score })
        }
        if (candidates.length === 0) return null
        candidates.sort(function (x, y) { return x.score - y.score || x.index - y.index })
        return candidates[0].area
    }

    function placeWidgetIntoState(state, areas, instance, widgetDecl, page, subpage, preferredAreaId, preferMode) {
        if (!state.widgets || !areas || !areas.length || !widgetDecl) return null
        // Move rather than duplicate if this exact plugin widget was already placed elsewhere
        var remaining = state.widgets.filter(function (w) {
            return !(w.instance === instance && w.symbol === widgetDecl.symbol)
        })
        var chosen = pickBestArea(remaining, areas, widgetDecl, page, subpage, preferredAreaId, preferMode)
        if (!chosen) return null
        state.widgets = remaining
        var entry = {
            page: page,
            area: chosen.id,
            instance: instance,
            symbol: widgetDecl.symbol,
        }
        if (chosen.subpages) {
            entry.subpage = subpage == null ? 0 : subpage
        }
        state.widgets.push(entry)
        return entry
    }

    function indexPluginParams(pluginSpec) {
        var bySymbol = {}
        var params = (pluginSpec && pluginSpec.params) || []
        for (var i = 0; i < params.length; i++) {
            bySymbol[params[i].symbol] = params[i]
        }
        return bySymbol
    }

    function indexPluginWidgets(pluginSpec, widgetInfo) {
        var bySymbol = {}
        var list = []
        var available = (widgetInfo && widgetInfo.available) || []
        for (var i = 0; i < available.length; i++) {
            var w = available[i]
            if (w.instance === pluginSpec.instance) {
                bySymbol[w.symbol] = w
                list.push(w)
            }
        }
        return { bySymbol: bySymbol, list: list }
    }

    function prepareTargetState(state, basePage, spanPages, mode, includeWidgets) {
        var Draft = getDraft()
        var next = Draft.cloneState(state)
        if (mode === 'replace' && next.pages > 0) {
            var pagesToClear = {}
            for (var i = 0; i < spanPages; i++) {
                var p = basePage + i
                if (p >= 0 && p < next.pages) pagesToClear[p] = true
            }
            next.bindings = next.bindings.filter(function (b) { return !pagesToClear[b.page] })
            if (includeWidgets && next.widgets) {
                next.widgets = next.widgets.filter(function (w) { return !pagesToClear[w.page] })
            }
        }
        return next
    }

    function isSlotFreeForAssign(state, uri, page, subpage, paramKey, allowReplace) {
        var Draft = getDraft()
        var act = state.actuatorsByUri[uri]
        if (!act) return false
        if (state.pages === 0) {
            var list = Draft.findAllForActuator(state, uri)
            if (act.max_assigns && list.length >= act.max_assigns) return false
            if (!allowReplace && Draft.getGroupConflicts(state, uri, null, null, [paramKey]).length > 0) return false
            return true
        }
        if (allowReplace) return true
        var occ = Draft.findAtSlot(state, uri, page, subpage)
        if (occ && occ.key !== paramKey) return false
        var conflicts = Draft.getGroupConflicts(state, uri, page, subpage, [paramKey])
        return conflicts.length === 0
    }

    function tryPlaceControl(state, param, targetSlot, ctrlOpts, externalKeys, allowReplace) {
        var Draft = getDraft()
        if (!param) return { ok: false, reason: 'missing' }
        if (externalKeys && externalKeys[param.key]) {
            return { ok: false, reason: 'external', ext: externalKeys[param.key] }
        }
        var act = state.actuatorsByUri[targetSlot.uri]
        if (!act) return { ok: false, reason: 'unknown_actuator' }
        if (!Draft.isCompatible(param.port, act, !!(ctrlOpts && ctrlOpts.tempo))) {
            return { ok: false, reason: 'incompatible' }
        }
        if (!isSlotFreeForAssign(state, targetSlot.uri, targetSlot.page, targetSlot.subpage, param.key, allowReplace)) {
            return { ok: false, reason: 'occupied' }
        }
        var opts = { replace: !!allowReplace }
        if (ctrlOpts) {
            if (ctrlOpts.label !== undefined) opts.label = ctrlOpts.label
            if (ctrlOpts.min !== undefined) opts.minimum = ctrlOpts.min
            else if (ctrlOpts.minimum !== undefined) opts.minimum = ctrlOpts.minimum
            if (ctrlOpts.max !== undefined) opts.maximum = ctrlOpts.max
            else if (ctrlOpts.maximum !== undefined) opts.maximum = ctrlOpts.maximum
            if (ctrlOpts.steps !== undefined) opts.steps = ctrlOpts.steps
            if (ctrlOpts.momentary !== undefined) opts.momentary = ctrlOpts.momentary
            if (ctrlOpts.coloured !== undefined) opts.coloured = ctrlOpts.coloured
            if (ctrlOpts.tempo !== undefined) opts.tempo = ctrlOpts.tempo
            if (ctrlOpts.dividers !== undefined) opts.dividers = ctrlOpts.dividers
        }
        return Draft.assign(state, param, targetSlot, opts)
    }

    // -------------------------------------------------------------------------
    // 1. Apply Plugin-Defined Layout (exact `pages` OR semantic `knobs`/`switches`)
    // -------------------------------------------------------------------------

    function applyLayout(state, pluginSpec, layout, widgetInfo, options) {
        var Draft = getDraft()
        options = options || {}
        var externalKeys = options.externalKeys || {}
        var includeWidgets = options.includeWidgets !== false
        var mode = options.mode || 'next_empty'
        var areas = (widgetInfo && widgetInfo.areas) || []
        var paramBySym = indexPluginParams(pluginSpec)
        var widgetsIdx = indexPluginWidgets(pluginSpec, widgetInfo)

        var spanPages = Array.isArray(layout.pages) && layout.pages.length > 0 ? layout.pages.length : 1
        var basePage = 0
        if (state.pages > 0) {
            if (mode === 'next_empty') {
                var emptyP = findNextEmptyPage(state, spanPages)
                if (emptyP < 0) {
                    return { ok: false, reason: 'No empty page available for this ' + spanPages + '-page layout (try Fill or Replace on a specific page)' }
                }
                basePage = emptyP
            } else {
                basePage = Math.max(0, Math.min(state.pages - 1, options.targetPage || 0))
            }
        } else {
            basePage = null
        }

        var next = prepareTargetState(state, basePage, spanPages, mode, includeWidgets)
        var allowReplace = mode === 'replace'
        var placedBindings = []
        var placedWidgets = []
        var skipped = []

        if (Array.isArray(layout.pages) && layout.pages.length > 0) {
            // Exact device-specific layout
            for (var pIdx = 0; pIdx < layout.pages.length; pIdx++) {
                var pageDef = layout.pages[pIdx]
                var absPage = state.pages > 0 ? (basePage + pIdx) : null
                if (state.pages > 0 && absPage >= state.pages) {
                    skipped.push({ type: 'page', reason: 'Out of page range' })
                    continue
                }

                // Subpages (controls + subpage widgets)
                var subpages = Array.isArray(pageDef.subpages) ? pageDef.subpages : []
                for (var sIdx = 0; sIdx < subpages.length; sIdx++) {
                    var subDef = subpages[sIdx]
                    var controls = Array.isArray(subDef.controls) ? subDef.controls : []
                    for (var cIdx = 0; cIdx < controls.length; cIdx++) {
                        var ctrl = controls[cIdx]
                        var uri = resolveActuatorUri(next, ctrl.slot || ctrl.uri)
                        var param = paramBySym[ctrl.port]
                        if (!uri || !param) {
                            skipped.push({ type: 'control', port: ctrl.port, reason: !param ? 'Unknown port' : 'Unknown slot' })
                            continue
                        }
                        var res = tryPlaceControl(next, param, { uri: uri, page: absPage, subpage: sIdx }, ctrl, externalKeys, allowReplace)
                        if (res.ok) {
                            next = res.state
                            placedBindings.push(res.binding)
                        } else {
                            skipped.push({ type: 'control', port: ctrl.port, reason: res.reason })
                        }
                    }

                    if (includeWidgets && Array.isArray(subDef.widgets)) {
                        for (var wIdx = 0; wIdx < subDef.widgets.length; wIdx++) {
                            var wSpec = subDef.widgets[wIdx]
                            var wDecl = widgetsIdx.bySymbol[wSpec.symbol]
                            if (!wDecl) continue
                            var placed = placeWidgetIntoState(next, areas, pluginSpec.instance, wDecl, absPage, sIdx, wSpec.area, wSpec.prefer)
                            if (placed) placedWidgets.push(placed)
                            else skipped.push({ type: 'widget', symbol: wSpec.symbol, reason: 'No free area' })
                        }
                    }
                }

                // Page-level controls & switches
                var pageControls = []
                if (Array.isArray(pageDef.controls)) pageControls = pageControls.concat(pageDef.controls)
                if (Array.isArray(pageDef.switches)) pageControls = pageControls.concat(pageDef.switches)
                for (var swIdx = 0; swIdx < pageControls.length; swIdx++) {
                    var sw = pageControls[swIdx]
                    var swUri = resolveActuatorUri(next, sw.slot || sw.uri)
                    var swParam = paramBySym[sw.port]
                    if (!swUri || !swParam) {
                        skipped.push({ type: 'control', port: sw.port, reason: !swParam ? 'Unknown port' : 'Unknown slot' })
                        continue
                    }
                    var swSub = sw.subpage !== undefined ? sw.subpage : (next.hasSubpages ? 0 : null)
                    var swRes = tryPlaceControl(next, swParam, { uri: swUri, page: absPage, subpage: swSub }, sw, externalKeys, allowReplace)
                    if (swRes.ok) {
                        next = swRes.state
                        placedBindings.push(swRes.binding)
                    } else {
                        skipped.push({ type: 'control', port: sw.port, reason: swRes.reason })
                    }
                }

                // Page-level widgets
                if (includeWidgets && Array.isArray(pageDef.widgets)) {
                    for (var pwIdx = 0; pwIdx < pageDef.widgets.length; pwIdx++) {
                        var pwSpec = pageDef.widgets[pwIdx]
                        var pwDecl = widgetsIdx.bySymbol[pwSpec.symbol]
                        if (!pwDecl) continue
                        var pwPlaced = placeWidgetIntoState(next, areas, pluginSpec.instance, pwDecl, absPage, pwSpec.subpage !== undefined ? pwSpec.subpage : 0, pwSpec.area, pwSpec.prefer)
                        if (pwPlaced) placedWidgets.push(pwPlaced)
                        else skipped.push({ type: 'widget', symbol: pwSpec.symbol, reason: 'No free area' })
                    }
                }
            }
        } else {
            // Device-agnostic semantic layout (`knobs` / `switches` / `widgets`)
            var cls = classifyActuators(next)
            var absP = state.pages > 0 ? basePage : null

            // 1. Switches
            var swList = Array.isArray(layout.switches) ? layout.switches : []
            var swSlots = buildActuatorSlotSequence(next, cls.switches, absP, 1)
            var swCursor = 0
            for (var s = 0; s < swList.length; s++) {
                var swSpec = typeof swList[s] === 'string' ? { port: swList[s] } : swList[s]
                var sp = paramBySym[swSpec.port]
                if (!sp) continue
                var assignedSw = false
                while (swCursor < swSlots.length) {
                    var candSlot = swSlots[swCursor++]
                    var sr = tryPlaceControl(next, sp, candSlot, swSpec, externalKeys, allowReplace)
                    if (sr.ok) {
                        next = sr.state
                        placedBindings.push(sr.binding)
                        assignedSw = true
                        break
                    }
                }
                if (!assignedSw) skipped.push({ type: 'control', port: swSpec.port, reason: 'No free switch slot' })
            }

            // 2. Knobs (supports flat list OR grouped-by-subpage list of lists)
            var rawKnobs = Array.isArray(layout.knobs) ? layout.knobs : []
            var knobGroups = (rawKnobs.length > 0 && Array.isArray(rawKnobs[0])) ? rawKnobs : [rawKnobs]
            var subCursor = 0
            for (var g = 0; g < knobGroups.length; g++) {
                var grpItems = knobGroups[g]
                var kIdx = 0
                for (var ki = 0; ki < grpItems.length; ki++) {
                    var kSpec = typeof grpItems[ki] === 'string' ? { port: grpItems[ki] } : grpItems[ki]
                    var kp = paramBySym[kSpec.port]
                    if (!kp) continue
                    var placedK = false
                    while (!placedK && cls.knobs.length > 0) {
                        if (next.pages > 0 && cls.knobsSubpages) {
                            if (subCursor >= next.subpageCount) break
                            if (kIdx >= cls.knobs.length) {
                                subCursor++
                                kIdx = 0
                                if (subCursor >= next.subpageCount) break
                            }
                            var act = cls.knobs[kIdx++]
                            var kr = tryPlaceControl(next, kp, { uri: act.uri, page: absP, subpage: subCursor }, kSpec, externalKeys, allowReplace)
                            if (kr.ok) {
                                next = kr.state
                                placedBindings.push(kr.binding)
                                placedK = true
                            }
                        } else {
                            if (kIdx >= cls.knobs.length) break
                            var actNoSub = cls.knobs[kIdx++]
                            var kr2 = tryPlaceControl(next, kp, { uri: actNoSub.uri, page: absP, subpage: next.hasSubpages ? 0 : null }, kSpec, externalKeys, allowReplace)
                            if (kr2.ok) {
                                next = kr2.state
                                placedBindings.push(kr2.binding)
                                placedK = true
                            }
                        }
                    }
                    if (!placedK) skipped.push({ type: 'control', port: kSpec.port, reason: 'No free knob slot' })
                }
                if (next.pages > 0 && cls.knobsSubpages && kIdx > 0) {
                    subCursor++
                }
            }

            // 3. Semantic widgets
            if (includeWidgets && Array.isArray(layout.widgets)) {
                for (var wi = 0; wi < layout.widgets.length; wi++) {
                    var ws = typeof layout.widgets[wi] === 'string' ? { symbol: layout.widgets[wi] } : layout.widgets[wi]
                    var wd = widgetsIdx.bySymbol[ws.symbol]
                    if (!wd) continue
                    var sub = ws.subpage !== undefined ? ws.subpage : 0
                    var wPlaced = placeWidgetIntoState(next, areas, pluginSpec.instance, wd, absP || 0, sub, ws.area, ws.prefer)
                    if (wPlaced) placedWidgets.push(wPlaced)
                }
            }
        }

        if (placedBindings.length === 0 && placedWidgets.length === 0) {
            return { ok: false, reason: 'Nothing could be placed (slots may be occupied or ports incompatible)' }
        }

        return {
            ok: true,
            state: next,
            targetPage: basePage,
            placedBindings: placedBindings,
            placedWidgets: placedWidgets,
            skipped: skipped,
        }
    }

    // -------------------------------------------------------------------------
    // 2. Zero-Config Heuristic Auto-Assigner (Bindings + Display Widgets)
    // -------------------------------------------------------------------------

    function buildActuatorSlotSequence(state, actuators, startPage, maxPages) {
        var Draft = getDraft()
        var slots = []
        if (state.pages === 0) {
            for (var i = 0; i < actuators.length; i++) {
                var act = actuators[i]
                var cap = act.max_assigns || 1
                for (var c = 0; c < cap; c++) {
                    slots.push({ uri: act.uri, page: null, subpage: null })
                }
            }
            return slots
        }
        var endPage = Math.min(state.pages, startPage + maxPages)
        for (var p = startPage; p < endPage; p++) {
            var anySub = actuators.some(function (a) { return Draft.actuatorHasSubpages(a) })
            var subCount = anySub ? state.subpageCount : 1
            for (var s = 0; s < subCount; s++) {
                for (var a = 0; a < actuators.length; a++) {
                    var actP = actuators[a]
                    if (s > 0 && !Draft.actuatorHasSubpages(actP)) continue
                    slots.push({
                        uri: actP.uri,
                        page: p,
                        subpage: Draft.actuatorHasSubpages(actP) ? s : (state.hasSubpages ? 0 : null),
                    })
                }
            }
        }
        return slots
    }

    function isSwitchParam(param) {
        if (!param || !param.port) return false
        if (param.symbol === ':bypass') return true
        var props = param.port.properties || []
        return props.indexOf('trigger') >= 0 ||
               props.indexOf('toggled') >= 0 ||
               props.indexOf('tapTempo') >= 0
    }

    function autoAssignHeuristic(state, pluginSpec, widgetInfo, options) {
        var Draft = getDraft()
        options = options || {}
        var includeBypass = options.includeBypass !== false
        var includePresets = !!options.includePresets
        var includeWidgets = options.includeWidgets !== false
        var spanPages = options.spanPages ? Math.max(1, state.pages || 1) : 1
        var mode = options.mode || 'next_empty'
        var externalKeys = options.externalKeys || {}
        var areas = (widgetInfo && widgetInfo.areas) || []
        var widgetsIdx = indexPluginWidgets(pluginSpec, widgetInfo)

        // Partition plugin parameters into switches vs knobs
        var switchParams = []
        var knobParams = []
        var params = (pluginSpec && pluginSpec.params) || []

        for (var i = 0; i < params.length; i++) {
            var p = params[i]
            if (externalKeys[p.key]) continue
            if (p.symbol === ':bypass') {
                if (includeBypass) switchParams.push(p)
                continue
            }
            if (p.symbol === ':presets') {
                if (includePresets) knobParams.push(p)
                continue
            }
            if (isSwitchParam(p)) {
                switchParams.push(p)
            } else {
                knobParams.push(p)
            }
        }

        // Determine target starting page
        var cap = countSinglePageCapacity(state)
        var neededPages = 1
        if (options.spanPages && state.pages > 0 && cap.knobsPerPage > 0) {
            neededPages = Math.min(state.pages, Math.max(1, Math.ceil(knobParams.length / cap.knobsPerPage)))
        }
        var basePage = 0
        if (state.pages > 0) {
            if (mode === 'next_empty') {
                var emptyP = findNextEmptyPage(state, neededPages)
                if (emptyP < 0) emptyP = findNextEmptyPage(state, 1)
                if (emptyP < 0) {
                    return { ok: false, reason: 'No empty page available (choose Fill or Replace on a specific page)' }
                }
                basePage = emptyP
            } else {
                basePage = Math.max(0, Math.min(state.pages - 1, options.targetPage || 0))
            }
        } else {
            basePage = null
        }

        var maxPagesToUse = options.spanPages ? (state.pages > 0 ? state.pages - basePage : 1) : 1
        var next = prepareTargetState(state, basePage, neededPages, mode, includeWidgets)
        var allowReplace = mode === 'replace'
        var cls = classifyActuators(next)
        var placedBindings = []
        var placedWidgets = []
        var skipped = []
        var portLocation = {} // symbol -> { page, subpage }

        // 1. Place switches on footswitches / buttons first; overflow triggers/toggles to knobs if needed
        var swSlots = buildActuatorSlotSequence(next, cls.switches, basePage || 0, maxPagesToUse)
        var swCursor = 0
        var overflowSwitches = []
        for (var s = 0; s < switchParams.length; s++) {
            var sp = switchParams[s]
            var placedSw = false
            while (swCursor < swSlots.length) {
                var slot = swSlots[swCursor++]
                var res = tryPlaceControl(next, sp, slot, null, externalKeys, allowReplace)
                if (res.ok) {
                    next = res.state
                    placedBindings.push(res.binding)
                    portLocation[sp.symbol] = { page: res.binding.page, subpage: res.binding.subpage }
                    placedSw = true
                    break
                }
            }
            if (!placedSw) {
                overflowSwitches.push(sp)
            }
        }

        // 2. Group knob params by LV2 port group (`port.group`) if present
        var allKnobParams = knobParams.concat(overflowSwitches)
        var groupsOrder = []
        var groupsMap = {}
        for (var k = 0; k < allKnobParams.length; k++) {
            var kp = allKnobParams[k]
            var grpId = (kp.port && kp.port.group) ? String(kp.port.group) : '__ungrouped__'
            if (!groupsMap[grpId]) {
                groupsMap[grpId] = []
                groupsOrder.push(grpId)
            }
            groupsMap[grpId].push(kp)
        }

        // Only split subpages by LV2 port group if there are multiple real groups and they fit nicely
        var useGroupSubpages = next.pages > 0 && cls.knobsSubpages && groupsOrder.length > 1 && groupsOrder.length <= next.subpageCount * maxPagesToUse

        if (useGroupSubpages) {
            var curPage = basePage
            var curSub = 0
            for (var gi = 0; gi < groupsOrder.length; gi++) {
                var gParams = groupsMap[groupsOrder[gi]]
                var kSlotIdx = 0
                for (var gp = 0; gp < gParams.length; gp++) {
                    var item = gParams[gp]
                    var done = false
                    while (!done && curPage < basePage + maxPagesToUse && curPage < next.pages) {
                        if (kSlotIdx >= cls.knobs.length) {
                            kSlotIdx = 0
                            curSub++
                            if (curSub >= next.subpageCount) {
                                curSub = 0
                                curPage++
                                if (curPage >= basePage + maxPagesToUse || curPage >= next.pages) break
                            }
                        }
                        var act = cls.knobs[kSlotIdx++]
                        var kr = tryPlaceControl(next, item, { uri: act.uri, page: curPage, subpage: curSub }, null, externalKeys, allowReplace)
                        if (kr.ok) {
                            next = kr.state
                            placedBindings.push(kr.binding)
                            portLocation[item.symbol] = { page: kr.binding.page, subpage: kr.binding.subpage }
                            done = true
                        }
                    }
                    if (!done) skipped.push({ type: 'control', port: item.symbol, reason: 'Page full' })
                }
                // Advance to next subpage for next port group
                if (kSlotIdx > 0) {
                    curSub++
                    if (curSub >= next.subpageCount) {
                        curSub = 0
                        curPage++
                    }
                }
            }
        } else {
            var knobSlots = buildActuatorSlotSequence(next, cls.knobs, basePage || 0, maxPagesToUse)
            var kCursor = 0
            for (var ki = 0; ki < allKnobParams.length; ki++) {
                var kParam = allKnobParams[ki]
                var placedK = false
                while (kCursor < knobSlots.length) {
                    var kSlot = knobSlots[kCursor++]
                    var kres = tryPlaceControl(next, kParam, kSlot, null, externalKeys, allowReplace)
                    if (kres.ok) {
                        next = kres.state
                        placedBindings.push(kres.binding)
                        portLocation[kParam.symbol] = { page: kres.binding.page, subpage: kres.binding.subpage }
                        placedK = true
                        break
                    }
                }
                if (!placedK) skipped.push({ type: 'control', port: kParam.symbol, reason: 'Page full' })
            }
        }

        // 3. Auto-place plugin's HMI Display Widgets onto the same page/subpage(s)
        if (includeWidgets && next.widgets && areas.length > 0 && widgetsIdx.list.length > 0) {
            var usedPages = []
            for (var pb = 0; pb < placedBindings.length; pb++) {
                var pg = placedBindings[pb].page
                if (pg != null && usedPages.indexOf(pg) < 0) usedPages.push(pg)
            }
            if (usedPages.length === 0) usedPages.push(basePage || 0)

            for (var wi = 0; wi < widgetsIdx.list.length; wi++) {
                var wDecl = widgetsIdx.list[wi]
                // Pick the (page, subpage) where the widget's suggestedPorts landed (if any)
                var preferredSpots = []
                var sug = wDecl.suggestedPorts || []
                for (var spIdx = 0; spIdx < sug.length; spIdx++) {
                    var loc = portLocation[sug[spIdx]]
                    if (loc && loc.page != null) {
                        preferredSpots.push({ page: loc.page, subpage: loc.subpage != null ? loc.subpage : 0 })
                    }
                }
                // Fallback: try every subpage on the pages we placed bindings on
                for (var up = 0; up < usedPages.length; up++) {
                    var sc = next.hasSubpages ? next.subpageCount : 1
                    for (var sub = 0; sub < sc; sub++) {
                        preferredSpots.push({ page: usedPages[up], subpage: sub })
                    }
                }

                var wPlaced = null
                for (var spotIdx = 0; spotIdx < preferredSpots.length; spotIdx++) {
                    var spot = preferredSpots[spotIdx]
                    wPlaced = placeWidgetIntoState(next, areas, pluginSpec.instance, wDecl, spot.page, spot.subpage, null, 'natural')
                    if (wPlaced) break
                }
                if (wPlaced) {
                    placedWidgets.push(wPlaced)
                } else {
                    skipped.push({ type: 'widget', symbol: wDecl.symbol, reason: 'No free display area' })
                }
            }
        }

        if (placedBindings.length === 0 && placedWidgets.length === 0) {
            return { ok: false, reason: 'No free slots available to assign parameters or display widgets' }
        }

        return {
            ok: true,
            state: next,
            targetPage: basePage,
            placedBindings: placedBindings,
            placedWidgets: placedWidgets,
            skipped: skipped,
        }
    }

    return {
        findNextEmptyPage: findNextEmptyPage,
        countSinglePageCapacity: countSinglePageCapacity,
        applyLayout: applyLayout,
        autoAssignHeuristic: autoAssignHeuristic,
    }
})()

if (typeof module !== 'undefined' && module.exports) {
    module.exports = BindingsAutoAssign
}
