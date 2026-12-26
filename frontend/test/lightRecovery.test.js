/* MoonlightWeb — GPLv3. See repository LICENSE. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendClient } from '../js/api/BackendClient.js';
import { MoonlightApp } from '../js/app.js';
import { StreamView } from '../js/ui/StreamView.js';
import { STREAM_STATE_TIMEOUT_MS } from '../js/stream/CrashRelaunch.js';
import {
    DECODE_STALL_TICKS,
    IceDisconnectGrace,
    REJOIN_MAX,
    REJOIN_WINDOW_MS,
    useLightRecovery,
    waitToRejoin,
} from '../js/stream/LinkRejoin.js';

beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="app"></div>';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('recovery on limited clients', () => {
    it('limits recovery work independently of stream quality settings', () => {
        expect(useLightRecovery({ deviceMemory: 2, hardwareConcurrency: 8 }, false)).toBe(true);
        expect(useLightRecovery({ hardwareConcurrency: 2 }, false)).toBe(true);
        expect(useLightRecovery({ hardwareConcurrency: 4 }, true)).toBe(true);
        expect(useLightRecovery({}, true)).toBe(true);
        expect(useLightRecovery({}, false)).toBe(false);
        expect(useLightRecovery({ deviceMemory: 8, hardwareConcurrency: 4 }, false)).toBe(false);
    });

    it('trusts a recovered peer if the browser delivered a timer before an ICE event', () => {
        const lost = vi.fn();
        let state = 'disconnected';
        const grace = new IceDisconnectGrace(lost, 4000, () => state);
        grace.update(state);
        state = 'completed';
        vi.advanceTimersByTime(4000);
        expect(lost).not.toHaveBeenCalled();
        state = 'disconnected';
        grace.update(state);
        vi.advanceTimersByTime(4000);
        expect(lost).toHaveBeenCalledExactlyOnceWith('disconnected');
    });

    it.each(['online', 'visibilitychange'])(
        'wakes on %s without launching another probe',
        async (event) => {
            const ask = vi.fn().mockResolvedValueOnce('unknown').mockResolvedValue('live');
            const result = waitToRejoin({ ask, cancelled: () => false });
            await vi.advanceTimersByTimeAsync(1000);
            expect(ask).toHaveBeenCalledTimes(1);
            const target = event === 'online' ? window : document;
            target.dispatchEvent(new Event(event));
            target.dispatchEvent(new Event(event));
            expect(await result).toBe('rejoin');
            expect(ask).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it('does not wake up into a stale session after suspension', async () => {
        const ask = vi.fn();
        const pending = waitToRejoin({ ask, cancelled: () => false });
        vi.setSystemTime(Date.now() + REJOIN_WINDOW_MS + 1000);
        window.dispatchEvent(new Event('online'));
        expect(await pending).toBe('timeout');
        expect(ask).not.toHaveBeenCalled();
    });

    it('bounds even a stuck response body on a TV without AbortController', async () => {
        vi.stubGlobal('AbortController', undefined);
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({ ok: true, json: () => new Promise(() => {}) }),
        );
        const result = BackendClient.playerStreamState('guest-1');
        await vi.advanceTimersByTimeAsync(STREAM_STATE_TIMEOUT_MS);
        expect(await result).toBe('unknown');
    });
});

function session(overrides = {}) {
    const sv = {
        streamId: 's1',
        _lightRecovery: true,
        _firstFrameRendered: true,
        _everConnected: true,
        _lastStallProbeAt: -Infinity,
        _lastInboundStatsTime: 0,
        _jitterController: { reset() {} },
        _checkLinkStall: StreamView.prototype._checkLinkStall,
        _handOffLinkLoss: StreamView.prototype._handOffLinkLoss,
        captureLastFrameAsync: vi.fn().mockResolvedValue(null),
        onLinkLost: vi.fn(),
        ...overrides,
    };
    const app = Object.assign(Object.create(MoonlightApp), {
        streamView: sv,
        _lastStreamHost: { uuid: 'tv' },
        _transportIndex: 2,
        _rejoins: [],
        _relaunchTransport: vi.fn(),
        _startupAborted: false,
        _relaunching: false,
    });
    sv.onLinkStall = (decoder) => app._onLiveLinkStall(sv, decoder);
    return { app, sv };
}

function watch(overrides = {}) {
    const video = { type: 'inbound-rtp', kind: 'video', bytesReceived: 1, framesDecoded: 17 };
    const report = new Map([['video', video]]);
    const pc = { getStats: vi.fn().mockResolvedValue(report) };
    const { app, sv } = session({ webrtc: { pc, send: vi.fn() }, ...overrides });
    StreamView.prototype._startMediaStatsPolling.call(sv);
    async function ticks(count, bytes = 1, frames = 0) {
        for (let i = 0; i < count; i++) {
            video.bytesReceived += bytes;
            video.framesDecoded += frames;
            await vi.advanceTimersByTimeAsync(1000);
        }
    }
    return { app, sv, pc, ticks, report };
}

describe('a stalled picture on a connected media transport', () => {
    it('requests keyframes first, then takes back only this stream on the same transport', async () => {
        const state = vi.spyOn(BackendClient, 'streamState').mockResolvedValue('live');
        const { app, sv, ticks } = watch();
        sv.onLinkLost = (known) => app._onLiveLinkLost(sv, known);
        await ticks(DECODE_STALL_TICKS);
        expect(sv.webrtc.send).toHaveBeenCalledWith({ type: 'request_idr' });
        expect(state).not.toHaveBeenCalled();
        await ticks(3);
        expect(state).toHaveBeenCalledExactlyOnceWith('tv', 's1');
        expect(sv.captureLastFrameAsync).not.toHaveBeenCalled();
        expect(app._relaunchTransport).toHaveBeenCalledExactlyOnceWith(2);
        expect(app._rejoinOf).toBe('s1');
        expect(app._rejoins).toHaveLength(1);
    });

    it('requires consecutive failures and never treats a static desktop as a decoder hang', async () => {
        const state = vi.spyOn(BackendClient, 'streamState').mockResolvedValue('live');
        const { ticks } = watch();
        await ticks(7);
        await ticks(12, 0);
        await ticks(7);
        await ticks(1, 1, 1);
        await ticks(7);
        expect(state).not.toHaveBeenCalled();
    });

    it.each([
        { _lightRecovery: false },
        { _standby: true },
        { _manualQuitting: true },
        { _firstFrameRendered: false },
        { _takenOver: true },
        { videoEl: { paused: true } },
    ])('does not force a restart with %o', async (flags) => {
        const state = vi.spyOn(BackendClient, 'streamState').mockResolvedValue('live');
        const { ticks } = watch(flags);
        await ticks(12);
        expect(state).not.toHaveBeenCalled();
    });

    it('does not count a background tab or exhaust the server retry budget', async () => {
        const state = vi.spyOn(BackendClient, 'streamState').mockResolvedValue('live');
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        const { app, ticks } = watch();
        await ticks(12);
        visibility.mockReturnValue('visible');
        await ticks(4);
        app._rejoins = Array(REJOIN_MAX).fill(Date.now());
        await ticks(10);
        expect(state).not.toHaveBeenCalled();
    });

    it('ignores a delayed probe after the decoder recovered and never overlaps it', async () => {
        let answer;
        const state = vi.spyOn(BackendClient, 'playerStreamState').mockImplementation(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                }),
        );
        const { sv, ticks } = watch({ _playerMode: true });
        await ticks(13);
        expect(state).toHaveBeenCalledExactlyOnceWith('s1');
        await ticks(1, 1, 1);
        answer('live');
        await vi.advanceTimersByTimeAsync(5);
        expect(sv.onLinkLost).not.toHaveBeenCalled();
    });

    it('keeps only one stats request in flight and ignores reports after teardown', async () => {
        let resolve;
        const { pc, sv, ticks, report } = watch();
        pc.getStats.mockImplementation(
            () =>
                new Promise((done) => {
                    resolve = done;
                }),
        );
        await ticks(5);
        expect(pc.getStats).toHaveBeenCalledTimes(1);
        sv._quitting = true;
        resolve(report);
        await vi.advanceTimersByTimeAsync(1);
        expect(sv._lastInboundStatsTime).toBe(0);
    });
});

describe('rejoin races', () => {
    it('takes a confirmed drop back before a late ICE close, once', async () => {
        vi.spyOn(BackendClient, 'playerStreamState').mockResolvedValue('dropped');
        const { app, sv } = session({ _playerMode: true });
        await app._onLiveLinkStall(sv);
        sv._handOffLinkLoss();
        await vi.advanceTimersByTimeAsync(1);
        expect(sv.onLinkLost).toHaveBeenCalledExactlyOnceWith('dropped');
    });

    it('never lets an old first frame or timeout dismiss the new recovery controls', async () => {
        const { app, sv } = session();
        app._showRelaunchLoader(null, { reconnecting: true });
        app._holdRelaunchLoader(sv);
        app._hideRelaunchLoader();
        app.streamView = {};
        app._showRelaunchLoader(null, { reconnecting: true });
        await vi.advanceTimersByTimeAsync(16000);
        sv.onFirstFrame();
        expect(document.getElementById('btn-relaunch-quit')).toBeTruthy();
    });
});

describe('an existing screen joined from another device', () => {
    async function join() {
        const { app, sv } = session({
            _playerMode: true,
            quit: vi.fn().mockResolvedValue(undefined),
        });
        const screen = { id: 'live-screen', width: 1920, height: 1080 };
        const leg = {
            joined: { host: { uuid: 'tv' }, settings: {}, screen },
            token: 'seat',
            live: true,
            info: () => ({}),
            refresh: vi.fn(),
            ladder: { adopt: vi.fn(), reset: vi.fn() },
            onJoin: vi.fn(),
        };
        const args = { height: 'auto', screen: '1280x720', tv: false };
        app._probeUdpCached = vi.fn().mockResolvedValue(true);
        app._createStreamView = vi.fn().mockReturnValue(sv);
        vi.spyOn(BackendClient, 'playerJoin').mockResolvedValue({ slot: 3, transport_index: 1 });
        vi.spyOn(BackendClient, 'quitApp').mockResolvedValue({});
        vi.spyOn(BackendClient, 'launchApp').mockResolvedValue({});
        await app._runGuestLeg(leg, args);
        return { app, sv, leg, args, screen };
    }
    it('recovers the guest seat without stopping or launching the TV game', async () => {
        const { sv, leg, args, screen } = await join();
        vi.spyOn(BackendClient, 'playerStreamState').mockResolvedValue('dropped');
        await sv.onLinkStall();
        await vi.advanceTimersByTimeAsync(1);
        expect(sv.captureLastFrameAsync).not.toHaveBeenCalled();
        expect(sv.quit).toHaveBeenCalledExactlyOnceWith({
            silent: true,
            retire: true,
            takenOver: true,
        });
        expect(leg.onJoin).toHaveBeenCalledExactlyOnceWith(args, 1, undefined, {
            rejoinOf: 's1',
            aborted: false,
        });
        expect(leg.joined.screen).toEqual(screen);
        expect(BackendClient.launchApp).not.toHaveBeenCalled();
        expect(BackendClient.quitApp).not.toHaveBeenCalled();
    });
    it('permits Leave during teardown and suppresses a late join', async () => {
        const { sv, leg } = await join();
        let finish;
        sv.quit.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                }),
        );
        vi.spyOn(BackendClient, 'playerLeave').mockResolvedValue({});
        const task = sv.onLinkLost('dropped');
        await vi.advanceTimersByTimeAsync(1);
        document.getElementById('btn-relaunch-quit').click();
        finish();
        await task;
        expect(leg.onJoin).not.toHaveBeenCalled();
        expect(BackendClient.playerLeave).toHaveBeenCalledTimes(1);
        expect(BackendClient.quitApp).not.toHaveBeenCalled();
    });
});
