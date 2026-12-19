/**
 * The file handling both archive-chat commands share: the chat files an argument names, a free name to write to, and
 * reading one chat file. Node only.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { parseChatText } from './archive-chats-core.mjs';

const CHAT_EXTENSIONS = new Set(['.jsonl', '.json']);

/**
 * The chat files an argument names: a file, every chat file in a folder, or those a * or ? matches in its folder, as
 * PowerShell passes a pattern on unexpanded.
 * @param {string} argument
 * @returns {string[]}
 */
export function chatFilesOf(argument) {
    if (/[*?]/.test(basename(argument))) {
        const folder = dirname(argument);
        const pattern = new RegExp(`^${basename(argument).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
        return readdirSync(folder).filter(name => pattern.test(name)).map(name => join(folder, name));
    }
    if (!existsSync(argument)) throw new Error(`No such file or folder: ${argument}`);
    if (statSync(argument).isDirectory()) {
        return readdirSync(argument)
            .filter(name => CHAT_EXTENSIONS.has(extname(name).toLowerCase()))
            .map(name => join(argument, name))
            .filter(path => statSync(path).isFile());
    }
    return [argument];
}

/**
 * A path beside the one asked for when that one is taken: "name (2).ext", and so on, so nothing is overwritten.
 * @param {string} path
 * @returns {string}
 */
export function freePath(path) {
    if (!existsSync(path)) return path;
    const extension = extname(path);
    const stem = path.slice(0, path.length - extension.length);
    for (let n = 2; ; n++) {
        const candidate = `${stem} (${n})${extension}`;
        if (!existsSync(candidate)) return candidate;
    }
}

/** A file name's safe form: no characters Windows refuses, at most 60 long. */
export const safeName = text => String(text || 'chat').replace(/[<>:"/\\|?*]/g, '_').trim().slice(0, 60) || 'chat';

/**
 * One chat file read and parsed (parseChatText).
 * @param {string} path
 * @returns {{header: object|null, messages: object[]}}
 * @throws When the file cannot be read or parsed
 */
export function readChatFile(path) {
    return parseChatText(readFileSync(path, 'utf8'), extname(path).slice(1).toLowerCase());
}
