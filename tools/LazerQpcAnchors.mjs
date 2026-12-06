import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const script = `
$ErrorActionPreference = 'Stop'
if (![Diagnostics.Stopwatch]::IsHighResolution) { exit 3 }
$culture = [Globalization.CultureInfo]::InvariantCulture
[Console]::WriteLine('qpc '+[Diagnostics.Stopwatch]::Frequency.ToString($culture))
while ($null -ne ($request=[Console]::ReadLine())) {
    if ($request -notmatch '^[0-9]{1,3}$') { exit 4 }
    [Console]::WriteLine($request+' '+[Diagnostics.Stopwatch]::GetTimestamp().ToString($culture))
}
`;

const tickPattern = /^[0-9]{1,16}$/;
const isValidTick = value => typeof value === 'string' && tickPattern.test(value) && Number.isSafeInteger(Number(value));

export function selectOwnedChromePids(processInfo) {
    if (!Array.isArray(processInfo)) throw new Error('No process info from the owned Chrome.');
    const result = {};
    for (const type of ['browser', 'gpu']) {
        const matching = processInfo.filter(process => String(process?.type).toLowerCase() === type);
        const pid = matching[0]?.id;
        if (matching.length !== 1 || !Number.isSafeInteger(pid) || pid <= 0)
            throw new Error('No single owned Chrome process of type ' + type + '.');
        result[type] = pid;
    }
    if (result.browser === result.gpu) throw new Error('Chrome browser and GPU PIDs must be distinct.');
    return result;
}

export async function openWindowsQpc() {
    if (process.platform !== 'win32' || !process.env.SystemRoot)
        throw new Error('A Windows high-resolution QPC source is required.');
    const executable = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive',
        '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const iterator = lines[Symbol.asyncIterator]();
    let count = 0, closed = false, inFlight = false, error;
    child.on('error', e => { error = e; lines.close(); });
    child.stdin.on('error', e => { error = e; lines.close(); });

    function close() {
        if (closed) return;
        closed = true;
        child.stdin.end();
        lines.close();
        child.kill();
    }

    async function read(timeout) {
        let timer;
        try {
            const result = await Promise.race([iterator.next(), new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Timed out waiting for the owned QPC helper.')), timeout);
            })]);
            if (error || result.done) throw error ?? new Error('Owned QPC helper stopped.');
            return result.value;
        } finally { clearTimeout(timer); }
    }

    try {
        const frequency = Number((await read(5000)).match(/^qpc ([0-9]{1,16})$/)?.[1]);
        if (!Number.isSafeInteger(frequency) || frequency <= 0) throw new Error('Invalid QPC frequency.');
        return { frequency, close, async now() {
            if (closed || inFlight || count >= 999) throw new Error('QPC requests must be bounded and serialized.');
            inFlight = true;
            const id = String(count++);
            try {
                child.stdin.write(id + '\n');
                const match = (await read(2000)).match(/^([0-9]{1,3}) ([0-9]{1,16})$/);
                if (match?.[1] !== id || !isValidTick(match[2])) throw new Error('QPC response ID or timestamp is invalid.');
                return match[2];
            } catch (e) { close(); throw e; }
            finally { inFlight = false; }
        } };
    } catch (e) { close(); throw e; }
}

// mark(name) must resolve only after the actual renderer-side Performance mark.
// The helper samples the same monotonic clock before and after that acknowledged mark.
export function makeQpcAnchors(qpc, mark, nonce = randomBytes(12).toString('hex')) {
    if (!Number.isSafeInteger(qpc.frequency) || qpc.frequency <= 0 || !/^[a-zA-Z0-9._-]{8,80}$/.test(nonce))
        throw new Error('Invalid QPC frequency or anchor nonce.');
    const anchors = [];
    let inFlight = false, failed = false, complete = false;
    let before = 0, after = 0;
    return {
        async bracket(phase) {
            if (complete || failed || inFlight || anchors.length >= 20 ||
                !['before', 'after'].includes(phase) || (phase === 'before' && after) ||
                (phase === 'after' && before < 2)) throw new Error('Invalid QPC anchor sequence.');
            const index = anchors.length;
            inFlight = true;
            try {
                const preTicks = await qpc.now();
                await mark('osu-qpc-' + nonce + '-' + index);
                const postTicks = await qpc.now();
                if (!isValidTick(preTicks) || !isValidTick(postTicks) || Number(preTicks) >= Number(postTicks) ||
                    (index && Number(preTicks) < Number(anchors.at(-1).postTicks))) throw new Error('Invalid raw QPC bracket.');
                anchors.push({ index, phase, preTicks, postTicks });
                if (phase === 'before') before++;
                else after++;
            } catch (e) { failed = true; throw e; }
            finally { inFlight = false; }
        },
        async save(path) {
            if (complete || failed || inFlight || before < 2 || after < 2)
                throw new Error('A complete capture requires two clean brackets on each side.');
            complete = true;
            await writeFile(path, JSON.stringify({ nonce, frequency: qpc.frequency, anchors }, null, 2) + '\n', { flag: 'wx' });
        },
    };
}
