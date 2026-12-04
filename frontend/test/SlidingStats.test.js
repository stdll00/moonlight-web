/*
 * MoonlightWeb — TNR suite. Copyright (C) 2026 Bruno Martin.
 * GPLv3 — see repository LICENSE.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlidingStats } from '../js/ui/StreamView.js';

describe('SlidingStats', () => {
    afterEach(() => vi.restoreAllMocks());

    it('expires the cutoff sample on read and ignores expired extrema and tails', () => {
        const now = vi.spyOn(performance, 'now');
        const stats = new SlidingStats(100);
        now.mockReturnValue(0);
        stats.addSample(1000);
        now.mockReturnValue(1);
        stats.addSample(20);
        now.mockReturnValue(50);
        stats.addSample(10);

        now.mockReturnValue(100);
        expect(stats.count).toBe(2);
        expect(stats.min).toBe(10);
        expect(stats.max).toBe(20);
        expect(stats.avg).toBe(15);
        expect(stats.percentile(0.5)).toBe(10);
        expect(stats.percentile(0.99)).toBe(20);

        now.mockReturnValue(150);
        expect(stats.count).toBe(0);
        expect(stats.min).toBe(0);
        expect(stats.max).toBe(0);
        expect(stats.avg).toBe(0);
        expect(stats.percentile(0.99)).toBe(0);
        stats.addSample(7);
        expect(stats.avg).toBe(7);
    });

    it('keeps the window intact while compacting expired samples during writes', () => {
        const now = vi.spyOn(performance, 'now');
        const stats = new SlidingStats(240);
        for (let frame = 0; frame < 2000; frame++) {
            now.mockReturnValue(frame);
            stats.addSample(frame);
        }
        expect(stats.count).toBe(240);
        expect(stats.min).toBe(1760);
        expect(stats.max).toBe(1999);
        expect(stats.avg).toBe(1879.5);
        expect(stats.percentile(0.99)).toBe(1997);
        expect(stats._samples.length).toBeLessThan(480);
    });
});
