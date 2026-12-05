#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2012-2026 MOD Audio UG
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Tests for Host.hmi_layouts_available() bundle + user override loading.

    python3 test/test_hmi_layouts_backend.py
"""

import json
import os
import shutil
import sys
import tempfile
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)


class Anything(types.ModuleType):
    def __getattr__(self, name):
        return 0


def main():
    tmp = tempfile.mkdtemp(prefix='hmi_layouts_test_')
    bundle_dir = os.path.join(tmp, 'looper.lv2')
    user_dir = os.path.join(tmp, 'user_files')
    user_layouts_dir = os.path.join(user_dir, 'hmi-layouts')
    os.makedirs(bundle_dir)
    os.makedirs(user_layouts_dir)

    failures = []
    def check(ok, msg):
        print('%s  %s' % ('ok  ' if ok else 'FAIL', msg))
        if not ok:
            failures.append(msg)

    try:
        # Write a bundle hmi-layouts.json with Dwarf, Duo X, and Universal layouts
        with open(os.path.join(bundle_dir, 'hmi-layouts.json'), 'w') as fh:
            json.dump({
                'format': 'mod-hmi-layouts',
                'version': 1,
                'layouts': [
                    {'id': 'universal', 'name': 'Universal', 'devices': ['*'], 'knobs': ['track']},
                    {'id': 'dwarf-live', 'name': 'Dwarf Live', 'devices': ['dwarf'], 'pages': [{'switches': []}]},
                    {'id': 'duox-only', 'name': 'Duo X Only', 'devices': ['duox'], 'pages': [{'switches': []}]},
                ],
            }, fh)

        # Write a user override that overrides `dwarf-live` and adds `my-custom`
        with open(os.path.join(user_layouts_dir, 'looper.json'), 'w') as fh:
            json.dump({
                'plugin': 'http://example.com/looper',
                'format': 'mod-hmi-layouts',
                'version': 1,
                'layouts': [
                    {'id': 'dwarf-live', 'name': 'Dwarf Live (User Tweaked)', 'devices': ['dwarf'], 'pages': [{'switches': []}]},
                    {'id': 'my-custom', 'name': 'My Jam Layout', 'devices': ['dwarf'], 'knobs': ['volume']},
                ],
            }, fh)

        # Write a malformed file that must be ignored cleanly
        with open(os.path.join(user_layouts_dir, 'broken.json'), 'w') as fh:
            fh.write('{not json')

        # Stub tornado & modtools
        tornado = types.ModuleType('tornado')
        tornado.gen = types.SimpleNamespace(coroutine=lambda f: f, Task=object, Return=Exception, sleep=lambda s: None)
        tornado.ioloop = types.SimpleNamespace(IOLoop=types.SimpleNamespace(instance=lambda: None), PeriodicCallback=lambda *a, **k: None)
        tornado.iostream = Anything('tornado.iostream')
        sys.modules['tornado'] = tornado
        sys.modules['tornado.gen'] = tornado.gen
        sys.modules['tornado.ioloop'] = tornado.ioloop
        sys.modules['tornado.iostream'] = tornado.iostream
        sys.modules['mod.control_chain'] = Anything('mod.control_chain')
        sys.modules['modtools.tempo'] = Anything('modtools.tempo')
        sys.modules['modtools.lilv'] = Anything('modtools.lilv')
        sys.modules['modtools.pedalboard'] = Anything('modtools.pedalboard')

        utils_mod = Anything('modtools.utils')
        utils_mod.get_plugin_info = lambda uri: {'bundles': [bundle_dir + '/'], 'name': 'Looper'} if uri == 'http://example.com/looper' else {}
        sys.modules['modtools.utils'] = utils_mod

        import mod.settings as settings_mod
        settings_mod.USER_FILES_DIR = user_dir
        from mod import host as host_mod

        h = host_mod.Host.__new__(host_mod.Host)
        h.msg_callback = lambda m: None
        h.close_jack = lambda: None
        h.descriptor = {'platform': 'dwarf'}
        h.plugins = {
            0: {'instance': '/graph/looper', 'uri': 'http://example.com/looper'},
        }

        res = h.hmi_layouts_available()
        check(res['platform'] == 'dwarf', 'reports dwarf platform')
        looper_layouts = res['layoutsByInstance'].get('/graph/looper', [])
        ids = [l['id'] for l in looper_layouts]
        check('duox-only' not in ids, 'filters out Duo X-only layout on Dwarf')
        check(ids == ['dwarf-live', 'my-custom', 'universal'], 'orders exact device & user layouts before universal')
        check(looper_layouts[0]['name'] == 'Dwarf Live (User Tweaked)' and looper_layouts[0]['source'] == 'user',
              'user layout overrides bundle layout with matching id')

        # Switch platform to duox: should see duox-only + universal
        h.descriptor = {'platform': 'duox'}
        res_x = h.hmi_layouts_available()
        ids_x = [l['id'] for l in res_x['layoutsByInstance'].get('/graph/looper', [])]
        check(ids_x == ['duox-only', 'universal'], 'filters properly for Duo X platform')

    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    if failures:
        print('FAILED (%d)' % len(failures))
        return 1
    print('hmi_layouts_backend: all checks passed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
