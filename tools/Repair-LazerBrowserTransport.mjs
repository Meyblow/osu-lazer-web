import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, lstat, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { constants, createBrotliCompress, createBrotliDecompress, createGunzip, createGzip } from 'node:zlib';

const encodings = new Map([
    ['.br', { decode: createBrotliDecompress, encode: () => createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }) }],
    ['.gz', { decode: createGunzip, encode: () => createGzip({ level: 5 }) }],
]);

async function* files(dir, prefix = '') {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const name = join(prefix, entry.name);
        if (entry.isDirectory()) yield* files(join(dir, entry.name), name);
        else if (entry.isFile()) yield name;
        else throw Error('Unsupported staging file type: '+name);
    }
}

async function hash(file, decoder) {
    const sha = createHash('sha256');
    let bytes = 0;
    await pipeline(createReadStream(file), ...(decoder ? [decoder()] : []), new Writable({
        write(chunk, _encoding, done) { sha.update(chunk); bytes += chunk.length; done(); },
    }));
    return { bytes, sha256: sha.digest('hex') };
}

function equal(a, b) { return a.bytes === b.bytes && a.sha256 === b.sha256; }

async function audit(root) {
    const identities = new Map(), bad = [];
    let sidecars = 0;
    for await (const name of files(root)) {
        const ext = name.slice(-3), codecs = encodings.get(ext);
        if (!codecs) continue;
        sidecars++;
        const identity = name.slice(0, -3);
        if (!identities.has(identity)) {
            if (!(await lstat(join(root, identity))).isFile()) throw Error('No regular identity file for '+name);
            identities.set(identity, await hash(join(root, identity)));
        }
        try {
            if (!equal(await hash(join(root, name), codecs.decode), identities.get(identity)))
                throw Error('decoded SHA-256 or length differs from identity');
        } catch (error) {
            bad.push({ name, reason: error.code ?? error.message });
        }
    }
    if (sidecars === 0) throw Error('No .br or .gz sidecars found in source staging root.');
    return { sidecars, identities, bad };
}

async function ensureAbsent(path) {
    try { await lstat(path); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    throw Error('Destination already exists: '+path);
}

async function repair(input, output, report) {
    const parent = await realpath(dirname(resolve(output)));
    const dest = join(parent, basename(resolve(output)));
    const fromSource = relative(input, dest);
    if (!fromSource || (!fromSource.startsWith('..'+sep) &&
        fromSource !== '..' && !isAbsolute(fromSource)))
        throw Error('Destination must be outside the input staging root.');
    await ensureAbsent(dest);
    const temp = await mkdtemp(join(parent, '.lazer-transport-'));
    const candidate = join(temp, 'wwwroot');
    try {
        await cp(input, candidate, { recursive: true, errorOnExist: true, force: false });
        for (const { name } of report.bad) {
            const codecs = encodings.get(name.slice(-3)), identity = name.slice(0, -3);
            const staged = join(candidate, name), replacement = staged+'.replacement';
            await pipeline(createReadStream(join(candidate, identity)), codecs.encode(), createWriteStream(replacement, { flags: 'wx' }));
            if (!equal(await hash(replacement, codecs.decode), report.identities.get(identity)))
                throw Error('Regenerated sidecar failed decoded SHA-256 verification: '+name);
            await rm(staged);
            await rename(replacement, staged);
        }
        const checked = await audit(candidate);
        if (checked.sidecars !== report.sidecars || checked.bad.length || checked.identities.size !== report.identities.size ||
            [...report.identities].some(([name, digest]) => !checked.identities.has(name) || !equal(digest, checked.identities.get(name))))
            throw Error('Copied candidate failed final transport or identity verification.');
        await ensureAbsent(dest);
        await rename(candidate, dest);
        return dest;
    } finally {
        const resolvedTemp = await realpath(temp);
        if (dirname(resolvedTemp) !== parent || !basename(resolvedTemp).startsWith('.lazer-transport-'))
            throw Error('Refusing to clean up outside the explicit destination parent.');
        await rm(resolvedTemp, { recursive: true, force: true });
    }
}

const [mode, input, output, ...extra] = process.argv.slice(2);
if (extra.length || !input || !((mode === 'audit' && !output) || (mode === 'repair' && output)))
    throw Error('Usage: node tools/Repair-LazerBrowserTransport.mjs audit INPUT-WWWROOT | repair INPUT-WWWROOT NEW-OUTPUT-WWWROOT');
const root = await realpath(input);
const report = await audit(root);
console.log(JSON.stringify({ checkedSidecars: report.sidecars, bad: report.bad }));
if (mode === 'audit') process.exitCode = report.bad.length ? 1 : 0;
else console.log(JSON.stringify({ published: await repair(root, output, report), repaired: report.bad.map(record => record.name) }));
