"""Read-only, bounded Wayback lookups. Never share yt-dlp cookies or follow redirects."""
import gzip
import http.client
import io
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

from yt_dlp.utils import determine_ext, extract_attributes, parse_duration


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def media_ext(address):
    if not isinstance(address, str) or not re.fullmatch(
            r'https://(?:proxycast\.radiofrance\.fr|media\.radiofrance-podcast\.net)/[^\s\\#]+', address):
        return None
    ext = determine_ext(address)
    return ext if ext in ('mp3', 'm4a', 'aac') else None


class Wayback:
    def __init__(self):
        self.deadline = time.monotonic() + 16
        self.opener = urllib.request.build_opener(_NoRedirect())
        self.interrupted = False

    def _read(self, url, limit, probe=False):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            self.interrupted = True
            return b''
        headers = {'User-Agent': 'LingoSave/1.0', 'Accept-Encoding': 'identity'}
        if probe:
            headers['Range'] = f'bytes=0-{limit - 1}'
        try:
            request = urllib.request.Request(url, headers=headers)
            with self.opener.open(request, timeout=min(6, remaining)) as response:
                if response.status not in (200, 206):
                    return b''
                if probe:
                    return response.read(limit)
                data = response.read(limit + 1)
                if data.startswith(b'\x1f\x8b') and len(data) <= limit:
                    with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
                        data = stream.read(limit + 1)
                return data if len(data) <= limit else b''
        except urllib.error.HTTPError as error:
            if error.code == 429 or error.code >= 500:
                self.interrupted = True
            error.close()
        except (EOFError, OSError, ValueError, zlib.error, http.client.HTTPException):
            self.interrupted = True
        return b''

    def closest(self, address, date=None):
        params = {'url': address}
        if date:
            params['timestamp'] = date
        data = self._read('https://archive.org/wayback/available?' + urllib.parse.urlencode(params), 32768)
        if not data:
            return None
        try:
            record = json.loads(data)['archived_snapshots'].get('closest')
            if record and record.get('available') is True and str(record.get('status')) == '200':
                stamp = record.get('timestamp')
                if isinstance(stamp, str) and re.fullmatch(r'[0-9]{14}', stamp):
                    # Build the URL from the original input, never from the returned URL.
                    return stamp
        except (KeyError, AttributeError, ValueError, TypeError, RecursionError):
            self.interrupted = True
        return None

    def playable(self, address):
        data = self._read(address, 512, probe=True)
        return len(data) >= 12 and (
            data.startswith(b'ID3') or data[4:8] == b'ftyp'
            or (data[0] == 255 and data[1] & 0xe0 == 0xe0))

    def lookup(self, ie, url, episode, display_id, title, failed=None):
        path = urllib.parse.urlsplit(url).path.rstrip('/')
        if not re.fullmatch(r'/[a-z]+/podcasts/(?:[\w%~-]+/)*[\w%~-]+-\d{6,}', path):
            return None
        page = 'https://www.radiofrance.fr' + path
        seen = set()
        # The most recent capture may already say "expired". Try an earlier capture too.
        for date in (None, '20000101'):
            stamp = self.closest(page, date)
            if not stamp or stamp in seen:
                continue
            seen.add(stamp)
            html = self._read(f'https://web.archive.org/web/{stamp}id_/{page}', 3_000_000).decode('utf-8', 'replace')
            if not html:
                continue
            links = [extract_attributes(tag) for tag in re.findall(r'<link\b[^>]*>', html, re.I)]
            if not any(link.get('rel') == 'canonical' and (link.get('href') or '').rstrip('/') == page
                       for link in links):
                continue
            content = ie._content(html, display_id)
            if not isinstance(content, dict) or content.get('expressions'):
                continue
            if content.get('id') and not isinstance(content['id'], str):
                continue
            if episode.get('id') and content.get('id') and episode['id'] != content['id']:
                continue
            tracks = {node['contentUrl']: node for obj in ie._yield_json_ld(html, display_id)
                      for node in ie._nodes(obj) if node.get('@type') == 'AudioObject'
                      and media_ext(node.get('contentUrl'))}
            if len(tracks) != 1:
                continue
            address, audio = next(iter(tracks.items()))
            # No signed links or query strings from archived HTML may be replayed.
            if '?' in address or not address.isascii():
                continue
            old_title = content.get('title') or audio.get('name')
            if not isinstance(old_title, str) or not old_title.strip():
                continue
            if title and ie._rss_text(title) != ie._rss_text(old_title):
                continue
            duration = parse_duration(audio.get('duration'))
            expected = parse_duration(str(episode.get('duration') or ''))
            if duration and expected and abs(duration - expected) > 30:
                continue
            ext = media_ext(address)
            source = 'snapshot-link'
            if address == failed or not self.playable(address):
                capture = self.closest(address, stamp)
                if not capture:
                    continue
                address = f'https://web.archive.org/web/{capture}id_/{address}'
                if address == failed or not self.playable(address):
                    continue
                source = 'snapshot-audio'
            return dict(title=old_title, address=address, ext=ext, stamp=stamp, source=source,
                        duration=duration, episode_id=content.get('id'))
