const express = require('express');
const {
    SOURCE_URLS,
    PROXY_LIST,
    scrapeHome,
    scrapeSearch,
    scrapeEpisodes,
} = require('../src/scrapers/animesOnline');
const { extractEpisodeStreams } = require('../src/extractors/streamExtractor');

const router = express.Router();
const cache = new Map();

function getCache(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        cache.delete(key);
        return null;
    }
    return entry.value;
}

function setCache(key, value, ttlMs = 5 * 60 * 1000) {
    cache.set(key, {
        value,
        expiresAt: Date.now() + ttlMs,
    });
}

function formatError(err, fallbackMsg) {
    return {
        ok: false,
        error: fallbackMsg,
        details: {
            status: err?.response?.status || null,
            code: err?.code || null,
            message: err?.message || 'Erro desconhecido',
        },
    };
}

router.get('/health', (req, res) => {
    res.json({
        ok: true,
        service: 'Zeryx Animes API',
        sources: SOURCE_URLS,
        proxiesConfigured: PROXY_LIST.length,
        cacheSize: cache.size,
    });
});

router.get('/home', async (req, res) => {
    const cacheKey = `home:${SOURCE_URLS.join('|')}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, ...cached });
    }

    try {
        const result = await scrapeHome();
        setCache(cacheKey, result, 5 * 60 * 1000);
        return res.json({ ok: true, cached: false, ...result });
    } catch (err) {
        console.error('Erro em /api/home:', err.message);
        return res.status(502).json(formatError(err, 'Falha ao consultar o site de origem.'));
    }
});

router.get('/search', async (req, res) => {
    const q = (req.query.q || '').trim();
    if (!q) {
        return res.json({ ok: true, data: [] });
    }

    const cacheKey = `search:${q.toLowerCase()}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, ...cached });
    }

    try {
        const result = await scrapeSearch(q);
        setCache(cacheKey, result, 5 * 60 * 1000);
        return res.json({ ok: true, cached: false, ...result });
    } catch (err) {
        console.error('Erro em /api/search:', err.message);
        return res.status(502).json(formatError(err, 'Falha ao buscar animes.'));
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

    const cacheKey = `episodes:${decoded}`;
    const cached = getCache(cacheKey);
    if (cached) {
        return res.json({ ok: true, cached: true, data: cached });
    }

    try {
        const episodes = await scrapeEpisodes(decoded);
        setCache(cacheKey, episodes, 15 * 60 * 1000);
        return res.json({ ok: true, cached: false, data: episodes });
    } catch (err) {
        console.error('Erro em /api/episodes:', err.message);
        return res.status(502).json(formatError(err, 'Falha ao carregar episódios.'));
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
        const streamData = await extractEpisodeStreams(epUrl);
        setCache(cacheKey, streamData, 15 * 60 * 1000);
        return res.json({ ok: true, cached: false, data: streamData });
    } catch (err) {
        console.error('Erro em /api/episode:', err.message);
        return res.status(502).json(formatError(err, 'Falha ao obter fonte do episódio.'));
    }
});

module.exports = router;
