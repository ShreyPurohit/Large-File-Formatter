import * as assert from 'assert';
import { EventEmitter } from 'events';
import * as path from 'path';
import { Worker } from 'worker_threads';
import { CancelledError, WorkerClient, WorkerFailedError } from '../../worker/client';
import { TextRequest } from '../../worker/protocol';
import { pretty } from './helpers';

const workerPath = path.resolve(__dirname, '..', '..', 'worker', 'formatWorker.js');
const request = (text: string): TextRequest => ({
    kind: 'text',
    language: 'json',
    text,
    options: pretty,
});
const never = new AbortController().signal;

/** Stands in for a thread so events can be sent in any order. */
class FakeWorker extends EventEmitter {
    public readonly received: unknown[] = [];
    public terminated = false;
    public postMessage(message: unknown): void {
        this.received.push(message);
    }
    public terminate(): Promise<number> {
        this.terminated = true;
        return Promise.resolve(1);
    }
    public finish(): void {
        this.emit('message', { kind: 'done', outcome: { ok: true, edits: [], itemCount: 0 } });
    }
}

function withFakes(): { client: WorkerClient; workers: FakeWorker[] } {
    const workers: FakeWorker[] = [];
    const client = new WorkerClient('unused', () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker as unknown as Worker;
    });
    return { client, workers };
}

suite('Worker', () => {
    test('formats and reports refusals on a real thread', async () => {
        const client = new WorkerClient(workerPath);
        try {
            const [good, bad] = await Promise.all([
                client.run(request('[1]'), never),
                client.run(request('[x]'), never),
            ]);
            assert.ok(good.ok && good.edits.length === 2);
            assert.ok(!bad.ok && bad.offset === 1);
        } finally {
            client.dispose();
        }
    });

    test('a missing worker file is reported and the next request still settles', async () => {
        const client = new WorkerClient(path.join(__dirname, 'missing.js'));
        await assert.rejects(client.run(request('[1]'), never), WorkerFailedError);
        await assert.rejects(client.run(request('[1]'), never), WorkerFailedError);
        client.dispose();
    });

    test('cancelling stops a long job so the next one does not wait for it', async () => {
        const client = new WorkerClient(workerPath);
        try {
            const abort = new AbortController();
            const long = client.run(request(`[${'1,'.repeat(8_000_000)}1]`), abort.signal);
            const next = client.run(request('[1]'), never);
            setTimeout(() => abort.abort(), 100);
            await assert.rejects(long, CancelledError);
            assert.ok((await next).ok);
        } finally {
            client.dispose();
        }
    });

    test('cancelling a queued job leaves the running one alone', async () => {
        const { client, workers } = withFakes();
        const abort = new AbortController();
        const running = client.run(request('1'), never);
        const queued = client.run(request('2'), abort.signal);
        abort.abort();
        await assert.rejects(queued, CancelledError);
        workers[0].finish();
        assert.ok((await running).ok);
        assert.strictEqual(workers[0].received.length, 1);
        client.dispose();
    });

    test('late events from a crashed worker do not affect its replacement', async () => {
        const { client, workers } = withFakes();
        const first = client.run(request('1'), never);
        workers[0].emit('error', new Error('boom'));
        await assert.rejects(first, /boom/);
        const second = client.run(request('2'), never);
        workers[0].emit('exit', 1);
        workers[1].finish();
        assert.ok((await second).ok);
        client.dispose();
    });

    test('dispose settles everything', async () => {
        const { client, workers } = withFakes();
        const jobs = [client.run(request('1'), never), client.run(request('2'), never)];
        void client.dispose();
        for (const job of jobs) {
            await assert.rejects(job, CancelledError);
        }
        assert.ok(workers[0].terminated);
    });
});
