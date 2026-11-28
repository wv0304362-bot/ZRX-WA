const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.ANIME_SOURCE_URL || 'https://animesonlines.cc').replace(/\/+$/, '');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname)));

const http = axios.create({
    timeout: 12000,
    headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Galaxy A06) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
        'Referer': BASE_URL
    }
});

// Palavras-chave para filtrar fora itens indesejados / +18
const BLOCKED_TERMS = ['hentai', '+18', 'xxx', 'ecchi', 'adult', 'erótico', 'erotico'];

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

function extractCards($) {
    const items = [];
    const seen = new Set();

    $('article, .item, .anime-item, .post, .thumb, .card, .movie-item').each((_, el) => {
        const box = $(el);
        const linkEl = box.find('a[href]').first();
        const href = linkEl.attr('href') || '';
        const imgEl = box.find('img').first();

        const title = (
            imgEl.attr('alt') ||
            imgEl.attr('title') ||
            box.find('h2, h3, h4, .title, .name, .entry-title').first().text() ||
            linkEl.attr('title') ||
            ''
        ).trim();

        const poster = absolutizeUrl(
            imgEl.attr('data-src') ||
            imgEl.attr('data-lazy-src') ||
            imgEl.attr('src') ||
            ''
        );

        if (!href || !title || isBlocked(title) || isBlocked(href)) return;

        const cleanId = encodeURIComponent(absolutizeUrl(href));
        if (seen.has(cleanId)) return;
        seen.add(cleanId);

        const badge = box.find('.dub, .sub, .tipo, .badge, .ep, .episode').first().text().trim();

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

app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'Zeryx Animes API', source: BASE_URL });
});

app.get('/api/home', async (req, res) => {
    try {
        const { data: html } = await http.get(BASE_URL);
        const $ = cheerio.load(html);
        const allCards = extractCards($);

        res.json({
            ok: true,
            data: {
                spotlight: allCards.slice(0, 12),
                trending: allCards.slice(6, 20),
                latest: allCards.slice(0, 24),
                dubbed: allCards.filter(a => /dub/i.test(`${a.title} ${a.audio}`)).slice(0, 20)
            }
        });
    } catch (err) {
        console.error('Erro em /api/home:', err.message);
        res.status(502).json({ ok: false, error: 'Falha ao consultar o site de origem.' });
    }
});

app.get('/api/search', async (req, res) => {
    const q = (req.query.q || '').trim();
    if (!q) {
        return res.json({ ok: true, data: [] });
    }

    try {
        const searchUrl = `${BASE_URL}/?s=${encodeURIComponent(q)}`;
        const { data: html } = await http.get(searchUrl);
        const $ = cheerio.load(html);
        const results = extractCards($);

        res.json({ ok: true, data: results });
    } catch (err) {
        console.error('Erro em /api/search:', err.message);
        res.status(502).json({ ok: false, error: 'Falha ao buscar animes.' });
    }
});

app.get('/api/episodes/:id', async (req, res) => {
    const targetUrl = decodeURIComponent(req.params.id || '');
    if (!targetUrl.startsWith('http')) {
        return res.status(400).json({ ok: false, error: 'ID inválido.' });
    }

    try {
        const { data: html } = await http.get(targetUrl);
        const $ = cheerio.load(html);
        const episodes = [];
        const seen = new Set();

        $('a[href]').each((_, el) => {
            const a = $(el);
            const href = absolutizeUrl(a.attr('href') || '');
            const text = a.text().trim();

            if (!href || href === targetUrl || isBlocked(href) || isBlocked(text)) return;

            const isEpisodeLink =
                /epis[oó]dio|ep\.?\s*\d+|\/ep-|\/episodio-/i.test(text) ||
                /epis[oó]dio|ep-|\/ep\b/i.test(href);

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
        console.error('Erro em /api/episodes:', err.message);
        res.status(502).json({ ok: false, error: 'Falha ao carregar episódios.' });
    }
});

app.get('/api/episode/:id', async (req, res) => {
    const epUrl = decodeURIComponent(req.params.id || '');
    if (!epUrl.startsWith('http')) {
        return res.status(400).json({ ok: false, error: 'ID de episódio inválido.' });
    }

    try {
        const { data: html } = await http.get(epUrl);
        const $ = cheerio.load(html);
        const sources = [];
        let embedUrl = '';

        $('iframe[src]').each((_, el) => {
            const src = absolutizeUrl($(el).attr('src') || '');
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

        // Procura links .m3u8 ou .mp4 no HTML bruto se existirem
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

        res.json({
            ok: true,
            data: {
                sources,
                embedUrl
            }
        });
    } catch (err) {
        console.error('Erro em /api/episode:', err.message);
        res.status(502).json({ ok: false, error: 'Falha ao obter fonte do episódio.' });
    }
});

app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
    console.log(`Zeryx Animes rodando na porta ${PORT} (Fonte: ${BASE_URL})`);
});
