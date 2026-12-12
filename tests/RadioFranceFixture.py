# Loaded only from the isolated test copy of yt-dlp, never the user's engine.
import io
import json
import os
import xml.etree.ElementTree as ET

from yt_dlp.networking.common import Response
from yt_dlp.networking.exceptions import HTTPError
from yt_dlp.utils import ExtractorError
from yt_dlp_plugins.extractor.lingosave_radiofrance import LingoRadioFranceIE as _Production

from yt_dlp_plugins.extractor._radio_archive import Wayback

# No Internet access for integration fixtures, including ambiguous rebroadcasts.
Wayback._read = lambda *args, **kwargs: b''


class LingoRadioFranceIE(_Production):
    def _episode(self, webpage, url, display_id, content):
        info = super()._episode(webpage, url, display_id, content)
        if not url.endswith('programme-100007'):
            return info
        for fmt in info['formats']:
            fmt['url'] = self._fixture().get('media', {}).get(fmt['url'], fmt['url'])
        return info

    def _fixture(self):
        with open(os.environ['LINGOSAVE_RADIO_TEST_PAGES'], encoding='utf-8-sig') as stream:
            return json.load(stream)
    def _download_webpage(self, url, *args, **kwargs):
        return self._fixture()['pages'][url]
    def _download_json(self, url, *args, **kwargs):
        data = self._fixture()['json'][url]
        if isinstance(data, int):
            if kwargs.get('fatal') is False:
                return None
            raise ExtractorError('Unable to download JSON metadata',
                                 cause=HTTPError(Response(io.BytesIO(), url, headers={}, status=data)))
        return data
    def _download_xml(self, url, *args, **kwargs):
        return ET.fromstring(self._fixture()['feeds'][url])

    def _cover_thumbnails(self, webpage, *contents):
        thumbnails = super()._cover_thumbnails(webpage, *contents)
        fixture_urls = self._fixture().get('covers', {})
        for thumbnail in thumbnails:
            thumbnail['url'] = fixture_urls.get(thumbnail['url'], thumbnail['url'])
        return thumbnails

    def _transcript(self, episode_id, aod):
        subtitles = super()._transcript(episode_id, aod)
        if subtitles:
            subtitles['fr'][0]['url'] = self._fixture()['transcripts'][episode_id]
        return subtitles
