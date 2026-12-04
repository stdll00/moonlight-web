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
