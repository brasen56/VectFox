/**
 * tools/archive-chats/merge-archive-chats.mjs — old chat files, ready for an EventBase backfill.
 *
 * Reads SillyTavern chat files (.jsonl, or a .json export), reads every InlineSummary summary as the messages it
 * stands for, from the file's own metadata, and merges the copies of each chat (same chat_metadata.integrity) into
 * one file, each message once, in story order. It reports what each copy and each merged chat holds: summaries
 * opened, summaries whose originals are gone, where copies disagree, which messages carry a story time stamp, and,
 * given a collection export, which messages that collection already read.
 *
 * Reads only. The merged files and the report go to --out (else the first input's folder), under names no file
 * has yet; a merged file is never read back as a copy.
 *
 * Usage, from the repo folder (PowerShell passes a * on to the script, which matches it in that folder):
 *   node tools/archive-chats/merge-archive-chats.mjs "D:\OldChats"
 *   node tools/archive-chats/merge-archive-chats.mjs "D:\OldChats\*.jsonl" --out "D:\OldChats\merged"
 *   node tools/archive-chats/merge-archive-chats.mjs "D:\OldChats" --collection "D:\Downloads\export.json" --report-only
 *
 * Options:
 *   --out <folder>         Where the merged files and the report go
 *   --collection <file>    A VectFox collection export (Database Browser): count the messages it already read
 *   --one-group            Merge every file as copies of one chat, whatever their IDs
 *   --report-only          Write the report, no merged files
 */

import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import {
    MERGE_MARK_KEY, createExportHashScanner, mergeCopies, mergedChatText, parseChatText, readByCollection, readCopy,
    sharedBetweenGroups, storyTimesOf,
} from './archive-chats-core.mjs';

const CHAT_EXTENSIONS = new Set(['.jsonl', '.json']);

function parseArguments(argv) {
    const options = { inputs: [], out: null, collection: null, isOneGroup: false, isReportOnly: false };
    for (let k = 0; k < argv.length; k++) {
        const argument = argv[k];
        if (argument === '--out') options.out = argv[++k];
        else if (argument === '--collection') options.collection = argv[++k];
        else if (argument === '--one-group') options.isOneGroup = true;
        else if (argument === '--report-only') options.isReportOnly = true;
        else if (argument === '--help' || argument === '-h') options.isHelp = true;
        else if (argument.startsWith('--')) throw new Error(`Unknown option ${argument}`);
        else options.inputs.push(argument);
    }
    return options;
}

/** The chat files an argument names: a file, every chat file in a folder, or those a * or ? matches in its folder. */
function filesOf(argument) {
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

/** A path beside the one asked for when that one is taken: "name (2).ext", and so on. */
function freePath(path) {
    if (!existsSync(path)) return path;
    const extension = extname(path);
    const stem = path.slice(0, path.length - extension.length);
    for (let n = 2; ; n++) {
        const candidate = `${stem} (${n})${extension}`;
        if (!existsSync(candidate)) return candidate;
    }
}

/**
 * The character a copy is with: its header's, unless SillyTavern wrote "unused" there, else the name most of its AI
 * replies carry, as a summary message may carry another.
 */
function characterOf(copy) {
    const named = copy.header?.character_name;
    if (named && named !== 'unused') return named;
    const counts = new Map();
    for (const { message } of copy.records) if (!message.is_user && message.name) counts.set(message.name, (counts.get(message.name) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'chat';
}

const safeName = text => String(text || 'chat').replace(/[<>:"/\\|?*]/g, '_').trim().slice(0, 60) || 'chat';

async function readCollectionHashes(path) {
    const scanner = createExportHashScanner();
    for await (const piece of createReadStream(path, { encoding: 'utf8', highWaterMark: 1 << 20 })) scanner.push(piece);
    return scanner.hashes;
}

function readInputs(paths) {
    const copies = [];
    const skipped = [];
    for (const path of paths) {
        const name = basename(path);
        let chat;
        try {
            chat = parseChatText(readFileSync(path, 'utf8'), extname(path).slice(1).toLowerCase());
        } catch (error) {
            skipped.push({ file: name, reason: `does not parse: ${error.message}` });
            continue;
        }
        if (chat.header?.chat_metadata?.[MERGE_MARK_KEY]) {
            skipped.push({ file: name, reason: 'a merged file this script wrote' });
            continue;
        }
        const read = readCopy(chat, name);
        if (!read.records.length) {
            skipped.push({ file: name, reason: 'holds no message with text' });
            continue;
        }
        copies.push({ path, file: name, header: chat.header, uuid: chat.header?.chat_metadata?.integrity ?? null, rawCount: chat.messages.length, ...read });
    }
    return { copies, skipped };
}

function groupCopies(copies, isOneGroup) {
    const groups = new Map();
    for (const copy of copies) {
        const key = isOneGroup ? 'all' : copy.uuid ?? `file:${copy.file}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(copy);
    }
    return [...groups.values()];
}

function printReport(report) {
    const line = text => process.stdout.write(`${text}\n`);
    for (const input of report.inputs) {
        line(`  ${input.file}: ${input.rawMessages} lines -> ${input.storyMessages} messages`
            + `${input.summariesOpened ? `, ${input.summariesOpened} summaries opened` : ''}`
            + `${input.summariesWithoutOriginals ? `, ${input.summariesWithoutOriginals} WITHOUT originals` : ''}`
            + `${input.hiddenMessages ? `, ${input.hiddenMessages} hidden` : ''}  [${input.uuid ?? 'no ID'}]`);
    }
    for (const { file, reason } of report.skipped) line(`  skipped ${file}: ${reason}`);
    for (const group of report.groups) {
        const times = group.storyTimes;
        line('');
        line(`${group.character} [${group.uuid ?? 'no ID'}]: ${group.files.length} ${group.files.length === 1 ? 'copy' : 'copies'}, led by ${group.baseFile}`);
        line(`  merged: ${group.mergedMessages} messages, ${group.addedFromOtherCopies} added from other copies`);
        if (group.decisions.length) line(`  places the copies differ: ${group.decisions.length}, ${group.leftOutMessages} messages left out (each one in the report)`);
        line(`  story time stamps: ${times.datedCount} of ${times.messageCount} messages (${times.datedAiCount} of ${times.aiCount} AI replies)`);
        line(`  story time: ${times.first ?? '?'} -> ${times.last ?? '?'} (earliest ${times.earliest ?? '?'}, latest ${times.latest ?? '?'})`);
        if (times.longestUndatedRun.length) line(`  longest run without a time stamp: ${times.longestUndatedRun.length} messages from message ${times.longestUndatedRun.start + 1}`);
        if (times.stepsBackOverADay.count) line(`  steps back in time over a day: ${times.stepsBackOverADay.count} (the first at message ${times.stepsBackOverADay.firstFew[0].at + 1})`);
        if (group.collection) line(`  already read by the collection: ${group.collection.readCount} messages in ${group.collection.runCount} runs`);
        for (const decision of group.decisions.slice(0, 5)) {
            line(`  at message ${decision.at + 1} (${decision.kind}): kept ${decision.kept.count}`
                + `${decision.leftOut ? `, left out ${decision.leftOut.count} from ${decision.leftOut.files.join(', ')}` : ''}`);
        }
        if (group.decisions.length > 5) line(`  ... ${group.decisions.length - 5} more in the report`);
        if (group.outputFile) line(`  wrote ${group.outputFile}`);
    }
    for (const { a, b, shared } of report.sharedBetweenGroups) line(`\nNOTE: ${a} and ${b} share ${shared} messages; if they are one chat, run again with --one-group.`);
}

async function main() {
    const options = parseArguments(process.argv.slice(2));
    if (options.isHelp || !options.inputs.length) {
        process.stdout.write('Usage: node tools/archive-chats/merge-archive-chats.mjs <files or folders> [--out <folder>] [--collection <export.json>] [--one-group] [--report-only]\n');
        return;
    }
    const paths = [...new Set(options.inputs.flatMap(filesOf).map(path => resolve(path)))];
    if (!paths.length) throw new Error('No chat files found.');
    const outFolder = resolve(options.out ?? dirname(paths[0]));
    mkdirSync(outFolder, { recursive: true });

    process.stdout.write(`Reading ${paths.length} file(s)...\n`);
    const { copies, skipped } = readInputs(paths);
    const collectionHashes = options.collection ? await readCollectionHashes(options.collection) : null;
    if (collectionHashes) process.stdout.write(`The collection export carries ${collectionHashes.size} message hashes.\n`);

    const mergedAt = new Date().toISOString();
    const groups = groupCopies(copies, options.isOneGroup).map((groupCopiesOf) => {
        const merge = mergeCopies(groupCopiesOf);
        const base = groupCopiesOf.find(copy => copy.file === merge.baseFile);
        const character = characterOf(base);
        const uuid = options.isOneGroup ? null : base.uuid;
        return { groupCopiesOf, merge, base, character, uuid, name: `${character} [${uuid ?? base.file}]` };
    });

    const reportGroups = groups.map(({ groupCopiesOf, merge, base, character, uuid }) => {
        const files = groupCopiesOf.map(copy => copy.file);
        let outputFile = null;
        if (!options.isReportOnly) {
            outputFile = freePath(join(outFolder, `${safeName(character)} - ${(uuid ?? 'files').slice(0, 8)} merged.jsonl`));
            writeFileSync(outputFile, mergedChatText(base.header, merge.records, { files, mergedAt }), { flag: 'wx' });
        }
        return {
            character,
            uuid,
            files,
            baseFile: merge.baseFile,
            mergedMessages: merge.records.length,
            addedFromOtherCopies: merge.addedCount,
            leftOutMessages: merge.leftOutCount,
            decisions: merge.decisions,
            storyTimes: storyTimesOf(merge.records),
            collection: collectionHashes ? readByCollection(merge.records, collectionHashes) : null,
            outputFile,
        };
    });

    const report = {
        createdAt: mergedAt,
        collectionExport: options.collection ?? null,
        inputs: copies.map(copy => ({
            file: copy.file,
            uuid: copy.uuid,
            character: characterOf(copy),
            rawMessages: copy.rawCount,
            storyMessages: copy.records.length,
            summariesOpened: copy.summaryCount,
            summariesWithoutOriginals: copy.summaryWithoutOriginalsCount,
            hiddenMessages: copy.hiddenCount,
            placeholdersLeftOut: copy.placeholderCount,
            summariesReadAsThemselves: copy.problemCount,
        })),
        skipped,
        groups: reportGroups,
        sharedBetweenGroups: sharedBetweenGroups(groups.map(group => ({ name: group.name, records: group.merge.records }))),
    };
    const reportFile = freePath(join(outFolder, 'archive-merge report.json'));
    writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });

    printReport(report);
    process.stdout.write(`\nReport: ${reportFile}\n`);
}

main().catch((error) => {
    process.stderr.write(`merge-archive-chats: ${error.message}\n`);
    process.exitCode = 1;
});
