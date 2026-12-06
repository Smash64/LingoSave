"""Official Radio France podcast feeds and their individual episode enclosures."""
import hashlib
import re
import urllib.parse

from yt_dlp.utils import ExtractorError, clean_html, determine_ext, parse_duration, unified_strdate

from .lingosave_radiofrance import LingoRadioFranceIE


class LingoRadioFranceFeedIE(LingoRadioFranceIE):
    IE_NAME = 'RadioFrance:LingoSaveRSS'
    _VALID_URL = (
        r'https://(?:www\.)?radiofrance-podcast\.net/'
        r'(?:podcast\d+)/(?P<id>[A-Za-z0-9_-]+)\.xml(?:[?#].*)?$')
    _ITUNES = '{http://www.itunes.com/dtds/podcast-1.0.dtd}'

    def _rss_entry(self, item):
        enclosure = item.find('enclosure')
        address = enclosure.get('url') if enclosure is not None else None
        if not address:
            return None
        parsed = urllib.parse.urlsplit(address)
        if parsed.scheme != 'https' or parsed.netloc not in (
                'proxycast.radiofrance.fr', 'media.radiofrance-podcast.net'):
            return None
        ext = determine_ext(address)
        if ext not in ('mp3', 'm4a', 'aac'):
            return None
        guid = (item.findtext('guid') or '').strip()
        if not guid:
            return None
        if re.fullmatch(r'[0-9a-fA-F-]{36}', guid):
            episode_id = guid.lower()
        else:
            episode_id = hashlib.sha256(guid.encode()).hexdigest()
        return episode_id, address, ext

    def _real_extract(self, url):
        feed_id = self._match_id(url)
        feed_url = url.split('#', 1)[0].split('?', 1)[0]
        requested = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).get('lingosave_episode', [None])[0]
        feed = self._download_xml(feed_url, feed_id, note='Downloading the official Radio France RSS')
        channel = feed.find('channel')
        if channel is None:
            raise ExtractorError('Radio France RSS is missing its channel.', expected=True)
        entries = []
        seen = set()
        for item in channel.findall('item'):
            entry = self._rss_entry(item)
            if not entry:
                continue
            episode_id, address, ext = entry
            if episode_id in seen:
                continue
            seen.add(episode_id)
            title = clean_html(item.findtext('title')) or episode_id
            episode_url = self._with_query(feed_url, lingosave_episode=episode_id)
            if episode_id == requested:
                subtitles = {}
                if re.fullmatch(r'[0-9a-f-]{36}', episode_id) and (
                        self.get_param('writesubtitles') or self.get_param('listsubtitles')):
                    aod = self._download_json(self._aod_url(episode_id), episode_id, fatal=False,
                                              note='Checking for an official transcript')
                    subtitles = self._transcript(episode_id, aod)
                image = item.find(self._ITUNES + 'image')
                cover = image.get('href') if image is not None else channel.findtext('image/url')
                if not cover or urllib.parse.urlsplit(cover).netloc not in (
                        'www.radiofrance.fr', 'radiofrance.fr', 'media.radiofrance-podcast.net'):
                    cover = None
                return {
                    'id': episode_id, 'title': title, 'webpage_url': episode_url,
                    'thumbnail': cover, 'subtitles': subtitles,
                    'duration': parse_duration(item.findtext(self._ITUNES + 'duration')),
                    'upload_date': unified_strdate(item.findtext('pubDate')),
                    'lingosave_audio_only': True, 'language': 'fr',
                    'formats': [{'format_id': 'radio-audio', 'url': address, 'vcodec': 'none',
                                 'acodec': 'mp3' if ext == 'mp3' else 'aac', 'ext': ext, 'language': 'fr'}],
                }
            entries.append(self.url_result(
                episode_url, ie=self.ie_key(), video_id=episode_id, video_title=title))

        if requested:
            raise ExtractorError('This episode is no longer in the official Radio France RSS.', expected=True)
        return self.playlist_result(entries, feed_id, clean_html(channel.findtext('title')),
                                    playlist_count=len(entries), lingosave_audio_only=True)
