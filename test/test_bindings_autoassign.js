// SPDX-FileCopyrightText: 2012-2026 MOD Audio UG
// SPDX-License-Identifier: AGPL-3.0-or-later

// Run with: node test/test_bindings_autoassign.js

const assert = require('assert')
const path = require('path')
const Draft = require(path.join(__dirname, '..', 'html', 'js', 'utils', 'bindings_draft.js'))
const Auto = require(path.join(__dirname, '..', 'html', 'js', 'utils', 'bindings_autoassign.js'))

const SUBPAGES = ['Endless Knobs - Subpage I', 'Endless Knobs - Subpage II', 'Endless Knobs - Subpage III']

const DWARF = [
    { uri: '/hmi/knob1', name: 'Knob 1', modes: ':float:integer:logarithmic:toggled:trigger:enumeration:scalepoints:bypass:', steps: [201], subpages: SUBPAGES },
    { uri: '/hmi/knob2', name: 'Knob 2', modes: ':float:integer:logarithmic:toggled:trigger:enumeration:scalepoints:bypass:', steps: [201], subpages: SUBPAGES },
    { uri: '/hmi/knob3', name: 'Knob 3', modes: ':float:integer:logarithmic:toggled:trigger:enumeration:scalepoints:bypass:', steps: [201], subpages: SUBPAGES },
    { uri: '/hmi/footswitch1', name: 'Footswitch B', gname: 'B', modes: ':toggled:trigger:bypass:taptempo:enumeration:colouredlist:momentarytoggle:', steps: [] },
    { uri: '/hmi/footswitch2', name: 'Footswitch C', gname: 'C', modes: ':toggled:trigger:bypass:taptempo:enumeration:colouredlist:momentarytoggle:', steps: [] },
]

const DUOX = [
    { uri: '/hmi/knob1', name: 'Knob 1', modes: ':float:integer:toggled:enumeration:bypass:', steps: [33] },
    { uri: '/hmi/knob2', name: 'Knob 2', modes: ':float:integer:toggled:enumeration:bypass:', steps: [33] },
    { uri: '/hmi/potentiometer1', name: 'Pot 1', modes: ':float:integer:enumeration:', steps: [33] },
    { uri: '/hmi/potentiometer2', name: 'Pot 2', modes: ':float:integer:enumeration:', steps: [33] },
    { uri: '/hmi/button1', name: 'Button 1', modes: ':toggled:trigger:bypass:', steps: [] },
    { uri: '/hmi/button2', name: 'Button 2', modes: ':toggled:trigger:bypass:', steps: [] },
]

const AREAS = [
    { id: 'col1',   name: 'Column 1',    rect: [2, 12, 40, 37],  cells: ['c1'],           subpages: true, format: 0 },
    { id: 'col2',   name: 'Column 2',    rect: [44, 12, 40, 37], cells: ['c2'],           subpages: true, format: 0 },
    { id: 'col3',   name: 'Column 3',    rect: [86, 12, 40, 37], cells: ['c3'],           subpages: true, format: 0 },
    { id: 'col123', name: 'Columns 1-3', rect: [2, 12, 124, 37], cells: ['c1', 'c2', 'c3'], subpages: true, format: 0 },
]

function makeParam(inst, sym, name, props, group) {
    return {
        key: inst + '/' + sym,
        instance: inst,
        symbol: sym,
        name: name,
        pluginLabel: 'Mental Looper',
        port: {
            symbol: sym,
            name: name,
            shortName: name,
            properties: props || [],
            ranges: { minimum: 0, maximum: 1 },
            scalePoints: [],
            group: group || null,
        },
    }
}

const LOOPER_SPEC = {
    instance: '/graph/ouroboros',
    label: 'Mental Looper',
    params: [
        makeParam('/graph/ouroboros', ':bypass', 'On / Off', ['toggled', 'integer']),
        makeParam('/graph/ouroboros', 'rec_undo', 'Rec/Undo', ['trigger']),
        makeParam('/graph/ouroboros', 'stop_clear', 'Stop/Clear', ['trigger']),
        makeParam('/graph/ouroboros', 'track', 'Track', ['integer'], 'track_grp'),
        makeParam('/graph/ouroboros', 'redo', 'Redo', [], 'track_grp'),
        makeParam('/graph/ouroboros', 'volume', 'Volume', [], 'track_grp'),
        makeParam('/graph/ouroboros', 'step', 'Step', ['integer'], 'song_grp'),
        makeParam('/graph/ouroboros', 'step_part', 'Step Part', ['integer'], 'song_grp'),
        makeParam('/graph/ouroboros', 'step_repeats', 'Step Repeats', ['integer'], 'song_grp'),
    ],
}

const WIDGET_INFO = {
    areas: AREAS,
    available: [
        { instance: '/graph/ouroboros', plugin: 'Mental Looper', symbol: 'loop', name: 'Loop',
          minWidth: 40, minHeight: 8, naturalWidth: 40, naturalHeight: 37, formats: 1, suggestedPorts: ['track'] },
        { instance: '/graph/ouroboros', plugin: 'Mental Looper', symbol: 'song_steps', name: 'Song',
          minWidth: 96, minHeight: 16, naturalWidth: 128, naturalHeight: 37, formats: 1, suggestedPorts: ['step'] },
    ],
}

// --- 1. Exact device-specific layout placed on next empty page (bindings + display widgets) -----
{
    const baseState = Draft.create({
        actuators: DWARF,
        pages: 8,
        bindings: [
            { instance: '/graph/other', symbol: 'gain', uri: '/hmi/knob1', page: 0, subpage: 0, label: 'Gain', minimum: 0, maximum: 1, steps: 201 },
        ],
        widgets: [],
    })

    const layout = {
        id: 'dwarf-live',
        name: 'Live Looper (1 Page)',
        devices: ['dwarf'],
        pages: [{
            subpages: [
                {
                    controls: [
                        { slot: 'knob1', port: 'track', label: 'Trk' },
                        { slot: 'knob2', port: 'redo' },
                        { slot: 'knob3', port: 'volume' },
                    ],
                    widgets: [{ symbol: 'loop', area: 'col1' }],
                },
                { controls: [] },
                {
                    controls: [
                        { slot: 'knob1', port: 'step' },
                        { slot: 'knob2', port: 'step_part' },
                        { slot: 'knob3', port: 'step_repeats' },
                    ],
                    widgets: [{ symbol: 'song_steps', area: 'col123' }],
                },
            ],
            switches: [
                { slot: 'footswitch1', port: 'rec_undo', label: 'Rec/Undo', momentary: 1 },
                { slot: 'footswitch2', port: 'stop_clear', label: 'Stop/Clear', momentary: 1 },
            ],
        }],
    }

    const res = Auto.applyLayout(baseState, LOOPER_SPEC, layout, WIDGET_INFO, { mode: 'next_empty' })
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.targetPage, 1, 'skipped occupied Page 1 and landed on Page 2 (index 1)')
    assert.strictEqual(res.placedBindings.length, 8)
    assert.strictEqual(res.placedWidgets.length, 2)
    assert.strictEqual(Draft.findAtSlot(res.state, '/hmi/knob1', 1, 0).label, 'Trk')
    assert.strictEqual(Draft.findAtSlot(res.state, '/hmi/footswitch1', 1, 0).momentary, 1)
    assert.deepStrictEqual(res.state.widgets, [
        { page: 1, area: 'col1', instance: '/graph/ouroboros', symbol: 'loop', subpage: 0 },
        { page: 1, area: 'col123', instance: '/graph/ouroboros', symbol: 'song_steps', subpage: 2 },
    ])
}

// --- 2. Device-agnostic semantic layout adapts to Dwarf AND Duo X -------------------------------
{
    const semanticLayout = {
        id: 'universal',
        name: 'Universal Looper',
        devices: ['*'],
        knobs: [['track', 'redo', 'volume'], ['step', 'step_part']],
        switches: [{ port: 'rec_undo', momentary: 1 }, 'stop_clear'],
        widgets: [{ symbol: 'loop', prefer: 'natural' }],
    }

    // Dwarf: 2 knob groups land on Subpage I and Subpage II
    const dwarfState = Draft.create({ actuators: DWARF, pages: 8, bindings: [], widgets: [] })
    const dRes = Auto.applyLayout(dwarfState, LOOPER_SPEC, semanticLayout, WIDGET_INFO, { mode: 'next_empty' })
    assert.strictEqual(dRes.ok, true)
    assert.strictEqual(Draft.findByKey(dRes.state, '/graph/ouroboros/track').subpage, 0)
    assert.strictEqual(Draft.findByKey(dRes.state, '/graph/ouroboros/step').subpage, 1)
    assert.strictEqual(dRes.placedWidgets.length, 1)

    // Duo X: no subpages, packs sequentially across knob1, knob2, pot1, pot2 + button1, button2
    const duoxState = Draft.create({ actuators: DUOX, pages: 8, bindings: [], widgets: [] })
    const xRes = Auto.applyLayout(duoxState, LOOPER_SPEC, semanticLayout, { areas: [], available: [] }, { mode: 'next_empty' })
    assert.strictEqual(xRes.ok, true)
    assert.strictEqual(Draft.findByKey(xRes.state, '/graph/ouroboros/track').uri, '/hmi/knob1')
    assert.strictEqual(Draft.findByKey(xRes.state, '/graph/ouroboros/volume').uri, '/hmi/potentiometer1')
    assert.strictEqual(Draft.findByKey(xRes.state, '/graph/ouroboros/rec_undo').uri, '/hmi/button1')
}

// --- 3. Zero-config heuristic auto-assigner (LV2 port groups + switches + display widgets) ------
{
    const emptyDwarf = Draft.create({ actuators: DWARF, pages: 8, bindings: [], widgets: [] })
    const res = Auto.autoAssignHeuristic(emptyDwarf, LOOPER_SPEC, WIDGET_INFO, {
        mode: 'next_empty',
        includeBypass: false, // leaves both footswitches for rec_undo and stop_clear
        includeWidgets: true,
    })
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.targetPage, 0)
    // Switches got rec_undo & stop_clear
    assert.strictEqual(Draft.findAtSlot(res.state, '/hmi/footswitch1', 0, 0).symbol, 'rec_undo')
    assert.strictEqual(Draft.findAtSlot(res.state, '/hmi/footswitch2', 0, 0).symbol, 'stop_clear')
    // LV2 port groups split track_grp onto subpage 0 and song_grp onto subpage 1!
    assert.strictEqual(Draft.findByKey(res.state, '/graph/ouroboros/track').subpage, 0)
    assert.strictEqual(Draft.findByKey(res.state, '/graph/ouroboros/step').subpage, 1)
    // Display widgets followed their suggestedPorts onto subpage 0 (loop) and subpage 1 (song_steps)!
    assert.strictEqual(res.placedWidgets.length, 2)
    const loopW = res.state.widgets.find(w => w.symbol === 'loop')
    const songW = res.state.widgets.find(w => w.symbol === 'song_steps')
    assert.strictEqual(loopW.subpage, 0, 'loop widget placed on subpage 0 with track')
    assert.strictEqual(songW.subpage, 1, 'song_steps widget placed on subpage 1 with step')
}

// --- 4. Fill mode preserves existing bindings & skips external MIDI keys ------------------------
{
    const partial = Draft.create({
        actuators: DWARF,
        pages: 8,
        bindings: [
            { instance: '/graph/other', symbol: 'mix', uri: '/hmi/knob1', page: 0, subpage: 0, label: 'KeepMe', minimum: 0, maximum: 1, steps: 201 },
        ],
        widgets: [
            { page: 0, subpage: 0, area: 'col1', instance: '/graph/other', symbol: 'meter' },
        ],
    })
    const res = Auto.autoAssignHeuristic(partial, LOOPER_SPEC, WIDGET_INFO, {
        mode: 'fill',
        targetPage: 0,
        includeBypass: false,
        includeWidgets: true,
        externalKeys: { '/graph/ouroboros/volume': 'MIDI' },
    })
    assert.strictEqual(res.ok, true)
    assert.strictEqual(Draft.findAtSlot(res.state, '/hmi/knob1', 0, 0).label, 'KeepMe', 'fill mode kept existing knob1')
    assert.strictEqual(Draft.findByKey(res.state, '/graph/ouroboros/volume'), null, 'external MIDI param skipped')
    // Existing col1 widget on subpage 0 preserved; loop widget placed on free col2!
    const loopW = res.state.widgets.find(w => w.symbol === 'loop')
    assert.strictEqual(loopW.area, 'col2', 'avoided overlapping existing col1 widget')
}

// --- 5. Replace mode clears target page bindings & widgets before placing -----------------------
{
    const occupied = Draft.create({
        actuators: DWARF,
        pages: 8,
        bindings: [
            { instance: '/graph/other', symbol: 'mix', uri: '/hmi/knob1', page: 0, subpage: 0, label: 'Old', minimum: 0, maximum: 1, steps: 201 },
        ],
        widgets: [
            { page: 0, subpage: 0, area: 'col1', instance: '/graph/other', symbol: 'old_w' },
        ],
    })
    const res = Auto.autoAssignHeuristic(occupied, LOOPER_SPEC, WIDGET_INFO, {
        mode: 'replace',
        targetPage: 0,
        includeBypass: false,
        includeWidgets: true,
    })
    assert.strictEqual(res.ok, true)
    assert.strictEqual(Draft.findByKey(res.state, '/graph/other/mix'), null, 'old binding cleared on replace')
    assert.strictEqual(res.state.widgets.some(w => w.symbol === 'old_w'), false, 'old widget cleared on replace')
    assert.strictEqual(res.state.widgets.find(w => w.symbol === 'loop').area, 'col1')
}

console.log('bindings_autoassign: all checks passed')
