const axios = require('axios');
const cheerio = require('cheerio');
const { HttpsProxyAgent } = require('https-proxy-agent');

const SOURCE_URLS = (
    process.env.ANIME_SOURCE_URLS ||
    process.env.ANIME_SOURCE_URL ||
    'https://animesonlines.cc'
)
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);

const BASE_URL = SOURCE_URLS[0] || 'https://animesonlines.cc';

const PROXY_LIST = (process.env.PROXY_URLS || process.env.PROXY_URL || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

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

const USER_AGENTS = [
    'Mozilla/5.0 (Linux; Android 14; SM-A065M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
];

// Catálogo de emergência garantido caso o site de origem e o Jikan falhem/demorem
const EMERGENCY_CATALOG = [
    {
        id: encodeURIComponent(`${BASE_URL}/?s=Naruto+Shippuden`),
        title: 'Naruto Shippuden',
        poster: 'https://cdn.myanimelist.net/images/anime/1565/111305l.jpg',
        epInfo: '500 eps',
        audio: 'DUB/LEG',
    },
    {
        id: encodeURIComponent(`${BASE_URL}/?s=Jujutsu+Kaisen`),
        title: 'Jujutsu Kaisen',
        poster: 'https://cdn.myanimelist.net/images/anime/1171/109222l.jpg',
        epInfo: '47 eps',
        audio: 'DUB/LEG',
    },
    {
        id: encodeURIComponent(`${BASE_URL}/?s=Demon+Slayer`),
        title: 'Demon Slayer: Kimetsu no Yaiba',
        poster: 'https://cdn.myanimelist.net/images/anime/1286/99889l.jpg',
        epInfo: '55 eps',
        audio: 'DUB/LEG',
    },
    {
        id: encodeURIComponent(`${BASE_URL}/?s=Solo+Leveling`),
        title: 'Solo Leveling',
        poster: 'https://cdn.myanimelist.net/images/anime/1926/140799l.jpg',
        epInfo: '12 eps',
        audio: 'DUB/LEG',
    },
    {
        id: encodeURIComponent(`${BASE_URL}/?s=One+Piece`),
        title: 'One Piece',
        poster: 'https://cdn.myanimelist.net/images/anime/1244/138851l.jpg',
        epInfo: 'Em lançamento',
        audio: 'DUB/LEG',
    },
    {
        id: encodeURIComponent(`${BASE_URL}/?s=Chainsaw+Man`),
        title: 'Chainsaw Man',
        poster: 'https://cdn.myanimelist.net/images/anime/1806/126216l.jpg',
        epInfo: '12 eps',
        audio: 'DUB/LEG',
    },
    {
        id: encodeURIComponent(`${BASE_URL}/?s=Dragon+Ball+Super`),
        title: 'Dragon Ball Super',
        poster: 'https://cdn.myanimelist.net/images/anime/7/74606l.jpg',
        epInfo: '131 eps',
        audio: 'DUB/LEG',
    },
    {
        id: encodeURIComponent(`${BASE_URL}/?s=Attack+on+Titan`),
        title: 'Attack on Titan',
        poster: 'https://cdn.myanimelist.net/images/anime/10/47347l.jpg',
        epInfo: '89 eps',
        audio: 'DUB/LEG',
    },
];

let proxyCursor = 0;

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

function nextProxyAgent() {
    if (PROXY_LIST.length === 0) return null;
    const proxyUrl = PROXY_LIST[proxyCursor % PROXY_LIST.length];
    proxyCursor += 1;
    try {
        return new HttpsProxyAgent(proxyUrl);
    } catch {
        return null;
    }
}

async function fetchPage(url, referer = `${BASE_URL}/`) {
    const strategies = [{ label: 'direct', httpsAgent: undefined, proxy: undefined }];

    for (let i = 0; i < PROXY_LIST.length; i++) {
        const agent = nextProxyAgent();
        if (agent) {
            strategies.push({ label: `proxy#${i + 1}`, httpsAgent: agent, proxy: false });
        }
    }

    let lastError = null;

    for (let i = 0; i < strategies.length; i++) {
        const strat = strategies[i];
        const ua = USER_AGENTS[i % USER_AGENTS.length];

        try {
            const resp = await axios.get(url, {
                timeout: 3500,
                maxRedirects: 5,
                httpsAgent: strat.httpsAgent,
                proxy: strat.proxy,
                validateStatus: (status) => status >= 200 && status < 400,
                headers: {
                    'User-Agent': ua,
                    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
                    'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
                    'Cache-Control': 'no-cache',
                    Pragma: 'no-cache',
                    'Upgrade-Insecure-Requests': '1',
                    'Sec-Fetch-Dest': 'document',
                    'Sec-Fetch-Mode': 'navigate',
                    'Sec-Fetch-Site': 'same-origin',
                    Referer: referer,
                },
            });

            const html = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
            const isChallenge =
                /just a moment|checking your browser|cf-browser-verification|ddos-guard|enable javascript and cookies/i.test(
                    html
                ) && html.length < 25000;

            if (isChallenge) {
                const err = new Error(`Desafio anti-bot detectado via ${strat.label}`);
                err.code = 'BOT_CHALLENGE';
                throw err;
            }

            return { html, strategy: strat.label };
        } catch (err) {
            lastError = err;
        }
    }

    throw lastError || new Error('Falha em todas as estratégias de requisição.');
}

function extractCards($, base = BASE_URL) {
    const items = [];
    const seen = new Set();

    const selectors =
        'article, .item, .anime-item, .post, .thumb, .card, .movie-item, .film_list-in .flw-item, .bs .bsx';

    $(selectors).each((_, el) => {
        const box = $(el);
        const linkEl = box.find('a[href]').first();
        const href = linkEl.attr('href') || '';
        const imgEl = box.find('img').first();

        const title = (
            imgEl.attr('alt') ||
            imgEl.attr('title') ||
            box.find('h2, h3, h4, .title, .name, .entry-title, .tt').first().text() ||
            linkEl.attr('title') ||
            ''
        ).trim();

        const poster = absolutizeUrl(
            imgEl.attr('data-src') ||
                imgEl.attr('data-lazy-src') ||
                imgEl.attr('data-original') ||
                imgEl.attr('src') ||
                '',
            base
        );

        if (!href || !title || isBlocked(title) || isBlocked(href)) return;

        const fullUrl = absolutizeUrl(href, base);
        if (!fullUrl || fullUrl === `${base}/`) return;

        const cleanId = encodeURIComponent(fullUrl);
        if (seen.has(cleanId)) return;
        seen.add(cleanId);

        const badge = box
            .find('.dub, .sub, .tipo, .badge, .ep, .episode, .bt')
            .first()
            .text()
            .trim();

        items.push({
            id: cleanId,
            title,
            poster,
            epInfo: badge,
            audio: badge,
        });
    });

    if (items.length === 0) {
        $('a[href]').each((_, el) => {
