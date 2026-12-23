import assert from 'node:assert/strict';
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
assert.ok(healthData.providers.includes('Comic Vine (optional)'), 'health should list the optional Comic Vine key source');

const html = await readFile(new URL('../games/koma/index.html', import.meta.url), 'utf8');
const apiSource = await readFile(new URL('../api/proxy.js', import.meta.url), 'utf8');
const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1])
  .filter(source => source.trim().length > 0)
  .sort((a, b) => b.length - a.length);
assert.ok(inlineScripts.length, 'Koma should contain its application script');
new vm.Script(inlineScripts[0], { filename: 'games/koma/index.html' });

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
assert.match(apiSource, /searchStandardEbooks/);
assert.match(apiSource, /searchInternetArchive/);
assert.ok(!/data-book-open|window\.open|target="_blank"/.test(html), 'Koma must keep all reading and links inside the app');
assert.match(html, /id="heroResumeBtn"/);
assert.match(html, /id="searchClear"/);
assert.match(html, /id="apiSourcesList"/);
assert.match(html, /record\.kind==='text'/);
assert.match(html, /ext==='docx'/);
assert.match(html, /getElementsByTagNameNS\('\*','p'\)/);
assert.match(html, /accessKind==='public-domain-epub'/);
assert.ok(html.includes('cbz|zip|pdf|epub|txt|md|html?|fb2|docx'), 'local importer should advertise the supported text and archive extensions');
assert.ok(html.includes('id="booksFullTextOnly" type="checkbox">'), 'book discovery should show catalogue records by default');
assert.match(html, /async function validateMangaDexChapters/);
assert.match(html, /async function findMatchingMangaDexTitles/);
assert.ok(html.includes('MangaDex page failed'), 'a failed MangaDex page should trigger the approved alternate-source fallback');
assert.ok(html.includes('Verified alternative chapters were added'), 'fallback should explain when alternate chapters are available');
assert.match(html, /async function searchMangaBaka/);
assert.match(html, /async function searchMangaUpdates/);
assert.match(html, /async function searchComicVine/);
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
assert.ok(html.includes("openAs:'epub'"), 'EPUB books opened from Blob URLs must force EPUB mode');
const serviceWorker = await readFile(new URL('../games/koma/service-worker.js', import.meta.url), 'utf8');
assert.match(serviceWorker, /koma-shell-v21/);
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

  delete process.env.COMIC_VINE_API_KEY;
  process.env.COMIC_VINE_API_KEYS = 'bad-cv,good-cv';
  const comicvine = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=comicvine-search&q=One%20Piece'),
    { ip: '127.0.0.80' }
  );
  assert.equal(comicvine.status, 200);
  const comicvineBody = await comicvine.json();
  assert.equal(comicvineBody.configured, true);
  assert.equal(comicvineBody.results[0].title, 'One Piece');
  assert.deepEqual(seenComicVineKeys, ['bad-cv', 'good-cv']);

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

  // Book discovery integrations: Project Gutenberg official OPDS, Open Library metadata,
  // Standard Ebooks public Atom feed, and Internet Archive catalogue links.
  const booksResponse = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=books&q=Pride%20and%20Prejudice'),
    { ip: '127.0.0.84' }
  );
  assert.equal(booksResponse.status, 200);
  const booksPayload = await booksResponse.json();
  assert.ok(booksPayload.results.some(book => book.provider === 'Project Gutenberg' && book.accessKind === 'public-domain-epub' && book.downloadId === '1342' && book.downloadUrl === 'https://www.gutenberg.org/ebooks/1342.epub.images'));
  assert.equal(booksPayload.results.some(book => book.downloadUrl?.includes('evil.example')), false, 'untrusted EPUB acquisition hosts must be discarded');
  assert.ok(booksPayload.providers.some(provider => provider.name === 'Project Gutenberg' && provider.ok), 'official Gutenberg OPDS search should be online');
  assert.match(apiSource, /searchProjectGutenberg/);
  assert.equal(apiSource.includes('gutendex.com'), false, 'Koma must no longer depend on the blocked Gutendex API');
  assert.ok(booksPayload.results.some(book => book.sources?.includes('Open Library') && book.sourceLinks?.some(link => link.provider === 'Open Library')));
  assert.ok(booksPayload.results.some(book => book.sources?.includes('Standard Ebooks') && book.sourceLinks?.some(link => link.provider === 'Standard Ebooks' && link.url.startsWith('https://standardebooks.org/'))));
  assert.ok(booksPayload.results.some(book => book.sources?.includes('Internet Archive') && book.sourceLinks?.some(link => link.provider === 'Internet Archive' && link.url.startsWith('https://archive.org/details/'))));
  assert.ok(booksPayload.providers.some(provider => provider.name === 'Standard Ebooks' && provider.ok));
  assert.ok(booksPayload.providers.some(provider => provider.name === 'Internet Archive' && provider.ok));

  const publicEpub = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=book-file&bookId=1342'),
    { ip: '127.0.0.83' }
  );
  assert.equal(publicEpub.status, 200);
  assert.equal(publicEpub.headers.get('content-type'), 'application/epub+zip');
  assert.deepEqual([...new Uint8Array(await publicEpub.arrayBuffer())], [80, 75, 3, 4, 20, 0, 0, 0]);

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

console.log('Koma smoke tests passed: app syntax, in-app-only navigation, health/CORS, MangaDex pages, MangaBaka/MangaUpdates fallbacks, disabled Comick, Comic Vine key rotation and MAL key rotation.');
