// SPDX-FileCopyrightText: 2012-2026 MOD Audio UG
// SPDX-License-Identifier: AGPL-3.0-or-later

// Run with: node test/test_bindings_draft.js

const assert = require('assert')
const path = require('path')
const Draft = require(path.join(__dirname, '..', 'html', 'js', 'utils', 'bindings_draft.js'))

const SUBPAGES = ['Endless Knobs - Subpage I', 'Endless Knobs - Subpage II', 'Endless Knobs - Subpage III']

const DWARF_STOCK = [
    { uri: '/hmi/knob1', name: 'Knob 1', modes: ':float:integer:logarithmic:toggled:trigger:enumeration:scalepoints:bypass:', steps: [17, 33, 65], subpages: SUBPAGES },
    { uri: '/hmi/knob2', name: 'Knob 2', modes: ':float:integer:logarithmic:toggled:trigger:enumeration:scalepoints:bypass:', steps: [17, 33, 65], subpages: SUBPAGES },
    { uri: '/hmi/knob3', name: 'Knob 3', modes: ':float:integer:logarithmic:toggled:trigger:enumeration:scalepoints:bypass:', steps: [17, 33, 65], subpages: SUBPAGES },
    { uri: '/hmi/footswitch1', name: 'Footswitch B', gname: 'B', modes: ':toggled:trigger:bypass:taptempo:enumeration:colouredlist:momentarytoggle:', steps: [], group: 'Footswitches' },
    { uri: '/hmi/footswitch2', name: 'Footswitch C', gname: 'C', modes: ':toggled:trigger:bypass:taptempo:enumeration:colouredlist:momentarytoggle:', steps: [], group: 'Footswitches' },
    { uri: '/hmi/group1', name: 'Footswitches B & C', gname: 'B & C', modes: ':enumeration:scalepoints:colouredlist:', steps: [], group: 'Footswitches', actuator_group: ['/hmi/footswitch1', '/hmi/footswitch2'] },
]

const DWARF_FS_SUBPAGES = [
    { uri: '/hmi/knob1', name: 'Knob 1', modes: ':float:integer:logarithmic:toggled:trigger:enumeration:scalepoints:bypass:', steps: [17, 33, 65], subpages: ['Subpage I', 'Subpage II', 'Subpage III'] },
    { uri: '/hmi/knob2', name: 'Knob 2', modes: ':float:integer:logarithmic:toggled:trigger:enumeration:scalepoints:bypass:', steps: [17, 33, 65], subpages: ['Subpage I', 'Subpage II', 'Subpage III'] },
    { uri: '/hmi/footswitch1', name: 'Footswitch B', gname: 'B', modes: ':toggled:trigger:bypass:taptempo:enumeration:colouredlist:momentarytoggle:', steps: [], subpages: ['Subpage I', 'Subpage II', 'Subpage III'], subpage_fallback: true },
    { uri: '/hmi/footswitch2', name: 'Footswitch C', gname: 'C', modes: ':toggled:trigger:bypass:taptempo:enumeration:colouredlist:momentarytoggle:', steps: [], subpages: ['Subpage I', 'Subpage II', 'Subpage III'], subpage_fallback: true },
    { uri: '/hmi/group1', name: 'Footswitches B & C', gname: 'B & C', modes: ':enumeration:scalepoints:colouredlist:', steps: [], subpages: ['Subpage I', 'Subpage II', 'Subpage III'], actuator_group: ['/hmi/footswitch1', '/hmi/footswitch2'] },
]

const DUO_ACTUATORS = [
    { uri: '/hmi/knob1', name: 'Knob 1', modes: ':float:integer:toggled:enumeration:bypass:', steps: [17, 33, 65], max_assigns: 4 },
    { uri: '/hmi/footswitch1', name: 'Footswitch 1', modes: ':toggled:bypass:', steps: [], max_assigns: 2 },
]

const PORTS = {
    '/graph/delay/mix': { symbol: 'mix', name: 'Mix', shortName: 'Mix', properties: [], ranges: { minimum: 0, maximum: 100 }, scalePoints: [] },
    '/graph/delay/time': { symbol: 'time', name: 'Time', shortName: 'Time', properties: [], ranges: { minimum: 10, maximum: 2000 }, scalePoints: [] },
    '/graph/delay/:bypass': { symbol: ':bypass', name: 'Bypass', shortName: 'Bypass', properties: ['toggled', 'integer'], ranges: { minimum: 0, maximum: 1 }, scalePoints: [] },
    '/graph/reverb/decay': { symbol: 'decay', name: 'Decay', shortName: 'Decay', properties: [], ranges: { minimum: 0, maximum: 10 }, scalePoints: [] },
    '/graph/reverb/:bypass': { symbol: ':bypass', name: 'Bypass', shortName: 'Bypass', properties: ['toggled', 'integer'], ranges: { minimum: 0, maximum: 1 }, scalePoints: [] },
    '/graph/reverb/mode': { symbol: 'mode', name: 'Mode', shortName: 'Mode', properties: ['enumeration'], ranges: { minimum: 0, maximum: 2 }, scalePoints: [{ value: 0, label: 'Hall' }, { value: 1, label: 'Room' }, { value: 2, label: 'Plate' }] },
    '/graph/reverb/:presets': { symbol: ':presets', name: 'Presets', shortName: 'Presets', properties: ['enumeration', 'integer'], ranges: { minimum: 0, maximum: 2 }, scalePoints: [{ value: 0, label: 'A' }, { value: 1, label: 'B' }] },
}

const portLookup = (inst, sym) => PORTS[inst + '/' + sym] || null

// --- 1. Compatibility & Labels ------------------------------------------------------------------
{
    const knob1 = DWARF_STOCK[0]
    const fswB = DWARF_STOCK[3]
    const grpBC = DWARF_STOCK[5]

    assert.strictEqual(Draft.isCompatible(PORTS['/graph/delay/mix'], knob1), true)
    assert.strictEqual(Draft.isCompatible(PORTS['/graph/delay/mix'], fswB), false, 'float port cannot go on footswitch')
    assert.strictEqual(Draft.isCompatible(PORTS['/graph/delay/mix'], fswB, true), true, 'tempo-synced float becomes enumeration and fits footswitch')
    assert.strictEqual(Draft.isCompatible(PORTS['/graph/delay/:bypass'], fswB), true)
    assert.strictEqual(Draft.isCompatible(PORTS['/graph/delay/:bypass'], knob1), true)
    assert.strictEqual(Draft.isCompatible(PORTS['/graph/delay/:bypass'], grpBC), false, 'bypass cannot go on group')
    assert.strictEqual(Draft.isCompatible(PORTS['/graph/reverb/mode'], grpBC), true, 'enumeration fits group')
    assert.strictEqual(Draft.shortSubpageLabel('Endless Knobs - Subpage II', 1), 'Subpage II')
    assert.strictEqual(Draft.shortSubpageLabel('Subpage III', 2), 'Subpage III')
}

// --- 2. Assign, Move, Atomic Swap, Compatibility Rejection, Actuator Adaptation -----------------
{
    let state = Draft.create({
        actuators: DWARF_STOCK,
        pages: 8,
        bindings: [
            { instance: '/graph/delay', symbol: 'mix', uri: '/hmi/knob1', page: 0, subpage: 0, label: 'Delay Mix', minimum: 0, maximum: 100, steps: 33 },
            { instance: '/graph/reverb', symbol: 'decay', uri: '/hmi/knob2', page: 0, subpage: 0, label: 'Rev Decay', minimum: 0, maximum: 10, steps: 33 },
            { instance: '/graph/delay', symbol: ':bypass', uri: '/hmi/footswitch1', page: 0, subpage: 0, label: 'Delay', minimum: 0, maximum: 1, steps: 1, momentary: 1 },
        ],
    })

    // Atomic swap: knob1 <-> knob2
    let res = Draft.moveOrSwap(state, '/graph/delay/mix', { uri: '/hmi/knob2', page: 0, subpage: 0 }, portLookup)
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.mode, 'swap')
    state = res.state
    assert.strictEqual(Draft.findAtSlot(state, '/hmi/knob2', 0, 0).key, '/graph/delay/mix')
    assert.strictEqual(Draft.findAtSlot(state, '/hmi/knob1', 0, 0).key, '/graph/reverb/decay')

    // Reject swap of float (knob2) with bypass (footswitch1) because float can't live on footswitch
    let badSwap = Draft.moveOrSwap(state, '/graph/delay/mix', { uri: '/hmi/footswitch1', page: 0, subpage: 0 }, portLookup)
    assert.strictEqual(badSwap.ok, false)

    // Move momentary footswitch bypass to empty knob3: momentary flag resets to 0
    let moveFs = Draft.moveOrSwap(state, '/graph/delay/:bypass', { uri: '/hmi/knob3', page: 0, subpage: 1 }, portLookup)
    assert.strictEqual(moveFs.ok, true)
    assert.strictEqual(moveFs.mode, 'move')
    assert.strictEqual(Draft.findByKey(moveFs.state, '/graph/delay/:bypass').momentary, 0)
    assert.strictEqual(Draft.findByKey(moveFs.state, '/graph/delay/:bypass').subpage, 1)

    // Assign new param from palette onto occupied knob1 with replace=true
    const newParam = {
        key: '/graph/delay/time',
        instance: '/graph/delay',
        symbol: 'time',
        name: 'Time',
        pluginLabel: 'Delay',
        port: PORTS['/graph/delay/time'],
    }
    let replaced = Draft.assign(state, newParam, { uri: '/hmi/knob1', page: 0, subpage: 0 }, { replace: true })
    assert.strictEqual(replaced.ok, true)
    assert.strictEqual(replaced.replaced.length, 1)
    assert.strictEqual(replaced.replaced[0].key, '/graph/reverb/decay')
    assert.strictEqual(Draft.findByKey(replaced.state, '/graph/reverb/decay'), null)
    assert.strictEqual(Draft.findAtSlot(replaced.state, '/hmi/knob1', 0, 0).key, '/graph/delay/time')
}

// --- 3. Group conflicts & Footswitch Subpage Fallback -------------------------------------------
{
    // Stock Dwarf: group1 on page 0 conflicts with footswitch1 on page 0
    let stock = Draft.create({
        actuators: DWARF_STOCK,
        pages: 8,
        bindings: [
            { instance: '/graph/reverb', symbol: 'mode', uri: '/hmi/group1', page: 0, subpage: 0, label: 'Mode', minimum: 0, maximum: 2, steps: 2 },
        ],
    })
    assert.strictEqual(Draft.getGroupConflicts(stock, '/hmi/footswitch1', 0, 0).length, 1)
    assert.strictEqual(Draft.getGroupConflicts(stock, '/hmi/footswitch1', 1, 0).length, 0)

    // Dwarf with footswitch subpages: group1 on (page 0, subpage 1) does NOT conflict with footswitch1 on (page 0, subpage 0)
    let fsSub = Draft.create({
        actuators: DWARF_FS_SUBPAGES,
        pages: 8,
        bindings: [
            { instance: '/graph/delay', symbol: ':bypass', uri: '/hmi/footswitch1', page: 0, subpage: 0, label: 'Delay', minimum: 0, maximum: 1, steps: 1 },
            { instance: '/graph/reverb', symbol: 'mode', uri: '/hmi/group1', page: 0, subpage: 1, label: 'Mode', minimum: 0, maximum: 2, steps: 2 },
        ],
    })
    assert.strictEqual(Draft.getGroupConflicts(fsSub, '/hmi/footswitch1', 0, 1).length, 1, 'member conflicts with group on same subpage')
    assert.strictEqual(Draft.getGroupConflicts(fsSub, '/hmi/footswitch1', 0, 2).length, 0, 'member free on another subpage')
    assert.strictEqual(Draft.findFallback(fsSub, '/hmi/footswitch1', 0, 2).key, '/graph/delay/:bypass', 'subpage III inherits subpage I fallback')
    assert.strictEqual(Draft.findFallback(fsSub, '/hmi/footswitch1', 0, 0), null, 'subpage I does not fallback to itself')
    assert.strictEqual(Draft.findFallback(fsSub, '/hmi/knob1', 0, 2), null, 'knobs do not have subpage fallback')
}

// --- 4. Page Swap, Page Reorder, Insert Empty Page & Display Widgets Co-Movement ----------------
{
    let state = Draft.create({
        actuators: DWARF_STOCK,
        pages: 4,
        bindings: [
            { instance: '/graph/delay', symbol: 'mix', uri: '/hmi/knob1', page: 0, subpage: 0, label: 'P1', minimum: 0, maximum: 100, steps: 33 },
            { instance: '/graph/reverb', symbol: 'decay', uri: '/hmi/knob1', page: 1, subpage: 0, label: 'P2', minimum: 0, maximum: 10, steps: 33 },
            { instance: '/graph/delay', symbol: ':bypass', uri: '/hmi/footswitch1', page: 2, subpage: 0, label: 'P3', minimum: 0, maximum: 1, steps: 1 },
        ],
        widgets: [
            { page: 0, subpage: 0, area: 'col1', instance: '/graph/delay', symbol: 'meter' },
            { page: 1, area: 'footB', instance: '/graph/reverb', symbol: 'status' },
        ],
    })

    // Swap Page 1 (0) and Page 2 (1)
    let swapped = Draft.swapPages(state, 0, 1, true)
    assert.strictEqual(swapped.ok, true)
    assert.strictEqual(Draft.findByKey(swapped.state, '/graph/delay/mix').page, 1)
    assert.strictEqual(Draft.findByKey(swapped.state, '/graph/reverb/decay').page, 0)
    assert.strictEqual(swapped.state.widgets[0].page, 1, 'widget moved with page 0 -> 1')
    assert.strictEqual(swapped.state.widgets[1].page, 0, 'widget moved with page 1 -> 0')

    // Move Page 3 (2) to Page 1 (0): shifts 0->1, 1->2
    let moved = Draft.movePage(state, 2, 0, true)
    assert.strictEqual(moved.ok, true)
    assert.strictEqual(Draft.findByKey(moved.state, '/graph/delay/:bypass').page, 0)
    assert.strictEqual(Draft.findByKey(moved.state, '/graph/delay/mix').page, 1)
    assert.strictEqual(Draft.findByKey(moved.state, '/graph/reverb/decay').page, 2)
    assert.strictEqual(moved.state.widgets[0].page, 1)
    assert.strictEqual(moved.state.widgets[1].page, 2)

    // Insert empty page at 0 succeeds because last page (3) is empty
    let inserted = Draft.insertEmptyPage(state, 0, true)
    assert.strictEqual(inserted.ok, true)
    assert.strictEqual(Draft.pageIsEmpty(inserted.state, 0, true), true)
    assert.strictEqual(Draft.findByKey(inserted.state, '/graph/delay/:bypass').page, 3)

    // Inserting again fails because last page (3) is now occupied
    let insertFail = Draft.insertEmptyPage(inserted.state, 0, true)
    assert.strictEqual(insertFail.ok, false)

    // Clear page clears bindings and display widgets by default (and leaves widgets when includeWidgets=false)
    let clearedKeep = Draft.clearPage(state, 0, false)
    assert.strictEqual(clearedKeep.ok, true)
    assert.strictEqual(Draft.findByKey(clearedKeep.state, '/graph/delay/mix'), null)
    assert.strictEqual(clearedKeep.state.widgets.length, 2)

    let cleared = Draft.clearPage(state, 0, true)
    assert.strictEqual(cleared.ok, true)
    assert.strictEqual(Draft.pageIsEmpty(cleared.state, 0, true), true, 'cleared page has neither bindings nor widgets')
    assert.strictEqual(cleared.state.widgets.length, 1)

    // Delete page removes page bindings & widgets and shifts remaining pages left
    let deleted = Draft.deletePage(state, 0, true)
    assert.strictEqual(deleted.ok, true)
    assert.strictEqual(Draft.findByKey(deleted.state, '/graph/delay/mix'), null, 'deleted page 0 binding removed')
    assert.strictEqual(Draft.findByKey(deleted.state, '/graph/reverb/decay').page, 0, 'page 1 shifted to page 0')
    assert.strictEqual(Draft.findByKey(deleted.state, '/graph/delay/:bypass').page, 1, 'page 2 shifted to page 1')
    assert.strictEqual(deleted.state.widgets.length, 1, 'page 0 widget removed')
    assert.strictEqual(deleted.state.widgets[0].page, 0, 'page 1 widget shifted to page 0')

    // Deleting an empty gap page shifts later pages left too
    let gapDeleted = Draft.deletePage(inserted.state, 0, true)
    assert.strictEqual(gapDeleted.ok, true)
    assert.strictEqual(Draft.findByKey(gapDeleted.state, '/graph/delay/:bypass').page, 2, 'gap closed and pages shifted left')

    // Deleting trailing empty page with nothing after returns ok: false
    assert.strictEqual(Draft.deletePage(state, 3, true).ok, false)
}

// --- 5. Subpage Swap (same page & cross-page) + Subpage Reorder + Subpage Widgets ---------------
{
    let state = Draft.create({
        actuators: DWARF_STOCK,
        pages: 4,
        bindings: [
            { instance: '/graph/delay', symbol: 'mix', uri: '/hmi/knob1', page: 0, subpage: 0, label: 'P1S1', minimum: 0, maximum: 100, steps: 33 },
            { instance: '/graph/delay', symbol: 'time', uri: '/hmi/knob2', page: 0, subpage: 1, label: 'P1S2', minimum: 10, maximum: 2000, steps: 33 },
            { instance: '/graph/reverb', symbol: 'decay', uri: '/hmi/knob1', page: 1, subpage: 2, label: 'P2S3', minimum: 0, maximum: 10, steps: 33 },
            // Non-subpage footswitch on page 0 must stay put when knob subpages swap
            { instance: '/graph/delay', symbol: ':bypass', uri: '/hmi/footswitch1', page: 0, subpage: 0, label: 'FSW', minimum: 0, maximum: 1, steps: 1 },
        ],
        widgets: [
            { page: 0, subpage: 0, area: 'col1', instance: '/graph/delay', symbol: 'w1' },
            { page: 0, area: 'footB', instance: '/graph/delay', symbol: 'pageWide' },
            { page: 1, subpage: 2, area: 'col1', instance: '/graph/reverb', symbol: 'w2' },
        ],
    })

    // Swap P1 Subpage I (0,0) <-> P1 Subpage II (0,1)
    let samePage = Draft.swapSubpages(state, 0, 0, 0, 1, true)
    assert.strictEqual(samePage.ok, true)
    assert.strictEqual(Draft.findByKey(samePage.state, '/graph/delay/mix').subpage, 1)
    assert.strictEqual(Draft.findByKey(samePage.state, '/graph/delay/time').subpage, 0)
    assert.strictEqual(Draft.findByKey(samePage.state, '/graph/delay/:bypass').subpage, 0, 'non-subpage switch stays untouched')
    assert.strictEqual(samePage.state.widgets[0].subpage, 1, 'subpage widget swapped')
    assert.strictEqual(samePage.state.widgets[1].subpage, undefined, 'page-wide widget untouched')

    // Cross-page subpage swap: P1 Subpage I (0,0) <-> P2 Subpage III (1,2)
    let crossPage = Draft.swapSubpages(state, 0, 0, 1, 2, true)
    assert.strictEqual(crossPage.ok, true)
    assert.strictEqual(Draft.findByKey(crossPage.state, '/graph/delay/mix').page, 1)
    assert.strictEqual(Draft.findByKey(crossPage.state, '/graph/delay/mix').subpage, 2)
    assert.strictEqual(Draft.findByKey(crossPage.state, '/graph/reverb/decay').page, 0)
    assert.strictEqual(Draft.findByKey(crossPage.state, '/graph/reverb/decay').subpage, 0)
    assert.strictEqual(crossPage.state.widgets[0].page, 1)
    assert.strictEqual(crossPage.state.widgets[0].subpage, 2)
    assert.strictEqual(crossPage.state.widgets[2].page, 0)
    assert.strictEqual(crossPage.state.widgets[2].subpage, 0)

    // Move subpage 0 -> 2 on page 0 (shifts 1->0, 2->1)
    let movedSub = Draft.moveSubpage(state, 0, 0, 2, true)
    assert.strictEqual(movedSub.ok, true)
    assert.strictEqual(Draft.findByKey(movedSub.state, '/graph/delay/mix').subpage, 2)
    assert.strictEqual(Draft.findByKey(movedSub.state, '/graph/delay/time').subpage, 0)
    assert.strictEqual(movedSub.state.widgets[0].subpage, 2)
}

// --- 6. Non-paged device (MOD Duo) & Undo/Redo + Diff -------------------------------------------
{
    let duo = Draft.create({
        actuators: DUO_ACTUATORS,
        pages: 0,
        bindings: [
            { instance: '/graph/delay', symbol: 'mix', uri: '/hmi/knob1', label: 'Mix', minimum: 0, maximum: 100, steps: 33 },
            { instance: '/graph/reverb', symbol: 'decay', uri: '/hmi/knob1', label: 'Decay', minimum: 0, maximum: 10, steps: 33 },
        ],
    })
    let reordered = Draft.reorderActuatorBinding(duo, '/hmi/knob1', '/graph/reverb/decay', '/graph/delay/mix')
    assert.strictEqual(reordered.ok, true)
    assert.strictEqual(reordered.state.bindings[0].key, '/graph/reverb/decay')
    let duoDiff = Draft.computeDiff(duo, reordered.state)
    assert.strictEqual(duoDiff.orderChanged, true)
    assert.strictEqual(duoDiff.totalChanges, 1)

    // History undo / redo
    const hist = Draft.createHistory(duo)
    assert.strictEqual(hist.canUndo(), false)
    assert.strictEqual(hist.canRedo(), false)

    hist.push(reordered.state, 'Reorder')
    assert.strictEqual(hist.canUndo(), true)
    assert.strictEqual(hist.lastLabel(), 'Reorder')

    const edited = Draft.updateBinding(hist.current(), '/graph/delay/mix', { label: 'Wet Mix' })
    assert.strictEqual(edited.ok, true)
    hist.push(edited.state, 'Rename')
    assert.strictEqual(Draft.findByKey(hist.current(), '/graph/delay/mix').label, 'Wet Mix')

    hist.undo()
    assert.strictEqual(Draft.findByKey(hist.current(), '/graph/delay/mix').label, 'Mix')
    assert.strictEqual(hist.canRedo(), true)

    hist.redo()
    assert.strictEqual(Draft.findByKey(hist.current(), '/graph/delay/mix').label, 'Wet Mix')

    hist.undo()
    hist.undo()
    assert.strictEqual(Draft.computeDiff(hist.initial(), hist.current()).totalChanges, 0)
}

console.log('bindings_draft: all checks passed')
