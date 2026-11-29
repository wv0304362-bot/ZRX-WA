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
                timeout: 6500,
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
            const a = $(el);
            const href = absolutizeUrl(a.attr('href') || '', base);
            const img = a.find('img').first();
            const title = (img.attr('alt') || a.attr('title') || a.text() || '').trim();
            const poster = absolutizeUrl(img.attr('data-src') || img.attr('src') || '', base);

            if (!href || !title || title.length < 2 || title.length > 90) return;
            if (!/anime|episodio|dublado|legendado|temporada/i.test(`${href} ${title}`)) return;
            if (isBlocked(title) || isBlocked(href)) return;

            const cleanId = encodeURIComponent(href);
            if (seen.has(cleanId)) return;
            seen.add(cleanId);

            items.push({
                id: cleanId,
                title,
                poster,
                epInfo: '',
                audio: /dub/i.test(title) ? 'DUB' : '',
            });
        });
    }

    return items;
}

async function fetchJikanFallback(query = '') {
    const endpoint = query
        ? `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&sfw=true&limit=24`
        : `https://api.jikan.moe/v4/top/anime?filter=bypopularity&sfw=true&limit=24`;

    const resp = await axios.get(endpoint, { timeout: 8000 });
    const list = Array.isArray(resp.data?.data) ? resp.data.data : [];

    return list
        .filter((item) => {
            const rating = String(item.rating || '').toLowerCase();
            const title = String(item.title || '');
            return !rating.includes('rx') && !rating.includes('hentai') && !isBlocked(title);
        })
        .map((item) => ({
            id: encodeURIComponent(`jikan:${item.mal_id}`),
            title: item.title_english || item.title || 'Sem título',
            poster: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '',
            epInfo: item.episodes ? `${item.episodes} eps` : item.type || '',
            audio: '',
            synopsis: item.synopsis || '',
        }));
}

async function scrapeHome() {
    let lastErr = null;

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
        } catch (err) {
            lastErr = err;
        }
    }

    try {
        const fallbackCards = await fetchJikanFallback('');
        if (fallbackCards.length > 0) {
            return {
                sourceUsed: 'jikan-fallback',
                strategy: 'api-fallback',
                warning:
                    'Site de origem demorou ou bloqueou a conexão; exibindo catálogo alternativo seguro.',
                data: {
                    spotlight: fallbackCards.slice(0, 8),
                    trending: fallbackCards.slice(0, 16),
                    latest: fallbackCards.slice(8, 24),
                    dubbed: [],
                },
            };
        }
    } catch (fallbackErr) {
        lastErr = fallbackErr || lastErr;
    }

    throw lastErr || new Error('Falha ao consultar o site de origem.');
}

async function scrapeSearch(q) {
    let lastErr = null;

    for (const source of SOURCE_URLS) {
        const candidates = [
            `${source}/?s=${encodeURIComponent(q)}`,
            `${source}/busca/${encodeURIComponent(q)}`,
            `${source}/?search=${encodeURIComponent(q)}`,
        ];

        for (const url of candidates) {
            try {
                const { html } = await fetchPage(url, `${source}/`);
                const $ = cheerio.load(html);
                const cards = extractCards($, source);
                if (cards.length > 0) {
                    return { sourceUsed: source, data: cards };
                }
            } catch (err) {
                lastErr = err;
            }
        }
    }

    try {
        const fallbackResults = await fetchJikanFallback(q);
        return { sourceUsed: 'jikan-fallback', data: fallbackResults };
    } catch (fallbackErr) {
        if (lastErr) throw lastErr;
        throw fallbackErr;
    }
}

async function scrapeEpisodes(targetUrl) {
    const { html } = await fetchPage(targetUrl, `${BASE_URL}/`);
    const $ = cheerio.load(html);
    const episodes = [];
    const seen = new Set();

    $('a[href]').each((_, el) => {
        const a = $(el);
        const href = absolutizeUrl(a.attr('href') || '', BASE_URL);
        const text = a.text().trim();

        if (!href || href === targetUrl || isBlocked(href) || isBlocked(text)) return;

        const isEpisodeLink =
            /epis[oó]dio|ep\.?\s*\d+|\/ep-|\/episodio-|episodio-/i.test(text) ||
            /epis[oó]dio|ep-|\/ep\b|episodio-/i.test(href);

        if (!isEpisodeLink) return;

        const encodedEpId = encodeURIComponent(href);
        if (seen.has(encodedEpId)) return;
        seen.add(encodedEpId);

        const matchNum = text.match(/\d+/) || href.match(/(\d+)(?:\/|$)/);
        const number = matchNum ? Number(matchNum[1] || matchNum[0]) : episodes.length + 1;

        episodes.push({
            id: encodedEpId,
            number,
            title: text.length > 2 && text.length < 80 ? text : '',
        });
    });

    episodes.sort((a, b) => a.number - b.number);
    return episodes;
}

module.exports = {
    BASE_URL,
    SOURCE_URLS,
    PROXY_LIST,
    isBlocked,
    absolutizeUrl,
    fetchPage,
    scrapeHome,
    scrapeSearch,
    scrapeEpisodes,
};
