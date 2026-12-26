import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import netlifyHandler from '../netlify/functions/proxy.mjs';

// Health, CORS and a syntax-only parse of the actual inline Koma application.
const health = await netlifyHandler(
  new Request('https://koma-reader-hz.netlify.app/api/proxy?type=health'),
  { ip: '127.0.0.99' }
);
assert.equal(health.status, 200);
assert.equal(health.headers.get('access-control-allow-origin'), '*');
const healthData = await health.json();
assert.equal(healthData.ok, true);
assert.equal(healthData.service, 'Koma API');
assert.ok(healthData.providers.includes('MangaBaka'), 'health should list the MangaBaka fallback');
assert.ok(healthData.providers.includes('MangaUpdates'), 'health should list the MangaUpdates fallback');
assert.ok(healthData.providers.includes('MangaFire'), 'health should list MangaFire');
assert.ok(healthData.providers.includes('1Manga'), 'health should list 1Manga');
assert.ok(healthData.providers.includes('Asura Scans'), 'health should list Asura Scans');
assert.ok(healthData.providers.includes('MangaKatana'), 'health should list MangaKatana');
assert.ok(healthData.providers.includes('MangaRead'), 'health should list MangaRead');
assert.ok(healthData.providers.includes('MangaPill'), 'health should list MangaPill');
assert.ok(!healthData.providers.some(name => /books|gutenberg|open library|hardcover|comic vine/i.test(name)), 'health should not list book or Comic Vine sources');

const html = await readFile(new URL('../games/koma/index.html', import.meta.url), 'utf8');
const apiSource = await readFile(new URL('../api/proxy.js', import.meta.url), 'utf8');
const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1])
  .filter(source => source.trim().length > 0)
  .sort((a, b) => b.length - a.length);
assert.ok(inlineScripts.length, 'Koma should contain its application script');
// Parse the extracted application script, not the surrounding HTML document.
const appScript = inlineScripts[0];
new vm.Script(appScript, { filename: 'games/koma/index.html' });

// Guard the core reader behavior while its UI and provider adapters evolve.
// Performance regression guards: small covers, progressive catalogue rendering and cache versions.
assert.match(html, /OFFICIAL_EXTERNAL_HOSTS/);
assert.ok(html.includes("['hosted','needs-page-check'].includes(mdChapterAvailability(ch))"), 'external publisher-only rows must never appear in the in-app chapter list');
assert.ok(html.includes('!externalUrl&&Number(attributes.pages)>0'), 'MangaDex chapter candidates must have hosted page metadata and no publisher URL');
assert.ok(html.includes('publisher-only entries were excluded'), 'empty results must explain why external-only records were hidden');
assert.match(html, /coverThumb:cleanCover/);
assert.match(html, /loading="lazy" decoding="async" fetchpriority="low" width="140" height="210"/);
assert.match(html, /Promise\.allSettled\(jobs\.map\(async\(job,index\)=>/);
assert.match(html, /coverLarge\|\|item\.cover\|\|item\.coverThumb/);
assert.match(apiSource, /mangafireRequest/);
assert.match(apiSource, /oneMangaSearch/);
assert.match(apiSource, /asuraSearch/);
assert.match(apiSource, /mangaKatanaSearch/);
assert.match(apiSource, /mangaReadSearch/);
assert.match(apiSource, /mangaPillSearch/);
assert.ok(!/data-book-open|window\.open|target="_blank"/.test(html), 'Koma must keep all reading and links inside the app');
assert.match(html, /id="heroResumeBtn"/);
assert.match(html, /id="searchClear"/);
assert.match(html, /id="apiSourcesList"/);
assert.ok(!html.includes('Books & novels'), 'the Books & novels page should be removed');
assert.ok(!html.includes('id="page-books"'), 'there must be no book page');
assert.ok(!html.includes('booksFullTextOnly'), 'book discovery controls should be removed');
assert.ok(!html.includes('openAs:'), 'EPUB reader wiring should be removed');
assert.ok(!html.includes('vendor/epub.min.js'), 'the EPUB vendor script should not load');
assert.ok(html.includes('.cbz,.cbr,.zip,application/zip'), 'the importer should only advertise manga archives');
assert.ok(html.includes("searchDirectSource('mangafire'") && html.includes("searchDirectSource('onemanga'") && html.includes("searchDirectSource('asura'") && html.includes("searchDirectSource('mangakatana'") && html.includes("searchDirectSource('mangaread'") && html.includes("searchDirectSource('mangapill'"), 'the UI should search MangaFire, 1Manga, Asura Scans, MangaKatana, MangaRead and MangaPill');
assert.ok(html.includes('mergeChapterCollections') && html.includes('DIRECT_SOURCE_ORDER'), 'the UI should merge chapter lists from all working sources by chapter number');
assert.ok(html.includes("type:'source-chapters'") && html.includes("type:'source-chapter'") && html.includes("type:'source-page'"), 'the UI should use the new source chapter and page routes');
assert.match(html, /function findApprovedFallbackSources/);
assert.match(html, /async function validateMangaDexChapters/);
assert.match(html, /async function findMatchingMangaDexTitles/);
assert.ok(html.includes('MangaDex page failed'), 'a failed MangaDex page should trigger the approved alternate-source fallback');
assert.ok(html.includes('Verified alternative chapters were added'), 'fallback should explain when alternate chapters are available');
assert.match(html, /async function searchMangaBaka/);
assert.match(html, /async function searchMangaUpdates/);
assert.ok(!html.includes('searchComicVine') && !html.includes('comicvine-search'), 'Comic Vine should be removed');
assert.match(html, /catalogueTitleMatchScore/);
assert.ok(html.includes("comick:false"), 'Comick must stay off in the default frontend configuration');
assert.ok(!/id="testComickBtn"|type:'comick-search'|type:'comick-chapters'|type:'comick-chapter'/.test(html), 'the Koma UI must not call Comick');
assert.ok(html.includes('Checking MangaBaka aliases'), 'Koma should expand title aliases from MangaBaka before chapter matching');
assert.match(html, /titleVariantMatchScore/);
assert.ok(html.includes('Checking MangaDex edition'), 'Koma should inspect multiple matching MangaDex editions');
assert.ok(html.includes('nativeTitle:m.title?.native'), 'AniList native titles must be retained for source matching');
assert.ok(html.includes("rootMargin:'500px 0px'"), 'reader should keep near-viewport lazy loading without fetching too far ahead');
assert.ok(html.includes('const MAX_READER_IMAGE_LOADS=3'), 'reader image requests should be concurrency limited');
assert.ok(html.includes('readerWidth:760'), 'reader should have a bounded default page width');
assert.ok(html.includes('readerSeek'), 'reader should support jumping to a selected page');
assert.ok(html.includes('readerFullscreen'), 'reader should expose fullscreen controls');
assert.ok(html.includes('if(cached?.blob)return cached.blob;'), 'reader should load locally cached page blobs first');
assert.ok(html.includes('await saveLocalBlob(blob,'), 'completed CBZ archives should be stored offline');
const serviceWorker = await readFile(new URL('../games/koma/service-worker.js', import.meta.url), 'utf8');
assert.match(serviceWorker, /koma-shell-v26/);
assert.match(serviceWorker, /routing\.js/);
assert.ok(!serviceWorker.includes('epub.min.js'), 'the service worker should not cache EPUB assets');
assert.match(serviceWorker, /config\.js/);

// Use controlled upstream responses for API behavior tests.
const realFetch = globalThis.fetch;
const previousMalIds = process.env.MAL_CLIENT_IDS;
const previousMalId = process.env.MAL_CLIENT_ID;
const previousComickEnabled = process.env.KOMA_ENABLE_COMICK;
const previousLegacyComickEnabled = process.env.COMICK_CHAPTERS_ENABLED;
const previousComickAllowlist = process.env.COMICK_APPROVED_HIDS;
const previousComicVineKeys = process.env.COMIC_VINE_API_KEYS;
const previousComicVineKey = process.env.COMIC_VINE_API_KEY;
const previousConsumetBase = process.env.CONSUMET_BASE_URL;
const previousConsumetProvider = process.env.CONSUMET_PROVIDER;
const previousConsumetHosts = process.env.CONSUMET_IMAGE_HOSTS;
const previousConsumetEnabled = process.env.CONSUMET_CHAPTERS_ENABLED;
const previousConsumetAllowlist = process.env.CONSUMET_APPROVED_IDS;
const seenMalKeys = [];
let sawExternalFeedQuery = false;
let sawUnavailableFeedQuery = false;
let sawMinimalFeedFallback = false;
let sawKnownGoodFeedFallback = false;
let comickChallengeHits = 0;
const seenComicVineKeys = [];
const MANGA_FIRE_AES = Buffer.from('55b802a50ae433b8c1e5bf89f0ca78e2bae784904c0de9d239884c322bb05fc0', 'hex');
function mangafireEncrypted(payload) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MANGA_FIRE_AES, nonce);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return new Response(Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]), {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream', 'x-enc': '1' }
  });
}

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);

  if (url.includes('/manga/11111111-1111-4111-8111-111111111111/feed?')) {
    sawExternalFeedQuery = sawExternalFeedQuery || url.includes('includeExternalUrl=1');
    sawUnavailableFeedQuery = sawUnavailableFeedQuery || url.includes('includeUnavailable=1');
    if (url.includes('includes%5B%5D=scanlation_group')) {
      return new Response(JSON.stringify({ data: [], total: 0 }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }
    sawMinimalFeedFallback = url.includes('translatedLanguage%5B%5D=en')
      && !url.includes('includes%5B%5D=scanlation_group');
    sawKnownGoodFeedFallback = url.includes('limit=10')
      && url.includes('includeUnavailable=1')
      && !url.includes('includeExternalUrl=1')
      && !url.includes('order%5Bchapter%5D');
    return new Response(JSON.stringify({
      data: [
        {
          id: 'external-row',
          attributes: {
            chapter: '1',
            externalUrl: 'https://mangaplus.shueisha.co.jp/viewer/123',
            isUnavailable: false
          }
        },
        {
          id: 'hosted-row',
          attributes: { chapter: '2', externalUrl: null, isUnavailable: false }
        },
        {
          id: 'removed-row',
          attributes: { chapter: '3', externalUrl: null, isUnavailable: true }
        }
      ],
      total: 3
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('/at-home/server/22222222-2222-4222-8222-222222222222')) {
    return new Response(JSON.stringify({ message: 'Chapter pages not found.' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (url.includes('/at-home/server/b04a42b5-b144-4b09-b34d-ba1490fb6200')) {
    return new Response(JSON.stringify({
      baseUrl: 'https://uploads.mangadex.org',
      chapter: {
        hash: '0123456789abcdef',
        data: ['001.jpg'],
        dataSaver: ['001.jpg']
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('uploads.mangadex.org/')) {
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200,
      headers: { 'Content-Type': 'image/jpeg' }
    });
  }

  if (url.includes('www.gutenberg.org/ebooks/search.opds/')) {
    assert.ok(url.includes('query=Pride+and+Prejudice'), 'Gutenberg search must use its official OPDS query');
    return new Response(`<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
        <entry><title>Pride and Prejudice</title><id>https://www.gutenberg.org/ebooks/1342.opds</id><author><name>Jane Austen</name></author><content type="text">Jane Austen</content></entry>
        <entry><title>Unsafe external file</title><id>https://www.gutenberg.org/ebooks/999.opds</id><author><name>Example Author</name></author></entry>
      </feed>`, { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
  }

  if (url.includes('www.gutenberg.org/ebooks/1342.opds')) {
    return new Response(`<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry><title>Pride and Prejudice</title><author><name>Jane Austen</name></author>
          <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="https://www.gutenberg.org/ebooks/1342.epub.images"/>
          <link rel="http://opds-spec.org/image" type="image/jpeg" href="https://www.gutenberg.org/cache/epub/1342/pg1342.cover.medium.jpg"/>
        </entry>
      </feed>`, { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
  }

  if (url.includes('www.gutenberg.org/ebooks/999.opds')) {
    return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Unsafe external file</title>
      <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="https://evil.example/borrowed.epub"/>
    </entry></feed>`, { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
  }

  if (url.includes('www.gutenberg.org/ebooks/1342.epub.images')) {
    return new Response(new Uint8Array([80, 75, 3, 4, 20, 0, 0, 0]), {
      status: 200, headers: { 'Content-Type': 'application/epub+zip' }
    });
  }

  if (url.includes('openlibrary.org/search.json')) {
    return new Response(JSON.stringify({ docs: [{
      key: '/works/OL123W', title: 'Pride and Prejudice', author_name: ['Jane Austen'], cover_i: 123, first_publish_year: 1813
    }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('standardebooks.org/feeds/atom/new-releases')) {
    return new Response(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Pride and Prejudice</title><id>https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice</id><author><name>Jane Austen</name></author><link rel="alternate" href="https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice"/></entry></feed>`, {
      status: 200, headers: { 'Content-Type': 'application/atom+xml' }
    });
  }

  if (url.includes('archive.org/advancedsearch.php')) {
    return new Response(JSON.stringify({ response: { docs: [{
      identifier: 'prideandprejudice_test', title: 'Pride and Prejudice', creator: ['Jane Austen'], year: '1813', mediatype: 'texts'
    }] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('api.mangadex.network/report')) {
    return new Response('', { status: 200 });
  }

  if (url.includes('api.myanimelist.net/v2/manga')) {
    const headers = new Headers(init.headers || {});
    const key = headers.get('X-MAL-CLIENT-ID');
    seenMalKeys.push(key);
    if (key === 'invalid-key') {
      return new Response(JSON.stringify({ message: 'Invalid client ID' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (key === 'working-key') {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    throw new Error('Unexpected MyAnimeList key in rotation test: ' + key);
  }

  if (url.includes('/comic/cloudflare-test')) {
    comickChallengeHits++;
    return new Response('<!doctype html><html><title>Just a moment...</title><body>Cloudflare challenge</body></html>', {
      status: 403, headers: { 'Content-Type': 'text/html' }
    });
  }

  if (url.includes('/v1.0/search/')) {
    return new Response(JSON.stringify([{
      hid: 'boruto-title',
      slug: 'boruto-two-blue-vortex',
      title: 'Boruto: Two Blue Vortex',
      country: 'jp',
      genres: [],
      cover_url: ''
    }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('/comic/boruto-title/chapters')) {
    assert.ok(url.includes('lang=gb'), 'Comick English chapters must use its gb language code');
    assert.ok(url.includes('page=0'), 'Comick chapter pagination must start at zero');
    return new Response(JSON.stringify([{
      hid: 'boruto-chapter-1',
      chap: '1',
      title: 'Boruto',
      lang: 'gb',
      group_name: ['English sample']
    }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('/comic/boruto-two-blue-vortex')) {
    return new Response(JSON.stringify({
      comic: { slug: 'boruto-two-blue-vortex' }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('/chapter/boruto-chapter-1')) {
    return new Response(JSON.stringify({
      md_images: ['sample-page.jpg']
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('meo.comick.pictures/sample-page.jpg')) {
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200,
      headers: { 'Content-Type': 'image/jpeg' }
    });
  }

  if (url.includes('https://consumet.test/manga/mangadex/Boruto')) {
    return new Response(JSON.stringify([{
      id: 'boruto-consumet',
      title: 'Boruto: Two Blue Vortex',
      countryOfOrigin: 'jp',
      isAdult: false
    }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('/manga/mangadex/info/boruto-consumet')) {
    return new Response(JSON.stringify({
      chapters: [{ id: 'boruto-consumet-chapter-1', chapterNumber: '1', language: 'en' }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('/manga/mangadex/read/boruto-consumet-chapter-1')) {
    return new Response(JSON.stringify(['https://images.consumet.test/page-1.jpg']), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }

  if (url.includes('images.consumet.test/page-1.jpg')) {
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'Content-Type': 'image/jpeg' }
    });
  }

  if (url.includes('api.mangabaka.org/v2/series/search')) {
    assert.ok(url.includes('content_rating=safe'), 'MangaBaka requests must filter safe content');
    assert.ok(url.includes('original_language=ja'), 'MangaBaka requests must keep the selected origin');
    return new Response(JSON.stringify({
      data: [{
        id: 377, state: 'active', merged_with: null, content_rating: 'safe',
        original_language: 'ja', type: 'manga', is_licensed: true, rating: 89.4,
        total_chapters: 1100, status: 'releasing', published: { start_date: '1997-07-22' },
        description: 'A pirate adventure.', cover: { x250: 'https://cdn.mangabaka.dev/cover.jpg' },
        titles: [
          { language: 'en', traits: ['official'], title: 'One Piece', is_primary: true },
          { language: 'ja', traits: ['native'], title: 'ONE PIECE', is_primary: true }
        ]
      }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('api.mangaupdates.com/v1/series/search')) {
    const body = JSON.parse(String(init.body || '{}'));
    assert.equal(body.search, 'One Piece');
    return new Response(JSON.stringify({ results: [{
      record: {
        series_id: 55099564912, title: 'One Piece', type: 'Manga', description: 'A pirate adventure.',
        image: { url: { original: 'https://cdn.mangaupdates.com/image/i1.jpg', thumb: 'https://cdn.mangaupdates.com/image/thumb/i1.jpg' } },
        year: '1997', genres: [{ genre: 'Action' }], bayesian_rating: 8.9
      }
    }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (url.includes('comicvine.gamespot.com/api/search/')) {
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('resources'), 'volume');
    const key = parsed.searchParams.get('api_key');
    seenComicVineKeys.push(key);
    if (key === 'bad-cv') {
      return new Response(JSON.stringify({ error: 'Invalid API Key', status_code: 401 }), {
        status: 401, headers: { 'Content-Type': 'application/json' }
      });
    }
    if (key === 'good-cv') {
      return new Response(JSON.stringify({ status_code: 200, results: [{
        id: 123, name: 'One Piece', description: 'A pirate comic.',
        image: { small_url: 'https://comicvine.gamespot.com/a/uploads/cover.jpg' },
        start_year: 1997, count_of_issues: 100
      }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('Unexpected Comic Vine key: ' + key);
  }

  if (url.startsWith('https://mangafire.to/api/v2/titles?')) {
    assert.ok(new URL(url).searchParams.get('vrf'), 'MangaFire requests must be signed');
    return mangafireEncrypted({ data: [{
      id: 'mf-op', title: 'One Piece', type: 'Manga', content_rating: 'safe',
      poster: { medium: 'https://s.mfcdn.nl/cover.jpg' }, latest_chapter: 1100, year: 1997, rated_avg: 9.1, status: 'releasing'
    }] });
  }
  if (url.startsWith('https://mangafire.to/api/v2/titles/mf-op/chapters')) {
    assert.ok(url.includes('language=en'), 'MangaFire chapter requests must ask for English');
    return mangafireEncrypted({ data: [{
      id: 'mf-ch-1', number: '1', name: 'Romance Dawn', volume: '1', type: 'official'
    }], meta: { has_more: false } });
  }
  if (url.startsWith('https://mangafire.to/api/v2/chapters/mf-ch-1')) {
    return mangafireEncrypted({ data: {
      id: 'mf-ch-1', number: '1', title: { id: 'mf-op' },
      pages: { items: [{ url: 'https://k1.mfcdn1.xyz/mf/page-1.jpg' }] }
    } });
  }
  if (url.startsWith('https://k1.mfcdn1.xyz/mf/page-1.jpg')) {
    assert.ok(new Headers(init.headers || {}).get('referer')?.includes('mangafire.to'), 'MangaFire page proxy must send its referer');
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'Content-Type': 'image/jpeg' }
    });
  }
  if (url.startsWith('https://1manga.co/search?q=One%20Piece')) {
    return new Response(`<html><body>
      <a href="https://1manga.co/manga/one-piece_121" class="title">One Piece</a>
      <a href="https://1manga.co/manga/piece" class="title">Piece</a>
    </body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url === 'https://1manga.co/manga/one-piece_121') {
    return new Response(`<html><body>
      <a href="https://1manga.co/chapter/one-piece_121/chapter-1"># 1 - Romance Dawn</a>
      <a href="https://1manga.co/chapter/other-title/chapter-1">Recommended chapter</a>
    </body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url === 'https://1manga.co/chapter/one-piece_121/chapter-1') {
    return new Response(`<html><body>
      <img src="https://imgx.mghcdn.com/one-piece/1/1.jpg" alt="page 1">
    </body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url.startsWith('https://imgx.mghcdn.com/one-piece/1/1.jpg')) {
    assert.ok(new Headers(init.headers || {}).get('referer')?.includes('1manga.co'), '1Manga page proxy must send its referer');
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'Content-Type': 'image/jpeg' }
    });
  }
  if (url.startsWith('https://mangakatana.com/?search=One%20Piece')) {
    return new Response(`<html><body>
      <div class="item"><div class="wrap_img"><a href="https://mangakatana.com/manga/one-piece.49"><img src="https://mangakatana.com/imgs/cover/one-piece.jpg" alt="[Cover]"></a></div>
        <div class="status ongoing">Ongoing</div><div class="text"><h3 class="title"><a href="https://mangakatana.com/manga/one-piece.49">One Piece</a><span> - Update chapter 1202</span></h3>
        <div class="genres"><a href="https://mangakatana.com/genre/action">Action</a></div><div class="summary">A pirate adventure.</div></div></div>
      <div class="item"><div class="wrap_img"><a href="https://mangakatana.com/manga/one-piece-party.9999"><img src="https://mangakatana.com/imgs/cover/party.jpg" alt="[Cover]"></a></div>
        <div class="status completed">Completed</div><div class="text"><h3 class="title"><a href="https://mangakatana.com/manga/one-piece-party.9999">One Piece Party</a><span> - 2 chapter(s)</span></h3>
        <div class="genres"><a href="https://mangakatana.com/genre/comedy">Comedy</a></div><div class="summary">A spin-off.</div></div></div>
    </body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url === 'https://mangakatana.com/manga/one-piece.49') {
    return new Response(`<html><body><table>
      <tr><td><div class="chapter"><a href="https://mangakatana.com/manga/one-piece.49/c2">Chapter 2: They Call Him Strawhat Luffy</a></div></td><td><div class="update_time">Jan-02-2020</div></td></tr>
      <tr><td><div class="chapter"><a href="https://mangakatana.com/manga/one-piece.49/c1">Chapter 1: Romance Dawn</a></div></td><td><div class="update_time">Jan-01-2020</div></td></tr>
    </table></body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url === 'https://mangakatana.com/manga/one-piece.49/c1') {
    return new Response(`<html><body><!-- ${'page filler '.repeat(50)} --><script>var thzq=['https://i1.mangakatana.com/token/test/0.jpg',];</script></body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url.startsWith('https://i1.mangakatana.com/token/test/0.jpg')) {
    assert.ok(new Headers(init.headers || {}).get('referer')?.includes('mangakatana.com'), 'MangaKatana page proxy must send its referer');
    return new Response(new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]), {
      status: 200, headers: { 'Content-Type': 'application/octet-stream' }
    });
  }
  if (url.startsWith('https://www.mangaread.org/?s=One%20Piece&post_type=wp-manga')) {
    return new Response(`<html><body>
      <div class="row c-tabs-item__content">
        <div class="col-4"><div class="tab-thumb"><a href="https://www.mangaread.org/manga/one-piece/" title="One Piece"><img src="https://www.mangaread.org/wp-content/uploads/cover.jpg" alt="Read Manga One Piece"/></a></div></div>
        <div class="col-8"><div class="post-title"><h3 class="h4"><a href="https://www.mangaread.org/manga/one-piece/">One Piece</a></h3></div></div>
      </div>
      <div class="row c-tabs-item__content">
        <div class="col-4"><div class="tab-thumb"><a href="https://www.mangaread.org/manga/one-piece-manhua/" title="One Piece Manhua"><img src="https://www.mangaread.org/wp-content/uploads/cover2.jpg" alt="Read Manhua One Piece Manhua"/></a></div></div>
        <div class="col-8"><div class="post-title"><h3 class="h4"><a href="https://www.mangaread.org/manga/one-piece-manhua/">One Piece Manhua</a></h3></div></div>
      </div>
    </body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url === 'https://www.mangaread.org/manga/one-piece/') {
    return new Response(`<html><body><ul>
      <li class="wp-manga-chapter "><a href="https://www.mangaread.org/manga/one-piece/chapter-1000-5/">Chapter 1000.5</a><span class="chapter-release-date"><i>2020</i></span></li>
      <li class="wp-manga-chapter "><a href="https://www.mangaread.org/manga/one-piece/chapter-2/">Chapter 2</a></li>
      <li class="wp-manga-chapter "><a href="https://www.mangaread.org/manga/one-piece/chapter-1-romance-dawn/">Chapter 1 - Romance Dawn</a></li>
    </ul></body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url === 'https://www.mangaread.org/manga/one-piece/chapter-1-romance-dawn/') {
    return new Response(`<html><body><!-- ${'page filler '.repeat(60)} --><div class="reading-content">
      <img id="image-0" src="\n\t\t\thttps://www.mangaread.org/wp-content/uploads/WP-manga/data/one-piece/1.jpg" class="wp-manga-chapter-img">
    </div></body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url.startsWith('https://www.mangaread.org/wp-content/uploads/WP-manga/data/one-piece/1.jpg')) {
    assert.ok(new Headers(init.headers || {}).get('referer')?.includes('mangaread.org'), 'MangaRead page proxy must send its referer');
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'Content-Type': 'image/jpeg' }
    });
  }
  if (url.startsWith('https://mangapill.com/search?q=One%20Piece&type=&status=')) {
    return new Response(`<html><body><div class="my-3 grid">
      <div>
        <a href="/manga/2/one-piece" class="relative block"><figure><img data-src="https://cdn.readdetectiveconan.com/file/mangapill/i/2.webp?h=abc" alt="One Piece"/></figure></a>
        <div class="flex flex-col justify-end">
          <a href="/manga/2/one-piece" class="mb-2"><div class="mt-3 font-black leading-tight line-clamp-2">One Piece</div></a>
          <div class="flex flex-wrap gap-1 mt-1"><div class="text-xs leading-5 bg-purple-500 text-black rounded px-1">manga</div><div class="text-xs leading-5 bg-orange-500 text-black rounded px-1">1997</div><div class="text-xs leading-5 bg-green-500 text-black rounded px-1">publishing</div></div>
          <div class="flex flex-wrap gap-1 mt-1"><div class="text-xs leading-5 bg-card rounded px-1.5">Action</div></div>
        </div>
      </div>
      <div>
        <a href="/manga/3/one-piece-manhua" class="relative block"><figure><img data-src="https://cdn.readdetectiveconan.com/file/mangapill/i/3.webp" alt="One Piece Manhua"/></figure></a>
        <div class="flex flex-col justify-end">
          <a href="/manga/3/one-piece-manhua" class="mb-2"><div class="mt-3 font-black leading-tight line-clamp-2">One Piece Manhua</div></a>
          <div class="flex flex-wrap gap-1 mt-1"><div class="text-xs leading-5 bg-purple-500 text-black rounded px-1">manhua</div></div>
          <div class="flex flex-wrap gap-1 mt-1"><div class="text-xs leading-5 bg-card rounded px-1.5">Action</div></div>
        </div>
      </div>
    </div></body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url === 'https://mangapill.com/manga/2') {
    return new Response(`<html><body><!-- ${'page filler '.repeat(60)} -->
      <a href="/chapters/2-10002000/one-piece-chapter-2" title=" Chapter 2">Chapter 2</a>
      <a href="/chapters/2-10001000/one-piece-chapter-1" title=" Chapter 1">Chapter 1</a>
      <a href="/chapters/9-90001000/other-manga-chapter-1" title=" Chapter 1">Other</a>
    </body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url === 'https://mangapill.com/chapters/2-10001000') {
    return new Response(`<html><body><!-- ${'page filler '.repeat(60)} -->
      <img class="js-page" data-src="https://cdn.readdetectiveconan.com/file/mangap/2/10001000/1.jpeg?t=1" alt="One Piece Chapter 1 Page 1" loading="lazy"/>
    </body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
  }
  if (url.startsWith('https://cdn.readdetectiveconan.com/file/mangap/2/10001000/1.jpeg')) {
    assert.ok(new Headers(init.headers || {}).get('referer')?.includes('mangapill.com'), 'MangaPill page proxy must send its referer');
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'Content-Type': 'image/jpeg' }
    });
  }
  if (url.startsWith('https://api.asurascans.com/api/series?')) {
    assert.equal(new URL(url).searchParams.get('search'), 'Solo Leveling');
    return new Response(JSON.stringify({ data: [{
      id: 9, slug: 'solo-leveling', title: 'Solo Leveling', alt_titles: ['Na Honjaman Level Up'],
      description: 'A hunter rises.', cover: 'https://cdn.asurascans.com/cover.jpg',
      status: 'Completed', type: 'Manhwa', genres: [{ name: 'Action' }]
    }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url === 'https://api.asurascans.com/api/series/solo-leveling/chapters') {
    return new Response(JSON.stringify({ data: [
      { number: '1', title: 'Awakening', is_premium: false, early_access_until: null },
      { number: '2', title: 'Locked preview', is_premium: true, early_access_until: null }
    ] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url === 'https://api.asurascans.com/api/series/solo-leveling/chapters/1') {
    return new Response(JSON.stringify({ data: { chapter: { pages: [
      { url: 'https://cdn.asurascans.com/asura-images/chapters/solo-leveling/1/001.webp' }
    ] } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url.startsWith('https://cdn.asurascans.com/asura-images/chapters/solo-leveling/1/001.webp')) {
    assert.ok(new Headers(init.headers || {}).get('referer')?.includes('asurascans.com'), 'Asura page proxy must send its referer');
    return new Response(new Uint8Array([82, 73, 70, 70]), {
      status: 200, headers: { 'Content-Type': 'image/webp' }
    });
  }

  throw new Error('Unexpected test fetch URL: ' + url);
};

try {
  // Comick is off by default: the route must answer without touching the
  // blocked upstream, so users never see a Cloudflare challenge.
  delete process.env.KOMA_ENABLE_COMICK;
  process.env.COMICK_CHAPTERS_ENABLED = 'true';
  delete process.env.COMICK_APPROVED_HIDS;
  const comickDisabled = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=comick-search&q=Boruto'),
    { ip: '127.0.0.94' }
  );
  assert.equal(comickDisabled.status, 200);
  const comickDisabledBody = await comickDisabled.json();
  assert.equal(comickDisabledBody.disabled, true);
  assert.equal(comickDisabledBody.results.length, 0);
  assert.equal(comickChallengeHits, 0, 'Comick must not be requested while disabled');

  // MangaDex external-link chapters must remain in the feed for the UI to
  // render publisher links, rather than silently discarding those rows.
  const feed = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=chapters&mangaId=11111111-1111-4111-8111-111111111111&limit=100&offset=0'),
    { ip: '127.0.0.96' }
  );
  assert.equal(feed.status, 200);
  const feedData = await feed.json();
  assert.equal(sawExternalFeedQuery, true);
  assert.equal(sawUnavailableFeedQuery, true);
  assert.equal(sawMinimalFeedFallback, true, 'an empty primary feed should trigger the minimal MangaDex retry');
  assert.equal(sawKnownGoodFeedFallback, true, 'the retry should match the known-good minimal MangaDex query');
  assert.equal(feedData.data.length, 2, 'unavailable non-external chapters must be filtered');
  assert.equal(feedData.data[0].attributes.externalUrl, 'https://mangaplus.shueisha.co.jp/viewer/123');
  assert.equal(feedData.komaPagination.scanned, 3, 'pagination must count raw upstream rows');
  assert.equal(feedData.komaPagination.nextOffset, 3, 'pagination must advance by raw upstream rows');

  // A MangaDex chapter with no At-Home page manifest must return a real 404.
  const unavailable = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=chapter&chapterId=22222222-2222-4222-8222-222222222222'),
    { ip: '127.0.0.95' }
  );
  assert.equal(unavailable.status, 404);
  assert.match((await unavailable.json()).error, /no hosted page images/i);

  // The Netlify adapter must preserve binary image bodies, not stringify them.
  const image = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=page&chapterId=b04a42b5-b144-4b09-b34d-ba1490fb6200&page=0&filename=001.jpg&quality=data-saver'),
    { ip: '127.0.0.98' }
  );
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.equal(image.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual([...new Uint8Array(await image.arrayBuffer())], [255, 216, 255, 217]);

  // New keyless catalogue fallbacks and the optional Comic Vine key route.
  const mangabaka = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=mangabaka-search&q=One%20Piece&mode=search&country=JP'),
    { ip: '127.0.0.82' }
  );
  assert.equal(mangabaka.status, 200);
  const mangabakaBody = await mangabaka.json();
  assert.equal(mangabakaBody.provider, 'MangaBaka');
  assert.equal(mangabakaBody.results[0].title, 'One Piece');
  assert.equal(mangabakaBody.results[0].country, 'JP');
  assert.ok(mangabakaBody.results[0].aliases.includes('ONE PIECE'));

  const mangaupdates = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=mangaupdates-search&q=One%20Piece'),
    { ip: '127.0.0.81' }
  );
  assert.equal(mangaupdates.status, 200);
  const mangaupdatesBody = await mangaupdates.json();
  assert.equal(mangaupdatesBody.provider, 'MangaUpdates');
  assert.equal(mangaupdatesBody.results[0].title, 'One Piece');
  assert.equal(mangaupdatesBody.results[0].country, 'JP');

  // New reading sources: catalogue search, chapter list, page manifest and page image.
  const mfSearch = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-search&source=mangafire&q=One%20Piece'),
    { ip: '127.0.0.101' }
  );
  assert.equal(mfSearch.status, 200, 'MangaFire search should respond');
  const mfSearchBody = await mfSearch.json();
  assert.equal(mfSearchBody.provider, 'MangaFire');
  assert.equal(mfSearchBody.results[0].id, 'mf-op');
  assert.equal(mfSearchBody.results[0].title, 'One Piece');

  const mfChapters = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapters&source=mangafire&titleId=mf-op'),
    { ip: '127.0.0.101' }
  );
  assert.equal(mfChapters.status, 200);
  const mfChaptersBody = await mfChapters.json();
  assert.equal(mfChaptersBody.chapters.length, 1);
  assert.equal(mfChaptersBody.chapters[0].id, 'mf-ch-1');

  const mfManifest = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapter&source=mangafire&titleId=mf-op&chapterId=mf-ch-1'),
    { ip: '127.0.0.101' }
  );
  assert.equal(mfManifest.status, 200);
  const mfManifestBody = await mfManifest.json();
  assert.equal(mfManifestBody.firstPageVerified, true);
  assert.equal(mfManifestBody.pages.length, 1);

  const mfPage = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-page&source=mangafire&titleId=mf-op&chapterId=mf-ch-1&page=0'),
    { ip: '127.0.0.101' }
  );
  assert.equal(mfPage.status, 200);
  assert.equal(mfPage.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await mfPage.arrayBuffer())], [255, 216, 255, 217]);

  const omSearch = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-search&source=onemanga&q=One%20Piece'),
    { ip: '127.0.0.102' }
  );
  assert.equal(omSearch.status, 200, '1Manga search should respond');
  const omSearchBody = await omSearch.json();
  assert.equal(omSearchBody.provider, '1Manga');
  assert.equal(omSearchBody.results[0].id, 'one-piece_121');

  const omChapters = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapters&source=onemanga&titleId=one-piece_121'),
    { ip: '127.0.0.102' }
  );
  assert.equal(omChapters.status, 200);
  const omChaptersBody = await omChapters.json();
  assert.equal(omChaptersBody.chapters.length, 1, 'recommendation chapter links must be ignored');
  assert.equal(omChaptersBody.chapters[0].id, 'chapter-1');

  const omManifest = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapter&source=onemanga&titleId=one-piece_121&chapterId=chapter-1'),
    { ip: '127.0.0.102' }
  );
  assert.equal(omManifest.status, 200);
  const omManifestBody = await omManifest.json();
  assert.equal(omManifestBody.firstPageVerified, true);
  assert.equal(omManifestBody.pages.length, 1);

  const omPage = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-page&source=onemanga&titleId=one-piece_121&chapterId=chapter-1&page=0'),
    { ip: '127.0.0.102' }
  );
  assert.equal(omPage.status, 200);
  assert.equal(omPage.headers.get('content-type'), 'image/jpeg');

  const asuraSearch = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-search&source=asura&q=Solo%20Leveling'),
    { ip: '127.0.0.103' }
  );
  assert.equal(asuraSearch.status, 200, 'Asura Scans search should respond');
  const asuraSearchBody = await asuraSearch.json();
  assert.equal(asuraSearchBody.provider, 'Asura Scans');
  assert.equal(asuraSearchBody.results[0].id, 'solo-leveling');
  assert.equal(asuraSearchBody.results[0].format, 'MANHWA');

  const asuraChapters = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapters&source=asura&titleId=solo-leveling'),
    { ip: '127.0.0.103' }
  );
  assert.equal(asuraChapters.status, 200);
  const asuraChaptersBody = await asuraChapters.json();
  assert.equal(asuraChaptersBody.chapters.length, 1, 'premium locked chapters must be filtered out');
  assert.equal(asuraChaptersBody.chapters[0].id, '1');

  const asuraManifest = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapter&source=asura&titleId=solo-leveling&chapterId=1'),
    { ip: '127.0.0.103' }
  );
  assert.equal(asuraManifest.status, 200);
  const asuraManifestBody = await asuraManifest.json();
  assert.equal(asuraManifestBody.firstPageVerified, true);
  assert.equal(asuraManifestBody.pages.length, 1);

  const asuraPage = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-page&source=asura&titleId=solo-leveling&chapterId=1&page=0'),
    { ip: '127.0.0.103' }
  );
  assert.equal(asuraPage.status, 200);
  assert.equal(asuraPage.headers.get('content-type'), 'image/webp');
  assert.deepEqual([...new Uint8Array(await asuraPage.arrayBuffer())], [82, 73, 70, 70]);

  const katanaSearch = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-search&source=mangakatana&q=One%20Piece'),
    { ip: '127.0.0.104' }
  );
  assert.equal(katanaSearch.status, 200, 'MangaKatana search should respond');
  const katanaSearchBody = await katanaSearch.json();
  assert.equal(katanaSearchBody.provider, 'MangaKatana');
  assert.equal(katanaSearchBody.results[0].id, 'one-piece.49');
  assert.equal(katanaSearchBody.results[0].chapters, 1202);

  const katanaChapters = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapters&source=mangakatana&titleId=one-piece.49'),
    { ip: '127.0.0.104' }
  );
  assert.equal(katanaChapters.status, 200);
  const katanaChaptersBody = await katanaChapters.json();
  assert.equal(katanaChaptersBody.chapters.length, 2);
  assert.equal(katanaChaptersBody.chapters[0].id, 'c1', 'chapters must be sorted oldest first');
  assert.equal(katanaChaptersBody.chapters[0].label, 'Ch. 1 — Romance Dawn');

  const katanaManifest = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapter&source=mangakatana&titleId=one-piece.49&chapterId=c1'),
    { ip: '127.0.0.104' }
  );
  assert.equal(katanaManifest.status, 200);
  const katanaManifestBody = await katanaManifest.json();
  assert.equal(katanaManifestBody.firstPageVerified, true);
  assert.equal(katanaManifestBody.pages.length, 1);

  const katanaPage = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-page&source=mangakatana&titleId=one-piece.49&chapterId=c1&page=0'),
    { ip: '127.0.0.104' }
  );
  assert.equal(katanaPage.status, 200);
  assert.equal(katanaPage.headers.get('content-type'), 'image/jpeg', 'octet-stream image bytes must be sniffed as JPEG');
  assert.deepEqual([...new Uint8Array(await katanaPage.arrayBuffer())], [255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]);

  const readSearch = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-search&source=mangaread&q=One%20Piece'),
    { ip: '127.0.0.105' }
  );
  assert.equal(readSearch.status, 200, 'MangaRead search should respond');
  const readSearchBody = await readSearch.json();
  assert.equal(readSearchBody.provider, 'MangaRead');
  assert.equal(readSearchBody.results.length, 1, 'manhua results must be excluded');
  assert.equal(readSearchBody.results[0].id, 'one-piece');
  assert.equal(readSearchBody.results[0].country, 'JP');
  assert.equal(readSearchBody.results[0].format, 'MANGA');

  const readChapters = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapters&source=mangaread&titleId=one-piece'),
    { ip: '127.0.0.105' }
  );
  assert.equal(readChapters.status, 200);
  const readChaptersBody = await readChapters.json();
  assert.equal(readChaptersBody.chapters.length, 3);
  assert.equal(readChaptersBody.chapters[0].id, 'chapter-1-romance-dawn', 'chapters must be sorted oldest first');
  assert.equal(readChaptersBody.chapters[0].label, 'Ch. 1 — Romance Dawn');
  assert.equal(readChaptersBody.chapters[0].number, 1);
  assert.equal(readChaptersBody.chapters[2].number, 1000.5);

  const readManifest = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapter&source=mangaread&titleId=one-piece&chapterId=chapter-1-romance-dawn'),
    { ip: '127.0.0.105' }
  );
  assert.equal(readManifest.status, 200);
  const readManifestBody = await readManifest.json();
  assert.equal(readManifestBody.firstPageVerified, true);
  assert.equal(readManifestBody.pages.length, 1);

  const readPage = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-page&source=mangaread&titleId=one-piece&chapterId=chapter-1-romance-dawn&page=0'),
    { ip: '127.0.0.105' }
  );
  assert.equal(readPage.status, 200);
  assert.equal(readPage.headers.get('content-type'), 'image/jpeg');

  const pillSearch = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-search&source=mangapill&q=One%20Piece'),
    { ip: '127.0.0.106' }
  );
  assert.equal(pillSearch.status, 200, 'MangaPill search should respond');
  const pillSearchBody = await pillSearch.json();
  assert.equal(pillSearchBody.provider, 'MangaPill');
  assert.equal(pillSearchBody.results.length, 1, 'manhua results must be excluded');
  assert.equal(pillSearchBody.results[0].id, '2');
  assert.equal(pillSearchBody.results[0].title, 'One Piece');
  assert.equal(pillSearchBody.results[0].country, 'JP');

  const pillChapters = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapters&source=mangapill&titleId=2'),
    { ip: '127.0.0.106' }
  );
  assert.equal(pillChapters.status, 200);
  const pillChaptersBody = await pillChapters.json();
  assert.equal(pillChaptersBody.chapters.length, 2, 'chapter links for other titles must be ignored');
  assert.equal(pillChaptersBody.chapters[0].id, '2-10001000');
  assert.equal(pillChaptersBody.chapters[0].label, 'Ch. 1');
  assert.equal(pillChaptersBody.chapters[1].id, '2-10002000');

  const pillManifest = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-chapter&source=mangapill&titleId=2&chapterId=2-10001000'),
    { ip: '127.0.0.106' }
  );
  assert.equal(pillManifest.status, 200);
  const pillManifestBody = await pillManifest.json();
  assert.equal(pillManifestBody.firstPageVerified, true);
  assert.equal(pillManifestBody.pages.length, 1);

  const pillPage = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=source-page&source=mangapill&titleId=2&chapterId=2-10001000&page=0'),
    { ip: '127.0.0.106' }
  );
  assert.equal(pillPage.status, 200);
  assert.equal(pillPage.headers.get('content-type'), 'image/jpeg');

  const removedBooks = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=books&q=Pride%20and%20Prejudice'),
    { ip: '127.0.0.80' }
  );
  assert.equal(removedBooks.status, 400, 'book route should be removed');
  assert.ok(!apiSource.includes('type === \'books\'') && !apiSource.includes("type === 'comicvine-search'"), 'book and Comic Vine routes should be removed');

  // Comick's optional chapter switch must allow the whole safe title flow:
  // catalogue search -> chapter list -> verified first image.
  process.env.KOMA_ENABLE_COMICK = 'true';
  delete process.env.COMICK_CHAPTERS_ENABLED;
  const comickSearch = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=comick-search&q=Boruto'),
    { ip: '127.0.0.93' }
  );
  assert.equal(comickSearch.status, 200);
  const comickResults = await comickSearch.json();
  assert.equal(comickResults.results[0].approvedForChapters, true);

  const comickChapters = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=comick-chapters&hid=boruto-title&slug=boruto-two-blue-vortex'),
    { ip: '127.0.0.92' }
  );
  assert.equal(comickChapters.status, 200);
  assert.equal((await comickChapters.json()).results[0].hid, 'boruto-chapter-1');

  const comickManifest = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=comick-chapter&hid=boruto-chapter-1&titleHid=boruto-title'),
    { ip: '127.0.0.91' }
  );
  assert.equal(comickManifest.status, 200);
  const comickManifestData = await comickManifest.json();
  assert.equal(comickManifestData.firstPageVerified, true);
  assert.equal(comickManifestData.pages.length, 1);

  // Title-specific Comick diagnostics must verify the selected title, English
  // chapter feed and a real first-page image rather than reusing the generic sample.
  const comickTitleDiagnostics = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=comick-title-diagnostics&q=Boruto&expectedTitle=Boruto%3A%20Two%20Blue%20Vortex&country=JP'),
    { ip: '127.0.0.90' }
  );
  assert.equal(comickTitleDiagnostics.status, 200);
  const comickTitleReport = await comickTitleDiagnostics.json();
  assert.equal(comickTitleReport.status, 'readable');
  assert.equal(comickTitleReport.candidates[0].titleMatchScore, 100);
  assert.equal(comickTitleReport.candidates[0].englishChapterCount, 1);
  assert.equal(comickTitleReport.candidates[0].firstPageVerified, true);

  // A Cloudflare HTML challenge must be converted to a short, safe JSON
  // outage and subsequent Comick requests must be paused during cooldown.
  const blockedComick = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=comick-chapters&hid=cloudflare-test&slug=cloudflare-test'),
    { ip: '127.0.0.86' }
  );
  assert.equal(blockedComick.status, 503);
  const blockedBody = await blockedComick.json();
  assert.match(blockedBody.error, /Cloudflare challenge/i);
  assert.doesNotMatch(blockedBody.error, /<!doctype html|Just a moment/i);
  const blockedChapter = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=comick-chapter&hid=some-chapter&titleHid=boruto-title'),
    { ip: '127.0.0.85' }
  );
  assert.equal(blockedChapter.status, 503);
  assert.equal(comickChallengeHits, 1, 'Comick requests should stop during the cooldown');

  // Consumet must work only after an HTTPS self-host and page-image host are configured.
  process.env.CONSUMET_BASE_URL = 'https://consumet.test';
  process.env.CONSUMET_PROVIDER = 'mangadex';
  process.env.CONSUMET_IMAGE_HOSTS = 'images.consumet.test';
  process.env.CONSUMET_CHAPTERS_ENABLED = 'true';

  const consumetSearch = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=consumet-search&q=Boruto'),
    { ip: '127.0.0.90' }
  );
  assert.equal(consumetSearch.status, 200);
  assert.equal((await consumetSearch.json()).results[0].approvedForChapters, true);

  const consumetInfo = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=consumet-info&id=boruto-consumet'),
    { ip: '127.0.0.89' }
  );
  assert.equal(consumetInfo.status, 200);
  assert.equal((await consumetInfo.json()).chapters[0].id, 'boruto-consumet-chapter-1');

  const consumetManifest = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=consumet-chapter&mangaId=boruto-consumet&chapterId=boruto-consumet-chapter-1'),
    { ip: '127.0.0.88' }
  );
  assert.equal(consumetManifest.status, 200);
  const consumetManifestData = await consumetManifest.json();
  assert.equal(consumetManifestData.firstPageVerified, true);
  assert.equal(consumetManifestData.pages.length, 1);

  const consumetPage = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=consumet-page&mangaId=boruto-consumet&chapterId=boruto-consumet-chapter-1&page=0&url='+encodeURIComponent('https://images.consumet.test/page-1.jpg')),
    { ip: '127.0.0.87' }
  );
  assert.equal(consumetPage.status, 200);
  assert.equal(consumetPage.headers.get('content-type'), 'image/jpeg');

  // A rejected metadata key rotates to the next server-side key.
  process.env.MAL_CLIENT_IDS = 'invalid-key,working-key';
  delete process.env.MAL_CLIENT_ID;
  const mal = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=mal-search&q=Koma'),
    { ip: '127.0.0.94' }
  );
  assert.equal(mal.status, 200);
  assert.deepEqual((await mal.json()).data, []);
  assert.deepEqual(seenMalKeys, ['invalid-key', 'working-key']);
} finally {
  globalThis.fetch = realFetch;
  if (previousMalIds === undefined) delete process.env.MAL_CLIENT_IDS;
  else process.env.MAL_CLIENT_IDS = previousMalIds;
  if (previousMalId === undefined) delete process.env.MAL_CLIENT_ID;
  else process.env.MAL_CLIENT_ID = previousMalId;
  if (previousComickEnabled === undefined) delete process.env.KOMA_ENABLE_COMICK;
  else process.env.KOMA_ENABLE_COMICK = previousComickEnabled;
  if (previousLegacyComickEnabled === undefined) delete process.env.COMICK_CHAPTERS_ENABLED;
  else process.env.COMICK_CHAPTERS_ENABLED = previousLegacyComickEnabled;
  if (previousComickAllowlist === undefined) delete process.env.COMICK_APPROVED_HIDS;
  else process.env.COMICK_APPROVED_HIDS = previousComickAllowlist;
  if (previousComicVineKeys === undefined) delete process.env.COMIC_VINE_API_KEYS;
  else process.env.COMIC_VINE_API_KEYS = previousComicVineKeys;
  if (previousComicVineKey === undefined) delete process.env.COMIC_VINE_API_KEY;
  else process.env.COMIC_VINE_API_KEY = previousComicVineKey;
  if (previousConsumetBase === undefined) delete process.env.CONSUMET_BASE_URL;
  else process.env.CONSUMET_BASE_URL = previousConsumetBase;
  if (previousConsumetProvider === undefined) delete process.env.CONSUMET_PROVIDER;
  else process.env.CONSUMET_PROVIDER = previousConsumetProvider;
  if (previousConsumetHosts === undefined) delete process.env.CONSUMET_IMAGE_HOSTS;
  else process.env.CONSUMET_IMAGE_HOSTS = previousConsumetHosts;
  if (previousConsumetEnabled === undefined) delete process.env.CONSUMET_CHAPTERS_ENABLED;
  else process.env.CONSUMET_CHAPTERS_ENABLED = previousConsumetEnabled;
  if (previousConsumetAllowlist === undefined) delete process.env.CONSUMET_APPROVED_IDS;
  else process.env.CONSUMET_APPROVED_IDS = previousConsumetAllowlist;
}

const preflight = await netlifyHandler(
  new Request('https://koma-reader-hz.netlify.app/api/proxy?type=health', { method: 'OPTIONS' }),
  { ip: '127.0.0.97' }
);
assert.equal(preflight.status, 204);
assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

console.log('Koma smoke tests passed: app syntax, in-app-only navigation, health/CORS, MangaDex pages, MangaFire/1Manga/Asura Scans/MangaKatana/MangaRead/MangaPill, removed books, MangaBaka/MangaUpdates fallbacks, disabled Comick and MAL key rotation.');
