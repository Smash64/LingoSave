"""Run with a Python environment containing yt-dlp; requires PowerShell 7.

Checks the packaged app with an external engine, without accessing Radio France.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

import yt_dlp

parser = argparse.ArgumentParser()
parser.add_argument('--pwsh', default=shutil.which('pwsh'))
parser.add_argument('--package', type=Path, default=Path(__file__).resolve().parents[1] / 'dist/LingoSave-macOS-arm64-preview.zip')
args = parser.parse_args()
if not args.pwsh:
    parser.error('PowerShell 7 is required (--pwsh).')

with tempfile.TemporaryDirectory(prefix='LingoSave app é ') as temporary:
    with zipfile.ZipFile(args.package) as archive:
        archive.extractall(temporary)
    root = Path(temporary) / 'LingoSave.app/Contents/Resources/app'
    env = dict(os.environ, LINGO_TEST_ROOT=str(root))
    command = ". (Join-Path $env:LINGO_TEST_ROOT 'site-catalog.ps1'); ConvertTo-Json -InputObject @(Get-LingoYtDlpPluginArguments) -Compress"
    plugin_args = json.loads(subprocess.check_output([args.pwsh, '-NoProfile', '-Command', command], env=env, text=True))
    options = yt_dlp.parse_options(['--ignore-config', *plugin_args])
    # Mirror CLI startup: parse_options alone does not initialize plugin globals.
    yt_dlp.plugin_dirs.value = options.options.plugin_dirs
    yt_dlp._load_all_plugins()
    with yt_dlp.YoutubeDL(dict(options.ydl_opts, quiet=True)) as engine:
        for slug in ('serie-la-lecture-de-la-mort-d-ivan-ilitch-de-leon-tolstoi',
                     'serie-virginia-woolf-et-vita-sackville-west-correspondance-1923-1941'):
            url = 'https://www.radiofrance.fr/franceculture/podcasts/' + slug
            extractor = next(engine.get_info_extractor(key) for key, ie in engine._ies.items() if ie.suitable(url))
            assert extractor.ie_key() == 'LingoRadioFrance', extractor.ie_key()
            content = dict(id=slug, title='Série test', expressionCount=2,
                           visual=dict(src='https://www.radiofrance.fr/pikapi/images/0b258405-3e1c-449e-8287-8faf825ae1a8', width=1800, height=1000),
                           expressions=dict(items=[dict(id=f'episode-{i}', titleProps=dict(title=f'Épisode {i}', href=f'/franceculture/podcasts/test/episode-{100000+i}')) for i in (1, 2)]))
            extractor._download_webpage = lambda *a, **k: '<script>content:' + json.dumps(content) + '</script>'
            # A call to the obsolete JSON metadata API would fail this offline test.
            extractor._download_json = lambda *a, **k: (_ for _ in ()).throw(AssertionError('Obsolete RadioFrancePodcast API was called'))
            result = engine.extract_info(url, download=False, process=False)
            assert result['_type'] == 'playlist'
            assert len(result['entries']) == 2
            assert result['thumbnails'][-1]['url'].endswith('/1800x1000')
            print('PASS packaged external engine selects LingoRadioFrance, expands series and preserves cover:', slug)
    (root / 'tools/yt-dlp-plugins/lingosave/yt_dlp_plugins/extractor/lingosave_radiofrance.py').unlink()
    failed = subprocess.run([args.pwsh, '-NoProfile', '-Command', "$ErrorActionPreference='Stop'; " + command], env=env, capture_output=True, text=True)
    assert failed.returncode != 0 and '插件缺失' in failed.stderr
    print('PASS missing bundled plugin reports reinstall error instead of silently using built-in extractor')
