"""Offline tests. Run with Python and yt-dlp installed."""
import gzip
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from yt_dlp import YoutubeDL
from yt_dlp.networking.common import Response
from yt_dlp.networking.exceptions import HTTPError
from yt_dlp.utils import ExtractorError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools/yt-dlp-plugins/lingosave'))
from yt_dlp_plugins.extractor.lingosave_radiofrance import LingoRadioFranceIE
from yt_dlp_plugins.extractor._radio_archive import Wayback

PAGE = 'https://www.radiofrance.fr/franceculture/podcasts/test/demo-1234567'
MEDIA = 'https://media.radiofrance-podcast.net/podcast09/demo.m4a'
STAMP = '20261010101010'
AUDIO = b'\x00\x00\x00\x1cftypM4A ' + bytes(500)
ENTRY = {'title': 'Le voyage', 'id': 'episode-1', 'duration': 155}
EXPIRED = dict(ENTRY, isExpired=True)


def page(content, source=None, canonical=PAGE, duration='PT155S'):
    html = f'<link rel="canonical" href="{canonical}"><script>content:{json.dumps(content)}</script>'
    if source:
        obj = {'@type': 'AudioObject', 'contentUrl': source, 'duration': duration}
        html += '<script type="application/ld+json">' + json.dumps(obj) + '</script>'
    return html.encode()


class Reply(io.BytesIO):
    status = 200


class Recovery(unittest.TestCase):
    def setUp(self):
        self.ie = LingoRadioFranceIE(YoutubeDL({'quiet': True}))
        self.ie._download_webpage = lambda url, *args, **kw: page(EXPIRED).decode() if url == PAGE else ''
        self.ie._download_json = lambda *args, **kw: {}
        self.html = page(ENTRY, MEDIA)
        self.media = AUDIO
        self.requests = []
        opener = patch('urllib.request.OpenerDirector.open', side_effect=self.respond)
        opener.start()
        self.addCleanup(opener.stop)

    def respond(self, request, timeout):
        url = request.full_url
        self.requests.append(url)
        self.assertNotIn('SECRET', url)
        self.assertFalse(request.has_header('Cookie'))
        self.assertLessEqual(timeout, 6)
        if url.startswith('https://archive.org/wayback/available?'):
            target = parse_qs(urlsplit(url).query)['url'][0]
            self.assertIn(target, (PAGE, MEDIA))
            record = dict(available=True, timestamp=STAMP, status='200', url='https://example.invalid')
            return Reply(json.dumps({'archived_snapshots': {'closest': record}}).encode())
        if url.endswith('id_/' + PAGE):
            return Reply(gzip.compress(self.html))
        self.assertEqual(request.get_header('Range'), 'bytes=0-511')
        if url == MEDIA:
            return Reply(self.media)
        self.assertEqual(url, f'https://web.archive.org/web/{STAMP}id_/{MEDIA}')
        return Reply(AUDIO)

    def test_normal_episode_no_archive_requests(self):
        result = self.ie._episode(page(ENTRY, MEDIA).decode(), PAGE, 'demo', ENTRY)
        self.assertEqual(result['formats'][0]['url'], MEDIA)
        self.assertEqual(self.requests, [])

    def test_expired_reuses_valid_public_media(self):
        result = self.ie._real_extract(PAGE)
        self.assertEqual(result['lingosave_recovery'], 'snapshot-link')
        self.assertEqual(result['id'], ENTRY['id'])
        self.assertEqual(result['formats'][0]['ext'], 'm4a')
        self.assertEqual(len(self.requests), 3)

    def test_deleted_episode_and_deleted_media(self):
        def missing(url, *args, **kwargs):
            if url != PAGE:
                return ''
            raise ExtractorError('Gone', cause=HTTPError(Response(io.BytesIO(), url, headers={}, status=410)))
        self.ie._download_webpage = missing
        self.media = b'<html>gone</html>'
        result = self.ie._real_extract(PAGE)
        self.assertEqual(result['title'], ENTRY['title'])
        self.assertEqual(result['lingosave_recovery'], 'snapshot-audio')
        self.assertEqual(result['formats'][0]['url'], f'https://web.archive.org/web/{STAMP}id_/{MEDIA}')

    def test_missing_aod_query_not_forwarded(self):
        result = self.ie._episode_without_audio('', PAGE + '?token=SECRET', 'demo', ENTRY, [])
        self.assertEqual(result['webpage_url'], PAGE + '?token=SECRET')
        self.assertEqual(result['lingosave_capture'], STAMP)

    def test_no_series_fallback(self):
        with self.assertRaisesRegex(ExtractorError, 'unavailable'):
            self.ie._episode_without_audio('', PAGE + '?lingosave_episode=episode-1', 'demo', EXPIRED, [])
        self.assertFalse(self.requests)

    def test_unrelated_or_untrusted_snapshots(self):
        for bad in (page(ENTRY, MEDIA, canonical=PAGE + '9'), page(dict(ENTRY, id='other'), MEDIA),
                    page(dict(ENTRY, title='Autre'), MEDIA), page(ENTRY, MEDIA, duration='PT30S'),
                    page(ENTRY, 'https://media.radiofrance-podcast.net.evil.invalid/test.mp3'),
                    page(ENTRY, 'http://127.0.0.1/test.mp3'), page(ENTRY, MEDIA + '?token=SECRET'),
                    page(ENTRY, MEDIA) * 2 + page(ENTRY, MEDIA.replace('demo', 'other'))):
            self.html = bad
            with self.assertRaisesRegex(ExtractorError, 'no verified audio'):
                self.ie._real_extract(PAGE)
        self.assertFalse(any(url.startswith(MEDIA) for url in self.requests))

    def test_timeout_distinct_from_missing_audio(self):
        with patch('urllib.request.OpenerDirector.open', side_effect=TimeoutError()):
            with self.assertRaisesRegex(ExtractorError, 'lookup interrupted'):
                self.ie._real_extract(PAGE)

    def test_recheck_dead_direct_link(self):
        self.media = b''
        with patch.object(self.ie, '_configuration_arg', return_value=['1']):
            result = self.ie._episode(page(ENTRY, MEDIA).decode(), PAGE, 'demo', ENTRY)
        self.assertEqual(result['lingosave_recovery'], 'snapshot-audio')

    def test_failed_rebroadcast_falls_through_to_audio_snapshot(self):
        self.media = b'<html>removed</html>'
        with patch.object(self.ie, '_configuration_arg', return_value=['1']), patch.object(
                self.ie, '_rss_replay', return_value={'formats': [{'url': MEDIA}]}):
            result = self.ie._real_extract(PAGE)
        self.assertEqual(result['lingosave_recovery'], 'snapshot-audio')

    def test_size_limit(self):
        self.html = b'a' * 2048
        self.assertEqual(Wayback()._read('https://web.archive.org/web/1id_/' + PAGE, 256), b'')


if __name__ == '__main__':
    unittest.main()
