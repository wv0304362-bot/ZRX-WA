const axios = require('axios');
const cheerio = require('cheerio');

const SOURCE_URLS = (
    process.env.ANIME_SOURCE_URLS ||
    process.env.ANIME_SOURCE_URL ||
    'https://animesonlines.cc'
)
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);

const BASE_URL = SOURCE_URLS[0] || 'https://animesonlines.cc';
const PROXY_LIST = [];

const BLOCKED_TERMS = [
    'hentai',
    '+18',
    'xxx',
    'ecchi',
    'adult',
    'erótico',
    'erotico',
    'nsfw',
];

const EMERGENCY_CATALOG = [
    {
        id: encodeURIComponent(`${BASE_URL}/anime/kusuriya-no-hitorigoto-3-dublado/#anime-episodes`),
        slug: 'kusuriya-no-hitorigoto-3-dublado',
        title: 'Kusuriya no Hitorigoto (Dublado)',
        poster: 'https://cdn.myanimelist.net/images/anime/1708/138033l.jpg',
        epInfo: 'Ep. 1+',
        audio: 'DUBLADO',
        sourceUrl: `${BASE_URL}/anime/kusuriya-no-hitorigoto-3-dublado/#anime-episodes`,
    },
    {
        id: encodeURIComponent(`${BASE_URL}/anime/jujutsu-kaisen-dublado/#anime-episodes`),
        slug: 'jujutsu-kaisen-dublado',
        title: 'Jujutsu Kaisen (Dublado)',
        poster: 'https://cdn.myanimelist.net/images/anime/1171/109222l.jpg',
        epInfo: '47 eps',
        audio: 'DUBLADO',
        sourceUrl: `${BASE_URL}/anime/jujutsu-kaisen-dublado/#anime-episodes`,
    },
    {
        id: encodeURIComponent(`${BASE_URL}/anime/solo-leveling-dublado/#anime-episodes`),
        slug: 'solo-leveling-dublado',
        title: 'Solo Leveling (Dublado)',
        poster: 'https://cdn.myanimelist.net/images/anime/1926/140799l.jpg',
        epInfo: '12 eps',
        audio: 'DUBLADO',
        sourceUrl: `${BASE_URL}/anime/solo-leveling-dublado/#anime-episodes`,
    },
    {
        id: encodeURIComponent(`${BASE_URL}/anime/kimetsu-no-yaiba-dublado/#anime-episodes`),
        slug: 'kimetsu-no-yaiba-dublado',
        title: 'Demon Slayer: Kimetsu no Yaiba',
        poster: 'https://cdn.myanimelist.net/images/anime/1286/99889l.jpg',
        epInfo: '55 eps',
        audio: 'DUBLADO',
        sourceUrl: `${BASE_URL}/anime/kimetsu-no-yaiba-dublado/#anime-episodes`,
    },
    {
        id: encodeURIComponent(`${BASE_URL}/anime/naruto-shippuden-dublado/#anime-episodes`),
        slug: 'naruto-shippuden-dublado',
        title: 'Naruto Shippuden',
        poster: 'https://cdn.myanimelist.net/images/anime/1565/111305l.jpg',
        epInfo: '500 eps',
        audio: 'DUBLADO',
        sourceUrl: `${BASE_URL}/anime/naruto-shippuden-dublado/#anime-episodes`,
    },
    {
        id: encodeURIComponent(`${BASE_URL}/anime/one-piece/#anime-episodes`),
        slug: 'one-piece',
        title: 'One Piece',
        poster: 'https://cdn.myanimelist.net/images/anime/1244/138851l.jpg',
        epInfo: 'Em lançamento',
        audio: 'LEGENDADO',
        sourceUrl: `${BASE_URL}/anime/one-piece/#anime-episodes`,
    },
];

function isBlocked(text = '') {
    const lower = String(text).toLowerCase();
    return BLOCKED_TERMS.some((term) => lower.includes(term));
}

function absolutizeUrl(url = '', base = BASE_URL) {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    if (url.startsWith('//')) return `https:${url}`;
    return `${base}/${url.replace(/^\/+/, '')}`;
}

function slugifyTitle(title = '', dubbed = false) {
    const clean = String(title)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    if (!clean) return '';
    return dubbed && !clean.endsWith('-dublado') ? `${clean}-dublado` : clean;
}

function buildAnimePageUrl(slug = '', base = BASE_URL) {
    const cleanSlug = String(slug).replace(/^\/+|\/+$/g, '').replace(/#.*$/, '');
    return `${base}/anime/${cleanSlug}/#anime-episodes`;
}

async function fetchPage(url, referer = `${BASE_URL}/`) {
    const resp = await axios.get(url, {
        timeout: 3500,
        maxRedirects: 5,
        validateStatus: (status) => status >= 200 && status < 400,
        headers: {
            'User-Agent':
                'Mozilla/5.0 (Linux; Android 14; SM-A065M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8',
            Referer: referer,
        },
    });

    const html = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
    const isChallenge =
        /just a moment|checking your browser|cf-browser-verification|ddos-guard/i.test(html) &&
        html.length < 25000;

    if (isChallenge) {
        const err = new Error('Desafio anti-bot detectado no site de origem.');
        err.code = 'BOT_CHALLENGE';
        throw err;
    }

    return { html, strategy: 'direct' };
}

function extractCards($, base = BASE_URL) {
    const items = [];
    const seen = new Set();

    $('a[href*="/anime/"]').each((_, el) => {
        const a = $(el);
        const href = absolutizeUrl(a.attr('href') || '', base);
        const img = a.find('img').first();
        const title = (img.attr('alt') || a.attr('title') || a.text() || '').trim();
        const poster = absolutizeUrl(
            img.attr('data-src') || img.attr('data-lazy-src') || img.attr('src') || '',
            base
        );

        if (!href || !title || title.length < 2 || isBlocked(title) || isBlocked(href)) return;

        const cleanId = encodeURIComponent(href);
        if (seen.has(cleanId)) return;
        seen.add(cleanId);

        const isDub = /dublado|\bdub\b/i.test(`${href} ${title}`);
        items.push({
            id: cleanId,
            title,
            poster,
            epInfo: '',
            audio: isDub ? 'DUBLADO' : 'LEGENDADO',
            sourceUrl: href,
        });
    });

    return items;
}

async function fetchJikanAsSourceLinks(query = '') {
    const endpoint = query
        ? `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&sfw=true&limit=20`
        : `https://api.jikan.moe/v4/top/anime?filter=bypopularity&sfw=true&limit=20`;

    const resp = await axios.get(endpoint, { timeout: 3500 });
    const list = Array.isArray(resp.data?.data) ? resp.data.data : [];

    return list
        .filter((item) => {
            const rating = String(item.rating || '').toLowerCase();
            const title = String(item.title || '');
            return !rating.includes('rx') && !rating.includes('hentai') && !isBlocked(title);
        })
        .map((item) => {
            const baseTitle = item.title_english || item.title || 'Anime';
            const slug = slugifyTitle(baseTitle, false);
            const sourceUrl = buildAnimePageUrl(slug, BASE_URL);
            return {
                id: encodeURIComponent(sourceUrl),
                slug,
                title: baseTitle,
                poster: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '',
                epInfo: item.episodes ? `${item.episodes} eps` : item.type || '',
                audio: 'LEGENDADO',
                sourceUrl,
            };
        });
}

async function scrapeHome() {
    for (const source of SOURCE_URLS) {
        try {
            const { html, strategy } = await fetchPage(`${source}/`, `${source}/`);
            const $ = cheerio.load(html);
            const allCards = extractCards($, source);

            if (allCards.length > 0) {
                return {
                    sourceUsed: source,
                    strategy,
                    data: {
                        spotlight: allCards.slice(0, 12),
                        trending: allCards.slice(6, 20),
                        latest: allCards.slice(0, 24),
                        dubbed: allCards.filter((a) => /dub/i.test(`${a.title} ${a.audio}`)).slice(0, 20),
                    },
                };
            }
        } catch (_) {}
    }

    try {
        const jikanCards = await fetchJikanAsSourceLinks('');
        if (jikanCards.length > 0) {
            return {
                sourceUsed: BASE_URL,
                strategy: 'slug-catalog-fallback',
                data: {
                    spotlight: jikanCards.slice(0, 8),
                    trending: jikanCards.slice(0, 16),
                    latest: jikanCards.slice(6, 20),
                    dubbed: EMERGENCY_CATALOG,
                },
            };
        }
    } catch (_) {}

    return {
        sourceUsed: BASE_URL,
        strategy: 'emergency-slug-catalog',
        data: {
            spotlight: EMERGENCY_CATALOG,
            trending: EMERGENCY_CATALOG,
            latest: EMERGENCY_CATALOG,
            dubbed: EMERGENCY_CATALOG,
        },
    };
}

async function scrapeSearch(q) {
    const cleanQ = String(q || '').trim();
    const directSlug = slugifyTitle(cleanQ, false);

    try {
        const jikanCards = await fetchJikanAsSourceLinks(cleanQ);
        if (jikanCards.length > 0) {
            return { sourceUsed: BASE_URL, data: jikanCards };
        }
    } catch (_) {}

    const directUrl = buildAnimePageUrl(directSlug, BASE_URL);
    return {
        sourceUsed: BASE_URL,
        data: [
            {
                id: encodeURIComponent(directUrl),
                slug: directSlug,
                title: cleanQ,
                poster: '',
                epInfo: 'Abrir página',
                audio: 'LINK DIRETO',
                sourceUrl: directUrl,
            },
        ],
    };
}

async function scrapeEpisodes(targetUrl) {
    const cleanUrl = String(targetUrl || '').trim();
    if (!cleanUrl.startsWith('http')) return [];

    try {
        const { html } = await fetchPage(cleanUrl, `${BASE_URL}/`);
        const $ = cheerio.load(html);
        const episodes = [];
        const seen = new Set();

        $('a[href]').each((_, el) => {
            const a = $(el);
            const href = absolutizeUrl(a.attr('href') || '', BASE_URL);
            const text = a.text().trim();

            if (!href || href === cleanUrl || isBlocked(href) || isBlocked(text)) return;
            if (!/epis[oó]dio|ep\.?\s*\d+|\/ep-|\/episodio-|episodio-/i.test(`${text} ${href}`)) return;

            const encodedEpId = encodeURIComponent(href);
            if (seen.has(encodedEpId)) return;
            seen.add(encodedEpId);

            const matchNum = text.match(/\d+/) || href.match(/(\d+)(?:\/|$)/);
            const number = matchNum ? Number(matchNum[1] || matchNum[0]) : episodes.length + 1;

            episodes.push({
                id: encodedEpId,
                number,
                title: text.length > 2 && text.length < 80 ? text : `Episódio ${number}`,
                sourceUrl: href,
            });
        });

        episodes.sort((a, b) => a.number - b.number);
        if (episodes.length > 0) return episodes;
    } catch (_) {}

    const baseWithoutHash = cleanUrl.split('#')[0].replace(/\/+$/, '');
    return [
        {
            id: encodeURIComponent(`${baseWithoutHash}/#anime-episodes`),
            number: 1,
            title: 'Abrir lista de episódios no site',
            sourceUrl: `${baseWithoutHash}/#anime-episodes`,
        },
    ];
}

module.exports = {
    BASE_URL,
    SOURCE_URLS,
    PROXY_LIST,
    isBlocked,
    absolutizeUrl,
    slugifyTitle,
    buildAnimePageUrl,
    fetchPage,
    scrapeHome,
    scrapeSearch,
    scrapeEpisodes,
};
