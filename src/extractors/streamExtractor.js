const cheerio = require('cheerio');
const { BASE_URL, isBlocked, absolutizeUrl, fetchPage } = require('../scrapers/animesOnline');

async function extractEpisodeStreams(epUrl) {
    const { html } = await fetchPage(epUrl, `${BASE_URL}/`);
    const $ = cheerio.load(html);
    const sources = [];
    let embedUrl = '';

    const pushSource = (server, rawUrl) => {
        const url = absolutizeUrl(rawUrl, BASE_URL);
        if (!url || isBlocked(url)) return;
        if (sources.some((s) => s.url === url)) return;

        const isM3U8 = /\.m3u8(\?|$)/i.test(url);
        sources.push({
            server,
            url,
            isM3U8,
        });
    };

    $('iframe[src], iframe[data-src]').each((_, el) => {
        const rawSrc = $(el).attr('src') || $(el).attr('data-src') || '';
        const abs = absolutizeUrl(rawSrc, BASE_URL);
        if (abs && !isBlocked(abs) && !embedUrl) {
            embedUrl = abs;
        }
        pushSource('Player Web', rawSrc);
    });

    $('video source[src], video[src]').each((_, el) => {
        const rawSrc = $(el).attr('src') || '';
        pushSource('Stream Direto', rawSrc);
    });

    const mediaMatches =
        html.match(/https?:\/\/[^"'\\\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?/gi) || [];
    for (const rawUrl of mediaMatches) {
        pushSource(/\.m3u8/i.test(rawUrl) ? 'HLS' : 'MP4', rawUrl);
    }

    return { sources, embedUrl };
}

module.exports = {
    extractEpisodeStreams,
};
