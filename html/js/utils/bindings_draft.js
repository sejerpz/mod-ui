// SPDX-FileCopyrightText: 2012-2026 MOD Audio UG
// SPDX-License-Identifier: AGPL-3.0-or-later

// Pure draft state & operations for the Bindings Manager.
// Zero DOM dependencies so Node.js tests can verify every move, swap, page/subpage
// reorder, group conflict, compatibility check, widget co-movement, and undo/redo step.

var BindingsDraft = (function () {

    var kTapTempoUnits = ['bpm']

    function clone(obj) {
        return obj == null ? obj : JSON.parse(JSON.stringify(obj))
    }

    function toInt(value, fallback) {
        if (value === null || value === undefined || value === '') {
            return fallback
        }
        var n = parseInt(value, 10)
        return isNaN(n) ? fallback : n
    }

    function actuatorHasSubpages(act) {
        return !!(act && Array.isArray(act.subpages) && act.subpages.length > 0)
    }

    function hasAnySubpages(actuators) {
        for (var i = 0; i < actuators.length; i++) {
            if (actuatorHasSubpages(actuators[i])) {
                return true
            }
        }
        return false
    }

    function subpageList(actuators) {
        for (var i = 0; i < actuators.length; i++) {
            if (actuatorHasSubpages(actuators[i])) {
                return actuators[i].subpages.slice()
            }
        }
        return []
    }

    function shortSubpageLabel(name, index) {
        if (!name) {
            var romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
            return 'Subpage ' + (romans[index] || (index + 1))
        }
        // Strip legacy "Endless Knobs - " prefix if present so the header stays compact
        var dash = name.indexOf(' - ')
        if (dash >= 0) {
            return name.slice(dash + 3)
        }
        return name
    }

    function indexActuators(list) {
        var hmi = []
        var byUri = {}
        for (var i = 0; i < (list || []).length; i++) {
            var act = list[i]
            if (!act || !act.uri || act.uri.indexOf('/hmi/') !== 0) {
                continue
            }
            hmi.push(act)
            byUri[act.uri] = act
        }
        return { list: hmi, byUri: byUri }
    }

    function normalizeSubpage(act, subpage, deviceHasSubpages) {
        if (!deviceHasSubpages) {
            return null
        }
        if (actuatorHasSubpages(act)) {
            var n = toInt(subpage, 0)
            if (n < 0) n = 0
            if (n >= act.subpages.length) n = act.subpages.length - 1
            return n
        }
        return 0
    }

    function normalizePage(page, pagesCount) {
        if (!pagesCount || pagesCount <= 0) {
            return null
        }
        var p = toInt(page, 0)
        if (p < 0) p = 0
        if (p >= pagesCount) p = pagesCount - 1
        return p
    }

    // Exact match to HardwareManager.availableAddressingTypes
    function availableAddressingTypes(port, tempo) {
        if (tempo) {
            return ['enumeration']
        }
        if (!port) {
            return []
        }
        var available = []
        var properties = port.properties || []

        if (properties.indexOf('trigger') >= 0) {
            available.push('trigger')
        } else if (properties.indexOf('enumeration') >= 0) {
            available.push('enumeration')
        } else if (properties.indexOf('toggled') >= 0) {
            available.push('toggled')
        } else if (properties.indexOf('integer') >= 0) {
            available.push('integer')
        } else {
            available.push('float')
        }

        if (properties.indexOf('logarithmic') >= 0) {
            available.push('logarithmic')
        }
        if (port.symbol === ':bpm' &&
            properties.indexOf('tapTempo') >= 0 &&
            port.units && port.units.symbol &&
            kTapTempoUnits.indexOf(port.units.symbol.toLowerCase()) >= 0) {
            available.push('taptempo')
        }
        if (port.scalePoints && port.scalePoints.length >= 2) {
            available.push('scalepoints')
        }
        if (port.symbol === ':bypass') {
            available.push('bypass')
        }
        return available
    }

    function isCompatible(port, actuator, tempo) {
        if (!port || !actuator || !actuator.modes) {
            return false
        }
        var types = availableAddressingTypes(port, !!tempo)
        var modes = actuator.modes
        for (var i = 0; i < types.length; i++) {
            if (modes.indexOf(':' + types[i] + ':') >= 0) {
                return true
            }
        }
        return false
    }

    function defaultSteps(port, actuator) {
        if (!port) {
            return 33
        }
        var props = port.properties || []
        if (props.indexOf('enumeration') >= 0) {
            return Math.max(1, (port.scalePoints ? port.scalePoints.length : 1) - 1)
        }
        if (props.indexOf('integer') >= 0) {
            var r = port.ranges || { minimum: 0, maximum: 1 }
            return Math.max(1, Math.round(r.maximum - r.minimum))
        }
        if (props.indexOf('toggled') >= 0 || props.indexOf('trigger') >= 0) {
            return 1
        }
        if (port.rangeSteps) {
            return port.rangeSteps
        }
        var steps = (actuator && actuator.steps) || []
        if (steps.length === 1) return steps[0]
        if (steps.length === 2) return steps[0]
        if (steps.length === 3) return steps[1]
        return 33
    }

    function portSupportsSensitivity(port) {
        if (!port) return false
        var props = port.properties || []
        if (props.indexOf('integer') >= 0) return false
        if (props.indexOf('toggled') >= 0) return false
        if (props.indexOf('trigger') >= 0) return false
        if (props.indexOf('enumeration') >= 0) return false
        if (port.symbol === ':bypass' || port.symbol === ':presets') return false
        return true
    }

    function actuatorSupportsMomentary(actuator, port) {
        if (!actuator || !port || !actuator.modes) return false
        var props = port.properties || []
        return actuator.modes.indexOf(':momentarytoggle:') >= 0 &&
               props.indexOf('enumeration') < 0 &&
               props.indexOf('tapTempo') < 0 &&
               props.indexOf('trigger') < 0
    }

    function actuatorSupportsColoured(actuator, port) {
        if (!actuator || !port || !actuator.modes) return false
        var props = port.properties || []
        return actuator.modes.indexOf(':colouredlist:') >= 0 &&
               props.indexOf('enumeration') >= 0
    }

    function defaultMomentary(actuator, port) {
        if (!actuatorSupportsMomentary(actuator, port)) {
            return 0
        }
        var props = port.properties || []
        if (props.indexOf('preferMomentaryOffByDefault') >= 0) return 2
        if (props.indexOf('preferMomentaryOnByDefault') >= 0) return 1
        return 0
    }

    function defaultColoured(actuator, port) {
        if (!actuatorSupportsColoured(actuator, port)) {
            return false
        }
        var props = port.properties || []
        return props.indexOf('preferColouredListByDefault') >= 0
    }

    function defaultLabel(param) {
        if (!param) return ''
        if (param.symbol === ':bypass' || param.symbol === ':presets') {
            return param.pluginLabel || param.instance
        }
        return (param.port && (param.port.shortName || param.port.name)) || param.symbol
    }

    function create(config) {
        var indexed = indexActuators(config.actuators)
        var pages = Math.max(0, toInt(config.pages, 0))
        var hasSub = hasAnySubpages(indexed.list)
        var subNames = subpageList(indexed.list)

        var bindings = []
        var rawBindings = config.bindings || []
        for (var i = 0; i < rawBindings.length; i++) {
            var b = rawBindings[i]
            var act = indexed.byUri[b.uri]
            if (!act) {
                continue
            }
            var page = normalizePage(b.page, pages)
            var subpage = normalizeSubpage(act, b.subpage, hasSub)
            bindings.push({
                key: b.key || (b.instance + '/' + b.symbol),
                instance: b.instance,
                symbol: b.symbol,
                uri: b.uri,
                page: page,
                subpage: subpage,
                label: b.label || b.symbol,
                minimum: Number(b.minimum),
                maximum: Number(b.maximum),
                steps: toInt(b.steps, 33),
                tempo: !!b.tempo,
                dividers: b.dividers !== undefined ? b.dividers : null,
                feedback: b.feedback === false ? false : true,
                coloured: !!b.coloured,
                momentary: toInt(b.momentary, 0),
                group: act.actuator_group ? act.uri : null,
            })
        }

        var widgets = config.widgets ? clone(config.widgets) : null

        return {
            pages: pages,
            hasSubpages: hasSub,
            subpageNames: subNames,
            subpageCount: subNames.length,
            actuators: indexed.list,
            actuatorsByUri: indexed.byUri,
            bindings: bindings,
            widgets: widgets,
        }
    }

    function cloneState(state) {
        return {
            pages: state.pages,
            hasSubpages: state.hasSubpages,
            subpageNames: state.subpageNames,
            subpageCount: state.subpageCount,
            actuators: state.actuators,
            actuatorsByUri: state.actuatorsByUri,
            bindings: clone(state.bindings),
            widgets: state.widgets ? clone(state.widgets) : null,
        }
    }

    function findByKey(state, key) {
        for (var i = 0; i < state.bindings.length; i++) {
            if (state.bindings[i].key === key) {
                return state.bindings[i]
            }
        }
        return null
    }

    function findAtSlot(state, uri, page, subpage) {
        var act = state.actuatorsByUri[uri]
        if (!act) return null
        var p = normalizePage(page, state.pages)
        var s = normalizeSubpage(act, subpage, state.hasSubpages)
        for (var i = 0; i < state.bindings.length; i++) {
            var b = state.bindings[i]
            if (b.uri === uri && b.page === p && b.subpage === s) {
                return b
            }
        }
        return null
    }

    function findAllForActuator(state, uri) {
        var out = []
        for (var i = 0; i < state.bindings.length; i++) {
            if (state.bindings[i].uri === uri) {
                out.push(state.bindings[i])
            }
        }
        return out
    }

    // On a device with subpage_fallback (e.g. footswitches B/C with footswitch subpages),
    // an empty slot on subpage > 0 falls back to the binding on subpage 0 of the same page.
    function findFallback(state, uri, page, subpage) {
        var act = state.actuatorsByUri[uri]
        if (!act || !act.subpage_fallback || !state.pages) {
            return null
        }
        var p = normalizePage(page, state.pages)
        var s = normalizeSubpage(act, subpage, state.hasSubpages)
        if (!s || s === 0) {
            return null
        }
        if (findAtSlot(state, uri, p, s)) {
            return null
        }
        // Check direct binding on subpage 0
        var direct = findAtSlot(state, uri, p, 0)
        if (direct) {
            return direct
        }
        // Check group binding on subpage 0 containing this actuator
        for (var i = 0; i < state.bindings.length; i++) {
            var b = state.bindings[i]
            if (b.page !== p) continue
            var bAct = state.actuatorsByUri[b.uri]
            if (bAct && bAct.actuator_group && bAct.actuator_group.indexOf(uri) >= 0) {
                if (!actuatorHasSubpages(bAct) || b.subpage === 0) {
                    return b
                }
            }
        }
        return null
    }

    // Returns array of bindings that conflict with placing a binding on (uri, page, subpage)
    // due to actuator group / member relationships (excluding any keys in ignoreKeys).
    function getGroupConflicts(state, uri, page, subpage, ignoreKeys) {
        var act = state.actuatorsByUri[uri]
        if (!act) return []
        var ignore = {}
        for (var k = 0; k < (ignoreKeys || []).length; k++) {
            ignore[ignoreKeys[k]] = true
        }
        var p = normalizePage(page, state.pages)
        var s = normalizeSubpage(act, subpage, state.hasSubpages)
        var actHasSub = actuatorHasSubpages(act)
        var conflicts = []

        for (var i = 0; i < state.bindings.length; i++) {
            var b = state.bindings[i]
            if (ignore[b.key]) continue
            if (state.pages > 0 && b.page !== p) continue

            var otherAct = state.actuatorsByUri[b.uri]
            if (!otherAct) continue

            var isMemberConflict = false
            if (act.actuator_group && !otherAct.actuator_group) {
                // Placing a group: conflicts with any of its member actuators
                isMemberConflict = act.actuator_group.indexOf(b.uri) >= 0
            } else if (!act.actuator_group && otherAct.actuator_group) {
                // Placing a member: conflicts with any group containing it
                isMemberConflict = otherAct.actuator_group.indexOf(uri) >= 0
            } else if (act.actuator_group && otherAct.actuator_group && b.uri !== uri) {
                // Two distinct groups with intersecting members
                for (var m = 0; m < act.actuator_group.length; m++) {
                    if (otherAct.actuator_group.indexOf(act.actuator_group[m]) >= 0) {
                        isMemberConflict = true
                        break
                    }
                }
            }

            if (!isMemberConflict) continue

            // Subpage overlap check: if either side has no subpages, it spans all subpages of the page
            if (state.pages > 0 && state.hasSubpages) {
                var otherHasSub = actuatorHasSubpages(otherAct)
                if (actHasSub && otherHasSub && b.subpage !== s) {
                    continue
                }
            }

            conflicts.push(b)
        }
        return conflicts
    }

    function adaptBindingToActuator(binding, port, newActuator) {
        var next = clone(binding)
        next.uri = newActuator.uri
        next.group = newActuator.actuator_group ? newActuator.uri : null
        next.feedback = newActuator.feedback === false ? false : true

        if (port) {
            if (!actuatorSupportsMomentary(newActuator, port)) {
                next.momentary = 0
            }
            if (!actuatorSupportsColoured(newActuator, port)) {
                next.coloured = false
            }
            // If moving to an actuator with sensitivity steps from one without (e.g. footswitch -> knob),
            // make sure continuous float ports get a valid step count.
            if (portSupportsSensitivity(port) && newActuator.steps && newActuator.steps.length > 0) {
                if (newActuator.steps.indexOf(next.steps) < 0 && !port.rangeSteps) {
                    next.steps = defaultSteps(port, newActuator)
                }
            }
        }
        return next
    }

    function canDropBinding(state, fromKey, targetSlot, portLookup) {
        var from = findByKey(state, fromKey)
        if (!from) {
            return { ok: false, reason: 'Binding not found' }
        }
        var toAct = state.actuatorsByUri[targetSlot.uri]
        if (!toAct) {
            return { ok: false, reason: 'Unknown actuator' }
        }

        var toPage = normalizePage(targetSlot.page, state.pages)
        var toSub = normalizeSubpage(toAct, targetSlot.subpage, state.hasSubpages)

        if (from.uri === toAct.uri && from.page === toPage && from.subpage === toSub) {
            return { ok: false, reason: 'Same slot' }
        }

        var fromPort = portLookup ? portLookup(from.instance, from.symbol) : null
        if (fromPort && !isCompatible(fromPort, toAct, from.tempo)) {
            return { ok: false, reason: (from.label || from.symbol) + ' is not compatible with ' + (toAct.name || toAct.uri) }
        }

        // Non-paged device (e.g. Duo): check max_assigns
        if (state.pages === 0) {
            var existing = findAllForActuator(state, toAct.uri)
            if (from.uri !== toAct.uri && toAct.max_assigns && existing.length >= toAct.max_assigns) {
                return { ok: false, reason: (toAct.name || toAct.uri) + ' is full' }
            }
            var gConflicts = getGroupConflicts(state, toAct.uri, null, null, [fromKey])
            if (gConflicts.length > 0) {
                return { ok: false, reason: 'Conflicts with ' + gConflicts[0].label }
            }
            return { ok: true, mode: 'move' }
        }

        var occupant = findAtSlot(state, toAct.uri, toPage, toSub)
        if (!occupant) {
            var conflicts = getGroupConflicts(state, toAct.uri, toPage, toSub, [fromKey])
            if (conflicts.length > 0) {
                return { ok: false, reason: 'Blocked by ' + conflicts[0].label }
            }
            return { ok: true, mode: 'move' }
        }

        // Occupied: check if atomic swap (from <-> occupant) is valid
        var fromAct = state.actuatorsByUri[from.uri]
        var occPort = portLookup ? portLookup(occupant.instance, occupant.symbol) : null
        if (occPort && !isCompatible(occPort, fromAct, occupant.tempo)) {
            return {
                ok: false,
                reason: 'Cannot swap: ' + (occupant.label || occupant.symbol) + ' cannot move to ' + (fromAct.name || fromAct.uri)
            }
        }

        var ignoreBoth = [fromKey, occupant.key]
        var conflictsTo = getGroupConflicts(state, toAct.uri, toPage, toSub, ignoreBoth)
        if (conflictsTo.length > 0) {
            return { ok: false, reason: 'Blocked by ' + conflictsTo[0].label }
        }
        var conflictsFrom = getGroupConflicts(state, fromAct.uri, from.page, from.subpage, ignoreBoth)
        if (conflictsFrom.length > 0) {
            return { ok: false, reason: 'Blocked by ' + conflictsFrom[0].label }
        }

        return { ok: true, mode: 'swap', occupant: occupant }
    }

    function moveOrSwap(state, fromKey, targetSlot, portLookup) {
        var check = canDropBinding(state, fromKey, targetSlot, portLookup)
        if (!check.ok) {
            return { ok: false, reason: check.reason }
        }

        var next = cloneState(state)
        var fromIdx = -1
        var occIdx = -1
        for (var i = 0; i < next.bindings.length; i++) {
            if (next.bindings[i].key === fromKey) fromIdx = i
            if (check.occupant && next.bindings[i].key === check.occupant.key) occIdx = i
        }

        var from = next.bindings[fromIdx]
        var toAct = next.actuatorsByUri[targetSlot.uri]
        var toPage = normalizePage(targetSlot.page, next.pages)
        var toSub = normalizeSubpage(toAct, targetSlot.subpage, next.hasSubpages)

        var oldSlot = { uri: from.uri, page: from.page, subpage: from.subpage }
        var fromPort = portLookup ? portLookup(from.instance, from.symbol) : null

        var updatedFrom = adaptBindingToActuator(from, fromPort, toAct)
        updatedFrom.page = toPage
        updatedFrom.subpage = toSub
        next.bindings[fromIdx] = updatedFrom

        if (check.mode === 'swap' && occIdx >= 0) {
            var occ = next.bindings[occIdx]
            var fromAct = next.actuatorsByUri[oldSlot.uri]
            var occPort = portLookup ? portLookup(occ.instance, occ.symbol) : null
            var updatedOcc = adaptBindingToActuator(occ, occPort, fromAct)
            updatedOcc.page = oldSlot.page
            updatedOcc.subpage = normalizeSubpage(fromAct, oldSlot.subpage, next.hasSubpages)
            next.bindings[occIdx] = updatedOcc
            return { ok: true, state: next, mode: 'swap', swappedKey: occ.key }
        }

        return { ok: true, state: next, mode: 'move' }
    }

    function canDropParam(state, param, targetSlot) {
        if (!param || !param.port) {
            return { ok: false, reason: 'Invalid parameter' }
        }
        var act = state.actuatorsByUri[targetSlot.uri]
        if (!act) {
            return { ok: false, reason: 'Unknown actuator' }
        }
        if (!isCompatible(param.port, act, false)) {
            return { ok: false, reason: (param.port.name || param.symbol) + ' is not compatible with ' + (act.name || act.uri) }
        }
        var key = param.instance + '/' + param.symbol
        var existing = findByKey(state, key)
        var page = normalizePage(targetSlot.page, state.pages)
        var sub = normalizeSubpage(act, targetSlot.subpage, state.hasSubpages)

        if (existing && existing.uri === act.uri && existing.page === page && existing.subpage === sub) {
            return { ok: false, reason: 'Already assigned here' }
        }

        if (state.pages === 0) {
            var list = findAllForActuator(state, act.uri)
            if ((!existing || existing.uri !== act.uri) && act.max_assigns && list.length >= act.max_assigns) {
                return { ok: false, reason: (act.name || act.uri) + ' is full' }
            }
            var gConflicts = getGroupConflicts(state, act.uri, null, null, existing ? [key] : [])
            return { ok: true, mode: gConflicts.length > 0 ? 'replace' : (existing ? 'move' : 'assign') }
        }

        var occupant = findAtSlot(state, act.uri, page, sub)
        var conflicts = getGroupConflicts(state, act.uri, page, sub, existing ? [key] : [])
        if (occupant || conflicts.length > 0) {
            return { ok: true, mode: 'replace', occupant: occupant || conflicts[0] }
        }
        return { ok: true, mode: existing ? 'move' : 'assign' }
    }

    function assign(state, param, targetSlot, options) {
        options = options || {}
        var check = canDropParam(state, param, targetSlot)
        if (!check.ok) {
            return { ok: false, reason: check.reason }
        }
        if (check.mode === 'replace' && options.replace === false) {
            return { ok: false, reason: 'Slot is occupied' }
        }

        var next = cloneState(state)
        var act = next.actuatorsByUri[targetSlot.uri]
        var page = normalizePage(targetSlot.page, next.pages)
        var sub = normalizeSubpage(act, targetSlot.subpage, next.hasSubpages)
        var key = param.instance + '/' + param.symbol
        var replaced = []

        // Remove any occupant at the target slot and any conflicting group/member bindings
        var occupant = next.pages > 0 ? findAtSlot(next, act.uri, page, sub) : null
        var conflicts = getGroupConflicts(next, act.uri, page, sub, [key])
        var toRemove = {}
        if (occupant && occupant.key !== key) {
            toRemove[occupant.key] = true
            replaced.push(occupant)
        }
        for (var c = 0; c < conflicts.length; c++) {
            if (!toRemove[conflicts[c].key]) {
                toRemove[conflicts[c].key] = true
                replaced.push(conflicts[c])
            }
        }
        if (Object.keys(toRemove).length > 0) {
            next.bindings = next.bindings.filter(function (b) { return !toRemove[b.key] })
        }

        // If this param is already bound elsewhere, preserve its custom settings when moving it
        var prevIdx = -1
        for (var i = 0; i < next.bindings.length; i++) {
            if (next.bindings[i].key === key) {
                prevIdx = i
                break
            }
        }

        var binding
        if (prevIdx >= 0) {
            binding = adaptBindingToActuator(next.bindings[prevIdx], param.port, act)
            binding.page = page
            binding.subpage = sub
            next.bindings[prevIdx] = binding
        } else {
            var ranges = (param.port && param.port.ranges) || { minimum: 0, maximum: 1 }
            binding = {
                key: key,
                instance: param.instance,
                symbol: param.symbol,
                uri: act.uri,
                page: page,
                subpage: sub,
                label: options.label || defaultLabel(param),
                minimum: options.minimum !== undefined ? Number(options.minimum) : Number(ranges.minimum),
                maximum: options.maximum !== undefined ? Number(options.maximum) : Number(ranges.maximum),
                steps: options.steps !== undefined ? toInt(options.steps, 33) : defaultSteps(param.port, act),
                tempo: !!options.tempo,
                dividers: options.dividers !== undefined ? options.dividers : null,
                feedback: act.feedback === false ? false : true,
                coloured: options.coloured !== undefined ? !!options.coloured : defaultColoured(act, param.port),
                momentary: options.momentary !== undefined ? toInt(options.momentary, 0) : defaultMomentary(act, param.port),
                group: act.actuator_group ? act.uri : null,
            }
            next.bindings.push(binding)
        }

        return { ok: true, state: next, binding: binding, replaced: replaced }
    }

    function unbind(state, key) {
        var next = cloneState(state)
        var before = next.bindings.length
        next.bindings = next.bindings.filter(function (b) { return b.key !== key })
        if (next.bindings.length === before) {
            return { ok: false, reason: 'Binding not found' }
        }
        return { ok: true, state: next }
    }

    function updateBinding(state, key, patch) {
        var next = cloneState(state)
        var target = findByKey(next, key)
        if (!target) {
            return { ok: false, reason: 'Binding not found' }
        }
        var minv = patch.minimum !== undefined ? Number(patch.minimum) : target.minimum
        var maxv = patch.maximum !== undefined ? Number(patch.maximum) : target.maximum
        if (!isNaN(minv) && !isNaN(maxv) && target.symbol !== ':presets' && minv >= maxv) {
            return { ok: false, reason: 'Minimum must be lower than maximum' }
        }
        if (patch.label !== undefined) target.label = String(patch.label)
        if (patch.minimum !== undefined) target.minimum = minv
        if (patch.maximum !== undefined) target.maximum = maxv
        if (patch.steps !== undefined) target.steps = toInt(patch.steps, target.steps)
        if (patch.tempo !== undefined) target.tempo = !!patch.tempo
        if (patch.dividers !== undefined) target.dividers = patch.dividers
        if (patch.coloured !== undefined) target.coloured = !!patch.coloured
        if (patch.momentary !== undefined) target.momentary = toInt(patch.momentary, 0)
        return { ok: true, state: next, binding: target }
    }

    function swapPages(state, pageA, pageB, moveWidgets) {
        if (state.pages <= 0) return { ok: false, reason: 'Device has no pages' }
        if (pageA === pageB || pageA < 0 || pageB < 0 || pageA >= state.pages || pageB >= state.pages) {
            return { ok: false, reason: 'Invalid page index' }
        }
        var next = cloneState(state)
        for (var i = 0; i < next.bindings.length; i++) {
            var b = next.bindings[i]
            if (b.page === pageA) b.page = pageB
            else if (b.page === pageB) b.page = pageA
        }
        if (moveWidgets !== false && next.widgets) {
            for (var w = 0; w < next.widgets.length; w++) {
                if (next.widgets[w].page === pageA) next.widgets[w].page = pageB
                else if (next.widgets[w].page === pageB) next.widgets[w].page = pageA
            }
        }
        return { ok: true, state: next }
    }

    // Reorder page `fromPage` to index `toPage`, shifting pages in between by +-1.
    function movePage(state, fromPage, toPage, moveWidgets) {
        if (state.pages <= 0) return { ok: false, reason: 'Device has no pages' }
        if (fromPage === toPage || fromPage < 0 || toPage < 0 || fromPage >= state.pages || toPage >= state.pages) {
            return { ok: false, reason: 'Invalid page index' }
        }
        function remap(p) {
            if (p === fromPage) return toPage
            if (fromPage < toPage && p > fromPage && p <= toPage) return p - 1
            if (fromPage > toPage && p >= toPage && p < fromPage) return p + 1
            return p
        }
        var next = cloneState(state)
        for (var i = 0; i < next.bindings.length; i++) {
            next.bindings[i].page = remap(next.bindings[i].page)
        }
        if (moveWidgets !== false && next.widgets) {
            for (var w = 0; w < next.widgets.length; w++) {
                next.widgets[w].page = remap(next.widgets[w].page)
            }
        }
        return { ok: true, state: next }
    }

    function pageIsEmpty(state, page, includeWidgets) {
        for (var i = 0; i < state.bindings.length; i++) {
            if (state.bindings[i].page === page) return false
        }
        if (includeWidgets && state.widgets) {
            for (var w = 0; w < state.widgets.length; w++) {
                if (state.widgets[w].page === page) return false
            }
        }
        return true
    }

    function insertEmptyPage(state, atPage, moveWidgets) {
        if (state.pages <= 0) return { ok: false, reason: 'Device has no pages' }
        if (atPage < 0 || atPage >= state.pages) return { ok: false, reason: 'Invalid page index' }
        var lastPage = state.pages - 1
        if (!pageIsEmpty(state, lastPage, moveWidgets !== false)) {
            return { ok: false, reason: 'Page ' + (lastPage + 1) + ' is not empty' }
        }
        var next = cloneState(state)
        for (var i = 0; i < next.bindings.length; i++) {
            if (next.bindings[i].page >= atPage) {
                next.bindings[i].page += 1
            }
        }
        if (moveWidgets !== false && next.widgets) {
            for (var w = 0; w < next.widgets.length; w++) {
                if (next.widgets[w].page >= atPage) {
                    next.widgets[w].page += 1
                }
            }
        }
        return { ok: true, state: next }
    }

    function clearPage(state, page, includeWidgets) {
        if (state.pages <= 0) return { ok: false, reason: 'Device has no pages' }
        var next = cloneState(state)
        var beforeB = next.bindings.length
        next.bindings = next.bindings.filter(function (b) { return b.page !== page })
        var beforeW = next.widgets ? next.widgets.length : 0
        if (includeWidgets !== false && next.widgets) {
            next.widgets = next.widgets.filter(function (w) { return w.page !== page })
        }
        var afterW = next.widgets ? next.widgets.length : 0
        if (next.bindings.length === beforeB && afterW === beforeW) {
            return { ok: false, reason: 'Page is already empty' }
        }
        return { ok: true, state: next }
    }

    function deletePage(state, atPage, moveWidgets) {
        if (state.pages <= 0) return { ok: false, reason: 'Device has no pages' }
        if (atPage < 0 || atPage >= state.pages) return { ok: false, reason: 'Invalid page index' }

        var hasAnythingAtOrAfter = false
        for (var i = 0; i < state.bindings.length; i++) {
            if (state.bindings[i].page >= atPage) {
                hasAnythingAtOrAfter = true
                break
            }
        }
        if (!hasAnythingAtOrAfter && moveWidgets !== false && state.widgets) {
            for (var w = 0; w < state.widgets.length; w++) {
                if (state.widgets[w].page >= atPage) {
                    hasAnythingAtOrAfter = true
                    break
                }
            }
        }
        if (!hasAnythingAtOrAfter) {
            return { ok: false, reason: 'Nothing to delete or shift' }
        }

        var next = cloneState(state)
        next.bindings = next.bindings.filter(function (b) { return b.page !== atPage })
        for (var j = 0; j < next.bindings.length; j++) {
            if (next.bindings[j].page > atPage) {
                next.bindings[j].page -= 1
            }
        }
        if (moveWidgets !== false && next.widgets) {
            next.widgets = next.widgets.filter(function (wid) { return wid.page !== atPage })
            for (var k = 0; k < next.widgets.length; k++) {
                if (next.widgets[k].page > atPage) {
                    next.widgets[k].page -= 1
                }
            }
        }
        return { ok: true, state: next }
    }

    // Swaps all subpage-capable actuator bindings between (pageA, subA) and (pageB, subB).
    // Works both within the same page and across two different pages!
    // Also swaps any display widgets pinned to those specific (page, subpage) slots.
    function swapSubpages(state, pageA, subA, pageB, subB, moveWidgets) {
        if (!state.pages || !state.hasSubpages) {
            return { ok: false, reason: 'Device has no subpages' }
        }
        if (pageA === pageB && subA === subB) {
            return { ok: false, reason: 'Same subpage' }
        }
        if (pageA < 0 || pageB < 0 || pageA >= state.pages || pageB >= state.pages ||
            subA < 0 || subB < 0 || subA >= state.subpageCount || subB >= state.subpageCount) {
            return { ok: false, reason: 'Invalid page or subpage index' }
        }

        // Cross-page subpage swap safety: if a group actuator WITHOUT subpages occupies a member on pageA/pageB,
        // verify swapping subpage-capable bindings won't collide with page-wide actuators.
        var next = cloneState(state)
        for (var i = 0; i < next.bindings.length; i++) {
            var b = next.bindings[i]
            var act = next.actuatorsByUri[b.uri]
            if (!actuatorHasSubpages(act)) {
                continue
            }
            if (b.page === pageA && b.subpage === subA) {
                b.page = pageB
                b.subpage = subB
            } else if (b.page === pageB && b.subpage === subB) {
                b.page = pageA
                b.subpage = subA
            }
        }

        // Verify no group/member conflicts were introduced by cross-page subpage swap
        if (pageA !== pageB) {
            for (var j = 0; j < next.bindings.length; j++) {
                var chk = next.bindings[j]
                if (chk.page !== pageA && chk.page !== pageB) continue
                var conflicts = getGroupConflicts(next, chk.uri, chk.page, chk.subpage, [chk.key])
                if (conflicts.length > 0) {
                    return { ok: false, reason: 'Conflict with ' + conflicts[0].label + ' on Page ' + (chk.page + 1) }
                }
            }
        }

        if (moveWidgets !== false && next.widgets) {
            for (var w = 0; w < next.widgets.length; w++) {
                var wid = next.widgets[w]
                if (wid.subpage === undefined || wid.subpage === null) {
                    continue
                }
                if (wid.page === pageA && wid.subpage === subA) {
                    wid.page = pageB
                    wid.subpage = subB
                } else if (wid.page === pageB && wid.subpage === subB) {
                    wid.page = pageA
                    wid.subpage = subA
                }
            }
        }

        return { ok: true, state: next }
    }

    function moveSubpage(state, page, fromSub, toSub, moveWidgets) {
        if (!state.pages || !state.hasSubpages) {
            return { ok: false, reason: 'Device has no subpages' }
        }
        if (fromSub === toSub || fromSub < 0 || toSub < 0 ||
            fromSub >= state.subpageCount || toSub >= state.subpageCount) {
            return { ok: false, reason: 'Invalid subpage index' }
        }
        function remap(s) {
            if (s === fromSub) return toSub
            if (fromSub < toSub && s > fromSub && s <= toSub) return s - 1
            if (fromSub > toSub && s >= toSub && s < fromSub) return s + 1
            return s
        }
        var next = cloneState(state)
        for (var i = 0; i < next.bindings.length; i++) {
            var b = next.bindings[i]
            if (b.page !== page) continue
            var act = next.actuatorsByUri[b.uri]
            if (!actuatorHasSubpages(act)) continue
            b.subpage = remap(b.subpage)
        }
        if (moveWidgets !== false && next.widgets) {
            for (var w = 0; w < next.widgets.length; w++) {
                var wid = next.widgets[w]
                if (wid.page !== page || wid.subpage === undefined || wid.subpage === null) {
                    continue
                }
                wid.subpage = remap(wid.subpage)
            }
        }
        return { ok: true, state: next }
    }

    function clearSubpage(state, page, subpage, includeWidgets) {
        if (!state.pages || !state.hasSubpages) {
            return { ok: false, reason: 'Device has no subpages' }
        }
        var next = cloneState(state)
        var beforeB = next.bindings.length
        next.bindings = next.bindings.filter(function (b) {
            if (b.page !== page) return true
            var act = next.actuatorsByUri[b.uri]
            if (!actuatorHasSubpages(act)) return true
            return b.subpage !== subpage
        })
        var beforeW = next.widgets ? next.widgets.length : 0
        if (includeWidgets !== false && next.widgets) {
            next.widgets = next.widgets.filter(function (w) {
                return !(w.page === page && w.subpage === subpage)
            })
        }
        var afterW = next.widgets ? next.widgets.length : 0
        if (next.bindings.length === beforeB && afterW === beforeW) {
            return { ok: false, reason: 'Subpage is already empty' }
        }
        return { ok: true, state: next }
    }

    // For non-paged devices (e.g. MOD Duo), reorder stacked bindings inside an actuator
    function reorderActuatorBinding(state, uri, fromKey, toKey) {
        var next = cloneState(state)
        var fromIdx = -1
        var toIdx = -1
        for (var i = 0; i < next.bindings.length; i++) {
            if (next.bindings[i].uri === uri && next.bindings[i].key === fromKey) fromIdx = i
            if (next.bindings[i].uri === uri && next.bindings[i].key === toKey) toIdx = i
        }
        if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
            return { ok: false, reason: 'Invalid reorder' }
        }
        var item = next.bindings.splice(fromIdx, 1)[0]
        next.bindings.splice(toIdx, 0, item)
        return { ok: true, state: next }
    }

    // --- Display Widget Draft Helpers -----------------------------------------------------------

    function widgetAreaById(areas, id) {
        for (var i = 0; i < (areas || []).length; i++) {
            if (areas[i].id === id) return areas[i]
        }
        return null
    }

    function widgetAreaSharesCell(a, b) {
        if (!a || !b || !a.cells || !b.cells) return false
        for (var i = 0; i < a.cells.length; i++) {
            if (b.cells.indexOf(a.cells[i]) >= 0) return true
        }
        return false
    }

    function widgetsOverlapEntries(a, b, areas) {
        if (a.page !== b.page) return false
        var areaA = widgetAreaById(areas, a.area)
        var areaB = widgetAreaById(areas, b.area)
        if (!areaA || !areaB || !widgetAreaSharesCell(areaA, areaB)) return false
        var subA = (a.subpage === undefined || a.subpage === null) ? null : a.subpage
        var subB = (b.subpage === undefined || b.subpage === null) ? null : b.subpage
        return subA === null || subB === null || subA === subB
    }

    function placeWidget(state, entry, areas, options) {
        options = options || {}
        if (!state.widgets) return { ok: false, reason: 'Device has no display widget areas' }
        var area = widgetAreaById(areas, entry.area)
        if (!area) return { ok: false, reason: 'Unknown display area' }

        var clean = {
            page: toInt(entry.page, 0),
            area: area.id,
            instance: String(entry.instance),
            symbol: String(entry.symbol),
        }
        if (area.subpages) {
            clean.subpage = toInt(entry.subpage, 0)
        }

        var next = cloneState(state)
        // Optionally remove previous placements of this same widget when moving/re-placing
        if (options.dedupe) {
            next.widgets = next.widgets.filter(function (w) {
                return !(w.instance === clean.instance && w.symbol === clean.symbol)
            })
        }
        // Remove any existing widgets that overlap the new placement
        next.widgets = next.widgets.filter(function (w) {
            return !widgetsOverlapEntries(w, clean, areas)
        })
        next.widgets.push(clean)
        return { ok: true, state: next, widget: clean }
    }

    function removeWidget(state, match) {
        if (!state.widgets) return { ok: false, reason: 'No display widgets' }
        var next = cloneState(state)
        var before = next.widgets.length
        next.widgets = next.widgets.filter(function (w) {
            var samePage = w.page === match.page
            var sameArea = w.area === match.area
            var wSub = (w.subpage === undefined || w.subpage === null) ? null : w.subpage
            var mSub = (match.subpage === undefined || match.subpage === null) ? null : match.subpage
            var sameSub = wSub === mSub
            var sameSym = !match.symbol || (w.symbol === match.symbol && w.instance === match.instance)
            return !(samePage && sameArea && sameSub && sameSym)
        })
        if (next.widgets.length === before) {
            return { ok: false, reason: 'Widget not found' }
        }
        return { ok: true, state: next }
    }

    function moveWidgetToSubpage(state, fromWidget, toPage, toSubpage, areas) {
        if (!state.widgets) return { ok: false, reason: 'No display widgets' }
        var area = widgetAreaById(areas, fromWidget.area)
        if (!area) return { ok: false, reason: 'Unknown display area' }
        var next = cloneState(state)
        // Remove the source widget first
        var fSub = (fromWidget.subpage === undefined || fromWidget.subpage === null) ? null : fromWidget.subpage
        next.widgets = next.widgets.filter(function (w) {
            var wSub = (w.subpage === undefined || w.subpage === null) ? null : w.subpage
            return !(w.page === fromWidget.page && w.area === fromWidget.area && wSub === fSub &&
                     w.instance === fromWidget.instance && w.symbol === fromWidget.symbol)
        })
        var target = {
            page: toInt(toPage, 0),
            area: area.id,
            instance: fromWidget.instance,
            symbol: fromWidget.symbol,
        }
        if (area.subpages) {
            target.subpage = toInt(toSubpage, 0)
        }
        // Clear anything overlapping at the destination
        next.widgets = next.widgets.filter(function (w) {
            return !widgetsOverlapEntries(w, target, areas)
        })
        next.widgets.push(target)
        return { ok: true, state: next, widget: target }
    }

    function bindingSettingsEqual(a, b) {
        return a.label === b.label &&
               a.minimum === b.minimum &&
               a.maximum === b.maximum &&
               a.steps === b.steps &&
               !!a.tempo === !!b.tempo &&
               a.dividers === b.dividers &&
               !!a.coloured === !!b.coloured &&
               toInt(a.momentary, 0) === toInt(b.momentary, 0)
    }

    function bindingSlotEqual(a, b) {
        return a.uri === b.uri && a.page === b.page && a.subpage === b.subpage
    }

    function computeDiff(initialState, currentState) {
        var initByKey = {}
        var curByKey = {}
        var i
        for (i = 0; i < initialState.bindings.length; i++) {
            initByKey[initialState.bindings[i].key] = initialState.bindings[i]
        }
        for (i = 0; i < currentState.bindings.length; i++) {
            curByKey[currentState.bindings[i].key] = currentState.bindings[i]
        }

        var added = []
        var removed = []
        var moved = []
        var edited = []

        for (i = 0; i < initialState.bindings.length; i++) {
            var oldB = initialState.bindings[i]
            if (!curByKey[oldB.key]) {
                removed.push(oldB)
            }
        }
        for (i = 0; i < currentState.bindings.length; i++) {
            var curB = currentState.bindings[i]
            var prevB = initByKey[curB.key]
            if (!prevB) {
                added.push(curB)
            } else {
                var slotChanged = !bindingSlotEqual(prevB, curB)
                var settingsChanged = !bindingSettingsEqual(prevB, curB)
                if (slotChanged) moved.push(curB)
                else if (settingsChanged) edited.push(curB)
            }
        }

        // Also detect order change on non-paged devices
        var orderChanged = false
        if (currentState.pages === 0 && added.length === 0 && removed.length === 0 && moved.length === 0) {
            var oldOrder = initialState.bindings.map(function (b) { return b.key }).join('|')
            var newOrder = currentState.bindings.map(function (b) { return b.key }).join('|')
            orderChanged = oldOrder !== newOrder
        }

        var widgetsChanged = JSON.stringify(initialState.widgets || null) !== JSON.stringify(currentState.widgets || null)
        var totalChanges = added.length + removed.length + moved.length + edited.length +
                           (orderChanged ? 1 : 0) + (widgetsChanged ? 1 : 0)

        return {
            added: added,
            removed: removed,
            moved: moved,
            edited: edited,
            orderChanged: orderChanged,
            widgetsChanged: widgetsChanged,
            totalChanges: totalChanges,
        }
    }

    function createHistory(initialState) {
        var initial = cloneState(initialState)
        var past = []
        var present = cloneState(initialState)
        var future = []

        return {
            initial: function () { return initial },
            current: function () { return present },
            canUndo: function () { return past.length > 0 },
            canRedo: function () { return future.length > 0 },
            lastLabel: function () { return past.length > 0 ? past[past.length - 1].label : '' },
            nextLabel: function () { return future.length > 0 ? future[future.length - 1].label : '' },
            push: function (nextState, label) {
                past.push({ state: present, label: label || '' })
                if (past.length > 100) {
                    past.shift()
                }
                present = cloneState(nextState)
                future = []
            },
            undo: function () {
                if (past.length === 0) return null
                var entry = past.pop()
                future.push({ state: present, label: entry.label })
                present = entry.state
                return present
            },
            redo: function () {
                if (future.length === 0) return null
                var entry = future.pop()
                past.push({ state: present, label: entry.label })
                present = entry.state
                return present
            },
            reset: function (newInitial) {
                initial = cloneState(newInitial)
                present = cloneState(newInitial)
                past = []
                future = []
            },
        }
    }

    return {
        actuatorHasSubpages: actuatorHasSubpages,
        shortSubpageLabel: shortSubpageLabel,
        availableAddressingTypes: availableAddressingTypes,
        isCompatible: isCompatible,
        defaultSteps: defaultSteps,
        portSupportsSensitivity: portSupportsSensitivity,
        actuatorSupportsMomentary: actuatorSupportsMomentary,
        actuatorSupportsColoured: actuatorSupportsColoured,
        defaultMomentary: defaultMomentary,
        defaultColoured: defaultColoured,
        defaultLabel: defaultLabel,
        create: create,
        cloneState: cloneState,
        findByKey: findByKey,
        findAtSlot: findAtSlot,
        findAllForActuator: findAllForActuator,
        findFallback: findFallback,
        getGroupConflicts: getGroupConflicts,
        canDropBinding: canDropBinding,
        canDropParam: canDropParam,
        moveOrSwap: moveOrSwap,
        assign: assign,
        unbind: unbind,
        updateBinding: updateBinding,
        swapPages: swapPages,
        movePage: movePage,
        pageIsEmpty: pageIsEmpty,
        insertEmptyPage: insertEmptyPage,
        clearPage: clearPage,
        deletePage: deletePage,
        swapSubpages: swapSubpages,
        moveSubpage: moveSubpage,
        clearSubpage: clearSubpage,
        reorderActuatorBinding: reorderActuatorBinding,
        placeWidget: placeWidget,
        removeWidget: removeWidget,
        moveWidgetToSubpage: moveWidgetToSubpage,
        computeDiff: computeDiff,
        createHistory: createHistory,
    }
})()

if (typeof module !== 'undefined' && module.exports) {
    module.exports = BindingsDraft
}
