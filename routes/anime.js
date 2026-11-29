const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const { HttpsProxyAgent } = require('https-proxy-agent');

const router = express.Router();

const SOURCE_URLS = (process.env.ANIME_SOURCE_URLS || process.env.ANIME_SOURCE_URL || 'https://animesonlines.cc')
    .split(',')
    .map(u => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);

const BASE_URL = SOURCE_URLS[0] || 'https://animesonlines.cc';

const PROXY_LIST = (process.env.PROXY_URLS || process.env.PROXY_URL || '')
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);

const BLOCKED_TERMS = ['hentai', '+18', 'xxx', 'ecchi', 'adult', 'erótico', 'erotico', 'nsfw'];

const cache = new Map();
let proxyCursor = 0;

function getCache(key) {
    const item = cache.get(key);
    if (!item) return null;
    if (Date.now() > item.expiresAt) {
        cache.delete(key);
        return null;
    }
    return item.value;
}

function setCache(key, value, ttlMs = 5 * 60 * 1000) {
    cache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function isBlocked(text = '') {
    const lower = String(text).toLowerCase();
    return BLOCKED_TERMS.some(term => lower.includes(term));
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

const USER_AGENTS = [
    'Mozilla/5.0 (Linux; Android 14; SM-A065M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Firefox/128.0'
];

async function requestWithStrategies(url, referer = `${BASE_URL}/`) {
    const attempts = [];

    // Tentativa 1: requisição direta com headers completos
    attempts.push({ label: 'direct', httpsAgent: undefined });

    // Tentativas seguintes: proxies configurados (se houver)
    for (let i = 0; i < PROXY_LIST.length; i++) {
        const agent = nextProxyAgent();
        if (agent) {
            attempts.push({ label: `proxy#${i + 1}`, httpsAgent: agent, proxy: false });
        }
    }

    let lastError = null;

    for (let idx = 0; idx < attempts.length; idx++) {
        const att = attempts[idx];
        const ua = USER_AGENTS[idx % USER_AGENTS.length];

        try {
            const resp = await axios.get(url, {
                timeout: 14000,
                maxRedirects: 5,
                httpsAgent: att.httpsAgent,
                proxy: att.proxy,
                validateStatus: s => s >= 200 && s < 400,
                headers: {
                    'User-Agent': ua,
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
                    'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
                    'Cache-Control': 'no-cache',
                    'Pragma': 'no-cache',
                    'Upgrade-Insecure-Requests': '1',
                    'Sec-Fetch-Dest': 'document',
                    'Sec-Fetch-Mode': 'navigate',
                    'Sec-Fetch-Site': 'same-origin',
                    'Referer': referer
                }
            });

            const html = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
            const looksLikeChallenge =
                /just a moment|checking your browser|cf-browser-verification|ddos-guard|enable javascript and cookies/i.test(html) &&
                html.length < 25000;

            if (looksLikeChallenge) {
                const err = new Error(`Desafio anti-bot via ${att.label}`);
                err.code = 'BOT_CHALLENGE';
                throw err;
            }

            return { html, strategy: att.label };
        } catch (err) {
            lastError = err;
        }
    }

    throw lastError || new Error('Todas as estratégias falharam.');
}

function extractCards($, base = BASE_URL) {
    const items = [];
    const seen = new Set();

    const selectors = 'article, .item, .anime-item, .post, .thumb, .card, .movie-item, .film_list-in .flw-item, .bs .bsx';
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

        const badge = box.find('.dub, .sub, .tipo, .badge, .ep, .episode, .bt').first().text().trim();

        items.push({
            id: cleanId,
            title,
            poster,
            epInfo: badge,
            audio: badge
        });
    });

    return items;
}

// Fallback de catálogo via Jikan (MyAnimeList) quando o scraping direto sofre bloqueio 403
async function fetchJikanFallback(query = '') {
    const endpoint = query
        ? `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&sfw=true&limit=24`
        : `https://api.jikan.moe/v4/top/anime?filter=bypopularity&sfw=true&limit=24`;

    const resp = await axios.get(endpoint, { timeout: 12000 });
    const list = Array.isArray(resp.data?.data) ? resp.data.data : [];

    return list
        .filter(item => {
            const rating = String(item.rating || '').toLowerCase();
            const title = String(item.title || '');
            return !rating.includes('rx') && !rating.includes('hentai') && !isBlocked(title);
        })
        .map(item => ({
            id: encodeURIComponent(`jikan:${item.mal_id}`),
            title: item.title_english || item.title || 'Sem título',
            poster: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '',
            epInfo: item.episodes ? `${item.episodes} eps` : (item.type || ''),
            audio: '',
            synopsis: item.synopsis || ''
        }));
}

function formatError(err, fallbackMsg) {
    return {
        ok: false,
        error: fallbackMsg,
        details: {
            status: err?.response?.status || null,
            code: err?.code || null,
            message: err?.message || 'Erro desconhecido'
        }
    };
}

router.get('/health', (req, res) => {
    res.json({
        ok: true,
        service: 'Zeryx Animes API',
        sources: SOURCE_URLS,
        proxiesConfigured: PROXY_LIST.length,
        cacheSize: cache.size
    });
});

router.get('/home', async (req, res) => {
    const cacheKey = `home:${SOURCE_URLS.join('|')}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, ...cached });
    }

    let lastErr = null;
    for (const source of SOURCE_URLS) {
        try {
            const { html, strategy } = await requestWithStrategies(`${source}/`, `${source}/`);
            const $ = cheerio.load(html);
            const allCards = extractCards($, source);

            if (allCards.length > 0) {
                const result = {
                    sourceUsed: source,
                    strategy,
                    data: {
                        spotlight: allCards.slice(0, 12),
                        trending: allCards.slice(6, 20),
                        latest: allCards.slice(0, 24),
                        dubbed: allCards.filter(a => /dub/i.test(`${a.title} ${a.audio}`)).slice(0, 20)
                    }
                };
                setCache(cacheKey, result, 5 * 60 * 1000);
                return res.json({ ok: true, cached: false, ...result });
            }
        } catch (err) {
            lastErr = err;
        }
    }

    // Fallback automático para não deixar a home vazia em caso de bloqueio 403
    try {
        const fallbackCards = await fetchJikanFallback('');
        if (fallbackCards.length > 0) {
            const result = {
                sourceUsed: 'jikan-fallback',
                strategy: 'api-fallback',
                warning: 'Site de origem bloqueou a requisição direta; exibindo catálogo alternativo seguro.',
                data: {
                    spotlight: fallbackCards.slice(0, 8),
                    trending: fallbackCards.slice(0, 16),
                    latest: fallbackCards.slice(8, 24),
                    dubbed: []
                }
            };
            setCache(cacheKey, result, 10 * 60 * 1000);
            return res.json({ ok: true, cached: false, ...result });
        }
    } catch (_) {}

    res.status(502).json(formatError(lastErr, 'Falha ao consultar o site de origem.'));
});

router.get('/search', async (req, res) => {
    const q = (req.query.q || '').trim();
    if (!q) return res.json({ ok: true, data: [] });

    const cacheKey = `search:${q.toLowerCase()}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, data: cached });
    }

    let lastErr = null;
    for (const source of SOURCE_URLS) {
        const candidates = [
            `${source}/?s=${encodeURIComponent(q)}`,
            `${source}/busca/${encodeURIComponent(q)}`
        ];

        for (const url of candidates) {
            try {
                const { html } = await requestWithStrategies(url, `${source}/`);
                const $ = cheerio.load(html);
                const cards = extractCards($, source);
                if (cards.length > 0) {
                    setCache(cacheKey, cards, 5 * 60 * 1000);
                    return res.json({ ok: true, cached: false, data: cards });
                }
            } catch (err) {
                lastErr = err;
            }
        }
    }

    try {
        const fallbackResults = await fetchJikanFallback(q);
        setCache(cacheKey, fallbackResults, 10 * 60 * 1000);
        return res.json({ ok: true, cached: false, sourceUsed: 'jikan-fallback', data: fallbackResults });
    } catch (err) {
        res.status(502).json(formatError(lastErr || err, 'Falha ao buscar animes.'));
    }
});

router.get('/episodes/:id', async (req, res) => {
    const decoded = decodeURIComponent(req.params.id || '');
    if (decoded.startsWith('jikan:')) {
        return res.json({ ok: true, data: [] });
    }
    if (!decoded.startsWith('http')) {
        return res.status(400).json({ ok: false, error: 'ID inválido.' });
    }

    try {
        const { html } = await requestWithStrategies(decoded, `${BASE_URL}/`);
        const $ = cheerio.load(html);
        const episodes = [];
        const seen = new Set();

        $('a[href]').each((_, el) => {
            const a = $(el);
            const href = absolutizeUrl(a.attr('href') || '', BASE_URL);
            const text = a.text().trim();

            if (!href || href === decoded || isBlocked(href) || isBlocked(text)) return;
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
                title: text.length > 2 && text.length < 80 ? text : ''
            });
        });

        episodes.sort((a, b) => a.number - b.number);
        res.json({ ok: true, data: episodes });
    } catch (err) {
        res.status(502).json(formatError(err, 'Falha ao carregar episódios.'));
    }
});

router.get('/episode/:id', async (req, res) => {
    const epUrl = decodeURIComponent(req.params.id || '');
    if (!epUrl.startsWith('http')) {
        return res.status(400).json({ ok: false, error: 'ID de episódio inválido.' });
    }

    try {
        const { html } = await requestWithStrategies(epUrl, `${BASE_URL}/`);
        const $ = cheerio.load(html);
        const sources = [];
        let embedUrl = '';

        $('iframe[src], iframe[data-src]').each((_, el) => {
            const rawSrc = $(el).attr('src') || $(el).attr('data-src') || '';
            const src = absolutizeUrl(rawSrc, BASE_URL);
            if (src && !isBlocked(src)) {
                if (!embedUrl) embedUrl = src;
                sources.push({ server: 'Player Web', url: src, isM3U8: src.includes('.m3u8') });
            }
        });

        $('video source[src], video[src]').each((_, el) => {
            const src = absolutizeUrl($(el).attr('src') || '', BASE_URL);
            if (src && !isBlocked(src)) {
                sources.push({ server: 'Stream Direto', url: src, isM3U8: src.includes('.m3u8') });
            }
        });

        const mediaMatches = html.match(/https?:\/\/[^"'\\\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?/gi) || [];
        for (const rawUrl of mediaMatches) {
            if (isBlocked(rawUrl)) continue;
            if (!sources.some(s => s.url === rawUrl)) {
                sources.push({
                    server: rawUrl.includes('.m3u8') ? 'HLS' : 'MP4',
                    url: rawUrl,
                    isM3U8: rawUrl.includes('.m3u8')
                });
            }
        }

        res.json({ ok: true, data: { sources, embedUrl } });
    } catch (err) {
        res.status(502).json(formatError(err, 'Falha ao obter fonte do episódio.'));
    }
});

module.exports = router;
