/**
 * @vitest-environment jsdom
 * Manual autosync controls follow the collection in use and reject a stale chat before saving.
 */
/* global document -- jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import $ from 'jquery';

const host = vi.hoisted(() => ({ chatId: 'chat-a', messages: [], setAutoSyncStartPoint: vi.fn() }));
vi.mock('../src/sillytavern/chat.js', () => ({ getCurrentChatId: () => host.chatId }));
vi.mock('../src/shared/chat-messages.js', () => ({ storyMessages: () => host.messages }));
vi.mock('../src/features/eventbase/index.js', () => ({ setAutoSyncStartPoint: host.setAutoSyncStartPoint }));

import { bindAutoSyncStartPoint, refreshAutoSyncStartPoint } from '../src/features/settings-panel/autosync-start-point.js';
import { autoSyncPageMarkup } from '../src/features/settings-panel/autosync-page-markup.js';

const SETTINGS = {};
const redraw = vi.fn(async () => {});
const show = (parts = {}) => refreshAutoSyncStartPoint({ registryKey: 'qdrant:chat-a', chatMessageCount: 389, markerValue: 9330, ...parts });
const click = selector => document.querySelector(selector).click();

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('$', $);
    vi.stubGlobal('toastr', { success: vi.fn(), warning: vi.fn() });
    host.chatId = 'chat-a';
    host.messages = Array.from({ length: 389 }, () => ({ mes: 'message' }));
    host.setAutoSyncStartPoint.mockImplementation((key, index) => Number(index));
    document.body.innerHTML = autoSyncPageMarkup();
    bindAutoSyncStartPoint(SETTINGS, redraw);
});

describe('manual auto-sync controls', () => {
    it('shows the saved marker separately from the shorter chat and lets the user choose a start', async () => {
        show();
        expect($('#VectFox_autosync_start_point').attr('max')).toBe('389');
        expect($('#VectFox_autosync_start_hint').text()).toBe('Saved start point: 9330 · Chat: 389 messages');
        $('#VectFox_autosync_start_point').val('348');
        click('[data-autosync-set-start]');
        await vi.waitFor(() => expect(redraw).toHaveBeenCalledWith(SETTINGS));
        expect(host.setAutoSyncStartPoint).toHaveBeenCalledWith('qdrant:chat-a', '348', SETTINGS);
    });

    it('uses the live chat end, including messages added since the status refresh', async () => {
        show();
        host.messages.push({ mes: 'new message' });
        click('[data-autosync-use-end]');
        await vi.waitFor(() => expect(redraw).toHaveBeenCalled());
        expect(host.setAutoSyncStartPoint).toHaveBeenCalledWith('qdrant:chat-a', 390, SETTINGS);
    });

    it('rejects a click from the previously displayed chat and reports validation failures', async () => {
        show();
        host.chatId = 'chat-b';
        click('[data-autosync-set-start]');
        expect(host.setAutoSyncStartPoint).not.toHaveBeenCalled();
        expect(globalThis.toastr.warning).toHaveBeenCalled();
        expect(redraw).not.toHaveBeenCalled();
        host.chatId = 'chat-a';
        host.setAutoSyncStartPoint.mockImplementation(() => { throw new RangeError('Invalid index'); });
        click('[data-autosync-set-start]');
        expect(globalThis.toastr.warning).toHaveBeenLastCalledWith('Invalid index', 'Auto-sync start point');
    });

    it('hides the controls with no collection in use and follows a different collection', () => {
        show();
        refreshAutoSyncStartPoint({ state: 'none-locked' });
        expect($('#VectFox_autosync_start_controls').css('display')).toBe('none');
        show({ registryKey: 'qdrant:second', markerValue: 20 });
        expect($('#VectFox_autosync_start_point').val()).toBe('20');
        expect($('#VectFox_autosync_start_controls').data('registryKey')).toBe('qdrant:second');
    });
});
