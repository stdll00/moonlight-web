/*
 * MoonlightWeb — TNR suite. Copyright (C) 2026 Bruno Martin.
 * GPLv3 — see repository LICENSE.
 */

/**
 * The stats card on a phone in portrait, its latency breakdown open
 * (03/12/2026): some 40 rows ran past the screen's bottom edge and cut the
 * graph off. There, the rows above the latency become one line of their
 * values, the breakdown scrolls inside the card, never taller than the
 * screen, and the graph stays at the card's bottom, always in sight. Anywhere else, the card is
 * as it was.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { StreamView } from '../js/ui/StreamView.js';

const STREAM_CSS = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'css', 'stream.css'),
    'utf8',
);

const row = (label, value, className = 'stats-row') => ({
    className,
    label,
    value,
    valueClass: 'stats-value',
});

/** The card as StreamView builds it: body, breakdown, ×, graph. */
function card() {
    const overlayEl = document.createElement('div');
    overlayEl.className = 'stream-stats-overlay';
    const body = document.createElement('div');
    body.className = 'stats-content';
    const more = document.createElement('div');
    more.className = 'stats-more';
    const graph = document.createElement('canvas');
    graph.className = 'stats-graph';
    overlayEl.append(body, more, graph);
    document.body.appendChild(overlayEl);
    return { _overlayEl: overlayEl, _statsBodyEl: body, _statsMoreEl: more };
}

function screen(portraitPhone) {
    vi.stubGlobal('matchMedia', (q) => ({
        matches: portraitPhone && q.includes('max-width: 600px') && q.includes('portrait'),
        media: q,
        addEventListener() {},
        removeEventListener() {},
    }));
}

const fill = (v, showDetail, fps = 60) => {
    const topRows = [
        row('Resolution', '1920×1080'),
        row('FPS', fps + ' fps'),
        row('Bitrate', '20.0 Mbps'),
        row('Codec', 'HEVC (Auto)'),
        row('Transport', 'DataChannel'),
    ];
    const latencyRow = {
        ...row('Latency', '18.2ms', 'stats-row stats-latency-row'),
        valueClass: 'stats-value stats-latency',
    };
    const detailRows = showDetail
        ? [
              {
                  className: 'stats-latency-detail',
                  rows: [row('Machine', 'PC <desk> & TV', 'stats-leg-row')],
              },
              row('Network loss', '0.00%'),
              { className: 'stats-diag', value: 'fps in/out ' + fps + '/60' },
          ]
        : [];
    StreamView.prototype._fillStatsCard.call(v, topRows, latencyRow, detailRows, showDetail);
};

describe('the stats card on a phone in portrait', () => {
    beforeAll(() => {
        const style = document.createElement('style');
        style.textContent = STREAM_CSS;
        document.head.appendChild(style);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        for (const el of document.querySelectorAll('.stream-stats-overlay')) el.remove();
    });

    it('puts the rows above the latency on one line of their values, nothing left out', () => {
        screen(true);
        const v = card();
        fill(v, true);
        const summary = v._statsBodyEl.querySelector('.stats-summary');
        expect(summary.textContent).toBe(
            '1920×1080 · 60 fps · 20.0 Mbps · HEVC (Auto) · DataChannel',
        );
        expect(v._statsBodyEl.querySelectorAll('.stats-row').length).toBe(2);
        expect(v._statsBodyEl.querySelector('.stats-latency').textContent).toBe('18.2ms');
        // The breakdown, the loss rows and the diagnostic line, in the part
        // that scrolls.
        expect(v._statsMoreEl.querySelector('.stats-latency-detail')).not.toBeNull();
        expect(v._statsMoreEl.querySelector('.stats-diag')).not.toBeNull();
        expect(v._statsMoreEl.textContent).toContain('0.00%');
        expect(v._overlayEl.classList.contains('stats-compact')).toBe(true);
    });

    it('never runs past the screen, from where the card sits', () => {
        screen(true);
        const v = card();
        vi.spyOn(v._overlayEl, 'getBoundingClientRect').mockReturnValue(
            /** @type {any} */ ({ top: 60 }),
        );
        vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
        fill(v, true);
        expect(v._overlayEl.style.maxHeight).toBe(800 - 60 - 10 + 'px');
    });

    it('keeps the graph at the bottom, in sight, the breakdown scrolling above it', () => {
        screen(true);
        const v = card();
        fill(v, true);
        const css = (el) => getComputedStyle(el);
        expect(css(v._overlayEl).display).toBe('flex');
        expect(css(v._overlayEl).flexDirection).toBe('column');
        // The graph last, and never shrunk: only the breakdown gives way.
        const graph = v._overlayEl.querySelector('.stats-graph');
        expect(v._overlayEl.lastElementChild).toBe(graph);
        expect(css(graph).order).not.toBe('1');
        expect(css(graph).flexShrink).toBe('0');
        expect(css(v._statsBodyEl).flexShrink).toBe('0');
        expect(css(v._statsMoreEl).overflowY).toBe('auto');
        // jsdom computes no touch-action: read the rule itself.
        expect(STREAM_CSS).toMatch(/\.stats-compact \.stats-more \{[^}]*touch-action: pan-y;/);
    });

    it('stays as it was with the breakdown closed', () => {
        screen(true);
        const v = card();
        fill(v, false);
        expect(v._statsBodyEl.querySelector('.stats-summary')).toBeNull();
        expect(v._statsBodyEl.querySelectorAll('.stats-row').length).toBe(6);
        expect(v._overlayEl.classList.contains('stats-compact')).toBe(false);
        expect(v._overlayEl.style.maxHeight).toBe('');
    });

    it('stays as it was on a wider screen, or a phone held sideways', () => {
        screen(false);
        const v = card();
        fill(v, true);
        expect(v._statsBodyEl.querySelector('.stats-summary')).toBeNull();
        expect(v._statsBodyEl.querySelectorAll('.stats-row').length).toBe(6);
        // The breakdown still opens under the rows, in its own wrapper.
        expect(v._statsMoreEl.querySelector('.stats-latency-detail')).not.toBeNull();
        expect(v._overlayEl.classList.contains('stats-compact')).toBe(false);
        expect(v._overlayEl.style.maxHeight).toBe('');
    });

    it('clears the detail wrapper on close and restores the layout on reopen', () => {
        screen(true);
        const v = card();
        fill(v, true);
        fill(v, false);
        expect(v._statsMoreEl.innerHTML).toBe('');
        expect(v._statsBodyEl.querySelectorAll('.stats-row')).toHaveLength(6);
        fill(v, true);
        expect(v._statsBodyEl.querySelectorAll('.stats-row')).toHaveLength(2);
        expect(v._statsMoreEl.querySelector('.stats-leg-row .stats-value').textContent).toBe(
            'PC <desk> & TV',
        );
        expect(v._statsMoreEl.querySelector('desk')).toBeNull();
    });

    it.each([false, true])('updates only changed text (compact screen %s)', (compact) => {
        screen(compact);
        const v = card();
        fill(v, true);
        const latency = v._statsBodyEl.querySelector('.stats-latency');
        const leg = v._statsMoreEl.querySelector('.stats-leg-row');
        const diag = v._statsMoreEl.querySelector('.stats-diag');
        const reading = v._statsBodyEl.querySelector(
            compact ? '.stats-summary .stats-value' : '.stats-row:nth-child(2) .stats-value',
        );

        const observer = new MutationObserver(() => {});
        observer.observe(v._overlayEl, { childList: true, characterData: true, subtree: true });
        fill(v, true, 120);
        expect(v._statsBodyEl.querySelector('.stats-latency')).toBe(latency);
        expect(v._statsMoreEl.querySelector('.stats-leg-row')).toBe(leg);
        expect(reading.textContent).toContain('120 fps');
        expect(diag.textContent).toBe('fps in/out 120/60');
        expect(observer.takeRecords().map((record) => record.target)).toEqual([reading, diag]);
        fill(v, true, 120);
        expect(observer.takeRecords()).toHaveLength(0);
        observer.disconnect();
    });
});
