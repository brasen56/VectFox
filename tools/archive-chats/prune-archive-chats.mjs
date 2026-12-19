/**
 * tools/archive-chats/prune-archive-chats.mjs — take the meta out of old chat files before an EventBase backfill.
 *
 * For each chat file (a merged file from merge-archive-chats, or any SillyTavern chat), it removes the tool-call
 * displays, the OOC, tagged and command messages and the meta replies to them, takes the OOC note out of an AI message
 * that goes on with the story after one, shows hidden story messages again (VectFox's chat-file reader leaves hidden
 * messages out), and flags each AI reply a later story reply may have rewritten after an instruction. prune-core.mjs
 * holds the rules.
 *
 * It writes, beside nothing it reads:
 *   "<chat> pruned.jsonl"            the story, what a backfill reads; with --split, "<chat> pruned part 01 of 05.jsonl"
 *   "<chat> review.jsonl"            every removed message but the tool calls, every trimmed one as it was, and every
 *                                    flagged one, in story order, each opening on a line saying why and where it sits
 *                                    in the pruned chat
 *   "archive-prune report.json"      the same, with the counts
 *
 * Usage, from the repo folder:
 *   npm run prune-archive-chats -- "C:\Users\me\Desktop\chats_merged\merged" --out "C:\Users\me\Desktop\chats_merged\pruned"
 *   npm run prune-archive-chats -- "...\Assistant - cd8101cc merged.jsonl" --split 1000
 *
 * Options:
 *   --out <folder>     Where the files go (else the first input's folder)
 *   --split <count>    At most this many messages a part, each part ending before a user message
 *   --report-only      Write the report, no chat files
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { chatFileText, readCopy, storyTimesOf } from './archive-chats-core.mjs';
import { chatFilesOf, freePath, readChatFile, safeName } from './archive-files.mjs';
import { PRUNE_MARK_KEY, pruneChat, reviewMessagesOf } from './prune-core.mjs';

const PREVIEW_LENGTH = 90;

function parseArguments(argv) {
    const options = { inputs: [], out: null, split: null, isReportOnly: false, isHelp: false };
    for (let k = 0; k < argv.length; k++) {
        const argument = argv[k];
        if (argument === '--out') options.out = argv[++k];
        else if (argument === '--split') {
            options.split = Number.parseInt(argv[++k], 10);
            if (!Number.isInteger(options.split) || options.split < 50) throw new Error('--split takes a count of messages, 50 or more');
        } else if (argument === '--report-only') options.isReportOnly = true;
        else if (argument === '--help' || argument === '-h') options.isHelp = true;
        else if (argument.startsWith('--')) throw new Error(`Unknown option ${argument}`);
        else options.inputs.push(argument);
    }
    return options;
}

const previewOf = message => `${message?.name || '?'}: ${String(message?.mes ?? '').replace(/\s+/g, ' ').trim()}`.slice(0, PREVIEW_LENGTH);

/** A chat's name for the files made from it: its file name without " merged" and the extension. */
const stemOf = path => safeName(basename(path, extname(path)).replace(/\s+merged$/i, ''));

const partName = (stem, part, parts) => (parts > 1 ? `${stem} pruned part ${String(part).padStart(2, '0')} of ${String(parts).padStart(2, '0')}.jsonl` : `${stem} pruned.jsonl`);

function pruneFile(path, { outFolder, split, isReportOnly, prunedAt }) {
    const file = basename(path);
    const chat = readChatFile(path);
    if (chat.header?.chat_metadata?.[PRUNE_MARK_KEY]) return { file, skipped: 'a pruned or review file this script wrote' };
    const messages = readCopy(chat, file).records.map(record => record.message);
    if (!messages.length) return { file, skipped: 'holds no message with text' };

    const pruned = pruneChat(messages, { partSize: split });
    const stem = stemOf(path);
    const parts = pruned.parts.map((partMessages, n) => {
        const part = n + 1;
        let outputFile = null;
        if (!isReportOnly) {
            outputFile = freePath(join(outFolder, partName(stem, part, pruned.parts.length)));
            const mark = { key: PRUNE_MARK_KEY, value: { kind: 'pruned', from: file, pruned_at: prunedAt, part, parts: pruned.parts.length } };
            writeFileSync(outputFile, chatFileText(chat.header, partMessages, mark), { flag: 'wx' });
        }
        const times = storyTimesOf(partMessages.map(message => ({ message })));
        return { part, messages: partMessages.length, storyTime: { first: times.first, last: times.last }, outputFile };
    });

    const review = reviewMessagesOf(pruned);
    let reviewFile = null;
    if (review.length && !isReportOnly) {
        reviewFile = freePath(join(outFolder, `${stem} review.jsonl`));
        writeFileSync(reviewFile, chatFileText(chat.header, review, { key: PRUNE_MARK_KEY, value: { kind: 'review', from: file, pruned_at: prunedAt } }), { flag: 'wx' });
    }
    return {
        file,
        counts: pruned.counts,
        parts,
        reviewFile,
        removed: pruned.removed.filter(({ reason }) => reason !== 'tool calls').map(({ index, message, reason, tag, before }) => ({
            message: index + 1, reason, tag: tag ?? null, before, preview: previewOf(message),
        })),
        notesTrimmed: pruned.trimmed.map(({ index, at, message }) => ({ message: index + 1, at, preview: previewOf(message) })),
        rewritesFlagged: pruned.rewrites.map(({ index, tag, share, at, message, reply }) => ({
            message: index + 1, at, tag, sharedWords: Math.round(share * 100) / 100, preview: previewOf(message), replyPreview: previewOf(reply),
        })),
    };
}

function printResult(result) {
    const line = text => process.stdout.write(`${text}\n`);
    if (result.skipped) {
        line(`  skipped ${result.file}: ${result.skipped}`);
        return;
    }
    const { counts } = result;
    const reasons = Object.entries(counts.byReason).map(([reason, count]) => `${count} ${reason}`).join(', ');
    line(`  ${result.file}: ${counts.messages} -> ${counts.kept} messages (removed ${reasons || 'nothing'})`
        + `${counts.notesTrimmed ? `, ${counts.notesTrimmed} OOC notes taken out of story` : ''}`
        + `${counts.shownAgain ? `, ${counts.shownAgain} hidden shown again` : ''}`
        + `${counts.rewritesFlagged ? `, ${counts.rewritesFlagged} flagged to check` : ''}`
        + `${result.parts.length > 1 ? `, ${result.parts.length} parts` : ''}`);
}

function main() {
    const options = parseArguments(process.argv.slice(2));
    if (options.isHelp || !options.inputs.length) {
        process.stdout.write('Usage: node tools/archive-chats/prune-archive-chats.mjs <files or folders> [--out <folder>] [--split <count>] [--report-only]\n');
        return;
    }
    const paths = [...new Set(options.inputs.flatMap(chatFilesOf).map(path => resolve(path)))];
    if (!paths.length) throw new Error('No chat files found.');
    const outFolder = resolve(options.out ?? dirname(paths[0]));
    mkdirSync(outFolder, { recursive: true });
    const prunedAt = new Date().toISOString();

    process.stdout.write(`Pruning ${paths.length} file(s)...\n`);
    const results = paths.map((path) => {
        try {
            return pruneFile(path, { outFolder, split: options.split, isReportOnly: options.isReportOnly, prunedAt });
        } catch (error) {
            return { file: basename(path), skipped: `could not be read: ${error.message}` };
        }
    });
    results.forEach(printResult);

    const done = results.filter(result => !result.skipped);
    const total = key => done.reduce((sum, result) => sum + result.counts[key], 0);
    process.stdout.write(`\nIn all: ${total('messages')} -> ${total('kept')} messages, ${total('shownAgain')} hidden shown again, ${total('rewritesFlagged')} flagged to check.\n`);

    const reportFile = freePath(join(outFolder, 'archive-prune report.json'));
    writeFileSync(reportFile, `${JSON.stringify({ createdAt: prunedAt, split: options.split, files: results }, null, 2)}\n`, { flag: 'wx' });
    process.stdout.write(`Report: ${reportFile}\n`);
}

try {
    main();
} catch (error) {
    process.stderr.write(`prune-archive-chats: ${error.message}\n`);
    process.exitCode = 1;
}
