/* MoonlightWeb — GPLv3. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MoonlightApp } from '../js/app.js';
import { StreamView } from '../js/ui/StreamView.js';
import { Toast } from '../js/ui/Toast.js';
import { setStreamLimits } from '../js/util/StreamLimits.js';
import { BackendClient } from '../js/api/BackendClient.js';

function session() {
    const root = document.body.appendChild(document.createElement('div'));
    root.innerHTML = '<div class="stream-header"><button class="stream-keys-btn"></button></div>';
    const sv = Object.assign(Object.create(StreamView.prototype), {
        _rootEl: root,
        _sendKeysBtn: root.querySelector('button'),
        _firstFrameRendered: true,
        _disarmPointerCapture: vi.fn(),
        _releaseAllPhysKeys: vi.fn(),
        _focusKeyField: vi.fn(),
        _touchPadAvailable: () => false,
        _padHolds: new Set(),
        _gamepadManager: { setPaused: vi.fn() },
        _resolution: '1920×1080',
    });
    const app = Object.assign(Object.create(MoonlightApp), {
        _nav: { overlay: 'streaming' },
        streamView: sv,
        _lastStreamHost: { uuid: 'test', backendType: 'sunshine' },
        _lastStreamApp: { id: 10 },
        _lastStreamingSettings: {
            stream_resolution: 'fixed',
            stream_height: 1080,
            stream_aspect: '16:9',
            stream_fps: 60,
            stream_bitrate: 12500,
            stream_bitrate_auto: false,
        },
        _degradeOverrides: {},
        _transportIndex: 2,
        _activeSlot: 0,
        _dualSupported: true,
        _autoCeiling: null,
        _aspectProbeDone: true,
        _fpsAuto: false,
        _relaunchTransport: vi.fn(),
        _seamlessRelaunch: vi.fn(),
    });
    app._wireLiveView(sv);
    return { sv, app, settings: app._lastStreamingSettings };
}

beforeEach(() => {
    vi.stubGlobal('screen', { width: 1600, height: 1000 });
    vi.spyOn(Toast, 'info').mockImplementation(() => {});
    vi.spyOn(Toast, 'warning').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
    document.body.innerHTML = '';
    setStreamLimits({});
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('resolution on the live stream header', () => {
    it('shows both native sizes and only changes the video when fitting a new client screen', () => {
        const { sv, app, settings } = session();
        app._lastStreamHost.backendType = 'native';
        app._lastStreamApp.isMadeForStream = true;
        sv._hostScreen = { display: { width: 3840, height: 2160 } };
        Object.assign(settings, { host_width: 3840, host_height: 2160 });
        sv._mountResolutionButton();
        expect(sv._resolutionLabel.textContent).toBe('3840×2160 → 1920×1080');
        sv._resolution = '1280×720';
        expect(sv._resolutionLabel.textContent).toBe('3840×2160 → 1280×720');
        sv.onResolutionChange('device');
        expect(settings).toMatchObject({
            host_width: 3840,
            host_height: 2160,
            stream_match_display: false,
            stream_allow_upscale: false,
            stream_height: 1000,
            stream_aspect: '1600:1000',
        });
    });

    it('shows the actual size, keeps keys local and switches only this session', () => {
        const { sv, app, settings } = session();
        const saved = localStorage.getItem('mw-streaming-settings');
        sv._mountResolutionButton();
        sv._mountResolutionButton();
        expect(document.querySelectorAll('.stream-resolution-btn')).toHaveLength(1);
        const button = document.querySelector('.stream-resolution-btn');
        expect(button.textContent).toContain('1920×1080');
        sv._resolution = '1280×720';
        expect(button.textContent).toContain('1280×720');
        button.click();
        expect(sv._rootEl.inert).toBe(true);
        expect(sv._gamepadManager.setPaused).toHaveBeenCalledWith(true);
        expect(document.querySelector('.stream-resolution-panel strong').textContent).toContain(
            '1280×720',
        );
        expect(document.activeElement.textContent).toBe('1080p');
        const pick = [...document.querySelectorAll('.stream-resolution-grid button')].find(
            (b) => b.textContent === '1440p',
        );
        pick.click();
        pick.click();
        expect(sv._rootEl.inert).toBe(false);
        expect(sv._gamepadManager.setPaused).toHaveBeenLastCalledWith(false);
        expect(settings).toMatchObject({
            stream_height: 1440,
            stream_resolution: 'fixed',
            stream_bitrate: 12500,
        });
        expect(app._seamlessRelaunch).toHaveBeenCalledExactlyOnceWith(2);
        expect(localStorage.getItem('mw-streaming-settings')).toBe(saved);
    });

    it('keeps joined screens read-only and blocks changes during a share', () => {
        const { sv, app, settings } = session();
        sv._playerMode = true;
        sv._mountResolutionButton();
        expect(document.querySelector('.stream-resolution-btn')).toBeNull();
        sv.onResolutionChange(720);
        sv._playerMode = false;
        sv.hasActiveShare = () => true;
        sv.onResolutionChange(720);
        sv.hasActiveShare = () => false;
        sv._joinedPeople = { hasViewers: () => true };
        sv._mountResolutionButton();
        document.querySelector('.stream-resolution-btn').click();
        expect(document.querySelector('.stream-resolution-grid')).toBeNull();
        sv.onResolutionChange(720);
        expect(settings.stream_height).toBe(1080);
        expect(app._seamlessRelaunch).not.toHaveBeenCalled();
    });

    it('respects administrator limits and cancels on Escape', () => {
        setStreamLimits({ max_allowed_stream_height: 1080 });
        const { sv, app } = session();
        sv._mountResolutionButton();
        document.querySelector('.stream-resolution-btn').click();
        const grid = document.querySelector('.stream-resolution-grid');
        expect(grid.textContent).toContain('720p');
        expect(grid.textContent).not.toContain('1440p');
        grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(sv._rootEl.inert).toBe(false);
        sv.onResolutionChange(2160);
        sv.onResolutionChange(777);
        sv.onResolutionChange(1080);
        expect(app._seamlessRelaunch).not.toHaveBeenCalled();
    });

    it('sends the new stream size on a second slot and restores the old settings if it fails', async () => {
        const { sv, app, settings } = session();
        delete app._seamlessRelaunch;
        const launch = vi
            .spyOn(BackendClient, 'launchApp')
            .mockResolvedValue({ status: 'streaming', slot: 1 });
        const standby = { quit: vi.fn() };
        app._createStreamView = () => standby;
        app._degradeOverrides = { stream_height: 720, stream_bitrate: 6000 };
        sv.onResolutionChange('device');
        await Promise.resolve();
        expect(launch).toHaveBeenCalledWith(
            'test',
            10,
            expect.objectContaining({
                stream_height: 1000,
                stream_aspect: '1600:1000',
                stream_match_display: true,
                standby: true,
                session_slot: 1,
                stream_bitrate: 6000,
                transport_index: 2,
            }),
        );
        expect(app._sizeFollowsScreen).toBe(true);
        expect(app.streamView).toBe(sv);
        sv.onResolutionChange(2160);
        expect(launch).toHaveBeenCalledTimes(1);
        await standby.onConnectionFailed('no frame');
        expect(settings.stream_height).toBe(1080);
        expect(app._degradeOverrides.stream_height).toBe(720);
        expect(app._sizeFollowsScreen).toBeFalsy();
        expect(app.streamView).toBe(sv);
        expect(Toast.warning).toHaveBeenCalled();
    });

    it('relaunches the same transport on single-session hosts and resets display matching', () => {
        const { sv, app, settings } = session();
        app._dualSupported = false;
        Object.assign(settings, {
            stream_resolution: 'device',
            stream_match_display: true,
            stream_aspect: '1600:1000',
            stream_bitrate_auto: true,
        });
        sv.onResolutionChange('auto');
        expect(settings).toMatchObject({
            stream_match_display: false,
            stream_resolution: 'auto',
            stream_aspect: '16:9',
            stream_height: 1080,
        });
        expect(settings.stream_bitrate).not.toBe(12500);
        expect(app._relaunchTransport).toHaveBeenCalledExactlyOnceWith(2);
    });

    it('rejects requests during relaunch or from a retired view', () => {
        const { sv, app, settings } = session();
        app._standbyLaunching = true;
        sv.onResolutionChange(720);
        app._standbyLaunching = false;
        app.streamView = {};
        sv.onResolutionChange(720);
        expect(settings.stream_height).toBe(1080);
        expect(app._seamlessRelaunch).not.toHaveBeenCalled();
    });
});
