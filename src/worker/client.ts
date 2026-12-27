import { Worker } from 'node:worker_threads';
import { Outcomes, WorkerMessage, WorkerRequest } from './protocol';

/** Long enough for repeated formatting, short enough not to hold memory all day. */
const IDLE_MS = 60_000;

export class CancelledError extends Error {
    public constructor() {
        super('Cancelled');
        this.name = 'CancelledError';
    }
}

/** The worker could not start, crashed or reported an unexpected error. */
export class WorkerFailedError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'WorkerFailedError';
    }
}

interface Job {
    readonly request: WorkerRequest;
    readonly onProgress?: (fraction: number) => void;
    readonly settle: (error: Error | null, outcome?: Outcomes[keyof Outcomes]) => void;
}

/**
 * Runs one job at a time on a worker thread. Cancelling a running job stops the thread, and
 * the next job starts a new one.
 */
export class WorkerClient {
    private worker: Worker | null = null;
    private active: Job | null = null;
    private readonly queue: Job[] = [];
    private idleTimer: NodeJS.Timeout | null = null;

    public constructor(
        private readonly workerPath: string,
        private readonly createWorker: (path: string) => Worker = (path) => new Worker(path),
    ) {}

    public run<Request extends WorkerRequest>(
        request: Request,
        signal: AbortSignal,
        onProgress?: (fraction: number) => void,
    ): Promise<Outcomes[Request['kind']]> {
        return new Promise((resolve, reject) => {
            if (signal.aborted) {
                reject(new CancelledError());
                return;
            }
            const cancel = (): void => this.cancel(job);
            const job: Job = {
                request,
                onProgress,
                settle: (error, outcome) => {
                    signal.removeEventListener('abort', cancel);
                    if (error !== null) {
                        reject(error);
                    } else {
                        resolve(outcome as Outcomes[Request['kind']]);
                    }
                },
            };
            signal.addEventListener('abort', cancel, { once: true });
            this.queue.push(job);
            this.next();
        });
    }

    public dispose(): void {
        const jobs = this.active === null ? this.queue : [this.active, ...this.queue];
        for (const job of jobs.splice(0)) {
            job.settle(new CancelledError());
        }
        this.queue.length = 0;
        this.active = null;
        void this.stopWorker();
    }

    private cancel(job: Job): void {
        const position = this.queue.indexOf(job);
        if (position !== -1) {
            this.queue.splice(position, 1);
            job.settle(new CancelledError());
            return;
        }
        if (this.active === job) {
            // Settle only once the thread is gone, so callers can safely delete its files.
            void this.stopWorker().then(() => {
                if (this.active === job) {
                    this.finish(new CancelledError());
                }
            });
        }
    }

    private next(): void {
        if (this.active !== null) {
            return;
        }
        const job = this.queue.shift();
        if (job === undefined) {
            return;
        }
        this.active = job;
        if (this.idleTimer !== null) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
        try {
            this.worker ??= this.startWorker();
            this.worker.postMessage(job.request);
        } catch (error: unknown) {
            this.workerFailed(error instanceof Error ? error.message : String(error));
        }
    }

    private startWorker(): Worker {
        const worker = this.createWorker(this.workerPath);
        // Events can arrive late from a worker that has already been replaced.
        const ifCurrent =
            <Args extends unknown[]>(handle: (...args: Args) => void) =>
            (...args: Args): void => {
                if (this.worker === worker) {
                    handle(...args);
                }
            };
        worker.on(
            'message',
            ifCurrent((message: WorkerMessage) => this.receive(message)),
        );
        worker.on(
            'error',
            ifCurrent((error: Error) => this.workerFailed(error.message)),
        );
        worker.on(
            'exit',
            ifCurrent((code: number) => this.workerFailed(`Worker exited with code ${code}`)),
        );
        return worker;
    }

    private receive(message: WorkerMessage): void {
        if (message.kind === 'progress') {
            this.active?.onProgress?.(message.fraction);
        } else if (message.kind === 'done') {
            this.finish(null, message.outcome);
        } else {
            this.finish(new WorkerFailedError(message.message));
        }
    }

    private workerFailed(message: string): void {
        void this.stopWorker();
        this.finish(new WorkerFailedError(message));
    }

    private finish(error: Error | null, outcome?: Outcomes[keyof Outcomes]): void {
        const job = this.active;
        this.active = null;
        job?.settle(error, outcome);
        if (this.queue.length === 0 && this.worker !== null) {
            this.idleTimer = setTimeout(() => void this.stopWorker(), IDLE_MS);
            this.idleTimer.unref();
        }
        this.next();
    }

    private async stopWorker(): Promise<void> {
        const worker = this.worker;
        this.worker = null;
        if (this.idleTimer !== null) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
        await worker?.terminate();
    }
}
