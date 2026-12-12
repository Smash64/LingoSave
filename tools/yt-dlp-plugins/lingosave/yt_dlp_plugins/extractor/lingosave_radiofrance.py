"""Radio France podcast metadata from public pages; no JavaScript is executed."""
import base64
import binascii
import re
import unicodedata
import urllib.parse
from yt_dlp.extractor.common import InfoExtractor
from yt_dlp.networking.exceptions import HTTPError
from yt_dlp.utils import (
    ExtractorError,
    clean_html,
    extract_attributes,
    js_to_json,
    parse_duration,
    unified_strdate,
)

from ._radio_archive import Wayback, media_ext


class LingoRadioFranceIE(InfoExtractor):
    IE_NAME = 'RadioFrance:LingoSave'
    _EXPIRED_MESSAGE = 'Radio France marks this episode as unavailable.'
    _NO_AUDIO_MESSAGE = 'Radio France currently provides no audio source for this episode.'
    _VALID_URL = r'https?://(?:www\.)?radiofrance\.fr/(?P<station>franceculture|franceinter|franceinfo|francemusique|fip|mouv)/podcasts/(?P<id>[^?#]+)(?:[?#].*)?$'

    @staticmethod
    def _nodes(value):
        if isinstance(value, dict):
            yield value
            for child in value.values():
                yield from LingoRadioFranceIE._nodes(child)
        elif isinstance(value, list):
            for child in value:
                yield from LingoRadioFranceIE._nodes(child)

    def _content(self, webpage, display_id):
        return self._search_json(r'\bcontent\s*:', webpage, 'podcast data', display_id,
                                 transform_source=js_to_json, fatal=False, default={})

    @staticmethod
    def _aod_url(episode_id):
        return 'https://www.radiofrance.fr/transistor/aod/' + urllib.parse.quote(episode_id, safe='')

    def _transcript(self, episode_id, aod):
        if not isinstance(aod, dict) or aod.get('hasTranscript') is not True:
            return {}
        return {'fr': [{
            'url': self._aod_url(episode_id) + '/transcript',
            'ext': 'json',
            'name': 'Radio France – Transcription',
            'lingosave_radio_transcript': True,
        }]}

    def _cover_thumbnails(self, webpage, *contents):
        thumbnails = []
        page_cover = self._og_search_thumbnail(webpage, default=None)
        if isinstance(page_cover, str) and page_cover.startswith(('https://', 'http://')):
            thumbnails.append({'url': page_cover, 'preference': 0})
        for content in contents:
            visual = content.get('visual')
            if not isinstance(visual, dict) or visual.get('isFallback') is True:
                continue
            src = visual.get('src')
            width, height = visual.get('width'), visual.get('height')
            if (not isinstance(src, str)
                    or not re.fullmatch(r'https://www\.radiofrance\.fr/pikapi/images/[0-9a-fA-F-]{36}', src)
                    or not all(type(size) is int and 0 < size <= 8192 for size in (width, height))):
                continue
            original = f'{src}/{width}x{height}'
            thumbnails = [thumb for thumb in thumbnails if thumb['url'] != original]
            thumbnails.append({'url': original, 'width': width, 'height': height, 'preference': 1})
            break
        return thumbnails

    @staticmethod
    def _rss_text(value):
        return ' '.join(re.findall(r'\w+', unicodedata.normalize(
            'NFKC', clean_html(value) or '').casefold()))

    @staticmethod
    def _rss_url(webpage):
        for tag in re.findall(r'<link\b[^>]*>', webpage or '', re.I):
            attrs = extract_attributes(tag)
            href = attrs.get('href') or ''
            if (attrs.get('type') == 'application/rss+xml'
                    and re.fullmatch(r'https://(?:www\.)?radiofrance-podcast\.net/podcast\d+/[^/?#]+\.xml', href)):
                return href

    def _rss_replay(self, webpage, url, episode, display_id, thumbnails):
        props = episode.get('titleProps') or {}
        title = episode.get('title') or props.get('title')
        title_key = self._rss_text(title)
        summary = self._rss_text(episode.get('chapo') or episode.get('standFirst') or props.get('text'))
        page_url = urllib.parse.urlsplit(url)
        page_path = page_url.path.rstrip('/')
        playlist_entry = 'lingosave_episode' in urllib.parse.parse_qs(page_url.query)
        feed_url = self._rss_url(webpage)
        if not feed_url:
            parent = page_path.rsplit('/', 1)[0]
            concept = episode.get('concept')
            concept_path = concept.get('href') if isinstance(concept, dict) else None
            for path in dict.fromkeys((parent, concept_path)):
                if not isinstance(path, str) or not re.fullmatch(r'/[a-z]+/podcasts/[^/?#]+', path):
                    continue
                show_page = self._download_webpage(
                    'https://www.radiofrance.fr' + path, display_id,
                    note='Looking for the official podcast feed', fatal=False)
                feed_url = self._rss_url(show_page)
                if feed_url:
                    break
        if not feed_url:
            return None

        feed = self._download_xml(feed_url, display_id, note='Checking the official podcast feed', fatal=False)
        if feed is None or feed is False:
            return None

        original_id = episode.get('id')
        duration = parse_duration(str(episode.get('duration') or ''))
        exact, matches = {}, {}
        for item in feed.findall('./channel/item'):
            enclosure = item.find('enclosure')
            if enclosure is None:
                continue
            address = enclosure.get('url') or ''
            ext = media_ext(address)
            if not ext:
                continue
            feed_id = (item.findtext('guid') or '').strip()
            rss_duration = parse_duration(item.findtext('{http://www.itunes.com/dtds/podcast-1.0.dtd}duration'))
            official_link = urllib.parse.urlsplit(item.findtext('link') or '')
            same_link = (not playlist_entry
                         and official_link.hostname in ('radiofrance.fr', 'www.radiofrance.fr')
                         and official_link.path.rstrip('/') == page_path)
            if (feed_id and feed_id == original_id) or same_link:
                exact[address] = (item, feed_id, ext, rss_duration)
            elif (title_key and title_key == self._rss_text(item.findtext('title'))
                    and len(summary) >= 45 and summary in self._rss_text(item.findtext('description'))
                    and (not duration or not rss_duration or abs(duration - rss_duration) <= 30)):
                matches[address] = (item, feed_id, ext, rss_duration)
        candidates = exact or matches
        if len(candidates) != 1:
            return None

        address, (item, feed_id, ext, rss_duration) = next(iter(candidates.items()))
        title = title or clean_html(item.findtext('title'))
        if not title:
            return None
        subtitles = {}
        if re.fullmatch(r'[0-9a-fA-F-]{36}', feed_id) and (
                self.get_param('writesubtitles') or self.get_param('listsubtitles')):
            aod = self._download_json(self._aod_url(feed_id), feed_id, fatal=False,
                                      note='Checking the rebroadcast for an official transcript')
            subtitles = self._transcript(feed_id, aod)
        return {
            'id': original_id or feed_id or display_id, 'lingosave_recovery': 'rss', 'title': title.strip(), 'webpage_url': url,
            'duration': rss_duration or duration, 'upload_date': unified_strdate(item.findtext('pubDate')),
            'thumbnails': thumbnails, 'subtitles': subtitles, 'lingosave_audio_only': True, 'language': 'fr',
            'formats': [{'format_id': 'radio-audio', 'url': address, 'vcodec': 'none',
                         'acodec': 'mp3' if ext == 'mp3' else 'aac', 'ext': ext, 'language': 'fr'}],
        }

    def _episode_without_audio(self, webpage, url, display_id, episode, thumbnails, failed=None):
        expired = episode.get('isExpired') is True
        episode_id = episode.get('id')
        title = episode.get('title') or (episode.get('titleProps') or {}).get('title')
        # A retry may be for a stale AOD or RSS URL on a page with no JSON-LD.
        # Only probe those candidates after an actual transfer error.
        verify = Wayback() if not failed and self._configuration_arg('recover') else None

        def usable(address):
            return address != failed and (not verify or (media_ext(address) and verify.playable(address)))

        if not expired and episode_id:
            try:
                result = self._aod(url, episode_id, title, episode.get('duration'), thumbnails)
                if failed or verify:
                    result['formats'] = [f for f in result['formats'] if usable(f['url'])]
                if result['formats']:
                    return result
            except ExtractorError as error:
                if not error.expected or error.msg != self._NO_AUDIO_MESSAGE:
                    raise
        replay = self._rss_replay(webpage, url, episode, display_id, thumbnails)
        if replay and usable(replay['formats'][0]['url']):
            return replay

        # Never search a shared series URL as though it identified an individual episode.
        page = self._episode_page_url(episode) if 'lingosave_episode=' in url else url
        if page and re.search(r'-\d{6,}/?$', urllib.parse.urlsplit(page).path):
            archive = verify or Wayback()
            found = archive.lookup(self, page, episode, display_id, title, failed)
            if found:
                eid = episode_id or found['episode_id'] or display_id
                subs = {}
                if isinstance(eid, str) and re.fullmatch(r'[0-9a-fA-F-]{36}', eid) and (
                        self.get_param('writesubtitles') or self.get_param('listsubtitles')):
                    subs = self._transcript(eid, self._download_json(
                        self._aod_url(eid), eid, fatal=False, note='Checking the original transcript'))
                ext = found['ext']
                return {
                    'id': eid, 'title': title or found['title'], 'webpage_url': url,
                    'duration': found['duration'] or parse_duration(str(episode.get('duration') or '')),
                    'thumbnails': thumbnails, 'subtitles': subs, 'lingosave_audio_only': True,
                    'language': 'fr', 'lingosave_recovery': found['source'],
                    'lingosave_capture': found['stamp'],
                    'formats': [{'format_id': 'radio-audio', 'url': found['address'], 'vcodec': 'none',
                                 'ext': ext, 'acodec': 'mp3' if ext == 'mp3' else 'aac', 'language': 'fr'}],
                }
            if archive.interrupted:
                raise ExtractorError('Radio France archive lookup interrupted.', expected=True)
            raise ExtractorError('Radio France archive has no verified audio.', expected=True)
        raise ExtractorError(self._EXPIRED_MESSAGE if expired else self._NO_AUDIO_MESSAGE, expected=True)

    def _aod(self, url, episode_id, title, duration=None, thumbnails=None):
        try:
            data = self._download_json(self._aod_url(episode_id), episode_id,
                                       note='Downloading programme audio sources')
        except ExtractorError as error:
            if isinstance(error.cause, HTTPError) and error.cause.status in (404, 410):
                raise ExtractorError(self._NO_AUDIO_MESSAGE, expected=True) from None
            raise
        formats = []
        sources = data.get('sources') if isinstance(data, dict) else None
        for index, source in enumerate(sources or []):
            if not isinstance(source, dict):
                continue
            address = source.get('url')
            if not isinstance(address, str) or not address.startswith(('https://', 'http://')):
                continue
            high = 'hifi' in str(source.get('preset', '')).lower()
            formats.append({'format_id': f'radio-{index}', 'url': address, 'vcodec': 'none',
                            'acodec': 'mp3', 'ext': 'mp3', 'language': 'fr', 'abr': 192 if high else 128})
        if not formats:
            raise ExtractorError(self._NO_AUDIO_MESSAGE, expected=True)
        return {'id': episode_id, 'title': title or (data.get('metadata') or {}).get('secondLine') or episode_id,
                'duration': duration, 'webpage_url': url, 'formats': formats,
                'subtitles': self._transcript(episode_id, data), 'thumbnails': thumbnails or [],
                'lingosave_audio_only': True, 'language': 'fr'}

    def _episode(self, webpage, url, display_id, content):
        thumbnails = self._cover_thumbnails(webpage, content)
        audio = next((node for node in self._yield_json_ld(webpage, display_id)
                      for node in self._nodes(node)
                      if node.get('@type') == 'AudioObject' and node.get('contentUrl')), None)
        if not audio or content.get('isExpired') is True:
            return self._episode_without_audio(webpage, url, display_id, content, thumbnails)
        audio_url = audio['contentUrl']
        if not isinstance(audio_url, str) or not audio_url.startswith(('https://', 'http://')):
            return self._episode_without_audio(webpage, url, display_id, content, thumbnails)
        if self._configuration_arg('recover') and media_ext(audio_url) and not Wayback().playable(audio_url):
            return self._episode_without_audio(webpage, url, display_id, content, thumbnails, failed=audio_url)
        ext = media_ext(audio_url) or 'mp3'
        title = content.get('title') or audio.get('name') or self._og_search_title(webpage)
        title = title.strip()
        episode_id = content.get('id')
        media_id = episode_id or re.search(r'(\d{6,})(?:[/?#]|$)', url)
        if not isinstance(media_id, str):
            media_id = media_id.group(1) if media_id else display_id
        subtitles = {}
        if isinstance(episode_id, str) and episode_id and (
                self.get_param('writesubtitles') or self.get_param('listsubtitles')):
            aod = self._download_json(self._aod_url(episode_id), episode_id, fatal=False,
                                      note='Checking for an official Radio France transcript')
            subtitles = self._transcript(episode_id, aod)
        return {'id': media_id, 'title': title, 'webpage_url': url, 'subtitles': subtitles,
                'thumbnails': thumbnails,
                'duration': parse_duration(audio.get('duration')),
                'upload_date': unified_strdate(audio.get('datePublished')),
                'lingosave_audio_only': True, 'language': 'fr',
                'formats': [{'format_id': 'radio-audio', 'url': audio_url,
                             'vcodec': 'none', 'acodec': 'mp3' if ext == 'mp3' else 'aac', 'ext': ext, 'language': 'fr'}]}

    @staticmethod
    def _with_query(url, **updates):
        parsed = urllib.parse.urlsplit(url)
        query = urllib.parse.parse_qs(parsed.query)
        for key, value in updates.items():
            if value is None:
                query.pop(key, None)
            else:
                query[key] = [str(value)]
        return urllib.parse.urlunsplit(parsed._replace(
            query=urllib.parse.urlencode(query, doseq=True), fragment=''))

    def _episode_page_url(self, episode):
        href = (episode.get('titleProps') or {}).get('href') or episode.get('path')
        if not href:
            return None
        candidate = urllib.parse.urljoin('https://www.radiofrance.fr/', href)
        match = self._match_valid_url(candidate)
        # A selection may link several different episodes to their shared series page.
        if match and re.search(r'-\d{6,}/?$', match.group('id')):
            return candidate

    def _next_page_url(self, current_url, next_page):
        if isinstance(next_page, dict):
            next_page = next_page.get('href') or next_page.get('url')
        if type(next_page) is int or (isinstance(next_page, str) and re.fullmatch(r'\d{1,9}', next_page)):
            return self._with_query(current_url, p=next_page)
        if isinstance(next_page, str):
            if ((next_page.startswith('/') and not next_page.startswith('//'))
                    or next_page.startswith(('https://www.radiofrance.fr/', '?p='))):
                return urllib.parse.urljoin(current_url, next_page)
            # The website exposes the next offset as a Base64 cursor and uses ?p=N in page links.
            try:
                offset = base64.b64decode(next_page, validate=True)
            except (binascii.Error, ValueError):
                offset = b''
            if re.fullmatch(rb'[1-9]\d{0,8}', offset):
                query = urllib.parse.parse_qs(urllib.parse.urlsplit(current_url).query)
                page = query.get('p', ['1'])[0]
                if re.fullmatch(r'[1-9]\d{0,8}', page):
                    return self._with_query(current_url, p=int(page) + 1)
        raise ExtractorError('Radio France pagination format is unsupported.', expected=True)

    def _real_extract(self, url):
        match = self._match_valid_url(url)
        display_id = match.group('id').strip('/')
        requested = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).get('lingosave_episode', [None])[0]
        if not requested and display_id.startswith('selection-') and '/' not in display_id:
            url = self._with_query(url, p=None)
        try:
            webpage = self._download_webpage(url, display_id)
        except ExtractorError as error:
            if (requested or not re.search(r'-\d{6,}$', display_id)
                    or not isinstance(error.cause, HTTPError) or error.cause.status not in (404, 410)):
                raise
            return self._episode_without_audio('', url, display_id, {'isExpired': True}, [])
        content = self._content(webpage, display_id) or {}
        if not content.get('expressions'):
            return self._episode(webpage, url, display_id, content)
        if requested:
            entry = next((e for e in content['expressions'].get('items', []) if e.get('id') == requested), None)
            if not entry:
                raise ExtractorError('所选节目已不在此系列中，请重新解析系列。', expected=True)
            episode_page = self._episode_page_url(entry)
            if episode_page and entry.get('isExpired') is not True:
                return self.url_result(episode_page, ie=self.ie_key())
            return self._episode_without_audio(webpage, url, display_id, entry,
                                               self._cover_thumbnails(webpage, content, entry))
        metadata = content
        thumbnails = self._cover_thumbnails(webpage, metadata)
        limit = self.get_param('playlistend')
        entries, seen, pages, cursors = [], set(), set(), set()
        current_url = url
        for page_number in range(1, 201):
            if current_url in pages:
                raise ExtractorError('Radio France 节目分页重复，已停止以免遗漏节目。', expected=True)
            pages.add(current_url)
            expressions = content.get('expressions') or {}
            for episode in expressions.get('items') or []:
                eid = episode.get('id')
                if not eid or eid in seen:
                    continue
                seen.add(eid)
                props = episode.get('titleProps') or {}
                episode_url = self._episode_page_url(episode) or self._with_query(
                    current_url, lingosave_episode=eid)
                title = props.get('title') or episode.get('title') or props.get('text') or eid
                entries.append(self.url_result(episode_url, ie=self.ie_key(), video_id=eid,
                                               video_title=title.strip()))
                if limit and len(entries) >= limit:
                    break
            if limit and len(entries) >= limit:
                break
            next_page = expressions.get('next')
            if not next_page:
                break
            cursor = str(next_page)
            if cursor in cursors:
                raise ExtractorError('Radio France repeats the same pagination cursor.', expected=True)
            cursors.add(cursor)
            current_url = self._next_page_url(current_url, next_page)
            webpage = self._download_webpage(current_url, display_id, note=f'Downloading podcast page {page_number + 1}')
            content = self._content(webpage, display_id)
        else:
            raise ExtractorError('Radio France 节目超过支持的 200 页，请分批添加。', expected=True)
        if not entries:
            raise ExtractorError('此系列暂无可识别的节目。', expected=True)
        return self.playlist_result(entries, metadata.get('id') or display_id,
                                    metadata.get('title') or self._og_search_title(webpage),
                                    playlist_count=metadata.get('expressionCount') or len(entries),
                                    thumbnails=thumbnails, lingosave_audio_only=True)