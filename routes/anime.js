const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');

const router = express.Router();
const BASE_URL = (process.env.ANIME_SOURCE_URL || 'https://animesonlines.cc').replace(/\/+$/, '');

const BLOCKED_TERMS = ['hentai', '+18', 'xxx', 'ecchi', 'adult', 'erótico', 'erotico'];

// Cache simples em memória: { key: { expiresAt, value } }
const cache = new Map();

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
    cache.set(key, {
        value,
        expiresAt: Date.now() + ttlMs
    });
}

function isBlocked(text = '') {
    const lower = String(text).toLowerCase();
    return BLOCKED_TERMS.some(term => lower.includes(term));
}

function absolutizeUrl(url = '') {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    if (url.startsWith('//')) return `https:${url}`;
    return `${BASE_URL}/${url.replace(/^\/+/, '')}`;
}

const http = axios.create({
    timeout: 15000,
    maxRedirects: 5,
    validateStatus: status => status >= 200 && status < 400,
    headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
        'Upgrade-Insecure-Requests': '1',
        'Referer': `${BASE_URL}/`
    }
});

async function fetchHtml(url) {
    const resp = await http.get(url);
    const html = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);

    // Detecta desafio simples de JS / proteção visível no HTML
    const looksLikeChallenge =
        /just a moment|checking your browser|cf-browser-verification|ddos-guard|enable javascript and cookies/i.test(html) &&
        html.length < 25000;

    if (looksLikeChallenge) {
        const err = new Error('Proteção anti-bot/JS detectada no site de origem.');
        err.code = 'BOT_CHALLENGE';
        throw err;
    }

    return html;
}

function formatAxiosError(err, fallbackMsg) {
    const status = err?.response?.status || null;
    const code = err?.code || null;
    const detail = err?.message || 'Erro desconhecido';
    return {
        ok: false,
        error: fallbackMsg,
        details: {
            status,
            code,
            message: detail
        }
    };
}

function extractCards($) {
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
            ''
        );

        if (!href || !title || isBlocked(title) || isBlocked(href)) return;

        const fullUrl = absolutizeUrl(href);
        if (!fullUrl || fullUrl === `${BASE_URL}/`) return;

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

    // Fallback caso o tema do site não use nenhuma das classes acima
    if (items.length === 0) {
        $('a[href]').each((_, el) => {
            const a = $(el);
            const href = absolutizeUrl(a.attr('href') || '');
            const img = a.find('img').first();
            const title = (img.attr('alt') || a.attr('title') || a.text() || '').trim();
            const poster = absolutizeUrl(img.attr('data-src') || img.attr('src') || '');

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
                audio: /dub/i.test(title) ? 'DUB' : ''
            });
        });
    }

    return items;
}

router.get('/health', (req, res) => {
    res.json({
        ok: true,
        service: 'Zeryx Animes API',
        source: BASE_URL,
        cacheSize: cache.size
    });
});

router.get('/home', async (req, res) => {
    const cacheKey = `home:${BASE_URL}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, data: cached });
    }

    try {
        const html = await fetchHtml(`${BASE_URL}/`);
        const $ = cheerio.load(html);
        const allCards = extractCards($);

        const payload = {
            spotlight: allCards.slice(0, 12),
            trending: allCards.slice(6, 20),
            latest: allCards.slice(0, 24),
            dubbed: allCards.filter(a => /dub/i.test(`${a.title} ${a.audio}`)).slice(0, 20)
        };

        if (allCards.length > 0) {
            setCache(cacheKey, payload, 5 * 60 * 1000);
        }

        res.json({ ok: true, cached: false, data: payload });
    } catch (err) {
        console.error('Erro em /api/home:', err.message);
        res.status(502).json(formatAxiosError(err, 'Falha ao consultar o site de origem.'));
    }
});

router.get('/search', async (req, res) => {
    const q = (req.query.q || '').trim();
    if (!q) return res.json({ ok: true, data: [] });

    const cacheKey = `search:${BASE_URL}:${q.toLowerCase()}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, data: cached });
    }

    const candidates = [
        `${BASE_URL}/?s=${encodeURIComponent(q)}`,
        `${BASE_URL}/busca/${encodeURIComponent(q)}`,
        `${BASE_URL}/?search=${encodeURIComponent(q)}`
    ];

    try {
        let results = [];
        let lastErr = null;

        for (const url of candidates) {
            try {
                const html = await fetchHtml(url);
                const $ = cheerio.load(html);
                results = extractCards($);
                if (results.length > 0) break;
            } catch (e) {
                lastErr = e;
            }
        }

        if (results.length === 0 && lastErr) {
            throw lastErr;
        }

        setCache(cacheKey, results, 5 * 60 * 1000);
        res.json({ ok: true, cached: false, data: results });
    } catch (err) {
        console.error('Erro em /api/search:', err.message);
        res.status(502).json(formatAxiosError(err, 'Falha ao buscar animes.'));
    }
});

router.get('/episodes/:id', async (req, res) => {
    const targetUrl = decodeURIComponent(req.params.id || '');
    if (!targetUrl.startsWith('http')) {
        return res.status(400).json({ ok: false, error: 'ID inválido.' });
    }

    const cacheKey = `episodes:${targetUrl}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, data: cached });
    }

    try {
        const html = await fetchHtml(targetUrl);
        const $ = cheerio.load(html);
        const episodes = [];
        const seen = new Set();

        $('a[href]').each((_, el) => {
            const a = $(el);
            const href = absolutizeUrl(a.attr('href') || '');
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
                title: text.length > 2 && text.length < 80 ? text : ''
            });
        });

        episodes.sort((a, b) => a.number - b.number);
        setCache(cacheKey, episodes, 15 * 60 * 1000);

        res.json({ ok: true, cached: false, data: episodes });
    } catch (err) {
        console.error('Erro em /api/episodes:', err.message);
        res.status(502).json(formatAxiosError(err, 'Falha ao carregar episódios.'));
    }
});

router.get('/episode/:id', async (req, res) => {
    const epUrl = decodeURIComponent(req.params.id || '');
    if (!epUrl.startsWith('http')) {
        return res.status(400).json({ ok: false, error: 'ID de episódio inválido.' });
    }

    const cacheKey = `episode:${epUrl}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, data: cached });
    }

    try {
        const html = await fetchHtml(epUrl);
        const $ = cheerio.load(html);
        const sources = [];
        let embedUrl = '';

        $('iframe[src], iframe[data-src]').each((_, el) => {
            const rawSrc = $(el).attr('src') || $(el).attr('data-src') || '';
            const src = absolutizeUrl(rawSrc);
            if (src && !isBlocked(src)) {
                if (!embedUrl) embedUrl = src;
                sources.push({
                    server: 'Player Web',
                    url: src,
                    isM3U8: src.includes('.m3u8')
                });
            }
        });

        $('video source[src], video[src]').each((_, el) => {
            const src = absolutizeUrl($(el).attr('src') || '');
            if (src && !isBlocked(src)) {
                sources.push({
                    server: 'Stream Direto',
                    url: src,
                    isM3U8: src.includes('.m3u8')
                });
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

        const payload = { sources, embedUrl };
        setCache(cacheKey, payload, 15 * 60 * 1000);

        res.json({ ok: true, cached: false, data: payload });
    } catch (err) {
        console.error('Erro em /api/episode:', err.message);
        res.status(502).json(formatAxiosError(err, 'Falha ao obter fonte do episódio.'));
    }
});

module.exports = router;
