/*
 * MoonlightWeb — TNR suite. Copyright (C) 2026 Bruno Martin.
 * GPLv3 — see repository LICENSE.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreamView } from '../js/ui/StreamView.js';

async function pollReport(transport, activePair) {
    const report = new Map([
        ['video', { type: 'inbound-rtp', kind: 'video', transportId: 'transport' }],
        ['transport', transport],
        [
            'active',
            {
                type: 'candidate-pair',
                state: 'succeeded',
                currentRoundTripTime: 0.01,
                ...activePair,
            },
        ],
        ['standby', { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.1 }],
    ]);
    const view = {
        webrtc: { pc: { getStats: async () => report }, send() {} },
        _jitterAuto: true,
        _jitterController: { reset() {}, update: vi.fn(() => null) },
        _mediaNetStats: { addSample: vi.fn() },
    };
    vi.useFakeTimers();
    StreamView.prototype._startMediaStatsPolling.call(view);
    await vi.advanceTimersByTimeAsync(1000);
    return view;
}

describe('WebRTC media RTT', () => {
    afterEach(() => vi.useRealTimers());

    it('uses the candidate pair selected by the video transport', async () => {
        const view = await pollReport({ type: 'transport', selectedCandidatePairId: 'active' });
        expect(view._mediaNetStats.addSample).toHaveBeenCalledWith(5);
        expect(view._jitterController.update).toHaveBeenCalledWith(
            expect.objectContaining({ rttMs: 10 }),
        );
    });

    it.each([{ selected: true }, { nominated: true }])(
        'uses the legacy pair marker %o when the transport omits its selection',
        async (marker) => {
            const view = await pollReport({ type: 'transport' }, marker);
            expect(view._mediaNetStats.addSample).toHaveBeenCalledWith(5);
        },
    );

    it('does not use a succeeded pair when the selected pair is unavailable', async () => {
        const view = await pollReport({ type: 'transport', selectedCandidatePairId: 'missing' });
        expect(view._mediaNetStats.addSample).not.toHaveBeenCalled();
    });
});

describe('WebRTC shared media stats', () => {
    afterEach(() => vi.useRealTimers());

    function receiver() {
        vi.useFakeTimers();
        const report = new Map([
            ['audio', { type: 'inbound-rtp', kind: 'audio' }],
            ['video', { type: 'inbound-rtp', kind: 'video', frameWidth: 1280, frameHeight: 720 }],
        ]);
        const getStats = vi.fn().mockResolvedValue(report);
        const view = Object.assign(Object.create(StreamView.prototype), {
            webrtc: { pc: { getStats }, send: vi.fn() },
            _audioStats: { sample: vi.fn(() => ({ bufferMs: 12 })) },
            _jitterController: { reset: vi.fn() },
            _stopLinkReporting: vi.fn(),
            _stopRefreshWatch: vi.fn(),
            _stopScreenWatch: vi.fn(),
        });
        return { view, getStats, report };
    }

    it('updates audio and video from one report per second even if video arrives late', async () => {
        const { view, getStats, report } = receiver();
        const video = report.get('video');
        report.delete('video');
        view._startMediaStatsPolling();
        await vi.advanceTimersByTimeAsync(1000);
        expect(view._audioJbMs).toBe(12);
        report.set('video', video);
        await vi.advanceTimersByTimeAsync(1000);
        expect(view._resolution).toBe('1280×720');
        expect(view._audioStats.sample).toHaveBeenCalledTimes(2);
        expect(getStats).toHaveBeenCalledTimes(2);
    });

    it('leaves DataChannel video counters alone while measuring RTP audio', async () => {
        const { view } = receiver();
        view._startMediaStatsPolling(false);
        await vi.advanceTimersByTimeAsync(1000);
        expect(view._audioJbMs).toBe(12);
        expect(view._resolution).toBeUndefined();
        expect(view._jitterController.reset).not.toHaveBeenCalled();
    });

    it('avoids overlapping requests and discards late results after restarting', async () => {
        const { view, getStats, report } = receiver();
        let resolve;
        getStats.mockReturnValueOnce(
            new Promise((done) => {
                resolve = done;
            }),
        );
        view._startMediaStatsPolling();
        await vi.advanceTimersByTimeAsync(2000);
        expect(getStats).toHaveBeenCalledTimes(1);
        view._stopMediaStatsPolling();
        view._startMediaStatsPolling();
        resolve(report);
        await vi.advanceTimersByTimeAsync(0);
        expect(view._audioStats.sample).not.toHaveBeenCalled();
        expect(view._resolution).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1000);
        expect(view._audioStats.sample).toHaveBeenCalledTimes(1);
    });
});
