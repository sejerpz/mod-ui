#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2012-2026 MOD Audio UG
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Tests for Host.apply_hmi_bindings() and Addressings.registerMappings() group subpages.

Runs standalone on a desktop checkout with Tornado and modtools stubbed:
    python3 test/test_bindings_apply.py
"""

import json
import os
import sys
import tempfile
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

DESCRIPTOR = {
    'hmi_subpages': True,
    'addressing_pages': 4,
    'actuators': [
        {'uri': '/hmi/knob1', 'id': 0, 'name': 'Knob 1', 'subpages': ['Subpage I', 'Subpage II', 'Subpage III']},
        {'uri': '/hmi/knob2', 'id': 1, 'name': 'Knob 2', 'subpages': ['Subpage I', 'Subpage II', 'Subpage III']},
        {'uri': '/hmi/footswitch1', 'id': 3, 'name': 'Footswitch B'},
        {'uri': '/hmi/footswitch2', 'id': 4, 'name': 'Footswitch C'},
        {'uri': '/hmi/group1', 'id': 5, 'name': 'FSW B&C', 'actuator_group': ['/hmi/footswitch1', '/hmi/footswitch2']},
    ],
}

FAKE_PORTS = {
    'http://example.com/delay': [
        {'symbol': 'mix', 'properties': [], 'units': {'symbol': '%'}, 'scalePoints': []},
        {'symbol': 'time', 'properties': [], 'units': {'symbol': 'ms'}, 'scalePoints': []},
    ],
    'http://example.com/reverb': [
        {'symbol': 'decay', 'properties': [], 'units': {'symbol': 's'}, 'scalePoints': []},
        {'symbol': 'mode', 'properties': ['enumeration'], 'units': {},
         'scalePoints': [{'value': 0.0, 'label': 'Hall'}, {'value': 1.0, 'label': 'Room'}]},
    ],
}


class Anything(types.ModuleType):
    def __getattr__(self, name):
        return 0


def setup_modules():
    handle, path = tempfile.mkstemp(suffix='.json')
    with os.fdopen(handle, 'w') as fh:
        json.dump(DESCRIPTOR, fh)
    os.environ['MOD_HARDWARE_DESC_FILE'] = path

    # Minimal synchronous tornado.gen stub supporting @gen.coroutine + yield gen.Task(fn, ...)
    class FakeTask:
        def __init__(self, fn, *args, **kwargs):
            self.fn = fn
            self.args = args
            self.kwargs = kwargs

    class FakeReturn(Exception):
        def __init__(self, value=None):
            self.value = value

    def fake_coroutine(fn):
        def wrapper(*args, **kwargs):
            g = fn(*args, **kwargs)
            if not hasattr(g, '__next__'):
                return g
            try:
                task = next(g)
                while True:
                    box = []
                    def cb(*res):
                        box.append(res[0] if len(res) == 1 else res)
                    task.kwargs['callback'] = cb
                    task.fn(*task.args, **task.kwargs)
                    task = g.send(box[0] if box else None)
            except FakeReturn as ret:
                return ret.value
            except StopIteration as stop:
                return stop.value
        return wrapper

    tornado = types.ModuleType('tornado')
    tornado.gen = types.SimpleNamespace(coroutine=fake_coroutine, Task=FakeTask, Return=FakeReturn, sleep=lambda s: None)
    tornado.ioloop = types.SimpleNamespace(IOLoop=types.SimpleNamespace(instance=lambda: None),
                                           PeriodicCallback=lambda *a, **k: None)
    tornado.iostream = Anything('tornado.iostream')
    sys.modules['tornado'] = tornado
    sys.modules['tornado.gen'] = tornado.gen
    sys.modules['tornado.ioloop'] = tornado.ioloop
    sys.modules['tornado.iostream'] = tornado.iostream

    cc_mod = Anything('mod.control_chain')
    cc_mod.ControlChainDeviceListener = lambda *a, **k: types.SimpleNamespace(initialized=True)
    sys.modules['mod.control_chain'] = cc_mod

    tempo_mod = Anything('modtools.tempo')
    tempo_mod.get_divider_options = lambda *a, **k: []
    sys.modules['modtools.tempo'] = tempo_mod

    utils_mod = Anything('modtools.utils')
    utils_mod.get_plugin_control_inputs = lambda uri: FAKE_PORTS.get(uri, [])
    utils_mod.is_plugin_bypassable = lambda uri: uri != 'http://example.com/nobypass'
    sys.modules['modtools.utils'] = utils_mod
    sys.modules['modtools.lilv'] = Anything('modtools.lilv')
    sys.modules['modtools.pedalboard'] = Anything('modtools.pedalboard')

    from mod import addressings
    from mod import host as host_mod
    return addressings, host_mod, path


def make_fake_host(addressings_mod, host_mod):
    a = addressings_mod.Addressings.__new__(addressings_mod.Addressings)
    a.init()

    h = host_mod.Host.__new__(host_mod.Host)
    h.addressings = a
    h.pedalboard_modified = False
    h.hmi_widgets = [
        {'page': 0, 'subpage': 0, 'area': 'col1', 'instance': '/graph/delay', 'symbol': 'meter'},
    ]
    h.hmi_widgets_calls = []
    h.param_sets = []
    h.hmi_remaps = []
    h.hmi_unmaps = []
    h.hmi_rm_calls = []
    h.hmi_add_calls = []
    h.avail_pages_calls = []

    h.msg_callback = lambda msg: None
    h.close_jack = lambda: None
    h.mapper = host_mod.InstanceIdMapper()
    delay_id = h.mapper.get_id('/graph/delay')
    rev_id = h.mapper.get_id('/graph/reverb')
    nobyp_id = h.mapper.get_id('/graph/nobypass')

    h.plugins = {
        delay_id: {
            'instance': '/graph/delay',
            'uri': 'http://example.com/delay',
            'ports': {'mix': 50.0, 'time': 250.0, ':bypass': 0.0},
            'addressings': {},
        },
        rev_id: {
            'instance': '/graph/reverb',
            'uri': 'http://example.com/reverb',
            'ports': {'decay': 4.0, 'mode': 0.0, ':bypass': 0.0},
            'addressings': {},
        },
        nobyp_id: {
            'instance': '/graph/nobypass',
            'uri': 'http://example.com/nobypass',
            'ports': {},
            'addressings': {},
        },
    }

    def get_port_val(inst_id, sym):
        return h.plugins[inst_id]['ports'][sym]

    def fake_set_param(inst_id, sym, val, hw_id, callback=None):
        h.plugins[inst_id]['ports'][sym] = val
        h.param_sets.append((inst_id, sym, val))
        if callback:
            callback(True)

    def fake_control_rm(hw_ids, callback=None):
        h.hmi_rm_calls.append(list(hw_ids))
        if callback:
            callback(True)

    def fake_set_available_pages(pages, callback=None):
        h.avail_pages_calls.append(list(pages))
        if callback:
            callback(True)

    def fake_task_addressing(atype, hw_id, data, callback=None, send_hmi=True):
        h.hmi_add_calls.append((hw_id, data['instance_id'], data['port'], data['label']))
        if callback:
            callback(True)

    h.hmi = types.SimpleNamespace(
        initialized=True,
        control_rm=fake_control_rm,
        set_available_pages=fake_set_available_pages,
    )
    h.addr_task_get_port_value = get_port_val
    h.hmi_or_cc_parameter_set = fake_set_param
    h.set_hmi_widgets = lambda layout: (setattr(h, 'hmi_widgets', layout), h.hmi_widgets_calls.append(layout))

    a._task_get_port_value = get_port_val
    a._task_addressing = fake_task_addressing
    a._task_host_hmi_map = lambda *args: h.hmi_remaps.append(args)
    a._task_host_hmi_unmap = lambda inst_id, sym: h.hmi_unmaps.append((inst_id, sym))
    a._page_has_widgets = lambda page: any(w['page'] == page for w in h.hmi_widgets)

    return h, delay_id, rev_id


def call_apply(h, bindings, widgets=None):
    return h.apply_hmi_bindings(bindings, widgets)


def main():
    addressings_mod, host_mod, path = setup_modules()
    failures = []

    def check(ok, msg):
        print('%s  %s' % ('ok  ' if ok else 'FAIL', msg))
        if not ok:
            failures.append(msg)

    try:
        h, delay_id, rev_id = make_fake_host(addressings_mod, host_mod)

        # 1. Seed initial bindings (knob1=delay/mix, knob2=reverb/decay, fsw1=delay/:bypass momentary)
        ok, err = call_apply(h, [
            {'instance': '/graph/delay', 'port': 'mix', 'uri': '/hmi/knob1', 'label': 'Mix',
             'minimum': 0, 'maximum': 100, 'steps': 33, 'page': 0, 'subpage': 0},
            {'instance': '/graph/reverb', 'port': 'decay', 'uri': '/hmi/knob2', 'label': 'Decay',
             'minimum': 0, 'maximum': 10, 'steps': 33, 'page': 0, 'subpage': 0},
            {'instance': '/graph/delay', 'port': ':bypass', 'uri': '/hmi/footswitch1', 'label': 'Delay',
             'minimum': 0, 'maximum': 1, 'steps': 1, 'page': 0, 'subpage': 0, 'momentary': 1},
        ])
        check(ok and err is None, 'initial apply succeeds')
        check(len(h.hmi_add_calls) == 3, 'initial apply loads all 3 visible controls')
        check(h.plugins[delay_id]['ports'][':bypass'] == 1.0, 'new momentary-on :bypass initializes at rest (1.0)')

        # Reset logs for atomic swap test
        h.hmi_rm_calls.clear()
        h.hmi_add_calls.clear()
        h.param_sets.clear()

        # 2. Atomic swap knob1 <-> knob2 (move existing momentary bypass to page 1 without resetting value)
        h.plugins[delay_id]['ports'][':bypass'] = 0.0
        ok, err = call_apply(h, [
            {'instance': '/graph/delay', 'port': 'mix', 'uri': '/hmi/knob2', 'label': 'Mix',
             'minimum': 0, 'maximum': 100, 'steps': 33, 'page': 0, 'subpage': 0},
            {'instance': '/graph/reverb', 'port': 'decay', 'uri': '/hmi/knob1', 'label': 'Decay',
             'minimum': 0, 'maximum': 10, 'steps': 33, 'page': 0, 'subpage': 0},
            {'instance': '/graph/delay', 'port': ':bypass', 'uri': '/hmi/footswitch1', 'label': 'Delay',
             'minimum': 0, 'maximum': 1, 'steps': 1, 'page': 1, 'subpage': 0, 'momentary': 1},
        ], widgets=[{'page': 1, 'subpage': 0, 'area': 'col1', 'instance': '/graph/delay', 'symbol': 'meter'}])

        check(ok and err is None, 'atomic swap + page move succeeds')
        check(len(h.hmi_rm_calls) == 1 and sorted(h.hmi_rm_calls[0]) == [0, 1, 3],
              'batched single control_rm for all 3 changed visible controls')
        check(len(h.hmi_add_calls) == 2, 'only the 2 controls now on page 0 are re-added to HMI')
        check(len(h.param_sets) == 0, 'moving existing momentary binding does not alter live port values')
        check(h.hmi_widgets[0]['page'] == 1, 'display widgets updated atomically with bindings')
        check(h.addressings.available_pages[1] is True, 'page 2 became available on HMI')

        # 3. Non-HMI (MIDI) binding is untouched and cannot be overwritten by HMI apply
        midi_addr = h.addressings.add_midi(delay_id, 'time', 0, 10, 10.0, 2000.0)
        h.plugins[delay_id]['addressings']['time'] = midi_addr
        ok, err = call_apply(h, [
            {'instance': '/graph/delay', 'port': 'time', 'uri': '/hmi/knob1', 'label': 'Time',
             'minimum': 10, 'maximum': 2000, 'steps': 33, 'page': 0, 'subpage': 0},
        ])
        check(not ok and 'non-HMI' in err, 'refuses to overwrite MIDI-bound port')
        check(h.plugins[delay_id]['addressings']['mix']['actuator_uri'] == '/hmi/knob2',
              'failed validation leaves existing HMI bindings untouched')

        # 4. Slot collision and group/member collision rejected atomically
        ok, err = call_apply(h, [
            {'instance': '/graph/reverb', 'port': 'mode', 'uri': '/hmi/group1', 'label': 'Mode',
             'minimum': 0, 'maximum': 1, 'steps': 1, 'page': 0, 'subpage': 0},
            {'instance': '/graph/delay', 'port': ':bypass', 'uri': '/hmi/footswitch1', 'label': 'Delay',
             'minimum': 0, 'maximum': 1, 'steps': 1, 'page': 0, 'subpage': 0},
        ])
        check(not ok and 'collision' in err.lower(), 'group + member on same page rejected as collision')

        # 5. Non-bypassable plugin :bypass rejected
        ok, err = call_apply(h, [
            {'instance': '/graph/nobypass', 'port': ':bypass', 'uri': '/hmi/footswitch1', 'label': 'No',
             'minimum': 0, 'maximum': 1, 'steps': 1, 'page': 0, 'subpage': 0},
        ])
        check(not ok and 'no bypass' in err.lower(), 'non-bypassable plugin :bypass rejected')

        # 6. registerMappings handles two group bindings on same page with different subpages
        h.addressings.clear()
        for sub in (0, 1):
            for uri in ('/hmi/footswitch1', '/hmi/footswitch2'):
                h.addressings.add(rev_id, 'http://example.com/reverb', 'mode', uri,
                                  'Mode%d' % sub, 0.0, 1.0, 1, 0.0, False, None, 0, sub, '/hmi/group1', False, 0)
        msgs = []
        h.addressings.registerMappings(msgs.append, {rev_id: '/graph/reverb'})
        hw_maps = [m for m in msgs if m.startswith('hw_map ')]
        check(len(hw_maps) == 2, 'registerMappings emits exactly one hw_map per (group, page, subpage)')

    finally:
        os.unlink(path)

    if failures:
        print('FAILED (%d)' % len(failures))
        return 1
    print('bindings_apply: all checks passed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
